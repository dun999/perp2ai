// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

/// @notice Local exact-tag feedback and summary subset. Only the caller-specified clients contribute.
contract ERC8004ReputationMock {
    IERC721 public immutable getIdentityRegistry;
    struct Aggregate { uint64 count; int256 totalWad; uint8 decimals; }
    mapping(uint256 => mapping(address => uint64)) public getLastIndex;
    mapping(bytes32 => Aggregate) private totals;
    event NewFeedback(uint256 indexed agentId, address indexed clientAddress, uint64 feedbackIndex, int128 value,
        uint8 valueDecimals, string indexed indexedTag1, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash);

    constructor(IERC721 identity) { getIdentityRegistry = identity; }

    function giveFeedback(uint256 id, int128 value, uint8 decimals, string calldata tag1, string calldata tag2,
        string calldata endpoint, string calldata uri, bytes32 hash) external {
        address owner = getIdentityRegistry.ownerOf(id);
        require(msg.sender != owner && msg.sender != getIdentityRegistry.getApproved(id) &&
            !getIdentityRegistry.isApprovedForAll(owner, msg.sender), "self-feedback");
        require(decimals <= 18, "decimals");
        Aggregate storage a = totals[keccak256(abi.encode(id, msg.sender, tag1, tag2))];
        ++a.count;
        if (decimals > a.decimals) a.decimals = decimals;
        a.totalWad += int256(value) * int256(10 ** uint256(18 - decimals));
        emit NewFeedback(id, msg.sender, ++getLastIndex[id][msg.sender], value, decimals, tag1, tag1, tag2, endpoint, uri, hash);
    }

    function getSummary(uint256 id, address[] calldata clients, string calldata tag1, string calldata tag2)
        external view returns (uint64 count, int128 value, uint8 decimals) {
        require(clients.length != 0, "clients");
        int256 sum;
        for (uint256 i; i < clients.length; ++i) {
            Aggregate storage a = totals[keccak256(abi.encode(id, clients[i], tag1, tag2))];
            count += a.count;
            sum += a.totalWad;
            if (a.decimals > decimals) decimals = a.decimals;
        }
        if (count != 0) value = int128(sum / int256(uint256(count)) / int256(10 ** uint256(18 - decimals)));
    }
}
