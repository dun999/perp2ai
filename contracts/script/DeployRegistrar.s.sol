// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {AgentRegistrar} from "../src/AgentRegistrar.sol";
import {NameHash} from "../src/libraries/NameHash.sol";

/// @notice Deploys the permissionless agent registrar for a parent name on an ENS chain (Sepolia or
///         mainnet) and writes ../deployments/ens-<chainId>.json for the web app and the agents.
///
/// The registrar is the parent's resolver: after this, the parent's owner sets the parent's resolver to
/// the printed address (scripts/deploy-names.mjs does it when it can, or use the ENS app).
///
/// Env:
///   PRIVATE_KEY          deployer key (any account; it gets no rights over the registrar)
///   AGENT_PARENT         parent name, default perp2ai.eth
///   PAYMENT_CHAIN_ID     chain where agents are paid, for the ENSIP-11 address, default 296 (Hedera testnet)
///   PARENT_URL           optional url text record for the parent name
contract DeployRegistrar is Script {
    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        string memory parentName = vm.envOr("AGENT_PARENT", string("perp2ai.eth"));
        uint256 paymentChain = vm.envOr("PAYMENT_CHAIN_ID", uint256(296));
        string memory url = vm.envOr("PARENT_URL", string(""));

        AgentRegistrar.Text[] memory texts = new AgentRegistrar.Text[](bytes(url).length > 0 ? 2 : 1);
        texts[0] = AgentRegistrar.Text("description", "Perp2AI agent names. Claim one at /agents, no permission needed.");
        if (bytes(url).length > 0) texts[1] = AgentRegistrar.Text("url", url);

        vm.startBroadcast(pk);
        AgentRegistrar registrar =
            new AgentRegistrar(NameHash.namehash(parentName), parentName, 0x80000000 | paymentChain, texts);
        vm.stopBroadcast();

        string memory k = "ens";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "startBlock", block.number);
        vm.serializeString(k, "agentParent", parentName);
        string memory json = vm.serializeAddress(k, "registrar", address(registrar));
        vm.writeJson(json, string.concat(vm.projectRoot(), "/../deployments/ens-", vm.toString(block.chainid), ".json"));

        console2.log("registrar", address(registrar));
        console2.log("parent   ", parentName);
    }
}
