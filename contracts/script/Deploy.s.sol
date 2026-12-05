// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PerpMarket} from "../src/PerpMarket.sol";
import {IndexOracle} from "../src/IndexOracle.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";
import {NameRegistry} from "../src/mocks/NameRegistry.sol";
import {AgentRegistrar} from "../src/AgentRegistrar.sol";
import {NameHash} from "../src/libraries/NameHash.sol";

/// @notice Deploys Perp2AI and writes ../deployments/<chainId>.json for the agents and the web app.
///
/// Env:
///   PRIVATE_KEY        deployer key
///   INDEXERS           comma-separated indexer addresses
///   QUORUM             reports needed per epoch (default 2)
///   USDC_ADDRESS       USDC EVM address (Hedera: the token's long-zero address). Unset: deploy MockUSDC
///   DEPLOY_NAMES       true to deploy the local ENS stand-in and the agent registrar under
///                      AGENT_PARENT (default perp2ai.eth). Local stack only; on testnet the registrar
///                      goes on the ENS chain with DeployRegistrar.s.sol.
///   HEALTH_SCHEDULE    true to arm HIP-1215 health checks (Hedera only)
contract Deploy is Script {
    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address[] memory indexers = vm.envAddress("INDEXERS", ",");
        uint8 quorum = uint8(vm.envOr("QUORUM", uint256(2)));
        address usdcAddr = vm.envOr("USDC_ADDRESS", address(0));
        bool deployNames = vm.envOr("DEPLOY_NAMES", false);
        bool schedule = vm.envOr("HEALTH_SCHEDULE", false);

        vm.startBroadcast(pk);
        if (usdcAddr == address(0)) usdcAddr = address(new MockUSDC());
        IndexOracle oracle = new IndexOracle(indexers, quorum);
        PerpMarket perp = new PerpMarket(IERC20(usdcAddr), oracle);
        address names;
        address registrar;
        string memory parentName = vm.envOr("AGENT_PARENT", string("perp2ai.eth"));
        if (deployNames) {
            NameRegistry registry = new NameRegistry();
            AgentRegistrar r = new AgentRegistrar(
                NameHash.namehash(parentName), parentName, 0x80000000 | block.chainid, new AgentRegistrar.Text[](0)
            );
            // as on real ENS: the parent's owner points the parent's resolver at the registrar
            registry.register(parentName, vm.addr(pk));
            registry.setResolver(NameHash.namehash(parentName), address(r));
            names = address(registry);
            registrar = address(r);
        }
        if (schedule) perp.setHealthSchedule(true, 1 hours, 25, 3_000_000);
        vm.stopBroadcast();

        string memory k = "deployment";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "startBlock", block.number);
        vm.serializeAddress(k, "usdc", usdcAddr);
        vm.serializeAddress(k, "oracle", address(oracle));
        vm.serializeAddress(k, "names", names);
        vm.serializeAddress(k, "registrar", registrar);
        vm.serializeString(k, "agentParent", parentName);
        string memory json = vm.serializeAddress(k, "perp", address(perp));
        string memory path = string.concat(vm.projectRoot(), "/../deployments/", vm.toString(block.chainid), ".json");
        vm.writeJson(json, path);

        console2.log("usdc  ", usdcAddr);
        console2.log("oracle", address(oracle));
        console2.log("perp  ", address(perp));
        console2.log("names ", names);
        console2.log("agent registrar", registrar);
    }
}
