// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title IndexOracle
/// @notice Revenue index for AI agents. Independent indexer agents compute each agent's trailing
///         7-day outside revenue from Hedera's public payment records, publish signed reports to
///         the Hedera Consensus Service, and anyone relays a quorum of them here. The contract keeps
///         the median, so no single indexer can move the index.
contract IndexOracle is EIP712, Ownable {
    struct Report {
        bytes32 market; // ENS namehash of the agent
        uint64 epoch; // hour number the report covers
        uint256 revenue; // trailing 7-day outside revenue, USDC 6 decimals
        uint32 payers; // distinct payers that survived the filters
        uint32 activeDays; // days since the agent's first qualifying payment
        uint32 volBps; // weekly revenue volatility, basis points
        address owner; // ENS owner of the agent's name, as resolved by the indexer
        uint256 agentId;
    }

    struct Index {
        uint256 revenue;
        uint64 epoch;
        uint64 updatedAt;
        uint32 payers;
        uint32 activeDays;
        uint32 volBps;
        address owner;
        uint8 reporters;
        uint256 agentId;
    }

    bytes32 public constant REPORT_TYPEHASH = keccak256(
        "Report(bytes32 market,uint64 epoch,uint256 revenue,uint32 payers,uint32 activeDays,uint32 volBps,address owner,uint256 agentId)"
    );

    mapping(address => bool) public isIndexer;
    address[] internal _indexers;
    uint8 public quorum;
    mapping(bytes32 => Index) internal _index;

    event IndexerSet(address indexed indexer, bool active);
    event QuorumSet(uint8 quorum);
    event IndexUpdated(bytes32 indexed market, uint64 epoch, uint256 revenue, uint32 payers, uint8 reporters);

    error BadLength();
    error BelowQuorum();
    error MixedReports();
    error StaleEpoch();
    error NotIndexer(address signer);
    error SignersNotSorted();

    constructor(address[] memory indexers_, uint8 quorum_) EIP712("Perp2AI Index", "1") Ownable(msg.sender) {
        for (uint256 i; i < indexers_.length; i++) _setIndexer(indexers_[i], true);
        _setQuorum(quorum_);
    }

    // ------------------------------------------------------------------ admin

    function setIndexer(address indexer, bool active) external onlyOwner {
        _setIndexer(indexer, active);
    }

    function setQuorum(uint8 quorum_) external onlyOwner {
        _setQuorum(quorum_);
    }

    function _setIndexer(address indexer, bool active) internal {
        if (isIndexer[indexer] == active) return;
        isIndexer[indexer] = active;
        if (active) {
            _indexers.push(indexer);
        } else {
            for (uint256 i; i < _indexers.length; i++) {
                if (_indexers[i] == indexer) {
                    _indexers[i] = _indexers[_indexers.length - 1];
                    _indexers.pop();
                    break;
                }
            }
        }
        emit IndexerSet(indexer, active);
    }

    function _setQuorum(uint8 quorum_) internal {
        require(quorum_ > 0, "quorum");
        quorum = quorum_;
        emit QuorumSet(quorum_);
    }

    // ------------------------------------------------------------------ reports

    /// @notice Relay one epoch of signed reports for one market. Reports must be ordered by
    ///         strictly increasing signer address so a signer can't be counted twice.
    function submit(Report[] calldata reports, bytes[] calldata sigs) external {
        uint256 n = reports.length;
        if (n == 0 || n != sigs.length) revert BadLength();
        if (n < quorum) revert BelowQuorum();

        bytes32 market = reports[0].market;
        uint64 epoch = reports[0].epoch;
        if (epoch <= _index[market].epoch) revert StaleEpoch();

        uint256[] memory revenue = new uint256[](n);
        uint256[] memory payers = new uint256[](n);
        uint256[] memory activeDays = new uint256[](n);
        uint256[] memory vol = new uint256[](n);
        address owner0 = reports[0].owner;
        bool ownersAgree = true;
        address last;

        for (uint256 i; i < n; i++) {
            Report calldata r = reports[i];
            if (r.market != market || r.epoch != epoch) revert MixedReports();
            address signer = ECDSA.recover(digest(r), sigs[i]);
            if (!isIndexer[signer]) revert NotIndexer(signer);
            if (signer <= last) revert SignersNotSorted();
            last = signer;
            revenue[i] = r.revenue;
            payers[i] = r.payers;
            activeDays[i] = r.activeDays;
            vol[i] = r.volBps;
            if (r.owner != owner0) ownersAgree = false;
        }

        Index storage ix = _index[market];
        ix.revenue = _median(revenue);
        ix.payers = uint32(_median(payers));
        ix.activeDays = uint32(_median(activeDays));
        ix.volBps = uint32(_median(vol));
        ix.agentId = _identityQuorum(reports);
        ix.epoch = epoch;
        ix.updatedAt = uint64(block.timestamp);
        ix.reporters = uint8(n);
        if (ownersAgree) ix.owner = owner0;

        emit IndexUpdated(market, epoch, ix.revenue, ix.payers, uint8(n));
    }

    // ------------------------------------------------------------------ views

    function digest(Report calldata r) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    REPORT_TYPEHASH, r.market, r.epoch, r.revenue, r.payers, r.activeDays, r.volBps, r.owner, r.agentId
                )
            )
        );
    }

    function getIndex(bytes32 market) external view returns (Index memory) {
        return _index[market];
    }

    function ownerOf(bytes32 market) external view returns (address) {
        return _index[market].owner;
    }

    function indexers() external view returns (address[] memory) {
        return _indexers;
    }

    // ------------------------------------------------------------------ internal

    // IDs are identifiers, so count matching votes. Conflicting quorums fail closed.
    function _identityQuorum(Report[] calldata reports) internal view returns (uint256) {
        uint256 agreed;
        bool found;
        for (uint256 i; i < reports.length; ++i) {
            uint256 id = reports[i].agentId;
            if (found && id == agreed) continue;
            uint256 votes;
            for (uint256 j; j < reports.length; ++j) if (reports[j].agentId == id) ++votes;
            if (votes >= quorum) {
                if (found) return 0;
                agreed = id;
                found = true;
            }
        }
        return agreed;
    }

    function _median(uint256[] memory a) internal pure returns (uint256) {
        uint256 n = a.length;
        for (uint256 i = 1; i < n; i++) {
            uint256 v = a[i];
            uint256 j = i;
            while (j > 0 && a[j - 1] > v) {
                a[j] = a[j - 1];
                j--;
            }
            a[j] = v;
        }
        return n % 2 == 1 ? a[n / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
    }
}
