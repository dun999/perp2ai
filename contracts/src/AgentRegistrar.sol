// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

/// @title AgentRegistrar
/// @notice Permissionless agent names under one parent, e.g. `research.perp2ai.eth`, served to every ENS
///         client by this contract acting as the parent's ENSIP-10 wildcard resolver.
///
///  - `register`: an agent claims `<label>.<parent>` for itself in one transaction, with its payment
///    address and text records (x402 endpoint, description, ...) set in the same call.
///  - `registerFor`: the agent signs an EIP-712 request and anyone submits it, so an agent with no gas
///    on the ENS chain still gets a name. Smart-account agents sign through ERC-1271.
///
///  Setup is one step for the parent's owner: set the parent's resolver to this contract (ENS v1 registry,
///  NameWrapper or the ENS v2 registry, all the same). Universal resolvers then find `<label>.<parent>`
///  here through `resolve`. There are no admin functions: names are first come, first served, and each
///  belongs to its agent, who edits its records, approves delegates and transfers it.
contract AgentRegistrar is EIP712 {
    struct Text {
        string key;
        string value;
    }

    bytes32 public constant TEXT_TYPEHASH = keccak256("Text(string key,string value)");
    bytes32 public constant REGISTER_TYPEHASH = keccak256(
        "Register(string label,address owner,address addr,Text[] texts,uint256 nonce,uint256 deadline)Text(string key,string value)"
    );
    bytes32 public constant UPDATE_TYPEHASH = keccak256(
        "UpdateTexts(bytes32 node,address owner,Text[] texts,uint256 nonce,uint256 deadline)Text(string key,string value)"
    );
    uint256 public constant MAX_TEXTS = 12;
    uint256 private constant COIN_ETH = 60;

    bytes32 public immutable parentNode;
    /// @notice ENSIP-11 coin type of the chain where agents are paid (Hedera testnet: 0x80000000 | 296).
    ///         The payment address is written for it as well as for ETH. Zero skips it.
    uint256 public immutable paymentCoinType;
    string public parentName;
    mapping(address => uint256) public nonces;

    mapping(bytes32 node => address) public ownerOf;
    mapping(bytes32 node => string) public labelOf;
    mapping(bytes32 node => mapping(address delegate => bool)) public isDelegate;
    mapping(bytes32 node => mapping(uint256 coinType => bytes)) private _addrs;
    mapping(bytes32 node => mapping(string key => string)) private _texts;

    event AgentRegistered(bytes32 indexed node, string label, address indexed owner, address addr, address indexed submitter);
    event Transfer(bytes32 indexed node, address owner);
    event Approved(bytes32 indexed node, address indexed delegate, bool approved);
    // the standard resolver events, so ENS indexers can follow record changes
    event AddrChanged(bytes32 indexed node, address a);
    event AddressChanged(bytes32 indexed node, uint256 coinType, bytes newAddress);
    event TextChanged(bytes32 indexed node, string indexed indexedKey, string key, string value);

    error InvalidLabel();
    error Unavailable();
    error ZeroOwner();
    error Expired();
    error BadSignature();
    error TooManyRecords();
    error NotAuthorised();
    error UnsupportedResolverProfile(bytes4 selector);

    /// @param parentTexts text records for the parent name itself (e.g. url), fixed at deployment.
    constructor(bytes32 parentNode_, string memory parentName_, uint256 paymentCoinType_, Text[] memory parentTexts)
        EIP712("Perp2AI Agent Names", "1")
    {
        parentNode = parentNode_;
        parentName = parentName_;
        paymentCoinType = paymentCoinType_;
        for (uint256 i; i < parentTexts.length; i++) {
            _texts[parentNode_][parentTexts[i].key] = parentTexts[i].value;
        }
    }

    // ------------------------------------------------------------------------------------ registering

    /// @notice Claims `<label>.<parent>` for the caller.
    function register(string calldata label, address addr, Text[] calldata texts) external returns (bytes32) {
        return _register(label, msg.sender, addr, texts);
    }

    /// @notice Claims `<label>.<parent>` for `owner`, who signed the request. Anyone may submit it.
    function registerFor(
        string calldata label,
        address owner,
        address addr,
        Text[] calldata texts,
        uint256 deadline,
        bytes calldata signature
    ) external returns (bytes32) {
        if (block.timestamp > deadline) revert Expired();
        bytes32 digest = _hashTypedDataV4(
            keccak256(
                abi.encode(
                    REGISTER_TYPEHASH, keccak256(bytes(label)), owner, addr, _hashTexts(texts), nonces[owner]++, deadline
                )
            )
        );
        if (!SignatureChecker.isValidSignatureNow(owner, digest, signature)) revert BadSignature();
        return _register(label, owner, addr, texts);
    }

    function nodeOf(string calldata label) public view returns (bytes32) {
        return keccak256(abi.encodePacked(parentNode, keccak256(bytes(label))));
    }

    function available(string calldata label) external view returns (bool) {
        return validLabel(label) && ownerOf[nodeOf(label)] == address(0);
    }

    /// @notice 3 to 63 characters of a-z, 0-9 and hyphens, no hyphen at either end or in positions 3
    ///         and 4 together (ENSIP-15). Labels that pass are already normalised.
    function validLabel(string calldata label) public pure returns (bool) {
        bytes calldata b = bytes(label);
        if (b.length < 3 || b.length > 63) return false;
        if (b[0] == "-" || b[b.length - 1] == "-") return false;
        if (b[2] == "-" && b[3] == "-") return false;
        for (uint256 i; i < b.length; i++) {
            bytes1 c = b[i];
            if (!((c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c == "-")) return false;
        }
        return true;
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ------------------------------------------------------------------------------------- the owner

    modifier onlyOwner(bytes32 node) {
        if (ownerOf[node] != msg.sender) revert NotAuthorised();
        _;
    }

    modifier authorised(bytes32 node) {
        address o = ownerOf[node];
        if (o == address(0) || (o != msg.sender && !isDelegate[node][msg.sender])) revert NotAuthorised();
        _;
    }

    function transfer(bytes32 node, address newOwner) external onlyOwner(node) {
        if (newOwner == address(0)) revert ZeroOwner();
        ownerOf[node] = newOwner;
        emit Transfer(node, newOwner);
    }

    /// @notice Lets `delegate` edit this name's records (not transfer it), e.g. a relayer that publishes
    ///         the market's index and mark for a sponsored listing.
    function approve(bytes32 node, address delegate, bool approved) external onlyOwner(node) {
        isDelegate[node][delegate] = approved;
        emit Approved(node, delegate, approved);
    }

    function setAddr(bytes32 node, address a) external authorised(node) {
        _setAddr(node, COIN_ETH, abi.encodePacked(a));
    }

    function setAddr(bytes32 node, uint256 coinType, bytes calldata a) external authorised(node) {
        _setAddr(node, coinType, a);
    }

    function setText(bytes32 node, string calldata key, string calldata value) external authorised(node) {
        _texts[node][key] = value;
        emit TextChanged(node, key, key, value);
    }

    function setTextsFor(bytes32 node, address owner, Text[] calldata texts, uint256 deadline, bytes calldata signature) external {
        if (owner == address(0) || ownerOf[node] != owner) revert NotAuthorised();
        if (block.timestamp > deadline) revert Expired();
        if (texts.length > MAX_TEXTS) revert TooManyRecords();
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(
            UPDATE_TYPEHASH, node, owner, _hashTexts(texts), nonces[owner]++, deadline
        )));
        if (!SignatureChecker.isValidSignatureNow(owner, digest, signature)) revert BadSignature();
        _writeTexts(node, texts);
    }

    // ---------------------------------------------------------------------------------- the resolver

    function addr(bytes32 node) public view returns (address payable) {
        bytes memory a = _addrs[node][COIN_ETH];
        return a.length == 20 ? payable(address(bytes20(a))) : payable(address(0));
    }

    function addr(bytes32 node, uint256 coinType) public view returns (bytes memory) {
        return _addrs[node][coinType];
    }

    function text(bytes32 node, string calldata key) public view returns (string memory) {
        return _texts[node][key];
    }

    /// @notice ENSIP-10: universal resolvers call this for every `<label>.<parent>`, since the parent's
    ///         resolver is this contract. `data` is a standard resolver call whose first argument is the
    ///         full name's namehash.
    function resolve(bytes calldata, bytes calldata data) external view returns (bytes memory) {
        bytes4 selector = bytes4(data[:4]);
        if (selector == 0x3b3b57de) {
            bytes32 node = abi.decode(data[4:], (bytes32));
            return abi.encode(addr(node));
        }
        if (selector == 0xf1cb7e06) {
            (bytes32 node, uint256 coinType) = abi.decode(data[4:], (bytes32, uint256));
            return abi.encode(_addrs[node][coinType]);
        }
        if (selector == 0x59d1d43c) {
            (bytes32 node, string memory key) = abi.decode(data[4:], (bytes32, string));
            return abi.encode(_texts[node][key]);
        }
        revert UnsupportedResolverProfile(selector);
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x01ffc9a7 // ERC-165
            || id == 0x9061b923 // IExtendedResolver (ENSIP-10)
            || id == 0x3b3b57de // addr(bytes32)
            || id == 0xf1cb7e06 // addr(bytes32,uint256)
            || id == 0x59d1d43c; // text(bytes32,string)
    }

    // ----------------------------------------------------------------------------------- internals

    function _register(string calldata label, address owner, address payTo, Text[] calldata texts)
        internal
        returns (bytes32 node)
    {
        if (!validLabel(label)) revert InvalidLabel();
        if (owner == address(0)) revert ZeroOwner();
        if (texts.length > MAX_TEXTS) revert TooManyRecords();
        node = nodeOf(label);
        if (ownerOf[node] != address(0)) revert Unavailable();

        ownerOf[node] = owner;
        labelOf[node] = label;
        if (payTo != address(0)) {
            _setAddr(node, COIN_ETH, abi.encodePacked(payTo));
            if (paymentCoinType != 0) _setAddr(node, paymentCoinType, abi.encodePacked(payTo));
        }
        _writeTexts(node, texts);
        emit AgentRegistered(node, label, owner, payTo, msg.sender);
        emit Transfer(node, owner);
    }

    function _writeTexts(bytes32 node, Text[] calldata texts) internal {
        for (uint256 i; i < texts.length; i++) {
            _texts[node][texts[i].key] = texts[i].value;
            emit TextChanged(node, texts[i].key, texts[i].key, texts[i].value);
        }
    }

    function _setAddr(bytes32 node, uint256 coinType, bytes memory a) internal {
        _addrs[node][coinType] = a;
        emit AddressChanged(node, coinType, a);
        if (coinType == COIN_ETH) emit AddrChanged(node, a.length == 20 ? address(bytes20(a)) : address(0));
    }

    function _hashTexts(Text[] calldata texts) internal pure returns (bytes32) {
        bytes32[] memory hashes = new bytes32[](texts.length);
        for (uint256 i; i < texts.length; i++) {
            hashes[i] = keccak256(
                abi.encode(TEXT_TYPEHASH, keccak256(bytes(texts[i].key)), keccak256(bytes(texts[i].value)))
            );
        }
        return keccak256(abi.encodePacked(hashes));
    }
}
