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

import {ERC8004IdentityMock} from "../src/mocks/ERC8004IdentityMock.sol";
import {ERC8004ReputationMock} from "../src/mocks/ERC8004ReputationMock.sol";

/// @notice Set ORACLE to deploy only PerpMarket. A full deployment also writes ../deployments/<chainId>.json.
///
/// Env:
///   PRIVATE_KEY        deployer key
///   ORACLE             existing IndexOracle for market-only deployment (requires USDC_ADDRESS)
///   OI_CAP_BPS         per-side open interest cap in basis points (default 10000)
///   INDEXERS           comma-separated indexer addresses
///   QUORUM             reports needed per epoch (default 2)
///   USDC_ADDRESS       USDC EVM address (Hedera: the token's long-zero address). Unset: deploy MockUSDC
///   DEPLOY_NAMES       true to deploy the local ENS stand-in and the agent registrar under
///                      AGENT_PARENT (default perp2ai.eth). Local stack only; on testnet the registrar
///                      goes on the ENS chain with DeployRegistrar.s.sol.
///   HEALTH_SCHEDULE    true to arm HIP-1215 health checks (Hedera only)
///   HEALTH_INTERVAL    seconds between scheduled health checks (default 1 hour)
///   HEALTH_BATCH       accounts checked per scheduled call (default 25)
///   HEALTH_GAS         gas limit of each scheduled call (default 3,000,000)
///   MIN_ACTIVE_DAYS    days of payment history before an agent can be listed (default 7)
///   MIN_PAYERS         distinct outside payers before an agent can be listed (default 10)
///   SMALL_REVENUE      weekly revenue, USDC base units, under which leverage is capped lower
///   MAX_INDEX_AGE      seconds an oracle index stays usable (default 3 hours)
contract Deploy is Script {
    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address usdcAddr = vm.envOr("USDC_ADDRESS", address(0));
        if (vm.envExists("ORACLE")) {
            address existingOracle = vm.envAddress("ORACLE");
            require(existingOracle.code.length != 0 && usdcAddr != address(0), "ORACLE and USDC_ADDRESS required");
            vm.startBroadcast(pk);
            PerpMarket market = new PerpMarket(IERC20(usdcAddr), IndexOracle(existingOracle));
            _configureMarket(market);
            vm.stopBroadcast();
            console2.log("perp  ", address(market));
            return;
        }

        address[] memory indexers = vm.envAddress("INDEXERS", ",");
        uint8 quorum = uint8(vm.envOr("QUORUM", uint256(2)));
        bool deployNames = vm.envOr("DEPLOY_NAMES", false);

        vm.startBroadcast(pk);
        if (usdcAddr == address(0)) usdcAddr = address(new MockUSDC());
        IndexOracle oracle = new IndexOracle(indexers, quorum);
        PerpMarket perp = new PerpMarket(IERC20(usdcAddr), oracle);
        address identity;
        address reputation;
        if (block.chainid == 31337) {
            ERC8004IdentityMock registry = new ERC8004IdentityMock();
            identity = address(registry);
            reputation = address(new ERC8004ReputationMock(registry));
        } else if (block.chainid == 296) {
            identity = 0x8004A818BFB912233c491871b3d84c89A494BD9e;
            reputation = 0x8004B663056A597Dffe9eCcC1965A193B7388713;
        }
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
        _configureMarket(perp);
        vm.stopBroadcast();

        string memory k = "deployment";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "startBlock", block.number);
        vm.serializeAddress(k, "identityRegistry", identity);
        vm.serializeAddress(k, "reputationRegistry", reputation);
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

    function _configureMarket(PerpMarket perp) internal {
        if (vm.envOr("HEALTH_SCHEDULE", false)) {
            perp.setHealthSchedule(
                true,
                uint64(vm.envOr("HEALTH_INTERVAL", uint256(1 hours))),
                uint32(vm.envOr("HEALTH_BATCH", uint256(25))),
                vm.envOr("HEALTH_GAS", uint256(3_000_000))
            );
        }
        _listingRules(perp);
    }

    /// Listing rules from the environment, so a fresh testnet can list agents sooner than mainnet.
    function _listingRules(PerpMarket perp) internal {
        PerpMarket.Params memory p = _params(perp);
        p.minActiveDays = uint32(vm.envOr("MIN_ACTIVE_DAYS", uint256(p.minActiveDays)));
        p.oiCapBps = uint16(vm.envOr("OI_CAP_BPS", uint256(p.oiCapBps)));
        p.minPayers = uint32(vm.envOr("MIN_PAYERS", uint256(p.minPayers)));
        p.smallRevenue = vm.envOr("SMALL_REVENUE", p.smallRevenue);
        p.maxIndexAge = uint64(vm.envOr("MAX_INDEX_AGE", uint256(p.maxIndexAge)));
        perp.setParams(p);
        uint256 minOiCapUsd = vm.envOr("MIN_OI_CAP_USD", uint256(0));
        if (minOiCapUsd > 0) perp.setMinOiCap(minOiCapUsd * 1e6);
    }

    function _params(PerpMarket perp) internal view returns (PerpMarket.Params memory p) {
        (
            p.takerFeeBps,
            p.liqFeeBps,
            p.mmOfImBps,
            p.oiCapBps,
            p.maxPremiumBps,
            p.markAlphaBps,
            p.fundingDivisor,
            p.volTargetBps,
            p.maxLeverageBps,
            p.smallAgentLeverageBps,
            p.minPayers,
            p.minActiveDays,
            p.maxIndexAge,
            p.smallRevenue
        ) = perp.params();
    }
}
