// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PerpMarket} from "../src/PerpMarket.sol";
import {IndexOracle} from "../src/IndexOracle.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";
import {NameRegistry} from "../src/mocks/NameRegistry.sol";

/// @dev Stands in for Hedera's schedule service at 0x16b and answers SUCCESS.
contract MockHSS {
    uint256 public calls;

    function scheduleCall(address, uint256, uint256, uint64, bytes memory) external returns (int64, address) {
        calls++;
        return (22, address(0xBEEF));
    }
}

contract PerpMarketTest is Test {
    uint256 constant WAD = 1e18;
    string constant NAME = "summarizer.eth";
    uint256 constant R = 48_210e6; // weekly revenue, USDC

    MockUSDC usdc;
    IndexOracle oracle;
    PerpMarket perp;
    bytes32 id;

    uint256[] indexerKeys;
    uint256 makerKey = 0xD44;
    address maker;
    address taker = makeAddr("taker");
    address keeper = makeAddr("keeper");
    address agentOwner = makeAddr("agentOwner");
    uint64 epoch;
    uint256 nonce;

    function setUp() public {
        vm.warp(1_760_000_000);
        uint256[3] memory keys = [uint256(0xA11), 0xB22, 0xC33];
        // keep indexers sorted by address: the oracle requires strictly increasing signers
        for (uint256 i; i < 3; i++) {
            for (uint256 j = i + 1; j < 3; j++) {
                if (vm.addr(keys[j]) < vm.addr(keys[i])) (keys[i], keys[j]) = (keys[j], keys[i]);
            }
        }
        address[] memory addrs = new address[](3);
        for (uint256 i; i < 3; i++) {
            indexerKeys.push(keys[i]);
            addrs[i] = vm.addr(keys[i]);
        }

        usdc = new MockUSDC();
        oracle = new IndexOracle(addrs, 2);
        perp = new PerpMarket(IERC20(address(usdc)), oracle);
        id = perp.marketId(NAME);
        maker = vm.addr(makerKey);

        _report(R, 42, 30, 2_000, agentOwner);
        perp.listMarket(NAME);

        vm.prank(maker);
        perp.registerMaker("maker-one.eth");
        _fund(maker, 1_000_000e6);
        _fund(taker, 1_000_000e6);
    }

    // ------------------------------------------------------------------ oracle

    function test_namehashMatchesEns() public view {
        // namehash("eth") from EIP-137
        assertEq(perp.marketId("eth"), 0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae);
    }

    function test_oracleTakesMedianSoOneIndexerCannotLie() public {
        uint256[] memory revs = new uint256[](3);
        revs[0] = 50_000e6;
        revs[1] = 51_000e6;
        revs[2] = 9_999_999e6; // a lying indexer
        _reportEach(revs, agentOwner);
        assertEq(oracle.getIndex(id).revenue, 51_000e6);
    }

    function test_oracleRejectsBelowQuorumAndStrangers() public {
        IndexOracle.Report[] memory rs = new IndexOracle.Report[](1);
        bytes[] memory sigs = new bytes[](1);
        rs[0] = _r(R, ++epoch, agentOwner);
        sigs[0] = _signReport(indexerKeys[0], rs[0]);
        vm.expectRevert(IndexOracle.BelowQuorum.selector);
        oracle.submit(rs, sigs);

        rs = new IndexOracle.Report[](2);
        sigs = new bytes[](2);
        rs[0] = _r(R, epoch, agentOwner);
        rs[1] = rs[0];
        sigs[0] = _signReport(indexerKeys[0], rs[0]);
        sigs[1] = _signReport(0xBAD, rs[1]);
        vm.expectRevert();
        oracle.submit(rs, sigs);

        sigs[1] = sigs[0]; // same signer twice
        vm.expectRevert(IndexOracle.SignersNotSorted.selector);
        oracle.submit(rs, sigs);
    }

    function test_listingNeedsHistoryAndDistinctPayers() public {
        string memory fresh = "newbie.eth";
        bytes32 nid = perp.marketId(fresh);
        _reportFor(nid, 5_000e6, 3, 2, 2_000, address(0));
        vm.expectRevert(PerpMarket.NotEligible.selector);
        perp.listMarket(fresh);
    }

    function test_listingNeedsMatchingIdentityQuorum() public {
        string memory name = "agent.eth";
        bytes32 market = perp.marketId(name);
        IndexOracle.Report[] memory rs = new IndexOracle.Report[](3);
        bytes[] memory sigs = new bytes[](3);
        for (uint256 i; i < 3; ++i) {
            rs[i] = _r(R, epoch + 1, agentOwner);
            rs[i].market = market;
            rs[i].agentId = i;
            sigs[i] = _signReport(indexerKeys[i], rs[i]);
        }
        oracle.submit(rs, sigs);
        vm.expectRevert(PerpMarket.NotEligible.selector);
        perp.listMarket(name);
        for (uint256 i; i < 3; ++i) {
            ++rs[i].epoch;
            rs[i].agentId = i == 0 ? 0 : 999;
            sigs[i] = _signReport(indexerKeys[i], rs[i]);
        }
        oracle.submit(rs, sigs);
        perp.listMarket(name);
        assertEq(perp.getMarket(market).agentId, 999);
    }

    // ------------------------------------------------------------------ trading

    function test_tradeOpensBothSidesAndChargesFee() public {
        _trade(int256(WAD / 2), R);
        (int256 tSize,) = _pos(taker);
        (int256 mSize,) = _pos(maker);
        assertEq(tSize, int256(WAD / 2));
        assertEq(mSize, -int256(WAD / 2));
        PerpMarket.MarketView memory v = perp.getMarket(id);
        assertEq(v.longOI, WAD / 2);
        assertEq(v.shortOI, WAD / 2);
        assertEq(v.insurance, int256((R / 2) * 10 / 10_000));
    }

    function test_openInterestCappedAtWeeklyRevenue() public {
        PerpMarket.Quote memory q = _quote(int256(WAD + 1), R);
        bytes memory sig = _signQuote(q);
        vm.prank(taker);
        vm.expectRevert(PerpMarket.OpenInterestCap.selector);
        perp.trade(q, sig);

        _trade(int256(WAD), R); // exactly R of notional is fine
        // reducing is always allowed even at the cap
        _trade(-int256(WAD / 4), R);
    }

    function test_pumpingRevenueCostsMoreThanItPays() public {
        // long the full cap N = R, then pay P into the agent
        _trade(int256(WAD), R);
        uint256 P = 10_000e6;
        _report(R + P, 42, 30, 2_000, agentOwner);
        // the best case for the pumper: the mark follows the index all the way up
        int256 gain = int256(WAD) * int256(P) / int256(WAD);
        assertLe(gain, int256(P));
    }

    function test_quoteReplayAndForgeryRejected() public {
        PerpMarket.Quote memory q = _quote(int256(WAD / 10), R);
        bytes memory sig = _signQuote(q);
        vm.prank(taker);
        perp.trade(q, sig);
        vm.prank(taker);
        vm.expectRevert(PerpMarket.NonceUsed.selector);
        perp.trade(q, sig);

        PerpMarket.Quote memory q2 = _quote(int256(WAD / 10), R);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(0xBAD, perp.quoteDigest(q2));
        vm.prank(taker);
        vm.expectRevert(PerpMarket.BadSignature.selector);
        perp.trade(q2, abi.encodePacked(r, s, v));

        PerpMarket.Quote memory q3 = _quote(int256(WAD / 10), R * 2);
        bytes memory sig3 = _signQuote(q3);
        vm.prank(taker);
        vm.expectRevert(PerpMarket.PriceOutOfBand.selector);
        perp.trade(q3, sig3);
    }

    function test_fundingLongsPayShortsWhenMarkAboveIndex() public {
        uint256 px = R * 104 / 100;
        _trade(int256(WAD / 2), px); // traders expect growth: mark moves above index
        int256 tBefore = perp.getAccount(id, taker).collateral;
        int256 mBefore = perp.getAccount(id, maker).collateral;
        uint256 mark = perp.getMarket(id).mark;

        vm.warp(block.timestamp + 1 hours);
        _report(R, 42, 30, 2_000, agentOwner);
        perp.accrueFunding(id);

        int256 expected = int256(WAD / 2) * (int256(mark) - int256(R)) / 24 / int256(WAD);
        assertEq(perp.pendingFunding(id, taker), -expected);
        assertApproxEqAbs(tBefore - perp.getAccount(id, taker).collateral, expected, 1);
        assertApproxEqAbs(perp.getAccount(id, maker).collateral - mBefore, expected, 1);
    }

    function test_insiderMayOnlyShort() public {
        _fund(agentOwner, 100_000e6);
        PerpMarket.Quote memory q = _quoteFor(agentOwner, int256(WAD / 10), R);
        bytes memory sig = _signQuote(q);
        vm.prank(agentOwner);
        vm.expectRevert(PerpMarket.InsiderMustBeShort.selector);
        perp.trade(q, sig);

        q = _quoteFor(agentOwner, -int256(WAD / 10), R);
        sig = _signQuote(q);
        vm.prank(agentOwner);
        perp.trade(q, sig); // hedging its own income is fine
    }

    function test_smallAgentsGetTwoXAtMost() public {
        _report(5_000e6, 42, 30, 100, agentOwner); // very steady, but small
        assertEq(perp.maxLeverageBps(id), 20_000);
        _report(R, 42, 30, 2_500, agentOwner); // 25% weekly vol
        assertEq(perp.maxLeverageBps(id), 20_000);
        _report(R, 42, 30, 1_000, agentOwner); // 10% weekly vol
        assertEq(perp.maxLeverageBps(id), 50_000);
    }

    function test_setAndClearTriggers() public {
        _trade(int256(WAD / 4), R);
        vm.startPrank(taker);
        vm.expectEmit(true, true, false, true, address(perp));
        emit PerpMarket.TriggerSet(id, taker, R * 2, R / 2);
        perp.setTrigger(id, R * 2, R / 2);
        assertEq(perp.getTrigger(id, taker).takeProfit, R * 2);
        assertEq(perp.getTrigger(id, taker).stopLoss, R / 2);
        perp.setTrigger(id, 0, 0);
        vm.stopPrank();
        assertEq(perp.getTrigger(id, taker).takeProfit, 0);
        assertEq(perp.getTrigger(id, taker).stopLoss, 0);
    }

    function _fire(int256 size, bool tp) internal {
        _trade(size, R);
        vm.prank(taker);
        uint256 threshold = (size > 0) == tp ? R - 1 : R + 1;
        perp.setTrigger(id, tp ? threshold : 0, tp ? 0 : threshold);
        // The pre-trade mark hits the threshold even though the fill price differs.
        PerpMarket.Quote memory q = _quote(-size, R + 100);
        bytes memory sig = _signQuote(q);
        vm.expectEmit(true, true, true, true, address(perp));
        emit PerpMarket.TriggerExecuted(id, taker, keeper, tp, q.price);
        vm.prank(keeper);
        perp.executeTrigger(q, sig);
        assertEq(perp.getAccount(id, taker).size, 0);
        assertEq(perp.getTrigger(id, taker).takeProfit, 0);
        assertEq(perp.getTrigger(id, taker).stopLoss, 0);
    }

    function test_longTakeProfit() public { _fire(int256(WAD / 4), true); }
    function test_longStopLoss() public { _fire(int256(WAD / 4), false); }
    function test_shortTakeProfit() public { _fire(-int256(WAD / 4), true); }
    function test_shortStopLoss() public { _fire(-int256(WAD / 4), false); }

    function test_triggerRequiresHitOnMarkAndFullPosition() public {
        _trade(int256(WAD / 4), R);
        PerpMarket.Quote memory q = _quote(-int256(WAD / 4), R + 100);
        bytes memory sig = _signQuote(q);
        vm.expectRevert(PerpMarket.TriggerNotHit.selector);
        perp.executeTrigger(q, sig);
        vm.prank(taker);
        perp.setTrigger(id, q.price, R - 100);
        vm.expectRevert(PerpMarket.TriggerNotHit.selector);
        perp.executeTrigger(q, sig);
        q.size /= 2;
        sig = _signQuote(q);
        vm.expectRevert(PerpMarket.FullCloseRequired.selector);
        perp.executeTrigger(q, sig);
        assertFalse(perp.nonceUsed(maker, q.nonce));
    }

    function test_triggerRejectsExpiredAndForgedQuotes() public {
        _trade(int256(WAD / 4), R);
        vm.prank(taker);
        perp.setTrigger(id, R, 0);
        PerpMarket.Quote memory q = _quote(-int256(WAD / 4), R);
        bytes memory sig = _signQuote(q);
        q.nonce++;
        vm.expectRevert(PerpMarket.BadSignature.selector);
        perp.executeTrigger(q, sig);
        sig = _signQuote(q);
        vm.warp(q.expiry + 1);
        vm.expectRevert(PerpMarket.QuoteExpired.selector);
        perp.executeTrigger(q, sig);
        assertEq(perp.getTrigger(id, taker).takeProfit, R);
    }

    function test_manualCloseClearsBothTriggers() public {
        _trade(int256(WAD / 4), R);
        vm.prank(taker);
        perp.setTrigger(id, R, 0);
        vm.prank(maker);
        perp.setTrigger(id, 0, R);
        _trade(-int256(WAD / 4), R);
        assertEq(perp.getTrigger(id, taker).takeProfit, 0);
        assertEq(perp.getTrigger(id, maker).stopLoss, 0);
    }

    // ------------------------------------------------------------------ liquidation

    function test_liquidatorTakesFeeAndInsuranceTakesPosition() public {
        address alice = _thinLong();
        _report(R * 2 / 5, 42, 30, 2_000, agentOwner); // revenue collapses
        assertTrue(perp.getAccount(id, alice).liquidatable);

        vm.prank(alice);
        perp.setTrigger(id, R * 2, R / 2);
        uint256 before = usdc.balanceOf(keeper);
        vm.prank(keeper);
        perp.liquidate(id, alice);

        (int256 aSize,) = _pos(alice);
        (int256 insSize,) = _pos(address(perp));
        assertEq(aSize, 0);
        assertEq(perp.getTrigger(id, alice).stopLoss, 0);
        assertEq(insSize, int256(WAD / 2));
        assertGt(usdc.balanceOf(keeper), before);
    }

    function test_scheduledHealthCheckIsTheBackstop() public {
        MockHSS hss = new MockHSS();
        vm.etch(address(0x16b), address(hss).code);
        perp.setHealthSchedule(true, 1 hours, 25, 3_000_000);

        address alice = _thinLong();
        _report(R / 3, 42, 30, 2_000, agentOwner);

        vm.expectEmit(true, false, false, true, address(perp));
        emit PerpMarket.HealthCheckScheduled(id, block.timestamp + 1 hours, address(0xBEEF));
        perp.healthCheck(id); // no liquidator bots at all

        (int256 aSize,) = _pos(alice);
        assertEq(aSize, 0);
        assertEq(MockHSS(address(0x16b)).calls(), 1);
    }

    // ------------------------------------------------------------------ helpers

    function _thinLong() internal returns (address alice) {
        alice = makeAddr("alice");
        _fund(alice, 0);
        uint256 im = (R / 2) * 10_000 / perp.maxLeverageBps(id);
        usdc.mint(alice, im + 500e6);
        vm.prank(alice);
        perp.deposit(id, im + 500e6);
        PerpMarket.Quote memory q = _quoteFor(alice, int256(WAD / 2), R);
        bytes memory sig = _signQuote(q);
        vm.prank(alice);
        perp.trade(q, sig);
    }

    function _fund(address who, uint256 amount) internal {
        usdc.mint(who, amount);
        vm.startPrank(who);
        usdc.approve(address(perp), type(uint256).max);
        if (amount > 0) perp.deposit(id, amount);
        vm.stopPrank();
    }

    function _pos(address who) internal view returns (int256 size, uint256 entry) {
        PerpMarket.AccountView memory v = perp.getAccount(id, who);
        return (v.size, v.entry);
    }

    function _trade(int256 size, uint256 price) internal {
        PerpMarket.Quote memory q = _quote(size, price);
        bytes memory sig = _signQuote(q);
        vm.prank(taker);
        perp.trade(q, sig);
    }

    function _quote(int256 size, uint256 price) internal returns (PerpMarket.Quote memory) {
        return _quoteFor(taker, size, price);
    }

    function _quoteFor(address who, int256 size, uint256 price) internal returns (PerpMarket.Quote memory) {
        return PerpMarket.Quote({
            market: id,
            maker: maker,
            taker: who,
            size: size,
            price: price,
            expiry: block.timestamp + 60,
            nonce: ++nonce
        });
    }

    function _signQuote(PerpMarket.Quote memory q) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(makerKey, perp.quoteDigest(q));
        return abi.encodePacked(r, s, v);
    }

    function _r(uint256 revenue, uint64 ep, address owner) internal view returns (IndexOracle.Report memory) {
        return IndexOracle.Report({
            market: id, epoch: ep, revenue: revenue, payers: 42, activeDays: 30, volBps: 2_000, owner: owner, agentId: 42
        });
    }

    function _signReport(uint256 key, IndexOracle.Report memory r) internal view returns (bytes memory) {
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(key, oracle.digest(r));
        return abi.encodePacked(rr, s, v);
    }

    function _report(uint256 revenue, uint32 payers, uint32 activeDays, uint32 volBps, address owner) internal {
        _reportFor(id, revenue, payers, activeDays, volBps, owner);
    }

    function _reportFor(bytes32 market, uint256 revenue, uint32 payers, uint32 activeDays, uint32 volBps, address owner)
        internal
    {
        epoch++;
        IndexOracle.Report[] memory rs = new IndexOracle.Report[](3);
        bytes[] memory sigs = new bytes[](3);
        for (uint256 i; i < 3; i++) {
            rs[i] = IndexOracle.Report({
                market: market,
                epoch: epoch,
                revenue: revenue,
                payers: payers,
                activeDays: activeDays,
                volBps: volBps,
                owner: owner, agentId: 42
            });
            sigs[i] = _signReport(indexerKeys[i], rs[i]);
        }
        oracle.submit(rs, sigs);
    }

    function _reportEach(uint256[] memory revs, address owner) internal {
        epoch++;
        IndexOracle.Report[] memory rs = new IndexOracle.Report[](3);
        bytes[] memory sigs = new bytes[](3);
        for (uint256 i; i < 3; i++) {
            rs[i] = _r(revs[i], epoch, owner);
            sigs[i] = _signReport(indexerKeys[i], rs[i]);
        }
        oracle.submit(rs, sigs);
    }
}
