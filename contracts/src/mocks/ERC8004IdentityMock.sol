// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";

/// @notice Local ERC-8004 fixture implementing the registration and metadata interfaces used by Perp2AI.
contract ERC8004IdentityMock is ERC721 {
    struct MetadataEntry { string metadataKey; bytes metadataValue; }

    uint256 private lastId;
    mapping(uint256 => string) private uris;
    mapping(uint256 => mapping(string => bytes)) private metadata;
    mapping(uint256 => address) public getAgentWallet;
    event Registered(uint256 indexed agentId, string agentURI, address indexed owner);
    event MetadataSet(uint256 indexed agentId, string indexed indexedMetadataKey, string metadataKey, bytes metadataValue);

    constructor() ERC721("AgentIdentity", "AGENT") {}

    function register(string calldata agentURI, MetadataEntry[] calldata entries) external returns (uint256 id) {
        id = ++lastId;
        _mint(msg.sender, id);
        uris[id] = agentURI;
        getAgentWallet[id] = msg.sender;
        emit Registered(id, agentURI, msg.sender);
        for (uint256 i; i < entries.length; ++i) _setMetadata(id, entries[i].metadataKey, entries[i].metadataValue);
    }

    function tokenURI(uint256 id) public view override returns (string memory) {
        _requireOwned(id);
        return uris[id];
    }

    function setAgentURI(uint256 id, string calldata uri) external {
        _checkAuthorized(ownerOf(id), msg.sender, id);
        uris[id] = uri;
    }

    function setMetadata(uint256 id, string calldata key, bytes calldata value) external {
        _checkAuthorized(ownerOf(id), msg.sender, id);
        _setMetadata(id, key, value);
    }

    function getMetadata(uint256 id, string calldata key) external view returns (bytes memory) {
        return metadata[id][key];
    }

    function _setMetadata(uint256 id, string calldata key, bytes calldata value) private {
        require(keccak256(bytes(key)) != keccak256("agentWallet"), "reserved");
        metadata[id][key] = value;
        emit MetadataSet(id, key, key, value);
    }

    function _update(address to, uint256 id, address auth) internal override returns (address from) {
        from = super._update(to, id, auth);
        if (from != address(0)) delete getAgentWallet[id];
    }
}
