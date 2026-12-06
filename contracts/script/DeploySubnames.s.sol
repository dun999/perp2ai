// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {AgentSubnames, Grant, IENSv2Registry, ILegacyRegistrar, IVerifiableFactory} from "../src/AgentSubnames.sol";

interface IUserRegistry {
    function initialize(Grant[] calldata grants) external;
    function grantRootRoles(uint256 roleBitmap, address account) external returns (bool);
    function setParent(address parent, string calldata label) external;
}

interface IParentRegistry {
    function findTokenId(string calldata label) external view returns (uint256);
    function setSubregistry(uint256 anyId, address registry) external;
    function getSubregistry(string calldata label) external view returns (address);
}

/// @notice Gives the parent name (perp2ai.eth) an ENSv2 subname registry and the permissionless
///         AgentSubnames registrar, then records both in ../deployments/ens-<chainId>.json.
///
///  1. deploys a UserRegistry proxy through the ENSv2 VerifiableFactory, administered by the parent's owner,
///  2. deploys AgentSubnames and grants it ROLE_REGISTRAR on that registry,
///  3. sets the registry's parent and points the parent name's subregistry at it.
///
/// Names already served by the old wildcard registrar keep resolving: the parent keeps that resolver,
/// and a label found in the new registry resolves through its own resolver instead.
///
/// Env: PRIVATE_KEY (the parent's owner), AGENT_PARENT (default perp2ai.eth), and the Sepolia ENSv2
/// addresses below unless overridden.
contract DeploySubnames is Script {
    uint256 constant ROLE_REGISTRAR = 1 << 0;
    uint256 constant ROLE_REGISTER_RESERVED = 1 << 4;
    uint256 constant ROLE_SET_PARENT = 1 << 8;
    uint256 constant ROLE_UNREGISTER = 1 << 12;
    uint256 constant ROLE_RENEW = 1 << 16;
    uint256 constant ROLE_SET_URI = 1 << 36;
    uint256 constant ROLE_UPGRADE = 1 << 124;

    struct Cfg {
        uint256 pk;
        address owner;
        string parentName;
        string parentLabel;
        IParentRegistry eth;
        IVerifiableFactory factory;
        address userRegistryImpl;
        address resolverImpl;
        ILegacyRegistrar legacy;
        string path;
        string old;
    }

    function run() external {
        Cfg memory c = _config();
        uint256 base = ROLE_REGISTRAR | ROLE_REGISTER_RESERVED | ROLE_SET_PARENT | ROLE_UNREGISTER | ROLE_RENEW
            | ROLE_SET_URI | ROLE_UPGRADE;
        Grant[] memory grants = new Grant[](1);
        grants[0] = Grant(c.owner, base | (base << 128));

        if (c.pk == 0) vm.startBroadcast();
        else vm.startBroadcast(c.pk);
        address userRegistry = c.factory.deployProxy(
            c.userRegistryImpl, uint256(keccak256(bytes(c.parentName))), abi.encodeCall(IUserRegistry.initialize, (grants))
        );
        AgentSubnames subnames =
            new AgentSubnames(IENSv2Registry(userRegistry), c.factory, c.resolverImpl, c.parentName, c.legacy);
        IUserRegistry(userRegistry).grantRootRoles(ROLE_REGISTRAR, address(subnames));
        IUserRegistry(userRegistry).setParent(address(c.eth), c.parentLabel);
        c.eth.setSubregistry(c.eth.findTokenId(c.parentLabel), userRegistry);
        vm.stopBroadcast();

        require(c.eth.getSubregistry(c.parentLabel) == userRegistry, "subregistry not set");
        _record(c.path, c.old, c.parentName, userRegistry, address(subnames));
    }

    function _config() internal view returns (Cfg memory c) {
        // without PRIVATE_KEY the script broadcasts as --sender (used with --unlocked on a fork)
        c.pk = vm.envOr("PRIVATE_KEY", uint256(0));
        c.owner = c.pk == 0 ? msg.sender : vm.addr(c.pk);
        c.parentName = vm.envOr("AGENT_PARENT", string("perp2ai.eth"));
        c.parentLabel = vm.envOr("AGENT_PARENT_LABEL", string("perp2ai"));
        c.eth = IParentRegistry(vm.envOr("ENS_ETH_REGISTRY", address(0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4)));
        c.factory = IVerifiableFactory(vm.envOr("ENS_VERIFIABLE_FACTORY", address(0xDa70306C98E97eCe36F997a21368e53298572991)));
        c.userRegistryImpl = vm.envOr("ENS_USER_REGISTRY_IMPL", address(0x0822d199699f0a9D378617817a1439663234a126));
        c.resolverImpl = vm.envOr("ENS_RESOLVER_IMPL", address(0x115eb53F0c60696633855F90b138178Fb40b2b2C));
        c.path = string.concat(vm.projectRoot(), "/../deployments/ens-", vm.toString(block.chainid), ".json");
        c.old = vm.readFile(c.path);
        c.legacy = ILegacyRegistrar(vm.parseJsonAddress(c.old, ".registrar"));
    }

    function _record(string memory path, string memory old, string memory parentName, address userRegistry, address subnames)
        internal
    {
        string memory k = "ens";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeString(k, "agentParent", parentName);
        vm.serializeAddress(k, "registrar", vm.parseJsonAddress(old, ".registrar"));
        vm.serializeUint(k, "startBlock", vm.parseJsonUint(old, ".startBlock"));
        vm.serializeAddress(k, "userRegistry", userRegistry);
        vm.serializeUint(k, "subnamesStartBlock", block.number);
        vm.writeJson(vm.serializeAddress(k, "subnames", subnames), path);
        console2.log("user registry", userRegistry);
        console2.log("subnames     ", subnames);
    }
}
