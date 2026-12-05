// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {NameHash} from "../libraries/NameHash.sol";

/// @notice ENS registry and public resolver in one contract, for the local stack. It has the same
///         functions ENS has, so `AgentRegistrar` and the agents run unchanged against it and against
///         real ENS:
///         - registry: owner, resolver, setOwner, setSubnodeOwner, setSubnodeRecord, setApprovalForAll
///         - resolver: addr (ETH and ENSIP-11 coin types), text, setAddr, setText, approve (delegates)
///         On testnet the agents read real ENS instead.
contract NameRegistry {
    uint256 internal constant COIN_TYPE_ETH = 60;

    struct Record {
        address owner;
        address resolver;
        uint64 ttl;
    }

    mapping(bytes32 => Record) internal _records;
    mapping(address => mapping(address => bool)) public isApprovedForAll;
    mapping(bytes32 => mapping(address => bool)) public isDelegate;
    mapping(bytes32 => mapping(uint256 => bytes)) internal _addrs;
    mapping(bytes32 => mapping(string => string)) internal _text;

    event NameRegistered(bytes32 indexed node, string name, address owner);
    event Transfer(bytes32 indexed node, address owner);
    event NewOwner(bytes32 indexed node, bytes32 indexed label, address owner);
    event NewResolver(bytes32 indexed node, address resolver);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);
    event AddrChanged(bytes32 indexed node, address a);
    event AddressChanged(bytes32 indexed node, uint256 coinType, bytes newAddress);
    event TextChanged(bytes32 indexed node, string indexed indexedKey, string key, string value);
    event Approved(bytes32 indexed node, address indexed delegate, bool approved);

    error Taken();
    error NotAuthorised();

    /// @dev Registry writes: the owner of the node or an operator the owner approved.
    modifier onlyNodeOwner(bytes32 node) {
        address o = _records[node].owner;
        if (msg.sender != o && !isApprovedForAll[o][msg.sender]) revert NotAuthorised();
        _;
    }

    /// @dev Record writes: as above, plus per-name delegates (PublicResolver `approve`).
    modifier authorised(bytes32 node) {
        address o = _records[node].owner;
        if (msg.sender != o && !isApprovedForAll[o][msg.sender] && !isDelegate[node][msg.sender]) revert NotAuthorised();
        _;
    }

    // ------------------------------------------------------------------ registry

    /// @notice Local stand-in for buying a name: claims any unowned name, e.g. "perp2ai.eth".
    function register(string calldata name, address nameOwner) external returns (bytes32 node) {
        node = NameHash.namehash(name);
        if (_records[node].owner != address(0)) revert Taken();
        _records[node] = Record(nameOwner, address(this), 0);
        emit NameRegistered(node, name, nameOwner);
        emit Transfer(node, nameOwner);
    }

    function owner(bytes32 node) external view returns (address) {
        return _records[node].owner;
    }

    function resolver(bytes32 node) external view returns (address) {
        return _records[node].resolver;
    }

    function ttl(bytes32 node) external view returns (uint64) {
        return _records[node].ttl;
    }

    function recordExists(bytes32 node) external view returns (bool) {
        return _records[node].owner != address(0);
    }

    function setOwner(bytes32 node, address newOwner) external onlyNodeOwner(node) {
        _records[node].owner = newOwner;
        emit Transfer(node, newOwner);
    }

    function setResolver(bytes32 node, address newResolver) external onlyNodeOwner(node) {
        _records[node].resolver = newResolver;
        emit NewResolver(node, newResolver);
    }

    function setSubnodeOwner(bytes32 node, bytes32 label, address newOwner) public onlyNodeOwner(node) returns (bytes32 sub) {
        sub = keccak256(abi.encodePacked(node, label));
        _records[sub].owner = newOwner;
        emit NewOwner(node, label, newOwner);
    }

    function setSubnodeRecord(bytes32 node, bytes32 label, address newOwner, address newResolver, uint64 newTtl)
        external
        onlyNodeOwner(node)
    {
        bytes32 sub = keccak256(abi.encodePacked(node, label));
        _records[sub] = Record(newOwner, newResolver, newTtl);
        emit NewOwner(node, label, newOwner);
        emit NewResolver(sub, newResolver);
    }

    function setApprovalForAll(address operator, bool approved) external {
        isApprovedForAll[msg.sender][operator] = approved;
        emit ApprovalForAll(msg.sender, operator, approved);
    }

    // ------------------------------------------------------------------ resolver

    function approve(bytes32 node, address delegate, bool approved) external {
        if (msg.sender != _records[node].owner) revert NotAuthorised();
        isDelegate[node][delegate] = approved;
        emit Approved(node, delegate, approved);
    }

    function addr(bytes32 node) external view returns (address) {
        bytes memory a = _addrs[node][COIN_TYPE_ETH];
        return a.length == 20 ? address(bytes20(a)) : address(0);
    }

    function addr(bytes32 node, uint256 coinType) external view returns (bytes memory) {
        return _addrs[node][coinType];
    }

    function setAddr(bytes32 node, address a) external authorised(node) {
        _setAddr(node, COIN_TYPE_ETH, abi.encodePacked(a));
    }

    function setAddr(bytes32 node, uint256 coinType, bytes calldata a) external authorised(node) {
        _setAddr(node, coinType, a);
    }

    function setText(bytes32 node, string calldata key, string calldata value) external authorised(node) {
        _text[node][key] = value;
        emit TextChanged(node, key, key, value);
    }

    function text(bytes32 node, string calldata key) external view returns (string memory) {
        return _text[node][key];
    }

    function _setAddr(bytes32 node, uint256 coinType, bytes memory a) internal {
        _addrs[node][coinType] = a;
        emit AddressChanged(node, coinType, a);
        if (coinType == COIN_TYPE_ETH) emit AddrChanged(node, address(bytes20(a)));
    }
}
