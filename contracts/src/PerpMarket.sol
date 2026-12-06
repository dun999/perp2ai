// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {IndexOracle} from "./IndexOracle.sol";
import {NameHash} from "./libraries/NameHash.sol";
import {IHederaScheduleService} from "./interfaces/IHederaScheduleService.sol";

/// @title PerpMarket
/// @notice Perpetual futures on an AI agent's trailing 7-day revenue.
///
///  Units
///  - price: USDC (6 decimals) of weekly revenue. The index R is the agent's actual weekly revenue;
///    the mark is the market's forecast of it.
///  - size: WAD (1e18) units of "one week of this agent's revenue". PnL = size * (price - entry).
///    A long of notional N gains N * P / R when someone pays P into the agent.
///
///  Safety
///  - Open interest per side is capped at R (notional), so with N <= R pumping revenue by P earns at
///    most P: faking revenue never pays. "No market can be bigger than the agent's own weekly revenue."
///  - The agent's owner (attested by the indexers) may only short, so its hedge is also capped at R.
///  - Liquidator agents close unhealthy accounts for a fee; a HIP-1215 scheduled health check is the
///    backstop if every bot is offline. Positions taken over go to the market's insurance account.
contract PerpMarket is EIP712, Ownable, ReentrancyGuard {
    using EnumerableSet for EnumerableSet.Bytes32Set;
    using SafeERC20 for IERC20;
    using SafeCast for uint256;
    using SafeCast for int256;

    uint256 public constant MAX_OPEN_MARKETS = 8;
    /// @notice Open interest per side is never capped below this much notional (USDC).
    uint256 public minOiCap;
    uint256 internal constant WAD = 1e18;
    uint256 internal constant BPS = 10_000;
    address internal constant HSS = address(0x16b);
    int64 internal constant HEDERA_SUCCESS = 22;

    bytes32 public constant QUOTE_TYPEHASH = keccak256(
        "Quote(bytes32 market,address maker,address taker,int256 size,uint256 price,uint256 expiry,uint256 nonce)"
    );

    /// @notice A firm quote a market-maker agent sells over x402 and signs. `size` is the taker's
    ///         side (+ long, - short); the maker takes the opposite.
    struct Quote {
        bytes32 market;
        address maker;
        address taker;
        int256 size;
        uint256 price;
        uint256 expiry;
        uint256 nonce;
    }

    struct Market {
        string name;
        uint256 agentId;
        bool listed;
        bool sponsored;
        uint256 mark;
        int256 cumFunding; // USDC per WAD unit, accumulated hourly
        uint64 lastFundingHour;
        uint256 longOI; // WAD units
        uint256 shortOI; // WAD units
        uint256 badDebt;
    }

    struct Account {
        int256 size;
        uint256 entry;
        int256 fundingSnap;
    }

    struct Trigger {
        uint256 takeProfit;
        uint256 stopLoss;
    }

    struct Params {
        uint16 takerFeeBps; // to the insurance fund
        uint16 liqFeeBps; // half to the liquidator, half to the insurance fund
        uint16 mmOfImBps; // maintenance margin as a share of initial margin
        uint16 oiCapBps; // open interest per side as a share of R
        uint16 maxPremiumBps; // band around the index for quotes and margin pricing
        uint16 markAlphaBps; // EMA weight of each trade in the mark
        uint32 fundingDivisor; // 1 = the full premium every hour
        uint32 volTargetBps; // leverage = volTarget / weekly volatility
        uint32 maxLeverageBps; // 10x = 100_000
        uint32 smallAgentLeverageBps; // cap for agents under smallRevenue
        uint32 minPayers;
        uint32 minActiveDays;
        uint64 maxIndexAge;
        uint256 smallRevenue;
    }

    struct MarketView {
        bytes32 id;
        string name;
        uint256 agentId;
        bool listed;
        bool sponsored;
        uint256 index;
        uint256 mark;
        int256 fundingRateWad; // per hour, as a fraction of the index (1e18 = 100%)
        uint256 longOI;
        uint256 shortOI;
        uint256 oiCapNotional;
        uint256 maxLeverageBps;
        int256 insurance;
        uint256 badDebt;
        uint32 payers;
        uint64 indexUpdatedAt;
        address agentOwner;
    }

    struct AccountView {
        int256 size;
        uint256 entry;
        int256 unrealizedPnl;
        int256 pendingFunding; // signed change to collateral
        uint256 initialMargin;
        uint256 maintenanceMargin;
        bool liquidatable;
    }

    struct MarginAccountView {
        int256 collateral;
        int256 equity;
        uint256 initialMargin;
        uint256 maintenanceMargin;
        uint256 available;
        bytes32[] openMarkets;
    }

    mapping(address => int256) internal _collateral;
    mapping(address => EnumerableSet.Bytes32Set) internal _openMarkets;

    IERC20 public immutable usdc;
    IndexOracle public immutable oracle;
    Params public params;

    mapping(bytes32 => Market) internal _markets;
    bytes32[] internal _marketIds;
    mapping(bytes32 => mapping(address => Account)) internal _accounts;
    mapping(bytes32 => mapping(address => Trigger)) internal _triggers;
    mapping(bytes32 => address[]) internal _traders;
    mapping(bytes32 => mapping(address => bool)) internal _known;
    mapping(bytes32 => uint256) public healthCursor;

    mapping(address => string) public makerName;
    address[] internal _makers;
    mapping(address => mapping(uint256 => bool)) public nonceUsed;

    bool public scheduleEnabled;
    uint64 public healthInterval = 1 hours;
    uint32 public healthBatch = 25;
    uint256 public healthGasLimit = 3_000_000;
    mapping(bytes32 => uint256) public nextHealthCheckAt;

    event MarketListed(bytes32 indexed market, string name, address indexed lister);
    event Sponsored(bytes32 indexed market, bool sponsored);
    event MakerRegistered(address indexed maker, string ensName);
    event Deposit(address indexed account, uint256 amount);
    event Withdraw(address indexed account, uint256 amount);
    event Trade(
        bytes32 indexed market,
        address indexed taker,
        address indexed maker,
        int256 size,
        uint256 price,
        uint256 fee,
        uint256 mark
    );
    event TriggerSet(bytes32 indexed market, address indexed account, uint256 takeProfit, uint256 stopLoss);
    event TriggerExecuted(bytes32 indexed market, address indexed account, address indexed keeper, bool takeProfit, uint256 price);
    event FundingAccrued(bytes32 indexed market, uint64 hour, int256 premium, int256 cumFunding);
    event Liquidated(bytes32 indexed market, address indexed account, address indexed keeper, int256 size, uint256 price, uint256 fee);
    event BadDebt(bytes32 indexed market, address indexed account, uint256 amount);
    event HealthCheck(bytes32 indexed market, uint256 checked, uint256 liquidated);
    event HealthCheckScheduled(bytes32 indexed market, uint256 at, address schedule);
    event HealthCheckScheduleFailed(bytes32 indexed market, int64 responseCode);
    event ParamsSet(Params params);
    event MinOiCapSet(uint256 usdcNotional);

    error NotListed();
    error AlreadyListed();
    error StaleIndex();
    error NotEligible();
    error QuoteExpired();
    error WrongTaker();
    error UnknownMaker();
    error NonceUsed();
    error BadSignature();
    error PriceOutOfBand();
    error ZeroSize();
    error TriggerNotHit();
    error FullCloseRequired();
    error OpenInterestCap();
    error InsiderMustBeShort();
    error InsufficientMargin(address account);
    error TooManyMarkets();
    error NotLiquidatable();
    error NegativeCollateral();
    error NotAgentOwner();

    constructor(IERC20 usdc_, IndexOracle oracle_) EIP712("Perp2AI", "1") Ownable(msg.sender) {
        usdc = usdc_;
        oracle = oracle_;
        params = Params({
            takerFeeBps: 10,
            liqFeeBps: 100,
            mmOfImBps: 5_000,
            oiCapBps: 10_000,
            maxPremiumBps: 5_000,
            markAlphaBps: 2_000,
            fundingDivisor: 24,
            volTargetBps: 5_000,
            maxLeverageBps: 100_000,
            smallAgentLeverageBps: 20_000,
            minPayers: 10,
            minActiveDays: 7,
            maxIndexAge: 3 hours,
            smallRevenue: 10_000e6
        });
    }

    // ================================================================= admin

    /// @notice Open interest per side is never capped below this much notional (USDC).
    function setMinOiCap(uint256 usdcNotional) external onlyOwner {
        minOiCap = usdcNotional;
        emit MinOiCapSet(usdcNotional);
    }

    function setParams(Params calldata p) external onlyOwner {
        require(p.fundingDivisor > 0 && p.volTargetBps > 0 && p.maxLeverageBps >= BPS, "params");
        require(p.mmOfImBps > 0 && p.mmOfImBps <= BPS && p.markAlphaBps <= BPS, "params");
        params = p;
        emit ParamsSet(p);
    }

    function setHealthSchedule(bool enabled, uint64 interval, uint32 batch, uint256 gasLimit) external onlyOwner {
        scheduleEnabled = enabled;
        healthInterval = interval;
        healthBatch = batch;
        healthGasLimit = gasLimit;
    }

    // ================================================================= listing

    /// @notice Unsponsored listing: anyone can list `name` (e.g. "summarizer.eth") once the indexers
    ///         report enough history and enough distinct outside payers.
    function listMarket(string calldata name) external returns (bytes32 id) {
        id = NameHash.namehash(name);
        Market storage m = _markets[id];
        if (m.listed) revert AlreadyListed();
        IndexOracle.Index memory ix = _freshIndex(id);
        if (ix.payers < params.minPayers || ix.activeDays < params.minActiveDays || ix.agentId == 0 || ix.revenue == 0) {
            revert NotEligible();
        }
        m.name = name;
        m.agentId = ix.agentId;
        m.listed = true;
        m.mark = ix.revenue;
        m.lastFundingHour = _hour();
        _marketIds.push(id);
        emit MarketListed(id, name, msg.sender);
    }

    /// @notice Sponsored listing: the agent's owner opts in. Perp2AI then writes perp2ai.index and
    ///         perp2ai.mark records to the agent's ENS name so counterparties see a verified listing.
    function setSponsored(bytes32 id, bool on) external {
        Market storage m = _listed(id);
        if (msg.sender != oracle.ownerOf(id) || msg.sender == address(0)) revert NotAgentOwner();
        m.sponsored = on;
        emit Sponsored(id, on);
    }

    // ================================================================= makers

    /// @notice Market makers register the ENS name that carries their quote endpoint. Traders resolve
    ///         the name and check its address record matches the quote signer.
    function registerMaker(string calldata ensName) external {
        if (bytes(makerName[msg.sender]).length == 0) _makers.push(msg.sender);
        makerName[msg.sender] = ensName;
        emit MakerRegistered(msg.sender, ensName);
    }

    // ================================================================= collateral

    function deposit(uint256 amount) external nonReentrant {
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        _collateral[msg.sender] += amount.toInt256();
        emit Deposit(msg.sender, amount);
    }

    function withdraw(uint256 amount) external nonReentrant {
        _collateral[msg.sender] -= amount.toInt256();
        if (_collateral[msg.sender] < 0) revert NegativeCollateral();
        _requireInitial(msg.sender);
        usdc.safeTransfer(msg.sender, amount);
        emit Withdraw(msg.sender, amount);
    }

    // ================================================================= trading

    /// @notice Settle a signed quote. The taker bought it from the maker over x402.
    function trade(Quote calldata q, bytes calldata sig) external nonReentrant {
        if (q.taker != msg.sender) revert WrongTaker();
        _settle(_listed(q.market), q, sig);
    }

    function setTrigger(bytes32 id, uint256 takeProfit, uint256 stopLoss) external {
        _listed(id);
        if ((takeProfit != 0 || stopLoss != 0) && _accounts[id][msg.sender].size == 0) revert ZeroSize();
        _triggers[id][msg.sender] = Trigger(takeProfit, stopLoss);
        emit TriggerSet(id, msg.sender, takeProfit, stopLoss);
    }

    function getTrigger(bytes32 id, address who) external view returns (Trigger memory) {
        return _triggers[id][who];
    }

    function executeTrigger(Quote calldata q, bytes calldata sig) external nonReentrant {
        Market storage m = _listed(q.market);
        int256 size = _accounts[q.market][q.taker].size;
        if (size == 0 || q.size != -size) revert FullCloseRequired();
        Trigger memory t = _triggers[q.market][q.taker];
        bool tp = t.takeProfit != 0 && (size > 0 ? m.mark >= t.takeProfit : m.mark <= t.takeProfit);
        bool sl = t.stopLoss != 0 && (size > 0 ? m.mark <= t.stopLoss : m.mark >= t.stopLoss);
        if (!tp && !sl) revert TriggerNotHit();
        _settle(m, q, sig);
        emit TriggerExecuted(q.market, q.taker, msg.sender, tp, q.price);
    }

    function _settle(Market storage m, Quote calldata q, bytes calldata sig) internal {
        if (block.timestamp > q.expiry) revert QuoteExpired();
        if (q.size == 0) revert ZeroSize();
        if (bytes(makerName[q.maker]).length == 0 || q.maker == q.taker) revert UnknownMaker();
        if (nonceUsed[q.maker][q.nonce]) revert NonceUsed();
        nonceUsed[q.maker][q.nonce] = true;
        if (ECDSA.recover(quoteDigest(q), sig) != q.maker) revert BadSignature();

        uint256 idx = _freshIndex(q.market).revenue;
        uint256 band = idx * params.maxPremiumBps / BPS;
        if (q.price + band < idx || q.price > idx + band) revert PriceOutOfBand();

        _accrue(q.market, m, idx);
        uint256 oiBefore = m.longOI;

        _apply(q.market, m, q.taker, q.size, q.price);
        _apply(q.market, m, q.maker, -q.size, q.price);

        uint256 notional = _abs(q.size) * q.price / WAD;
        uint256 fee = notional * params.takerFeeBps / BPS;
        _collateral[q.taker] -= fee.toInt256();
        _collateral[address(this)] += fee.toInt256();

        // Open interest per side stays within oiCapBps of the agent's revenue, or minOiCap of notional
        // when that is larger. Longs and shorts always match.
        if (m.longOI > oiBefore && m.longOI > _oiCapSize(idx)) revert OpenInterestCap();

        address insider = oracle.ownerOf(q.market);
        if (insider != address(0) && (q.taker == insider || q.maker == insider)) {
            if (_accounts[q.market][insider].size > 0) revert InsiderMustBeShort();
        }

        m.mark = (m.mark * (BPS - params.markAlphaBps) + q.price * params.markAlphaBps) / BPS;
        _requireInitial(q.taker);
        _requireInitial(q.maker);
        emit Trade(q.market, q.taker, q.maker, q.size, q.price, fee, m.mark);
    }

    /// @notice Anyone may poke hourly funding.
    function accrueFunding(bytes32 id) external {
        Market storage m = _listed(id);
        _accrue(id, m, _freshIndex(id).revenue);
    }

    // ================================================================= liquidation

    function liquidate(bytes32 id, address account) external nonReentrant {
        Market storage m = _listed(id);
        uint256 idx = _freshIndex(id).revenue;
        _accrue(id, m, idx);
        if (account == address(this) || _accounts[id][account].size == 0) revert NotLiquidatable();
        (MarginAccountView memory v, bool fresh) = _marginAccount(account);
        if (!fresh) revert StaleIndex();
        if (v.equity >= v.maintenanceMargin.toInt256()) revert NotLiquidatable();
        _liquidate(id, m, account, msg.sender, idx);
    }

    /// @notice Backstop sweep. Callable by anyone, and scheduled on Hedera through HIP-1215 so the
    ///         market stays safe even if every liquidator bot goes offline.
    function healthCheck(bytes32 id) external nonReentrant {
        Market storage m = _listed(id);
        IndexOracle.Index memory ix = oracle.getIndex(id);
        uint256 checked;
        uint256 liquidated;
        if (ix.revenue > 0 && block.timestamp <= ix.updatedAt + params.maxIndexAge) {
            uint256 idx = ix.revenue;
            _accrue(id, m, idx);
            address[] storage list = _traders[id];
            uint256 n = list.length;
            uint256 cursor = healthCursor[id];
            for (; checked < healthBatch && checked < n; checked++) {
                if (cursor >= n) cursor = 0;
                address who = list[cursor++];
                if (who == address(this)) continue;
                Account storage a = _accounts[id][who];
                if (a.size == 0) continue;
                _settleFunding(m, a, who);
                (MarginAccountView memory v, bool fresh) = _marginAccount(who);
                if (fresh && v.equity < v.maintenanceMargin.toInt256()) {
                    _liquidate(id, m, who, address(0), idx);
                    liquidated++;
                }
            }
            healthCursor[id] = cursor;
        }
        emit HealthCheck(id, checked, liquidated);
        if (scheduleEnabled && block.timestamp >= nextHealthCheckAt[id]) _scheduleHealthCheck(id);
    }

    /// @notice HIP-1215 bills each scheduled health check to this contract, so it holds a little HBAR.
    receive() external payable {}

    /// @notice Arm the HIP-1215 schedule for a market (first call; later ones re-arm themselves).
    function startHealthChecks(bytes32 id) external onlyOwner {
        _listed(id);
        _scheduleHealthCheck(id);
    }

    // ================================================================= views

    function quoteDigest(Quote calldata q) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(QUOTE_TYPEHASH, q.market, q.maker, q.taker, q.size, q.price, q.expiry, q.nonce))
        );
    }

    function marketIds() external view returns (bytes32[] memory) {
        return _marketIds;
    }

    function makers() external view returns (address[] memory addrs, string[] memory names) {
        addrs = _makers;
        names = new string[](addrs.length);
        for (uint256 i; i < addrs.length; i++) names[i] = makerName[addrs[i]];
    }

    function traders(bytes32 id) external view returns (address[] memory) {
        return _traders[id];
    }

    function marketId(string calldata name) external pure returns (bytes32) {
        return NameHash.namehash(name);
    }

    function getMarket(bytes32 id) public view returns (MarketView memory v) {
        Market storage m = _markets[id];
        IndexOracle.Index memory ix = oracle.getIndex(id);
        v.id = id;
        v.name = m.name;
        v.agentId = m.agentId;
        v.listed = m.listed;
        v.sponsored = m.sponsored;
        v.index = ix.revenue;
        v.mark = m.mark;
        v.longOI = m.longOI;
        v.shortOI = m.shortOI;
        v.oiCapNotional = ix.revenue == 0 ? 0 : _oiCapSize(ix.revenue) * ix.revenue / WAD;
        v.maxLeverageBps = maxLeverageBps(id);
        v.insurance = _collateral[address(this)];
        v.badDebt = m.badDebt;
        v.payers = ix.payers;
        v.indexUpdatedAt = ix.updatedAt;
        v.agentOwner = ix.owner;
        if (ix.revenue > 0) {
            v.fundingRateWad =
                _premium(m.mark, ix.revenue) * int256(WAD) / int256(ix.revenue) / int256(uint256(params.fundingDivisor));
        }
    }

    function getMarkets() external view returns (MarketView[] memory out) {
        out = new MarketView[](_marketIds.length);
        for (uint256 i; i < out.length; i++) out[i] = getMarket(_marketIds[i]);
    }

    function getAccount(bytes32 id, address who) external view returns (AccountView memory v) {
        v = _positionView(id, who, oracle.getIndex(id));
        if (who != address(this) && _openMarkets[who].length() != 0) {
            (MarginAccountView memory account,) = _marginAccount(who);
            v.liquidatable = account.equity < account.maintenanceMargin.toInt256();
        }
    }

    function getMarginAccount(address who) external view returns (MarginAccountView memory v) {
        (v,) = _marginAccount(who);
    }

    function _positionView(bytes32 id, address who, IndexOracle.Index memory ix)
        internal view returns (AccountView memory v)
    {
        Account memory a = _accounts[id][who];
        if (a.size == 0) return v;
        Market storage m = _markets[id];
        uint256 px = _marginPrice(m, ix.revenue);
        v.size = a.size;
        v.entry = a.entry;
        v.pendingFunding = _pendingFunding(m, a, ix.revenue);
        v.unrealizedPnl = a.size * (px.toInt256() - a.entry.toInt256()) / int256(WAD);
        v.initialMargin = _abs(a.size) * px / WAD * BPS / _maxLeverageBps(ix);
        v.maintenanceMargin = v.initialMargin * params.mmOfImBps / BPS;
    }

    function _marginAccount(address who) internal view returns (MarginAccountView memory v, bool fresh) {
        v.collateral = _collateral[who];
        v.equity = v.collateral;
        v.openMarkets = _openMarkets[who].values();
        fresh = true;
        for (uint256 i; i < v.openMarkets.length; ++i) {
            bytes32 id = v.openMarkets[i];
            IndexOracle.Index memory ix = oracle.getIndex(id);
            if (!_isFresh(ix)) fresh = false;
            AccountView memory p = _positionView(id, who, ix);
            v.equity += p.unrealizedPnl + p.pendingFunding;
            v.initialMargin += p.initialMargin;
            v.maintenanceMargin += p.maintenanceMargin;
        }
        if (v.equity > v.initialMargin.toInt256()) v.available = uint256(v.equity) - v.initialMargin;
    }

    /// @notice Signed change to collateral from funding since the last account settlement.
    function pendingFunding(bytes32 id, address who) external view returns (int256) {
        return _pendingFunding(_markets[id], _accounts[id][who], oracle.getIndex(id).revenue);
    }

    function _pendingFunding(Market storage m, Account memory a, uint256 idx) internal view returns (int256) {
        int256 cum = m.cumFunding;
        uint64 h = _hour();
        if (m.listed && h > m.lastFundingHour && idx > 0) {
            cum += _premium(m.mark, idx) * int256(uint256(h - m.lastFundingHour)) / int256(uint256(params.fundingDivisor));
        }
        return -(a.size * (cum - a.fundingSnap) / int256(WAD));
    }

    /// @notice Leverage follows revenue volatility: steady earners get more, small agents at most 2x.
    function maxLeverageBps(bytes32 id) public view returns (uint256 lev) {
        return _maxLeverageBps(oracle.getIndex(id));
    }

    function _maxLeverageBps(IndexOracle.Index memory ix) internal view returns (uint256 lev) {
        Params memory p = params;
        lev = ix.volBps == 0 ? p.maxLeverageBps : uint256(p.volTargetBps) * BPS / ix.volBps;
        if (lev > p.maxLeverageBps) lev = p.maxLeverageBps;
        if (ix.revenue < p.smallRevenue && lev > p.smallAgentLeverageBps) lev = p.smallAgentLeverageBps;
        if (lev < BPS) lev = BPS;
    }

    // ================================================================= internal

    function _listed(bytes32 id) internal view returns (Market storage m) {
        m = _markets[id];
        if (!m.listed) revert NotListed();
    }

    function _freshIndex(bytes32 id) internal view returns (IndexOracle.Index memory ix) {
        ix = oracle.getIndex(id);
        if (!_isFresh(ix)) revert StaleIndex();
    }

    function _isFresh(IndexOracle.Index memory ix) internal view returns (bool) {
        return ix.revenue != 0 && block.timestamp <= uint256(ix.updatedAt) + params.maxIndexAge;
    }

    function _hour() internal view returns (uint64) {
        return uint64(block.timestamp / 1 hours);
    }

    function _premium(uint256 mark, uint256 idx) internal view returns (int256 prem) {
        prem = mark.toInt256() - idx.toInt256();
        int256 cap = (idx * params.maxPremiumBps / BPS).toInt256();
        if (prem > cap) prem = cap;
        if (prem < -cap) prem = -cap;
    }

    /// @dev Funding is paid every hour on (mark - index); longs pay shorts when the mark is above.
    function _accrue(bytes32 id, Market storage m, uint256 idx) internal {
        uint64 h = _hour();
        if (h <= m.lastFundingHour) return;
        int256 prem = _premium(m.mark, idx);
        m.cumFunding += prem * int256(uint256(h - m.lastFundingHour)) / int256(uint256(params.fundingDivisor));
        m.lastFundingHour = h;
        emit FundingAccrued(id, h, prem, m.cumFunding);
    }

    function _settleFunding(Market storage m, Account storage a, address who) internal {
        if (a.size != 0) _collateral[who] -= a.size * (m.cumFunding - a.fundingSnap) / int256(WAD);
        a.fundingSnap = m.cumFunding;
    }

    function _track(bytes32 id, address who) internal returns (Account storage a) {
        a = _accounts[id][who];
        if (!_known[id][who]) {
            _known[id][who] = true;
            _traders[id].push(who);
            a.fundingSnap = _markets[id].cumFunding;
        }
    }

    function _apply(bytes32 id, Market storage m, address who, int256 delta, uint256 price) internal {
        Account storage a = _track(id, who);
        _settleFunding(m, a, who);
        int256 s = a.size;
        if (s > 0) m.longOI -= uint256(s);
        else m.shortOI -= uint256(-s);

        int256 next = s + delta;
        if (s == 0 || (s > 0) == (delta > 0)) {
            a.entry = (_abs(s) * a.entry + _abs(delta) * price) / _abs(next);
        } else {
            uint256 closing = _abs(delta) < _abs(s) ? _abs(delta) : _abs(s);
            int256 pnl = closing.toInt256() * (price.toInt256() - a.entry.toInt256()) / int256(WAD);
            _collateral[who] += s > 0 ? pnl : -pnl;
            if (next == 0) a.entry = 0;
            else if ((next > 0) != (s > 0)) a.entry = price;
        }
        // A reversal also closes the old position and its direction-specific instructions.
        if (s != 0 && (next == 0 || (s > 0) != (next > 0))) delete _triggers[id][who];
        if (s == 0) {
            // the insurance account takes over liquidated positions in any number of markets
            if (who != address(this) && _openMarkets[who].length() >= MAX_OPEN_MARKETS) revert TooManyMarkets();
            _openMarkets[who].add(id);
        } else if (next == 0) {
            _openMarkets[who].remove(id);
        }
        a.size = next;

        if (next > 0) m.longOI += uint256(next);
        else m.shortOI += uint256(-next);
    }

    /// @dev The open-interest cap in size units (WAD = one day of revenue) at index `idx`.
    function _oiCapSize(uint256 idx) internal view returns (uint256 cap) {
        cap = WAD * params.oiCapBps / BPS;
        uint256 floor = minOiCap * WAD / idx;
        if (floor > cap) cap = floor;
    }

    function _marginPrice(Market storage m, uint256 idx) internal view returns (uint256) {
        return uint256(idx.toInt256() + _premium(m.mark, idx));
    }

    function _requireInitial(address who) internal view {
        (MarginAccountView memory v, bool fresh) = _marginAccount(who);
        if (!fresh) revert StaleIndex();
        if (v.equity < v.initialMargin.toInt256()) revert InsufficientMargin(who);
    }

    /// @dev Moves the position to the insurance account at the margin price, charges the liquidation
    ///      fee and covers any shortfall from the insurance fund.
    function _liquidate(bytes32 id, Market storage m, address who, address keeper, uint256 idx) internal {
        Account storage a = _accounts[id][who];
        int256 size = a.size;
        uint256 px = _marginPrice(m, idx);
        _apply(id, m, who, -size, px);
        _apply(id, m, address(this), size, px);

        int256 collateral = _collateral[who];
        uint256 fee = _abs(size) * px / WAD * params.liqFeeBps / BPS;
        uint256 paid = collateral > 0 ? (fee < uint256(collateral) ? fee : uint256(collateral)) : 0;
        _collateral[who] = collateral - paid.toInt256();
        uint256 keeperCut = keeper == address(0) ? 0 : paid / 2;
        _collateral[address(this)] += (paid - keeperCut).toInt256();

        if (collateral < 0 && _openMarkets[who].length() == 0) {
            uint256 shortfall = uint256(-collateral);
            _collateral[who] = 0;
            _collateral[address(this)] -= shortfall.toInt256();
            m.badDebt += shortfall;
            emit BadDebt(id, who, shortfall);
        }
        emit Liquidated(id, who, keeper, size, px, paid);
        if (keeperCut > 0) usdc.safeTransfer(keeper, keeperCut);
    }

    function _scheduleHealthCheck(bytes32 id) internal {
        uint256 at = block.timestamp + healthInterval;
        nextHealthCheckAt[id] = at;
        (bool ok, bytes memory ret) = HSS.call(
            abi.encodeCall(
                IHederaScheduleService.scheduleCall,
                (address(this), at, healthGasLimit, 0, abi.encodeCall(this.healthCheck, (id)))
            )
        );
        if (ok && ret.length >= 64) {
            (int64 rc, address schedule) = abi.decode(ret, (int64, address));
            if (rc == HEDERA_SUCCESS) {
                emit HealthCheckScheduled(id, at, schedule);
                return;
            }
            emit HealthCheckScheduleFailed(id, rc);
            return;
        }
        emit HealthCheckScheduleFailed(id, -1);
    }

    function _abs(int256 x) internal pure returns (uint256) {
        return x >= 0 ? uint256(x) : uint256(-x);
    }
}
