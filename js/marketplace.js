import { t, getCurrentLang, appPath, langHref } from './i18n.js';
import { DISCORD_SVG } from './apply.js';
import { loadProfile } from './profile.js';

// HCC Marketplace — Phase 0 (connect + transfer) + Phase 1 (public browse).
// Non-custodial throughout: browsing is read-only public data from our own server;
// every wallet action is signed by the user via window.ethereum (no web3 library).
// Buy/sell/cancel (signed orders, prepared server-side) arrive in later phases.

// Contracts, chains, call selectors, brand marks and the bridge/gas thresholds now live in
// js/market/core/consts.js — pure values, importable by any market module without a cycle.
import {
  CREATURE_CONTRACT, IMX_STARKEX_CREATURE, ZK_CHAIN_ID_HEX, ZK_NETWORK, EXPLORER,
  LAND_CONTRACT_L1, COLL_ICONS, COLLECTIONS,
  SEL_SAFE_TRANSFER, SEL_BALANCE_OF, SEL_OWNER_OF, SEL_WETH_WITHDRAW,
  SEL_APPROVE, SEL_ERC20_TRANSFER, SEL_ALLOWANCE,
  ZERO, METAMASK_IMG, SHIELD_SVG, IS_ADDR,
  IMX_ETH_TOKEN, IMX_USDC_TOKEN, SQUID_NATIVE, BRIDGE_URL, CASHOUT_URL,
  WETH_TOKEN, USDC_MAINNET_TOKEN,
  GAS_BRIDGE_URL, IMX_L1_TOKEN, GAS_BRIDGE_URL_IMX,
  GAS_MIN_WEI, LS_MIN_GAS_WEI, LS_AMOUNT_STEP_WEI, GAS_OK_WEI,
  GAS_TARGET_IMX, GAS_PRESETS_IMX, GAS_MAX_IMX,
  ONRAMP_URL_ZKEVM, BRIDGE_GAS_RESERVE_ETH,
  BRIDGE_STORE, BRIDGE_TERMINAL, CARD_PHASES,
} from './market/core/consts.js';

const collIco = id => (id === 'all'
  // Both collections at once, said with both collections' own marks rather than a glyph
  // standing in for them — there is no "All" brand to draw.
  ? `<span class="trade-coll-ico-stack" aria-hidden="true">${Object.keys(COLLECTIONS)
      .map(k => `<img src="${COLL_ICONS[k]}" alt="" />`).join('')}</span>`
  : `<img class="trade-coll-ico" src="${COLL_ICONS[id]}" alt="" aria-hidden="true" />`);

// --- Browsing both collections at once ---------------------------------------------------
// Only the two READING views can hold both: Buy (the grid) and Sales History. Everything that
// signs needs one chain, so on Sell, Transfer, the dashboard and the money views the scope
// quietly narrows back to `coll` and the All chip isn't offered.
const ALL_SCOPE_TABS = new Set(['buy', 'sales']);
/** Is the merged, both-collections view the one actually on screen? */
const allMode = () => browseAll && ALL_SCOPE_TABS.has(tradeTab);
/** Which collection a row belongs to. Merged rows say; single-collection rows are the view's. */
const rowColl = it => it?.coll || coll;
/** The collection that settles on this chain, or null for a chain neither uses. */
const collForChainHex = hex => Object.keys(COLLECTIONS)
  .find(k => COLLECTIONS[k].chainHex === String(hex || '').toLowerCase()) || null;
/** The value the address bar carries for the current scope. */
const urlColl = () => (allMode() ? 'all' : coll);
/** Both collections when merged, the active one otherwise — for anything done per market. */
const scopeColls = () => (allMode() ? Object.keys(COLLECTIONS) : [coll]);
// Both collections use the same faceted browse. LAND is browsed via its attached Slime
// (a parcel and its slime are one NFT): one card per parcel, filtered by slime traits +
// rarity rank, priced/buyable when the parcel is listed.
const isBrowseView = () => coll === 'creatures' || coll === 'land';
// Every LAND parcel comes with a slime pet in-game — the plot tiles all look alike, so
// the grid shows each parcel's REAL pet, rendered server-side from the Highrise API
// (real plot art lives in the modal). Null when coords are unknown — use the plot image.
function petUrl(it) {
  const c = it?.coords;
  return Number.isInteger(c?.x) && Number.isInteger(c?.y) ? `/api/market/land/pet/${c.x}/${c.y}` : null;
}
// A LAND parcel's slime has a name of its own ("Bobboblob"), and holders know their parcels
// by it sooner than by coordinates. Null for a Creature, and for a parcel whose slime the
// catalogue has not read yet.
function petNameOf(it) {
  return coll === 'land' && it?.slimeName ? String(it.slimeName) : null;
}
// The short label a picker row wears: "#1234" for a Creature, "(199, 181)" for a parcel.
function shortNameOf(it) {
  return String(it?.name || '').replace(/^Highrise (Creature|LAND) /, '');
}
function tokenExplorerUrl(tokenId, c = coll) {
  return c === 'land'
    ? `https://opensea.io/assets/ethereum/${LAND_CONTRACT_L1}/${encodeURIComponent(tokenId)}`
    : `${EXPLORER}/token/${CREATURE_CONTRACT}/instance/${encodeURIComponent(tokenId)}`;
}
function txExplorerUrl(hash, c = coll) {
  return c === 'land' ? `https://etherscan.io/tx/${hash}` : `${EXPLORER}/tx/${hash}`;
}

// The genuinely shared state — wallet, active collection, active view, display currency.
// Read the live bindings straight (`if (!account)` reads the current value); write through
// the setters, because assigning to an imported binding is an early SyntaxError, which is
// what makes an extraction like this fail loudly instead of quietly forking the state.
import {
  account, chainId, busy, coll, browseAll, tradeTab, currency, ethUsd, fxRates, feeBps, loadedOnce, pendingFlash,
  setAccount, setChainId, setBusy, setColl, setBrowseAll, setTradeTab,
  setCurrency, setEthUsd, setFxRates, setFeeBps, setLoadedOnce, setPendingFlash, takeFlash,
  bridgeJob, gasState, unwrapState, setBridgeJobRaw, setGasState, setUnwrapState,
} from './market/core/state.js';
import { root, esc, safeSection } from './market/core/dom.js';
import {
  weiToEth, weiToEthStr, fmtWeiEth, fmtEth, fmtImx, fmtFeeUsd,
  fmtFiat, fmtEthFiat, fmtSaleFiat, fmtTraitPct, shortWallet,
} from './market/core/fmt.js';
import {
  eth, C, onZk, onRightChain, word,
  readBalance, ownerOf, readErc20, readNative, readGasPrice, readAllowance, waitForReceipt,
  ensureNetwork, switchToChain, friendlyError, walletFailure,
  expectedChainHex, setExpectedChainHex, mmBuggyVersion, setMmBuggyVersion, setWalletClient,
} from './market/core/chain.js';
import { provide } from './market/core/bus.js';
// The two money flows are views of their own now (/trade/add-funds, /trade/cash-out), each
// owning its state, its builders and its data-act names. They reach back into the shell
// through the bus registered at the bottom of this file, never by importing it.
import {
  cashOutViewHtml, patchCashout, patchCashoutMove, enterCashOut, leaveCashOut, resetCashOut,
  cashOutActs, onCashoutInput, cashoutHopHtml, confirmCanonicalDelivery,
  cashoutRoute, cashoutState, cashoutAmountWei,
  isSigning as cashOutSigning, onBridgeDismissed as cashOutBridgeDismissed,
} from './market/cash-out.js';
import {
  addFundsViewHtml, patchTopup, patchTopupMove, patchTopupGas, enterAddFunds,
  leaveAddFunds, resetAddFunds, addFundsActs, onAddFundsInput,
  isSigning as addFundsSigning, onBridgeDismissed as addFundsBridgeDismissed,
} from './market/add-funds.js';
import { coinIco, ico } from './market/core/icons.js';
import { sk, skRegion, skSay } from './market/core/skel.js';

// The motion layer (js/motion.js), bound late like the shell does it: if it never loads,
// the marketplace works exactly as before, it just doesn't move.
let mo = null;
import('./motion.js').then(m => { mo = m; }, () => {});
// "Your collection": the value block at the top of the dashboard. Its own module, with its
// own state; the shell paints it, mounts its chart after each paint, and routes its clicks.
import {
  portfolioHtml, mountPortfolio, holdPortfolio, maybeLoadPortfolio, refreshPortfolio, onPortfolioClick,
  portfolioBusy,
} from './market/portfolio.js';
// "Your activity": both collections' history in one filterable list, its own module too.
import {
  activityHtml, holdActivity, mountActivity, maybeLoadActivity, refreshActivity, activityBusy,
  onActivityClick, onActivityInput,
} from './market/activity.js';

/** The two funds views, and the shared truth about whether one is on screen. */
const FUNDS_VIEWS = new Set(['add-funds', 'cash-out']);
const onFundsView = () => FUNDS_VIEWS.has(tradeTab);

// True until the boot probe has asked the wallet who is connected. loadMarketplace flips
// loadedOnce true on its FIRST line and only then awaits eth_accounts, so a deep link that
// renders in between sees account === null and would paint "connect your wallet" at someone
// who is already connected — then swap it for the real screen a moment later. On a money
// page that wrong-then-right flip is alarming, so say "checking" until we actually know.
let walletProbing = true;

// --- Upstream health, per collection -----------------------------------------
// The server reports whether it could actually reach the market behind each collection.
// Kept per collection so an Immutable outage never paints over the LAND tab, and vice
// versa. `trading` is authoritative and comes from the server: do NOT re-derive it here,
// because the server knows which upstream backs the WRITE path and the client does not.
let health = { creatures: null, land: null };

// Apply a health envelope from a response. `respColl` MUST be the collection captured when
// the request was SENT, not the active one: a slow Creature response landing after the user
// switched tabs would otherwise paint a Creature outage over a healthy LAND view.
function applyHealth(data, respColl) {
  const h = data?.health;
  if (!h || !respColl) return;
  const was = health[respColl]?.state;
  health[respColl] = h;
  if (h.state === 'live') {
    // Recovered. Drop the backoff so the next wobble is retried promptly, and if the user
    // was staring at an outage banner, put the real data back without making them ask.
    healthPollAttempt[respColl] = 0;
    stopHealthPoll(respColl);
    if (was && was !== 'live' && scopeColls().includes(respColl)) refreshAfterRecovery();
  } else if (h.state !== 'checking') {
    scheduleHealthPoll(respColl); // keep checking on our own until it comes back
  }
  if (scopeColls().includes(respColl)) patchDegradedBanner();
}

// A merged response carries one envelope PER collection, because half a grid can be perfectly
// good while the other half is unreachable. Single-collection responses keep the old shape.
function applyHealthEnvelope(data, reqColl) {
  if (data?.healthByColl) {
    for (const [c, h] of Object.entries(data.healthByColl)) applyHealth({ health: h }, c);
    return;
  }
  applyHealth(data, reqColl);
}

// --- Automatic recovery -------------------------------------------------------
// The banner must never be a dead end that waits for a click. While a market is down we
// re-check it on a backoff and clear it ourselves the moment it answers. "Check now" stays
// as an impatience button, not as the only way out.
const healthPollTimer = { creatures: null, land: null };
const healthPollAttempt = { creatures: 0, land: 0 };

function stopHealthPoll(c) {
  if (healthPollTimer[c]) { clearTimeout(healthPollTimer[c]); healthPollTimer[c] = null; }
}

function scheduleHealthPoll(c) {
  if (healthPollTimer[c]) return;                 // one timer per collection
  const delay = Math.min(30000, 5000 * 2 ** healthPollAttempt[c]); // 5s, 10s, 20s, 30s…
  healthPollAttempt[c]++;
  healthPollTimer[c] = setTimeout(async () => {
    healthPollTimer[c] = null;
    if (!root()) return;                          // left the marketplace entirely
    // Don't burn a struggling upstream's budget for a tab nobody is looking at.
    if (document.hidden) { scheduleHealthPoll(c); return; }
    try {
      const path = c === 'creatures'
        ? '/api/market/creatures/offers/collection'
        : '/api/market/land/offers/collection';
      const res = await fetch(path, { headers: { Accept: 'application/json' } });
      applyHealth(await res.json().catch(() => null), c);
    } catch {
      scheduleHealthPoll(c);                      // still unreachable, try again later
    }
  }, delay);
}

// Came back to life: reload what the outage denied us, for the active collection only.
function refreshAfterRecovery() {
  loadBrowse(true, true);
  if (tradeTab === 'sales') loadSales(true);
  // Offers belong to the collection being acted on, which stays singular even in All mode.
  if (coll === 'creatures') { loadCollOffers(); if (account) loadMyOffers(); }
  else { loadLandCollOffers(); if (account) loadLandMyOffers(); }
}

// A tab returning to the foreground is the cheapest possible recovery signal, and the one
// users actually generate: they switch away, the outage ends, they switch back.
let hiddenAt = 0;
// A grid that has sat in a background tab is showing a market that has moved on: the
// server's snapshot is a minute old at most, but nothing was asking it for a new one. So a
// returning tab quietly re-reads page 0 — no skeleton, no scroll jump. Deliberately narrow:
// only from page 0 (a reader who has paged deeper would lose their place), only with no
// modal open (the open tile must not vanish under the dialog), and only after long enough
// that the snapshot really could have changed.
const BROWSE_REFRESH_AFTER_MS = 60 * 1000; // one snapshot window
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (!root()) return;
  for (const c of ['creatures', 'land']) {
    const st = health[c]?.state;
    if (st && st !== 'live') { stopHealthPoll(c); healthPollAttempt[c] = 0; scheduleHealthPoll(c); }
  }
  const away = hiddenAt ? Date.now() - hiddenAt : 0;
  hiddenAt = 0;
  if (away < BROWSE_REFRESH_AFTER_MS) return;
  if (collState() !== 'live') return;       // a degraded collection already has its own poll
  if (!isBrowseView() || tradeTab !== 'buy') return;
  if (modalToken || browsePage !== 0 || listingsLoading) return;
  loadBrowse(true, true);
});

const hOf = (c = coll) => health[c] || null;
// Missing health (an older response, or a route that carries none) is treated as healthy:
// refusing to trade on absent information would pause a market that is actually fine.
const tradingPaused = (c = coll) => hOf(c)?.trading === false;
const collState = (c = coll) => hOf(c)?.state || 'live';

// Browse state
let listings = [];
let listingsCursor = null;
let listingsLoading = false;
let listingsError = false;
let sellUnit = 'eth';       // unit the seller types a listing price in: 'eth' or a fiat code
let sellCurrency = 'eth';   // the currency the listing SETTLES in: 'eth' or 'usdc' (dollar-pegged)
let offerUnit = 'eth';      // unit the buyer types an offer/bid in: 'eth' or a fiat code
let offerCurrency = 'eth';  // the currency an offer/bid SETTLES in: 'eth' or 'usdc' (dollar-pegged)
const CURRENCIES = ['usd', 'eth', 'eur', 'gbp', 'brl', 'rub', 'try', 'jpy', 'cad', 'aud'];

// Explorer state (Creatures only — LAND keeps the plain cursor feed). Filters are
// applied server-side against a full snapshot of active listings, so the client just
// describes what it wants: traits is Map(type -> Set(values)), OR within a type,
// AND across types. Facets come back with every response (value -> live match count).
let flt = { q: '', traits: new Map(), min: '', max: '', sort: 'price-asc', scope: 'listed' };
let browsePage = 0;
let browseHasMore = false;
let browseTotal = null;        // filtered match count (null until the first response)
let browseListedTotal = null;  // everything currently listed, pre-filter
let browseCollectionTotal = null; // whole collection size, once the server has indexed it
let browseScope = 'listed';    // EFFECTIVE scope from the server (≠ flt.scope while indexing)
let browseIndexing = false;    // asked for the whole collection; server still cataloguing
let browseTruncated = false;   // the market holds more listings than the server indexes at once
let browseHadFilters = false;  // whether the LAST APPLIED response was filtered — the count
                               // line renders response-time state, never a mid-flight mix
let browseFacets = null;       // [{type, values:[{v, n}]}] from the server
let browsePriceRange = null;   // {min, max} over all listings — price placeholder hints
let openFacet = null;          // trait type whose value popover is open

// Sales History state — recent completed sales, filtered by the SAME `flt` as Browse
// (search / price / traits carry over), plus its own time-ordered sort. Facets come back
// counted over the sold set, so the shared filter bar reads them via curFacets() when this
// tab is active.
let salesItems = null;         // null = not loaded; [] = loaded, none matched
let salesLoading = false;
let salesError = false;
let salesPage = 0;
let salesHasMore = false;
let salesTotal = null;
let salesSort = 'recent';      // 'recent' | 'oldest' | 'price-asc' | 'price-desc'
let salesFacets = null;
let salesReqId = 0;
// Paste a wallet into the search box and the tab stops being a price list and starts being
// that address's history: its trades AND the moves that never had a price — a gift, a wallet
// being consolidated, the mint the Creature arrived on. `salesEvents` is which of those the
// list is showing; it only means anything while the query is an address.
// null means "whatever this view defaults to" — so clearing a wallet out of the search box
// drops back to the collection's own default instead of stranding you on the pick you made
// for an address that is no longer the query.
let salesEvents = null;        // null | 'all' | 'sales' | 'transfers'
let salesCounts = null;        // {sales, transfers} over the SAME filters, for the toggle
// true when the server could not read the withdrawal history at all. Not the same as "none
// were withdrawn", so the toggle goes away rather than claiming a zero.
let salesMovesUnavailable = false;
// Price chart over the SAME matched set the list below shows: every sale as a dot, a
// bucketed average through them, and the headline numbers. Arrives with page 0 only (it
// describes the whole match, not the page), so "load more" never clears it.
let salesSeries = null;        // {from,to,bucket,points,buckets,stats,sampled,detail} | null
let salesChart = null;         // the live Chart.js instance — destroyed before every rebuild
let salesScale = 'auto';       // y axis: 'auto' (log when the spread demands it) | 'linear' | 'log'
// Zoom into a period and the figures above the chart answer for that period instead of the
// whole run. null = showing everything.
let salesWindow = null;        // {from, to} in ms — the visible slice of the timeline
let salesWindowStats = null;   // its exact stats; null falls the rail back to the full range
let salesZoom = null;          // the same shape as salesSeries, re-sampled over that period
// In the merged view the same matched set also arrives cut by collection, so the chart can
// draw a cloud per collection instead of one series mixing 0.02 ETH Creatures with parcels at
// a hundred times that. Null whenever a single collection is on screen.
let salesSplit = null;         // {creatures, land} — each the shape of salesSeries
let salesZoomSplit = null;     // the same, re-sampled over the zoom window
let salesWindowBusy = false;
let salesWindowReq = 0;
let salesWindowTimer = null;
// Trait-name search inside the filter sidebar. Creatures have 466 trait values across 13
// dropdowns, so "which drawer is Glowing Torn Socket Eyes in" was a real question; this
// searches the whole vocabulary at once.
let traitQ = '';
let fltOpenMobile = false;     // filter drawer expanded (mobile)
let fltDebounce = null;
let browseReqId = 0;           // drops stale responses when filters change mid-flight
let browseAbort = null;        // and cancels them, so a superseded body isn't downloaded
let browseIndexTimer = null;   // quiet re-poll while the server is still cataloguing
// Wallet view: a full address typed into the Browse search flips the grid to that wallet's
// holdings. browseOwner echoes the address the server resolved (null = normal browse).
let browseOwner = null;
let browseOwnedTotal = null;   // how many assets the wallet holds (pre-filter denominator)
// Profile search: typing a public-profile username resolves to that profile's collection
// (the union of its wallets). browseOwnerProfile = {name, slug} when the server matched one.
let browseOwnerProfile = null;
let browseProfileExpandedFor = null; // query we've already auto-expanded to scope=all
const WALLET_RE = /^0x[0-9a-fA-F]{40}$/;
const isWalletQuery = s => WALLET_RE.test((s || '').trim());
/* Which history toggle the Sales tab gets, if any. A wallet query gets one address's whole
   story. LAND's own feed gets its MINTS beside its sales: a mint here is a parcel being
   withdrawn out of the game onto Ethereum, which is the only way LAND reaches the chain —
   and while those were invisible, a burst of them read on a block explorer like new land
   being conjured. Plain wallet-to-wallet transfers stay out of the collection-wide feed;
   they outnumber sales four to one and would bury the prices people came for. */
// In the merged feed the collection-wide moves are LAND's withdrawals (Creatures have no
// collection-wide move feed), so the toggle reads the same as it does on the LAND tab.
const salesEventsScope = () => (isWalletQuery(flt.q) ? 'wallet' : (allMode() || coll === 'land') ? 'land' : null);
// Having typed an address, nobody means "show me half of what this wallet did". The
// collection feed is the opposite: it stays a price list until you ask it for more.
const salesEventsDefault = () => (isWalletQuery(flt.q) ? 'all' : 'sales');
const salesEventsMode = () => salesEvents || salesEventsDefault();
/* "Minted" is the chain's word, and on LAND it is the misleading one: the parcel is not new,
   it was withdrawn out of Highrise onto Ethereum, where the contract mints it at that moment.
   Saying "Withdrawn" is what stops a burst of these reading as land being conjured. */
const moveLabelKey = s => (s.event !== 'mint' ? 'trade.sales.transferred'
  : rowColl(s) === 'land' ? 'trade.sales.withdrawn' : 'trade.sales.minted');
const moveSubKey = s => (s.event !== 'mint' ? 'trade.sales.transferredSub'
  : rowColl(s) === 'land' ? 'trade.sales.withdrawnSub' : 'trade.sales.mintedSub');
// Creatures only come in two tiers — Legendary and Epic. (Rare/Uncommon/Common never
// existed in the collection; listing them just showed permanently-disabled chips.)
const RARITY_TIERS = ['Legendary', 'Epic'];
// LAND plot tiers — a parcel attribute (the "Tier" facet), shown as their own always-
// visible chip group rather than buried in the trait dropdowns. Ordered common → premium.
const TIER_VALUES = ['Standard', 'Premium'];

// Inventory filter (Sell & Transfer pickers) — the same faceted search as Browse, but
// run CLIENT-SIDE over the owned set (which the server now enriches with traits/rank).
// No price/scope (your items aren't all priced/listed); facets recomputed locally.
let invFlt = { q: '', traits: new Map(), sort: 'rank' };
let invFacets = null;          // [{type, values:[{v,n}]}] computed from the owned set

// What's being browsed — endpoint, the noun for copy, which i18n count keys to use,
// and whether the dataset has rarity TIERS (Creatures do; Slimes don't — their parts
// are all "rare", so only the computed rank distinguishes them). Lets one filter bar
// serve both the Creature collection and the Slime catalogue.
function browseDataset() {
  if (allMode()) {
    return {
      api: '/api/market/all/browse', hasRarityChips: true, defaultScope: 'listed',
      scopeAll: 'trade.filter.scopeAllAll', noMatch: 'trade.filter.noMatchAll',
      countAll: 'trade.filter.countAllAll', countCollection: 'trade.filter.countCollectionAll',
      countFiltered: 'trade.filter.countFilteredAll', indexing: 'trade.filter.indexingAll',
    };
  }
  if (coll === 'land') {
    return {
      api: '/api/market/land/browse', hasRarityChips: false, defaultScope: 'listed',
      scopeAll: 'trade.filter.scopeAllLand', noMatch: 'trade.filter.noMatchLand',
      countAll: 'trade.filter.countAllLand', countCollection: 'trade.filter.countCollectionLand',
      countFiltered: 'trade.filter.countFilteredLand', indexing: 'trade.filter.indexingLand',
    };
  }
  return {
    api: `${C().api}/browse`, hasRarityChips: true, defaultScope: 'listed',
    scopeAll: 'trade.filter.scopeAll', noMatch: 'trade.filter.noMatch',
    countAll: 'trade.filter.countAll', countCollection: 'trade.filter.countCollection',
    countFiltered: 'trade.filter.countFiltered', indexing: 'trade.filter.indexing',
  };
}

function fltActive() {
  return !!(flt.q || flt.min || flt.max || flt.traits.size);
}
function fltCount() {
  let n = (flt.q ? 1 : 0) + (flt.min ? 1 : 0) + (flt.max ? 1 : 0);
  for (const vals of flt.traits.values()) n += vals.size;
  return n;
}
function resetFilters() {
  // Scope is a view mode, not a filter — clearing filters keeps you where you are.
  flt = { q: '', traits: new Map(), min: '', max: '', sort: flt.sort, scope: flt.scope };
  openFacet = null;
  traitQ = '';
}

// Switching collection (Creatures⟷LAND) starts a fresh browse: drop the grid, modal,
// deep-link, and every filter, and lead with the new collection's On-sale scope.
function resetBrowseForView() {
  listings = []; listingsCursor = null; listingsError = false;
  modalToken = null; modalMeta = null; buyState = null;
  linkListing = null; linkSync = null;
  resetFilters();
  flt.scope = browseDataset().defaultScope;
  browseFacets = null; browseTotal = null; browseListedTotal = null; browsePriceRange = null;
  browseCollectionTotal = null; browseScope = flt.scope; browseIndexing = false; browseTruncated = false;
  browsePage = 0; browseHasMore = false; browseHadFilters = false;
  browseOwner = null; browseOwnedTotal = null; browseOwnerProfile = null; browseProfileExpandedFor = null;
  // Sales History shares this collection scope — drop its sold set + facets so the new
  // collection reloads its own (via maybeLoadSales on the next render).
  salesItems = null; salesFacets = null; salesPage = 0; salesHasMore = false; salesTotal = null; salesError = false;
  salesSeries = null; salesSplit = null; salesScale = 'auto'; clearSalesWindow(); destroySalesChart();
  setFltSheet(false);
  clearTimeout(fltDebounce);
}
function browseQuery(page) {
  const p = new URLSearchParams();
  if (flt.scope === 'all') p.set('scope', 'all');
  if (flt.q) p.set('q', flt.q);
  if (flt.min) p.set('min', flt.min);
  if (flt.max) p.set('max', flt.max);
  if (flt.sort !== 'price-asc') p.set('sort', flt.sort);
  for (const [type, vals] of flt.traits) for (const v of vals) p.append('t', `${type}:${v}`);
  if (page) p.set('page', String(page));
  return p.toString();
}

// Modal state
let modalToken = null;
let modalMeta = null;
let modalLoading = false;

// Deep-link state (/trade?coll=…&token=… — e.g. the Discord new-listing pings).
// linkListing holds the resolved listing for a deep-linked token the paged grid feed
// doesn't contain; linkSync is the tokenId still being hunted — a listing created
// moments ago can lag the server's snapshot, so the modal shows a syncing state
// instead of a premature "not listed".
let linkListing = null;
let linkSync = null;

// Who publicly holds the open token's wallet — resolved from the opt-in holder profiles
// so a buyer knows who to message instead of staring at a bare 0x address. Cached per
// address; a cached `null` means "no public profile" (or claims too ambiguous to name
// one), which is a real answer worth remembering, not a miss.
const holderProfileCache = new Map(); // wallet -> { slug, name, avatar, verified } | null
let holderProfileLoading = null;      // wallet currently in flight

// Buy state — survives modal re-renders so a language switch or balance refresh can't
// wipe an in-flight purchase status. {phase, msg?, hash?}; null = idle.
let buyState = null;
const BUY_BUSY_PHASES = new Set(['prepare', 'approve', 'approveWait', 'fulfill', 'fulfillWait']);


// Whose profile the 'profile' view shows: a slug, or null for the signed-in member's
// own setup/manage state before a profile exists.
let profileViewSlug = null;

// Offers state. tokenOffers = bids on the open modal's token; collOffers = standing
// collection-wide ("floor") offers, best first; myOffers = the user's own active offers.
let tokenOffers = null;    // null = loading/not loaded OR the read failed (see tokenOffersError)
let tokenOffersError = false;  // true = we couldn't read this token's book — not "no offers"
let collOffers = null;
let collOffersError = false; // true = last load failed → empty strip means "couldn't load", not "none"
// In-flight guards. `=== null` means "never loaded", which stays true for as long as a
// request is in the air — so every repaint during that window used to start ANOTHER
// identical request. A page load repaints several times (listings land, offers land,
// holdings land), so one wanted read became three or four, and against Immutable's
// per-IP rate limit the surplus is what came back 503. The `…Again` flag keeps a refresh
// that arrives mid-flight honest: it re-runs once at the end rather than being dropped,
// so a read asked for after a trade still sees the trade.
let collOffersLoading = false;
let collOffersAgain = false;
let collOffersRetryTimer = null; // pending auto-retry after a failed load (self-heals the strip)
let collOffersRetryAttempt = 0;  // backoff step for the auto-retry
// LAND standing offers (OpenSea collection bids, WETH) — separate from the Creature set.
let landCollOffers = null;
let landCollOffersError = false;
let landCollOffersLoading = false;
let landCollOffersAgain = false;
let landCollOffersRetryTimer = null;
let landCollOffersRetryAttempt = 0;
let landMyOffers = null;   // the connected wallet's own active LAND offers (for cancel)
let landMyOffersError = false; // true = the read failed; null above means "unknown", not "none"
let landMyOffersLoading = false;
let landMyOffersAgain = false;
let myOffers = null;
let myOffersError = false;     // ditto for Creatures. render() checks it so a failed load
                               // isn't retried on every repaint.
let myOffersLoading = false;
let myOffersAgain = false;
// Offers RECEIVED — bids standing on Creatures the connected wallet holds. The dashboard's
// headline. null = not loaded or the read failed (recvError says which); never [] on failure,
// because "no offers" is exactly the wrong thing to tell a holder who has some.
let recvOffers = null;
let recvMeta = null;       // { collectionOffer, ownedCount, listedCount, truncated }
let recvError = false;
let recvLoading = false;
// Which of the loaded offers were new WHEN THEY ARRIVED. Held apart from the seen-list so
// marking them seen doesn't rub the "New" chips off the screen the reader is still looking
// at: the chips last the visit, the storage write happens once, and they are gone next time.
let recvNewIds = new Set();
let offerState = null;     // staged make-offer: prepare|approve|approveWait|sign|create|done|error
let offerCtx = null;       // where the make-offer flow is running: 'modal' | 'browse'
let landOfferState = null; // staged LAND make-offer (separate: mainnet + WETH wrap/approve)
let acceptState = null;    // staged accept-offer: prepare|approve|approveWait|fulfill|fulfillWait|done|error
let acceptBusyId = null;   // offerId being accepted (disables its button)
let pendingAccept = null;  // { kind, …params, netEth } awaiting the user's sale confirmation
let landAcceptState = null; // staged LAND accept (separate flow: mainnet + WETH)
let landAcceptBusy = false;
const OFFER_BUSY = new Set(['prepare', 'wrap', 'wrapWait', 'approve', 'approveWait', 'sign', 'create']);
const ACCEPT_BUSY = new Set(['prepare', 'approve', 'approveWait', 'fulfill', 'fulfillWait']);

// Seller state: your Creatures (sell picker), your active listings, and the staged
// sell / cancel progress. Loaded lazily once connected on the right network.
let owned = null;          // null = not loaded; [] = loaded, none
let mine = null;           // null = not loaded; [] = loaded, none
let sellerLoading = false;
// The activity history (both collections, filterable) lives in js/market/activity.js.
// Selection is multi-select (Set of stringified tokenIds), so the picker drives BOTH
// single listings/transfers and Token-Trove-style mass ops. `sellSel`/`transferSel` stay as
// the DERIVED single selection (the one token when exactly one is picked, else null) so every
// existing single-item path — offers, instant-sell, gas checks, LAND — keeps working
// untouched; the batch panels take over only at 2+. syncSellSel/syncTransferSel keep them in
// step after any selection change. See toggleSellPick / massSelectAll.
let sellSet = new Set();
let transferSet = new Set();
// "What should I charge?" — three suggestions per asset, worked out by the server from the
// sale history. Cached per token because a member picking through a wallet comes back to the
// same ones, and the answer only moves when the market does.
let guideCache = new Map();  // tokenId -> guide | 'busy' | 'cold' | null (null = nothing to say)
/* The endpoint has two "ask me again" answers: `indexing` while the collection index rebuilds
   after a restart (a minute or so), and `unavailable` when the sales feed came back too short
   to model at all, which happens under Immutable's rate limit. Both must be retried rather
   than remembered. */
const GUIDE_RETRY_MS = 4000;
const GUIDE_MAX_TRIES = 4;
let guideTries = 0;
let guideRetryTimer = 0;
let guideReq = 0;

let sellPrices = new Map();  // tokenId -> typed price string (in sellUnit); shared by the single
                             // form and the per-item mass-list rows, so prices survive re-renders
let massState = null;        // batch run: { kind:'sell'|'transfer', total, done, failed:[], phase, msg }
let sellSel = null;        // tokenId picked for sale (derived: set.size === 1 ? theOne : null)
let sellPickOffers = null; // specific offers on the picked token (instant-sell target)

// Transfer state: picked Creature(s) + live recipient assessment.
let transferSel = null;    // derived single selection (transferSet.size === 1 ? theOne : null)
let transferCheck = null;      // null | 'loading' | {addr, valid, reason?, checksum, contract, active, activityKnown, creatures}
let transferAck = false;       // explicit confirmation for never-used addresses
let transferCheckTimer = null;
// The Transfer tab sends either NFTs or money. Same recipient box, same safety check, same
// Send button — only WHAT moves differs. Both collections offer both: Creatures settle on
// Immutable zkEVM (native IMX plus bridged ETH and USDC), LAND on Ethereum (native ETH, the
// WETH a sale pays out in, and Circle's own USDC). The coin set, the gas coin and the fee
// reserve all follow the active collection's chain.
//
// DECIMALS ARE NOT ALL 18. USDC has 6 on both chains, verified on-chain. Everything below
// goes through parseUnits/formatUnits with the coin's own `dec` — never a bare 1e18, or a
// "10 USDC" send becomes 10,000,000,000,000 USDC-worth of units (or reverts, if you're lucky).
const XFER_COINS_ZK = {
  imx:  { key: 'imx',  sym: 'IMX',  dec: 18, native: true,  token: null },
  eth:  { key: 'eth',  sym: 'ETH',  dec: 18, native: false, token: IMX_ETH_TOKEN },
  usdc: { key: 'usdc', sym: 'USDC', dec: 6,  native: false, token: IMX_USDC_TOKEN },
};
// Ethereum mainnet. ETH is the native coin here, so it pays its own gas. WETH is what a LAND
// sale or an accepted offer pays out in, and USDC is Circle's original, not a bridged copy.
const XFER_COINS_L1 = {
  eth:  { key: 'eth',  sym: 'ETH',  dec: 18, native: true,  token: null },
  weth: { key: 'weth', sym: 'WETH', dec: 18, native: false, token: WETH_TOKEN },
  usdc: { key: 'usdc', sym: 'USDC', dec: 6,  native: false, token: USDC_MAINNET_TOKEN },
};
const XFER_COIN_ORDER = { creatures: ['imx', 'eth', 'usdc'], land: ['eth', 'weth', 'usdc'] };
const xferCoins = () => (coll === 'land' ? XFER_COINS_L1 : XFER_COINS_ZK);
const xferCoinOrder = () => XFER_COIN_ORDER[coll] || XFER_COIN_ORDER.creatures;

let xferMode = 'items';        // 'items' | 'coin'
let xferCoin = 'imx';          // key into the ACTIVE coin set (see xferCoinDef)
let xferAmount = '';           // the typed amount, as entered
let xferBals = {};             // coin key -> balance in that coin's own base units
let xferBalsFor = null;        // `${account}|${coll}` the balances above belong to
let xferBalsBusy = false;      // one balance sweep at a time
let xferGasWei = null;         // Ethereum only: last gas price read, for the ETH fee reserve
let xferSendState = null;      // null | {phase:'send'|'wait'|'done'|'error', msg?, hash?, amount?, sym?}
// Explicit, per-send confirmation that the user knows WHICH NETWORK this lands on. This is
// the most expensive mistake available here, and it cuts both ways: the ETH and USDC on
// Immutable zkEVM are bridged tokens rather than the mainnet originals, while an Ethereum
// send aimed at an L2-only deposit address is just as gone. Exchanges and brokers watch one
// network per address. So we say which one in plain words and make them tick it, fresh,
// every time the coin or the recipient changes.
let xferNetAck = false;
// A native send pays its own fee out of the very balance being sent, so Max has to hold some
// back. On zkEVM that's a hair of IMX: 21000 gas at ~11 gwei is ~0.00023 IMX, and this leaves
// room for a spike plus enough not to strand the wallet at zero. On Ethereum the fee is real
// money and tracks the base fee, so we quote it live and clamp the result — a bad read must
// never eat the whole balance, nor leave the send too short to confirm. ERC-20 sends burn the
// native coin for gas instead, so their Max is the full balance of the coin being sent.
const IMX_SEND_RESERVE_WEI = 2n * 10n ** 15n;      // 0.002 IMX
const L1_SEND_GAS  = 21000n;                       // a plain ETH transfer
const L1_ERC20_GAS = 65000n;                       // a WETH/USDC transfer, with headroom
const L1_RESERVE_FALLBACK_WEI = 3n * 10n ** 15n;   // 0.003 ETH, when eth_gasPrice won't read
const L1_RESERVE_MIN_WEI = 5n * 10n ** 14n;        // 0.0005 ETH floor
const L1_RESERVE_MAX_WEI = 2n * 10n ** 16n;        // 0.02 ETH ceiling
const clampL1 = wei => (wei < L1_RESERVE_MIN_WEI ? L1_RESERVE_MIN_WEI : wei > L1_RESERVE_MAX_WEI ? L1_RESERVE_MAX_WEI : wei);

// The coin being sent, resolved against the ACTIVE chain's set: `xferCoin` outlives a
// collection switch, and 'imx' means nothing on Ethereum. Resolve rather than reassign —
// a render must not mutate state — so the chips read the key through here too, or the
// selected coin ends up lit nowhere while the amount box quietly uses the fallback.
const xferCoinKey = () => (xferCoins()[xferCoin] ? xferCoin : xferCoinOrder()[0]);
const xferCoinDef = () => xferCoins()[xferCoinKey()];
// What a native send has to keep back to pay for itself. Doubled on Ethereum because the
// base fee moves between the moment we quote it and the moment the wallet signs.
function nativeReserveWei() {
  if (coll !== 'land') return IMX_SEND_RESERVE_WEI;
  return xferGasWei == null ? L1_RESERVE_FALLBACK_WEI : clampL1(L1_SEND_GAS * xferGasWei * 2n);
}
// The least native coin an ERC-20 send needs on hand before its gas is a problem.
function erc20GasFloorWei() {
  if (coll !== 'land') return GAS_MIN_WEI;
  return xferGasWei == null ? L1_RESERVE_FALLBACK_WEI : clampL1(L1_ERC20_GAS * xferGasWei);
}

// Decimal string → base units for a token with `dec` decimals. Null when unparseable/zero.
function parseUnits(text, dec) {
  const v = String(text ?? '').trim().replace(',', '.');
  const m = new RegExp(`^(\\d{1,12})(?:\\.(\\d{1,${dec}}))?$`).exec(v);
  if (!m) return null;
  const units = BigInt(m[1]) * 10n ** BigInt(dec) + BigInt((m[2] || '').padEnd(dec, '0'));
  return units > 0n ? units : null;
}
// Base units → full-precision decimal string (no rounding — Max must send the exact balance).
function formatUnits(units, dec) {
  if (units == null) return '0';
  const s = units.toString().padStart(dec + 1, '0');
  const frac = dec ? s.slice(-dec).replace(/0+$/, '') : '';
  const whole = dec ? s.slice(0, -dec) : s;
  return frac ? `${whole}.${frac}` : whole;
}
// Display amount for a coin, e.g. "1.5 IMX" / "12.34 USDC".
function fmtCoinUnits(units, coin) {
  if (units == null) return '—';
  const n = Number(formatUnits(units, coin.dec));
  return `${n.toLocaleString(undefined, { maximumFractionDigits: coin.dec === 6 ? 2 : 4 })} ${coin.sym}`;
}
let sellState = null;      // {phase, msg?, hash?}: prepare|approve|approveWait|sign|create|done|error
let cancelBusy = null;     // listingId currently being cancelled
const SELL_BUSY_PHASES = new Set(['prepare', 'approve', 'approveWait', 'sign', 'create']);
// The price editor that opens on a live listing. Which listing is open, what's typed in it
// and how far the replacement has got all live here rather than in the DOM, so a background
// refresh of "your listings" can repaint the strip without wiping a half-typed price.
let editSel = null;        // listingId whose editor is open
let editPrice = '';        // the price typed into it
let editState = null;      // {phase, msg?}: cancel|list|done|error
const EDIT_BUSY_PHASES = new Set(['cancel', 'list']);
const L1_CANCEL_GAS = 55000n;  // one Seaport cancel, with headroom — for the LAND cost line
let cancelGasWei = null;       // LAND only: last gas price read, so the cost line is current

// A small, reusable copy-to-clipboard chip for long codes people need to lift out
// whole — a Creature's owner wallet (so they can hunt down a lost creature), its full
// token id. We keep the compact display and put the FULL value on the button. Shows a
// copy glyph; flips to a mint "Copied!" for a beat on success (handled in copyValue).
function copyBtnHtml(value, ariaKey) {
  if (!value) return '';
  const label = esc(t(ariaKey));
  return `<button type="button" class="trade-copy" data-act="copy" data-copy="${esc(value)}" aria-label="${label}" title="${label}">`
    + `<svg class="trade-copy-ic" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" focusable="false">`
    + `<rect x="9" y="9" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="2"/>`
    + `<path d="M6 15H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`
    + `</svg>`
    + `<span class="trade-copy-label">${esc(t('trade.modal.copied'))}</span></button>`;
}

// Small ⓘ disclosure for non-crucial detail: hover on desktop, tap on touch. Keeps the
// screen calm — the full explanation is one gesture away instead of always on.
function tipHtml(key) {
  return `<span class="trade-tip"><button type="button" class="trade-tip-btn" aria-label="${esc(t('trade.tip.aria'))}">i</button><span class="trade-tip-pop" role="tooltip">${esc(t(key))}</span></span>`;
}
let tipsWired = false;
function wireTips() {
  if (tipsWired) return; tipsWired = true;
  // Document-level so tips work anywhere on the page (incl. the static beta note),
  // and any outside click/tap closes whatever is open.
  document.addEventListener('click', e => {
    const btn = e.target.closest('.trade-tip-btn');
    const owner = btn ? btn.closest('.trade-tip') : null;
    document.querySelectorAll('.trade-tip.is-open').forEach(el => { if (el !== owner) el.classList.remove('is-open'); });
    if (owner) owner.classList.toggle('is-open');
  });
}


// The facet set feeding the shared filter bar: the Sales tab counts over the sold set, so
// its chips read "how many recent sales match", every other browse-like view uses the
// listing/collection facets. One helper so every facet renderer stays tab-agnostic.
function curFacets() {
  const f = tradeTab === 'sales' ? salesFacets : browseFacets;
  // An empty facet list while the catalogue is still building isn't "this set has no
  // traits", it's "not known yet". Report unknown so the tier chips stay enabled and the
  // trait list shows its loading state, instead of a row of dead zeroes (Aug 2026: LAND
  // served an empty index and the Standard/Premium chips read a confident "0").
  if (f && !f.length && tradeTab !== 'sales' && browseIndexing) return null;
  return f;
}

// Look up a trait value's rarity % from the current facets (collection-wide,
// scope-independent). Null when facets aren't loaded or the value isn't catalogued.
function traitPctOf(type, value) {
  const f = (curFacets() || []).find(x => x.type === type);
  return f?.values.find(x => x.v === value)?.pct ?? null;
}
// USD to prefill the card on-ramp so the buyer RECEIVES enough crypto. Transak's fee (~3.5–5.5%)
// plus price drift between prefill and purchase mean the delivered crypto is a few % under what
// the fiat buys at spot — so a raw price-in-USD prefill leaves them short (e.g. $199 → only
// 0.1197 ETH for a 0.1278 ETH Creature). ~12% headroom covers the max fee + drift; the field
// stays editable and any surplus just lands in their wallet. Returns 0 when no rate is known.
const ONRAMP_FEE_MARKUP = 1.12;
function onrampFiatUsd(eth) {
  return (ethUsd && eth > 0) ? Math.ceil(eth * ethUsd * ONRAMP_FEE_MARKUP) : 0;
}
// Extra ETH to buy on Ethereum when the funds will then be BRIDGED to zkEVM (Creature price):
// covers the bridge fee + the L1 gas to sign the bridge tx. LAND is bought directly on Ethereum,
// so it needs no such buffer.
const ONRAMP_BRIDGE_BUFFER_ETH = 0.004;



// --- Sell-price units ---
// A listing is always created in ETH on-chain, but the seller can type the price in
// either ETH or a fiat currency and we auto-convert. These helpers turn one into the
// other using the live ETH/USD rate plus the USD-relative fxRates from the listings API.
function fiatPerEth(unit) {           // fiat-per-1-ETH for `unit`; null if no live rate
  if (ethUsd == null) return null;
  const fx = unit === 'usd' ? 1 : fxRates[unit];
  return fx == null ? null : ethUsd * fx;
}
function toEthAmount(amount, unit) {  // `amount` in `unit` → ETH (Number), or null
  if (unit === 'eth') return amount;
  const r = fiatPerEth(unit);
  return r ? amount / r : null;
}
function fromEthAmount(eth, unit) {   // ETH amount → value in `unit` (Number), or null
  if (unit === 'eth') return eth;
  const r = fiatPerEth(unit);
  return r ? eth * r : null;
}
// Format an ETH amount directly into the fiat `unit` (ignores the global display
// currency) — used for the sell form's live equivalence line.
function fmtUnitFiat(eth, unit) {
  const v = fromEthAmount(eth, unit);
  if (v == null) return '';
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: unit.toUpperCase(), maximumFractionDigits: v >= 100 ? 0 : 2 }).format(v);
  } catch {
    return `${v.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${unit.toUpperCase()}`;
  }
}
// Fiat entry is only possible once a live rate has loaded.
function sellFiatReady() { return ethUsd != null; }
const fiatReady = sellFiatReady; // unit-neutral alias (shared by Sell + make-offer)

// --- Generic price-unit helpers (shared by the Sell form and the make-offer forms) ---
// A price/offer is always created in ETH on-chain; the user may type it in ETH or a fiat
// currency and we convert with the live rate. Parameterized by `unit` so both flows reuse
// one set of rules; the Sell-specific wrappers below pin `unit = sellUnit`.

// Normalize a typed price (in `unit`) to a server-valid ETH string. { ok:true, eth } | { ok:false, msg }.
function unitPriceToEth(raw, unit) {
  const s = String(raw || '').trim().replace(',', '.');
  const n = parseFloat(s);
  if (!Number.isFinite(n) || n <= 0) return { ok: false, msg: t('trade.err.badPrice') };
  if (unit === 'eth') {
    if (!/^\d{1,6}(\.\d{1,18})?$/.test(s)) return { ok: false, msg: t('trade.err.badPrice') };
    return { ok: true, eth: s };
  }
  const eth = toEthAmount(n, unit);
  if (eth == null) return { ok: false, msg: t('trade.err.rateUnavail') };
  const ethStr = String(Number(eth.toFixed(8))); // trim to a sane, server-valid precision
  if (!/^\d{1,6}(\.\d{1,18})?$/.test(ethStr) || Number(ethStr) <= 0) return { ok: false, msg: t('trade.err.badPrice') };
  return { ok: true, eth: ethStr };
}
// The "≈ …" equivalence line shown under a price field: ETH→fiat or fiat→ETH.
function unitConvHtml(raw, unit) {
  const n = parseFloat(String(raw || '').trim().replace(',', '.'));
  if (!(n > 0)) return '';
  if (unit === 'eth') {
    const fiat = fmtUnitFiat(n, currency === 'eth' ? 'usd' : currency);
    return fiat ? `≈ ${fiat}` : '';
  }
  const eth = toEthAmount(n, unit);
  return eth != null ? `≈ ${fmtEth(eth)}` : '';
}
// Options for a price-unit selector: ETH always; fiats only when a rate is live.
function unitOptions(unit) {
  const units = fiatReady() ? ['eth', ...CURRENCIES.filter(u => u !== 'eth')] : ['eth'];
  return units.map(u => `<option value="${u}" ${unit === u ? 'selected' : ''}>${u === 'eth' ? 'ETH' : u.toUpperCase()}</option>`).join('');
}

// Drop a stale persisted fiat unit back to ETH if no rate is available.
function normSellUnit() { if (!fiatReady() && sellUnit !== 'eth') sellUnit = 'eth'; return sellUnit; }
function sellPriceToEth(raw) { return unitPriceToEth(raw, sellUnit); }
// ETH value of the current input (string; '' if blank/invalid) — feeds the LAND net hint.
function sellEthFromInput(raw) { const r = sellPriceToEth(raw); return r.ok ? r.eth : ''; }
function sellConvHtml(raw) { return unitConvHtml(raw, sellUnit); }
function sellUnitOptions() { return unitOptions(sellUnit); }

// Make-offer wrappers (mirror the Sell ones, pinned to offerUnit).
function normOfferUnit() { if (!fiatReady() && offerUnit !== 'eth') offerUnit = 'eth'; return offerUnit; }
function offerConvHtml(raw) { return unitConvHtml(raw, offerUnit); }
function offerUnitOptions() { return unitOptions(offerUnit); }

// Resolve a typed offer price into the {currency, price} the offer endpoints expect — the
// mirror of sellPricePayload. USDC is entered directly in dollars; ETH runs through the unit
// conversion. (LAND ETH offers settle in WETH on-chain, but the buyer still types plain ETH.)
function offerPricePayload(raw) {
  if (offerCurrency === 'usdc') {
    const s = String(raw || '').trim().replace(',', '.');
    if (!/^\d{1,9}(\.\d{1,6})?$/.test(s) || !(parseFloat(s) > 0)) return { ok: false, msg: t('trade.err.badPrice') };
    return { ok: true, currency: 'usdc', price: s };
  }
  const conv = unitPriceToEth(raw, offerUnit);
  return conv.ok ? { ok: true, currency: 'eth', price: conv.eth } : conv;
}
// Compact "OFFER IN ETH | USDC" segmented picker for the offer forms (shares offerCurrency).
function offerCurrencyPickerHtml() {
  const curs = offerCurrencies();
  if (curs.length < 2) return ''; // a one-option picker is a dead control, not a choice
  return `<div class="seg trade-cur-seg trade-offer-cur" role="tablist" aria-label="${esc(t('trade.sell.currency'))}">
    ${curs.map(c => `<button type="button" role="tab" class="seg-btn ${offerCurrency === c ? 'is-active' : ''}"
      aria-selected="${offerCurrency === c}" data-act="offer-cur" data-cur="${c}">${esc(CUR_SYM[c])}</button>`).join('')}
  </div>`;
}
// Currency-aware offer amount/line — reuses the listing formatters by shaping the offer row
// into a listing-like object (offers carry currency + priceAmt/netAmt + priceUsd/netUsd +
// an ETH-equivalent). Falls back to ETH for untagged/legacy rows.
const offerAsListing = (o, useNet) => ({ currency: o.currency, totalAmt: useNet ? (o.netAmt ?? o.netEth) : (o.priceAmt ?? o.priceEth), totalEth: useNet ? o.netEth : o.priceEth, priceUsd: useNet ? o.netUsd : o.priceUsd });
const fmtOfferLine = o => (o.currency ? fmtListingLine(offerAsListing(o, false)) : fmtEthFiat(o.priceEth));
const fmtOfferNetLine = o => (o.currency ? fmtListingLine(offerAsListing(o, true)) : fmtEthFiat(o.netEth));

// --- Known wallet bugs ---
async function detectWalletBug() {
  if (!eth()) return;
  try {
    const v = String(await eth().request({ method: 'web3_clientVersion' }) || '');
    setWalletClient(v);
    const m = v.match(/MetaMask\/v?(\d+)\.(\d+)\.(\d+)/i);
    if (m) {
      const ver = [Number(m[1]), Number(m[2]), Number(m[3])];
      // True when ver >= the given [major, minor, patch], compared part-by-part.
      const atLeast = t => ver[0] !== t[0] ? ver[0] > t[0]
                         : ver[1] !== t[1] ? ver[1] > t[1]
                         : ver[2] >= t[2];
      if (atLeast([13, 33, 0]) && !atLeast([13, 35, 1])) setMmBuggyVersion(ver.join('.'));
    }
  } catch { /* harmless — no warning then */ }
  patchWalletNotice();
}
function mmWarnDismissed() {
  try { return localStorage.getItem('hcc-mmwarn-' + mmBuggyVersion) === '1'; } catch { return false; }
}
function walletNoticeHtml() {
  if (!mmBuggyVersion || mmWarnDismissed()) return '';
  return `
    <div class="trade-mmwarn" role="note">
      <span aria-hidden="true">${ico('alert', 17)}</span>
      <span>${esc(t('trade.mmbug.notice').replace('{v}', mmBuggyVersion))}</span>
      ${tipHtml('trade.mmbug.detail')}
      <button class="trade-bridgebar-x" data-act="mmwarn-dismiss" type="button" aria-label="${esc(t('trade.bridgebar.dismiss'))}">×</button>
    </div>`;
}
function patchWalletNotice() {
  const el = root()?.querySelector('#trade-mmwarn-slot');
  if (el) el.innerHTML = walletNoticeHtml();
}

// --- Degraded-market banner ---------------------------------------------------
// Shown when the market behind the ACTIVE collection can't be reached. Deliberately not
// dismissable: unlike the MetaMask notice, hiding this one would leave the user looking at
// prices that may already be gone, with no clue that they're frozen.
function fmtAge(ms) {
  if (!Number.isFinite(ms)) return '';
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return t('trade.health.ageNow');
  if (mins < 60) return t('trade.health.ageMin').replace('{n}', String(mins));
  return t('trade.health.ageHr').replace('{n}', String(Math.floor(mins / 60)));
}

function oneDegradedBannerHtml(c, merged) {
  const h = hOf(c);
  // Nothing to say while we have never heard back ('live' by default), and nothing to say
  // while the server is merely retrying ('checking'). The banner is a claim that the market
  // is unreachable, so it only goes up once that is actually established.
  if (!h || h.state === 'live' || h.state === 'checking') return '';
  const down = h.state === 'down';
  // The other market's state, so the banner can point at something that still works.
  const other = c === 'creatures' ? 'land' : 'creatures';
  const otherOk = (health[other]?.state ?? 'live') === 'live';
  // In the merged view you are already looking at the other market, so "switch to it" is
  // noise — but WHICH market has gone quiet is now the thing the banner has to say, because
  // half the grid is still filling normally.
  const lead = merged
    ? `<strong>${esc(t(down ? 'trade.health.all.down.h' : 'trade.health.all.degraded.h')
        .replace('{coll}', t(COLLECTIONS[c].labelKey)))}</strong>`
    : `<strong>${esc(t(skey(down ? 'trade.health.down.h' : 'trade.health.degraded.h', c)))}</strong>`;

  const age = h.ageMs != null ? fmtAge(h.ageMs) : '';
  return `
    <div class="trade-degraded ${down ? 'is-down' : 'is-stale'}" role="status" aria-live="polite">
      <span aria-hidden="true">${down ? ico('alert', 17) : ico('pause', 17)}</span>
      <div class="trade-degraded-body">
        ${lead}
        <span>${esc(t(skey(down ? 'trade.health.down.p' : 'trade.health.degraded.p', c)))}</span>
        ${!down && age ? `<span class="trade-degraded-age">${esc(t('trade.health.degraded.age').replace('{t}', age))}</span>` : ''}
        ${merged
          ? `<span>${esc(t('trade.health.all.otherOk').replace('{coll}', t(COLLECTIONS[other].labelKey)))}</span>`
          : (otherOk ? `<span>${esc(t(skey('trade.health.otherOk', c)))}</span>` : '')}
      </div>
      ${tipHtml(skey('trade.health.detail', c))}
      ${!merged && otherOk ? `<button class="trade-degraded-switch" data-act="coll" data-coll="${esc(other)}" type="button">${esc(t(skey('trade.health.switch', c)))}</button>` : ''}
      <button class="trade-degraded-retry" data-act="health-retry" type="button">${esc(t('trade.health.retryBtn'))}</button>
    </div>`;
}

// One banner per market in view: in All mode a LAND outage must be sayable over a grid whose
// Creature half is arriving perfectly well, rather than blanking the lot or saying nothing.
function degradedBannerHtml() {
  const merged = allMode();
  return scopeColls().map(c => oneDegradedBannerHtml(c, merged)).join('');
}
function patchDegradedBanner() {
  const el = root()?.querySelector('#trade-degraded-slot');
  if (el) el.innerHTML = degradedBannerHtml();
  applyTradingPause();
}

// Disable every marketplace-write control while this collection's upstream is down.
//
// Deliberately a single DOM sweep rather than a condition threaded through all ~13 render
// sites: those sites are spread across the file and several are re-rendered by targeted
// patch functions, so one missed spot silently re-enables a button on the next keystroke.
// One sweep, re-run after every patch, cannot miss a site.
//
// It only ever touches buttons whose data-act is in WRITE_ACTS, so bridging, gas assist,
// the on-ramp, cash-out, top-up and transfers all keep working. Those are exactly what a
// user stuck mid-flow needs during an outage.
function applyTradingPause() {
  const r = root();
  if (!r) return;
  const paused = tradingPaused();
  const reason = t(skey('trade.health.btnTitle'));
  r.querySelectorAll('[data-act]').forEach(el => {
    if (!WRITE_ACTS.has(el.dataset.act)) return;
    if (paused) {
      // Remember whether the control was already disabled for its own reason (busy, empty
      // selection), so un-pausing restores that state instead of blanket-enabling it.
      if (el.dataset.pausePrev == null) el.dataset.pausePrev = el.disabled ? '1' : '0';
      el.disabled = true;
      // A disabled button announces nothing but "dimmed" — say why, for screen readers too.
      el.setAttribute('title', reason);
      el.setAttribute('aria-label', reason);
    } else if (el.dataset.pausePrev != null) {
      el.disabled = el.dataset.pausePrev === '1';
      delete el.dataset.pausePrev;
      el.removeAttribute('title');
      el.removeAttribute('aria-label');
    }
  });
  // Submit buttons live inside forms and carry no data-act, so they need the same pass.
  r.querySelectorAll('form[data-writes] button[type="submit"]').forEach(btn => {
    if (paused) {
      if (btn.dataset.pausePrev == null) btn.dataset.pausePrev = btn.disabled ? '1' : '0';
      btn.disabled = true;
      btn.setAttribute('title', reason);
    } else if (btn.dataset.pausePrev != null) {
      btn.disabled = btn.dataset.pausePrev === '1';
      delete btn.dataset.pausePrev;
      btn.removeAttribute('title');
    }
  });
  // One inline line per open flow, using the status slots and the banana "not an error"
  // treatment that already exist.
  r.querySelectorAll('[data-pause-note]').forEach(el => {
    el.innerHTML = paused
      ? `<div class="trade-status is-warn">${esc(t(skey('trade.health.inline')))}</div>`
      : '';
  });
}


// --- Chain reads (through the wallet's provider) ---


// --- Wallet actions ---

// --- Wallet safety primer ---
// Shown ONCE, at the exact moment it matters: the first Connect click. The community
// is heavily targeted (Discord impersonation, phishing links, seed-phrase theft), so
// the primer is unskippable-but-once: four rules, then connect. The full content
// lives in Guides → Stay safe; the 🛡 pill by the tabs links there forever after.
const SAFETY_ACK = 'hcc-safety-ack';
let safetyOpen = false;
function safetyAcked() {
  try { return localStorage.getItem(SAFETY_ACK) === '1'; } catch { return true; }
}

// "30 seconds that protect your Creatures" — literally. The connect button unlocks
// after a real 30s, anchored to the FIRST time the primer was seen (persisted, so a
// refresh doesn't restart it, and time spent reading the full guide counts).
const SAFETY_T0 = 'hcc-safety-t0';
const SAFETY_WAIT_MS = 30 * 1000; // tune here if 30s proves too much friction
let safetyT0Mem = null;
let safetyTimer = null;
function safetyT0() {
  try {
    let v = Number(localStorage.getItem(SAFETY_T0)) || 0;
    if (!v) { v = Date.now(); localStorage.setItem(SAFETY_T0, String(v)); }
    return v;
  } catch {
    if (!safetyT0Mem) safetyT0Mem = Date.now();
    return safetyT0Mem;
  }
}
function safetyRemainingMs() {
  return Math.max(0, safetyT0() + SAFETY_WAIT_MS - Date.now());
}
function startSafetyTicker() {
  if (safetyTimer) return;
  safetyTimer = setInterval(() => {
    if (!safetyOpen || !root()) { clearInterval(safetyTimer); safetyTimer = null; return; }
    const rem = safetyRemainingMs();
    const bar = root().querySelector('#trade-safety-bar');
    if (bar) bar.style.width = `${Math.min(100, ((SAFETY_WAIT_MS - rem) / SAFETY_WAIT_MS) * 100)}%`;
    const btn = root().querySelector('#trade-safety-ok');
    if (!btn) return;
    if (rem > 0) {
      btn.disabled = true;
      btn.textContent = `${t('trade.safety.ok')} · ${Math.ceil(rem / 1000)}s`;
    } else {
      btn.disabled = false;
      btn.textContent = t('trade.safety.ok');
      clearInterval(safetyTimer); safetyTimer = null;
    }
  }, 250);
}
function safetyHtml() {
  if (!safetyOpen) return '';
  const RULES = [['shield', 1], ['chat', 2], ['search', 3], ['chain', 4]].map(([art, i], idx) => `
    <li style="--i:${idx}">
      <span class="trade-safety-ico" aria-hidden="true">${ico(art, 24)}</span>
      <div><b>${esc(t(`trade.safety.r${i}h`))}</b><p>${esc(t(`trade.safety.r${i}p`))}</p></div>
    </li>`).join('');
  return `
    <div class="trade-modal trade-safety" role="dialog" aria-modal="true" aria-label="${esc(t('trade.safety.aria'))}">
      <div class="trade-modal-backdrop" data-act="safety-close"></div>
      <div class="trade-safety-card">
        <span class="apply-pill">${esc(t('trade.safety.badge'))}</span>
        <h3 class="trade-safety-h">${esc(t('trade.safety.h'))}</h3>
        <p class="trade-safety-p">${esc(t('trade.safety.p'))}</p>
        <ul class="trade-safety-rules">${RULES}</ul>
        <div class="trade-safety-track" aria-hidden="true"><div class="trade-safety-barfill" id="trade-safety-bar" style="width:${Math.min(100, ((SAFETY_WAIT_MS - safetyRemainingMs()) / SAFETY_WAIT_MS) * 100)}%"></div></div>
        <div class="trade-safety-actions">
          <button class="apply-btn-ghost" data-act="safety-guide" type="button">${esc(t('trade.safety.guide'))}</button>
          <button class="trade-send trade-safety-ok" id="trade-safety-ok" data-act="safety-ack" type="button" ${safetyRemainingMs() > 0 ? 'disabled' : ''}>
            ${esc(t('trade.safety.ok'))}${safetyRemainingMs() > 0 ? ` · ${Math.ceil(safetyRemainingMs() / 1000)}s` : ''}</button>
        </div>
        <p class="trade-safety-foot">${esc(t('trade.safety.foot'))}</p>
      </div>
    </div>`;
}
function openSafetyGuide() {
  safetyOpen = false;
  render();
  // Static elements wired by app.js — programmatic clicks reuse its tab plumbing.
  document.getElementById('tab-guides')?.click();
  document.querySelector('[data-subtab="safety"]')?.click();
}

// Which overlays still lock page scroll. Add funds and Cash out used to be here; they are
// pages now, and a page that locks the scroll behind it is just a broken page.
function syncTradeModalClass() {
  document.body.classList.toggle('trade-modal-open', !!modalToken || !!pendingAccept);
}

async function connect() {
  if (!eth() || busy) return;
  if (!safetyAcked()) { safetyOpen = true; render(); startSafetyTicker(); return; }
  setBusy(true); render();
  try {
    const accounts = await eth().request({ method: 'eth_requestAccounts' });
    setAccount((accounts[0] || '').toLowerCase() || null);
    setChainId(await eth().request({ method: 'eth_chainId' }));
    // Land them on whatever chain the active collection needs (zkEVM for Creatures,
    // Ethereum for LAND) — not always zkEVM, or connecting on the LAND tab misfires.
    // In the merged view both chains are valid, so the collection moves to the wallet
    // instead: a member already on Ethereum has not asked to be dragged to zkEVM.
    syncCollToChain();
    if (account && !onRightChain()) await switchToChain(C().chainHex);
  } catch (err) {
    console.error('Wallet connect failed:', err);
    setPendingFlash(friendlyError(err));
  } finally { setBusy(false); render(); }
}

// Re-open MetaMask's account picker so the user can switch to — or newly connect —
// another of their accounts. MetaMask never lets a dapp enumerate every account or set
// the active one directly; this permission prompt is the supported path. The user's pick
// normally arrives via the `accountsChanged` handler, but some builds resolve the prompt
// without firing it when the active account is unchanged, so we re-read to stay truthful.
async function switchAccount() {
  if (!eth() || busy) return;
  if (!account) return connect();
  setBusy(true); render();
  try {
    await eth().request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
    const accs = (await eth().request({ method: 'eth_accounts' })) || [];
    const next = (accs[0] || '').toLowerCase() || null;
    if (next && next !== account) { setAccount(next); resetSellerState(); }
  } catch (err) {
    // 4001 = user dismissed the picker — a no-op, not something to surface.
    if (err?.code !== 4001) { console.error('Account switch failed:', err); setPendingFlash(friendlyError(err)); }
  } finally { setBusy(false); render(); }
}



async function switchNetwork(btn) {
  if (busy) return;
  setBusy(true);
  if (btn) { btn.disabled = true; btn.textContent = t('trade.net.switching'); }
  try { await switchToChain(C().chainHex); setPendingFlash(null); }
  catch (err) { console.error('Network switch failed:', err); setPendingFlash(friendlyError(err)); }
  finally { setBusy(false); render(); }
}

// Proactively move the wallet to the chain the active collection needs, at the moments
// the user clearly wants it (connect, Creatures⟷LAND toggle). A decline is SILENT — the
// "wrong network" pill stays as the manual fallback. We never trigger this passively
// (page load, a switch the user made in MetaMask), so there's no surprise popup or loop.
async function autoSwitchNetwork() {
  if (!account || onRightChain() || busy) return;
  setBusy(true);
  let switched = false;
  try { await switchToChain(C().chainHex); switched = true; }
  catch (err) { console.error('Auto network switch declined:', err); /* pill remains */ }
  finally { setBusy(false); }
  if (!switched) return; // declined — the view already shows the wrong-network pill
  // The chain settled under an already-rendered view. Patch only what the chain touches
  // — wallet bar, the sell/transfer network gates, the seller loads those gates blocked —
  // instead of a full re-render (the second whole-panel blink on collection switches).
  patchWalletBar();
  patchSellView();
  patchTransferView();
  maybeLoadSeller();
}

// Repaint just the wallet bar (network pill, balances, action pills) in place.
/**
 * Both chains' balances, grouped by collection and marked with each collection's own brand
 * mark. Seeded from the last-known values so a repaint never flashes em-dashes over figures
 * we already have; refreshAllBalances() overwrites them a moment later.
 */
function allBalsHtml() {
  const seed = allBalCache.get(account) || {};
  // The group's title has to cover the whole group, not just the count: two "ETH" figures on
  // two different chains sit side by side here, and the brand mark is the only other thing
  // saying which is which.
  const group = (c, rows) => `<span class="trade-bar-group is-${esc(c)}" title="${esc(t(c === 'land' ? 'trade.balance.groupLand' : 'trade.balance.groupCreatures'))}">
    <img class="trade-bal-ico" src="${COLL_ICONS[c]}" alt="" aria-hidden="true" />${rows}</span>`;
  return group('creatures',
    `<b id="trade-bal">${esc(seed.cCount ?? '—')}</b>
     <span class="trade-bar-bal">ETH <b id="trade-bal-eth">${esc(seed.cEth ?? '—')}</b></span>
     <span class="trade-bar-bal">IMX <b id="trade-bal-imx">${esc(seed.imx ?? '—')}</b></span>`)
    + group('land',
      `<b id="trade-bal-land">${esc(seed.lCount ?? '—')}</b>
       <span class="trade-bar-bal">ETH <b id="trade-bal-land-eth">${esc(seed.lEth ?? '—')}</b></span>`);
}

function patchWalletBar() {
  const bar = root()?.querySelector('.trade-command .trade-bar');
  if (bar) bar.outerHTML = walletBarHtml();
  if (account && (allMode() || coll === 'land' || onZk())) refreshBalance();
}

async function sendTransfer(contract, tokenId, to) {
  const data = SEL_SAFE_TRANSFER + word(account) + word(to) + word(tokenId);
  return eth().request({ method: 'eth_sendTransaction', params: [{ from: account, to: contract, data }] });
}

// --- Browse ---
// Both Creatures and LAND use the faceted offset-paged browse below.
function loadListings(reset = true) { return loadBrowse(reset); }

// Faceted explorer feed (Creatures and LAND): the server filters/sorts its full
// snapshot, so a "page" is an offset into the current filtered set. A request id
// guards against a slow stale response landing after the user already changed filters.
// `quiet` is a background re-poll (used while the server is still cataloguing): it refreshes
// state without clearing the grid or flashing the loading skeleton, so filters fill in on
// their own when the catalogue lands — no jank, no manual refresh.
async function loadBrowse(reset = true, quiet = false) {
  if (!reset && (!browseHasMore || listingsLoading)) return;
  const page = reset ? 0 : browsePage + 1;
  // NOT `listings = []`: the tiles on screen are the last true answer, and clearing them
  // here dropped the grid to eight skeletons for the length of the request. The page height
  // collapsed with them and took the scroll position along, which is what made picking a
  // trait feel like the whole page had reset. They're replaced when the new rows land.
  if (reset && !quiet) { browsePage = 0; browseHasMore = false; listingsError = false; }
  const rid = ++browseReqId;
  // Typing in the search box fires a request every 300ms. The request id already stopped a
  // superseded response from painting, but the browser still downloaded the whole body
  // first — so drop the connection as well.
  browseAbort?.abort();
  const ctl = new AbortController();
  browseAbort = ctl;
  clearTimeout(browseIndexTimer); // a fresh request supersedes any pending poll
  const hadFilters = fltActive(); // captured at request time, applied at response time
  const ds = browseDataset();
  const reqColl = coll; // captured at send time, so a late response can't paint the wrong tab
  let added = null;     // rows this page added, when it was a "load more" rather than a reset
  if (!quiet) {
    listingsLoading = true;
    // Dim what's there; only paint skeletons when there's genuinely nothing to dim.
    if (reset) { if (listings.length) setFeedBusy(true); else patchGrid(); }
    else patchLoadMore();
    patchFilters();
  }
  try {
    const qs = browseQuery(page);
    const res = await fetch(`${ds.api}${qs ? '?' + qs : ''}`, { headers: { Accept: 'application/json' }, signal: ctl.signal });
    // A 503 still carries a health envelope, so parse before deciding.
    const data = await res.json().catch(() => null);
    applyHealthEnvelope(data, reqColl);
    if (!res.ok) throw new Error('http ' + res.status);
    if (rid !== browseReqId || ds.api !== browseDataset().api) return; // superseded — newer request (or view) owns the grid
    if (data.ethUsd != null) setEthUsd(data.ethUsd);
    if (data.fxRates) setFxRates(data.fxRates);
    if (data.feeBps != null) setFeeBps(data.feeBps);
    if (data.landBook != null) setLandBook(data.landBook);
    const fresh = data.items || [];
    // Only the rows this page added; the finally block appends them rather than rebuilding
    // every tile already on screen.
    if (!reset) added = fresh;
    listings = reset ? fresh : listings.concat(fresh);
    browsePage = data.page ?? page;
    browseHasMore = !!data.hasMore;
    browseTotal = data.total ?? null;
    browseListedTotal = data.listedTotal ?? null;
    browseCollectionTotal = data.collectionTotal ?? browseCollectionTotal;
    browseScope = data.scope || 'listed';
    browseIndexing = !!data.indexing;
    browseTruncated = !!data.truncated;
    browseOwner = data.owner || null;
    browseOwnedTotal = data.ownedTotal ?? null;
    browseOwnerProfile = data.ownerProfile || null;
    browseHadFilters = hadFilters;
    if (data.facets) browseFacets = data.facets;
    if (data.priceRange) browsePriceRange = data.priceRange;
    // A profile-username match defaults to their WHOLE collection ("show all their NFTs"),
    // so flip to scope=all once per query, then let the toggle take over. Guard by query
    // string so it never loops (the reloaded 'all' response no longer trips the condition).
    if (browseOwnerProfile && flt.scope !== 'all' && browseProfileExpandedFor !== flt.q) {
      browseProfileExpandedFor = flt.q;
      flt.scope = 'all';
      patchFilters();
      loadBrowse(true);
      return;
    }
  } catch (err) {
    if (err?.name === 'AbortError') return; // superseded on purpose — not a failure
    if (rid !== browseReqId) return;
    console.error('Browse load failed:', err);
    // Rows kept through the request are now stale AND unexplained — drop them so the error
    // state and its retry button are what the member actually sees.
    if (reset && !quiet) { listings = []; listingsError = true; }
  } finally {
    if (rid === browseReqId) {
      listingsLoading = false;
      setFeedBusy(false);
      if (!added || !appendTiles('#trade-grid', '#trade-loadmore', added, tileHtml, loadMoreHtml, 'trade-tile')) patchGrid();
      patchFilters();
      // Still cataloguing? The trait facets (and the full "All" set) aren't ready yet —
      // poll quietly until they land so the UI completes itself. Scoped to this dataset
      // so switching collections doesn't keep it alive.
      if (browseIndexing) browseIndexTimer = setTimeout(() => {
        if (browseDataset().api === ds.api) loadBrowse(true, true);
      }, 5000);
    }
  }
}

// The filter bar is shared by Buy and Sales History, so a filter change reloads whichever
// feed is on screen — the sold set on the Sales tab, the listings otherwise.
function reloadActiveFeed(reset = true) {
  return tradeTab === 'sales' ? loadSales(reset) : loadBrowse(reset);
}

// Re-fetch from page 0 after any filter change, debounced for typed input — every
// keystroke must not become a request (and the rate limiter agrees).
function applyFilters(debounceMs = 0) {
  clearTimeout(fltDebounce);
  if (!debounceMs) { patchFilters(); reloadActiveFeed(true); return; }
  patchFilters();
  fltDebounce = setTimeout(() => reloadActiveFeed(true), debounceMs);
}

function skeletons(n) {
  // The sentence sits out of the grid's flow, so the tiles keep their columns.
  return skSay(t('trade.browse.loadingMore')) + Array.from({ length: n }, (_, k) => {
    const i = Math.floor(k / 4) + (k % 4);   // a diagonal wave across the rows
    return `<div class="trade-tile trade-skel" aria-hidden="true" style="animation-delay:${k * 45}ms">
      <div class="trade-tile-media">${sk('100%', '100%', { i, cls: 'is-fill' })}</div>
      <div class="trade-tile-body">${sk('72%', 12, { i })}${sk('44%', 15, { i: i + 1 })}${sk('30%', 10, { i: i + 2 })}</div></div>`;
  }).join('');
}

function rarityChip(rarity) {
  return rarity ? `<span class="trade-rar" data-r="${esc(String(rarity).toLowerCase())}">${esc(rarity)}</span>` : '';
}
function rankChip(rank) {
  return rank != null ? `<span class="trade-rank" title="${esc(t('trade.filter.rankAria'))}">#${esc(String(rank))}</span>` : '';
}

// --- Listing currency (ETH + USDC on zkEVM) -------------------------------------------
// A listing carries its own `currency` ('eth'|'usdc') + native `priceAmt`/`totalAmt` + an
// all-in `priceUsd`. These helpers show the NATIVE price plus a secondary estimate in the
// user's chosen display currency, and degrade to the old ETH-only path for rows without a
// currency tag (LAND parcels, older cached rows).
// IMX is here to be READ, not offered: it never appears in LISTING_CURRENCIES because we
// broker ETH and USDC only. A Creature can still be sold for IMX on another marketplace,
// and Sales History shows those trades — so the symbol has to exist, or the fallback below
// would label them ETH and read a 1,080 IMX sale as a $2.9m one.
const CUR_SYM = { eth: 'ETH', usdc: 'USDC', imx: 'IMX' };
const LISTING_CURRENCIES = ['eth', 'usdc']; // seller's choice of listing denomination
// Is our own LAND book taking listings? Comes from the browse payload (server.js reads
// LAND_BOOK), because it decides two things the sell form can't guess: whether USDC is on
// the table at all, and whether the seller gets a choice of where to list.
let landBookOn = false;
const setLandBook = on => { landBookOn = !!on; };
// LAND used to be ETH-only here: OpenSea settles an Ethereum listing in ETH/WETH and rejects
// a USDC one at create time, AFTER the seller has signed. Our own book has no such rule, so a
// dollar price is offered again the moment that book is up — it just can't also go to OpenSea.
// Offers are still OpenSea's, and still ETH-only (see offerCurrencies).
const sellCurrencies = () => (coll === 'land' ? (landBookOn ? LISTING_CURRENCIES : ['eth']) : LISTING_CURRENCIES);
// Where a new LAND listing goes. 'both' is the default: OpenSea keeps the parcel visible to
// every aggregator, and the house order is fillable here without their 1%.
let sellDest = 'both';
const setSellDest = d => { sellDest = ['both', 'book', 'opensea'].includes(d) ? d : 'both'; };
// USDC can only live in our book, so picking dollars settles the question of where it goes.
const effectiveSellDest = () => (coll !== 'land' ? 'opensea'
  : !landBookOn ? 'opensea'
  : sellCurrency === 'usdc' ? 'book'
  : sellDest);
// Offers are the same story: OpenSea refuses a USDC offer on Ethereum too ("not supported for
// offers on this chain"), and on that path the bidder has already paid mainnet gas for the
// conduit approval before the create fails. Creature offers (Immutable zkEVM) are unaffected.
const offerCurrencies = () => (coll === 'land' ? ['eth'] : LISTING_CURRENCIES);
function fmtListingAmt(it) {
  const cur = it.currency || 'eth';
  const amt = it.totalAmt ?? it.priceAmt ?? it.totalEth ?? it.priceEth;
  const n = Number(amt);
  if (!Number.isFinite(n)) return '—';
  // ETH prices need four places to say anything; a USDC or IMX amount runs to hundreds or
  // thousands, where four places are just noise.
  return `${n.toLocaleString(undefined, { maximumFractionDigits: cur === 'eth' ? 4 : 2 })} ${CUR_SYM[cur] || 'ETH'}`;
}
function fmtListingFiat(it) {
  if (it.currency && it.priceUsd != null) {
    // Showing prices in ETH: a USDC listing gets its ETH-equivalent as the secondary (when we
    // know it — some light surfaces like My Listings carry no rate), an ETH listing needs none.
    if (currency === 'eth') return it.currency === 'eth' || it.totalEth == null ? '' : `≈ ${fmtEth(it.totalEth)}`;
    const rate = currency === 'usd' ? 1 : fxRates[currency];
    if (rate == null) return '';
    const val = it.priceUsd * rate;
    try { return `≈ ${new Intl.NumberFormat(undefined, { style: 'currency', currency: currency.toUpperCase(), maximumFractionDigits: 0 }).format(val)}`; }
    catch { return `≈ ${Math.round(val).toLocaleString()} ${currency.toUpperCase()}`; }
  }
  return fmtFiat(it.totalEth ?? it.priceEth); // legacy / LAND rows (ETH-only)
}
// "0.15 ETH (≈ $282)" / "250 USDC (≈ $250)" — one-line native + estimate, for compact rows.
function fmtListingLine(it) {
  const fiat = fmtListingFiat(it);
  return fiat ? `${fmtListingAmt(it)} (${fiat})` : fmtListingAmt(it);
}

// The two sides of a listing's price, for a seller who needs to see both.
//
// On Creatures the fees (5% creator royalty + Immutable's 2% protocol fee) are added ON TOP
// of the ask: the seller keeps every coin they typed and the buyer pays ~7% more. That gap is
// the whole reason this exists — the browse grid has always quoted the buyer's price while
// the seller's own card quoted the ask, and nothing on screen said they were different
// numbers for the same listing. LAND is the mirror image: OpenSea takes its 1% and the 5%
// royalty OUT of the sale price, so there the ask IS what a buyer pays and the seller nets
// less. Hence one helper per direction rather than a single "fee" number.
//
// Both project from a rate, so they are only for a price that is still being typed. A listing
// that already exists carries its own exact fees on the order, and the server sends those as
// `totalAmt`/`netAmt` — always prefer those (an order made on another marketplace pays an
// extra 1% ecosystem fee that no rate of ours knows about).
const payerAmt  = amt => (coll === 'land' || !(amt > 0) ? amt : amt * (1 + feeBps / 10000));
// What a LAND seller keeps depends on which book the order is in: 6% off an OpenSea order
// (their 1% plus the 5% royalty), 5% off one kept here.
const landFeePctFor = source => (source === 'book' ? 5 : 6);
// For a price still being TYPED, the book is whatever the form is pointed at. A cross-listing
// is quoted at the OpenSea rate, the worse of the two, so the figure is never a promise we
// might undershoot. An order that already EXISTS must be read from its own `source` instead
// (see listingNet) — reading the form there would quote a live listing at another book's rate.
const landFeePct = () => (effectiveSellDest() === 'book' ? 5 : 6);
const sellerAmt = (amt, pct) => (coll === 'land' && amt > 0 ? amt * (1 - (pct ?? landFeePct()) / 100) : amt);
// Fee rate as a display percentage ("7", "6", "5") for the hint copy.
const feePctStr = pct => (coll === 'land' ? String(pct ?? landFeePct()) : String(Math.round(feeBps / 100)));

// Which collection a tile belongs to, worn on the tile. Only in the merged grid: with one
// collection on screen the badge would repeat the switcher above it on every card.
function collBadgeHtml(c) {
  if (!allMode()) return '';
  return `<span class="trade-tile-coll is-${esc(c)}">${collIco(c)}<span>${esc(t(COLLECTIONS[c].labelKey))}</span></span>`;
}

// Von Restorff: among a wall of look-alike tiles, the cheapest one in ETH gets a look of its
// own, so the best price on screen finds the eye instead of the other way round. One per
// grid, only among enough tiles for "lowest" to mean something, and never across the merged
// view, where a parcel and a Creature aren't priced against each other.
let lowestToken = null;
function findLowest() {
  lowestToken = null;
  if (allMode() || listings.length < 4) return;
  let best = null;
  for (const l of listings) {
    if (l.listed === false || l.priceEth == null || l.currency === 'usdc') continue;
    if (!best || Number(l.priceEth) < Number(best.priceEth)) best = l;
  }
  if (best) lowestToken = String(best.tokenId);
}

function tileHtml(it) {
  const c = rowColl(it);
  const lowest = lowestToken !== null && String(it.tokenId) === lowestToken && it.listed !== false;
  const unlisted = it.listed === false; // scope=all rows; LAND/listed rows lack the flag
  const fiat = unlisted ? '' : fmtListingFiat(it);
  // LAND tiles show the parcel's slime pet (plot art is in the modal); if the parcel
  // has no pet (404) the delegated error handler swaps in the plot image.
  const pet = c === 'land' ? petUrl(it) : null;
  const src = pet || it.image;
  const fallback = pet && it.image ? ` data-fallback="${esc(it.image)}"` : '';
  const img = src
    ? `<img class="trade-tile-img ${pet ? 'is-pet' : ''}" src="${esc(src)}"${fallback} alt="" loading="lazy" />`
    : `<div class="trade-tile-img trade-tile-noimg" aria-hidden="true">${ico(c === 'land' ? 'map' : 'paw', 40)}</div>`;
  const price = unlisted
    ? `<span class="trade-tile-price is-unlisted">${esc(t('trade.filter.unlisted'))}</span>`
    : `<span class="trade-tile-price ${it.currency === 'usdc' ? 'is-usdc' : ''}">${esc(fmtListingAmt(it))}</span>`;
  // LAND: one card is a parcel, shown via its slime — lead with the slime's nickname,
  // with the parcel coordinates (the asset you're buying) as the subtitle.
  const sub = c === 'land' && it.slimeName && it.parcelName
    ? `<span class="trade-tile-sub">${esc(it.parcelName)}</span>` : '';
  return `
    <button class="trade-tile${lowest ? ' is-standout' : ''}" type="button" data-act="open" data-token="${esc(it.tokenId)}" data-coll="${esc(c)}">
      <div class="trade-tile-media">${img}${collBadgeHtml(c)}${rankChip(it.rank)}${rarityChip(it.rarity)}${unlisted ? '' : sourceChipHtml(it)}</div>
      <div class="trade-tile-body">
        <span class="trade-tile-name">${esc(it.name)}</span>
        ${sub}
        ${price}${lowest ? `<span class="trade-tile-lowest">${esc(t('trade.tile.lowest'))}</span>` : ''}
        ${fiat ? `<span class="trade-tile-usd">${esc(fiat)}</span>` : ''}
      </div>
    </button>`;
}

function gridInnerHtml() {
  if (listingsLoading && !listings.length) return skeletons(8);
  if (listingsError && !listings.length) {
    return `<div class="trade-grid-state"><p>${esc(t('trade.browse.error'))}</p>
      <button class="apply-btn-ghost" data-act="retry" type="button">${esc(t('trade.browse.retry'))}</button></div>`;
  }
  if (!listings.length) {
    // Slime catalogue still sweeping Highrise — say so rather than "nothing here".
    if (isBrowseView() && browseIndexing) {
      return `<div class="trade-grid-state"><span class="trade-mini-spin" aria-hidden="true"></span><p>${esc(t(browseDataset().indexing))}</p></div>`;
    }
    // A resolved wallet with nothing to show: either it holds none of this collection, or
    // the extra filters emptied its holdings — say which, and offer the matching way out.
    if (isBrowseView() && browseOwner) {
      const noun = t(allMode() ? 'trade.wallet.nounAll' : coll === 'land' ? 'trade.wallet.nounLand' : 'trade.wallet.noun');
      if (extraFiltersActive()) {
        return `<div class="trade-grid-state"><div class="trade-grid-state-ico" aria-hidden="true">${ico('search', 40)}</div><p>${esc(t(browseDataset().noMatch))}</p>
          <button class="apply-btn-ghost" data-act="flt-clear" type="button">${esc(t('trade.filter.clear'))}</button></div>`;
      }
      return `<div class="trade-grid-state"><div class="trade-grid-state-ico" aria-hidden="true">${ico('wallet', 40)}</div><p>${esc(t('trade.wallet.empty').replace('{noun}', noun))}</p>
        <button class="apply-btn-ghost" data-act="flt-rm" data-kind="q" type="button">${esc(t('trade.wallet.clear'))}</button></div>`;
    }
    if (isBrowseView() && fltActive()) {
      return `<div class="trade-grid-state"><div class="trade-grid-state-ico" aria-hidden="true">${ico('search', 40)}</div><p>${esc(t(browseDataset().noMatch))}</p>
        <button class="apply-btn-ghost" data-act="flt-clear" type="button">${esc(t('trade.filter.clear'))}</button></div>`;
    }
    return `<div class="trade-grid-state"><div class="trade-grid-state-ico" aria-hidden="true">${ico('bag', 40)}</div><p>${esc(t('trade.browse.empty'))}</p></div>`;
  }
  findLowest();
  return listings.map(it => tileHtml(it)).join('');
}

function loadMoreHtml() {
  const more = isBrowseView() ? browseHasMore : !!listingsCursor;
  if (!listings.length || !more) return '';
  return `<button class="apply-btn-ghost" data-act="loadmore" type="button" ${listingsLoading ? 'disabled' : ''}>${esc(listingsLoading ? t('trade.browse.loadingMore') : t('trade.browse.loadMore'))}</button>`;
}

function patchGrid() {
  const g = root()?.querySelector('#trade-grid');
  if (!g) return;
  g.classList.remove('is-busy');
  g.innerHTML = gridInnerHtml();
  patchLoadMore();
  staggerTiles();
}

// New tiles rise in one after another; tiles already on screen stay put through a repaint.
function staggerTiles() {
  const g = root()?.querySelector('#trade-grid');
  if (g && mo) mo.revealNew(g, '.trade-tile', el => `${el.dataset.coll}:${el.dataset.token}`, { id: 'trade-grid' });
}

// The "load more" button on its own. Its pending state is the only thing that changes when
// a next page is on the way, and repainting the grid for it would throw away the tiles the
// reader is looking at.
function patchLoadMore() {
  const lm = root()?.querySelector('#trade-loadmore');
  if (lm) lm.innerHTML = loadMoreHtml();
}

// "Load more" adds a page; it doesn't change the pages already on screen. Re-rendering the
// whole grid for it threw away every tile the reader was looking at and built it again,
// which re-decoded its image and replayed its entrance animation. Append instead, and fall
// back to a full render whenever the grid isn't currently a list of tiles (an empty state,
// an error card) or the rows arrived out of step.
function appendTiles(sel, moreSel, rows, render, moreHtml, rowClass) {
  const g = root()?.querySelector(sel);
  if (!g || !rows?.length || !g.firstElementChild?.classList.contains(rowClass)) return false;
  g.insertAdjacentHTML('beforeend', rows.map(render).join(''));
  const lm = root()?.querySelector(moreSel);
  if (lm) lm.innerHTML = moreHtml();
  // The new page rises in, card after card, under the ones already there.
  if (sel === '#trade-grid') staggerTiles();
  return true;
}

// --- Token detail modal ---

// The open modal's listing: the grid feed first, then the deep-link fallback (a token
// arriving via ?token= is often beyond the feed's first page, or newer than it).
function listingForToken(tokenId) {
  // In the merged grid a Creature and a parcel can share an id, so the row must match the
  // collection being acted on as well as the number.
  const same = l => String(l.tokenId) === String(tokenId) && (!l.coll || l.coll === coll);
  return listings.find(same) || (linkListing && same(linkListing) ? linkListing : null);
}

// --- The marketplace's addresses ---------------------------------------------------------
// Every view here is a place, so every view is a URL: /trade/sell, /trade/sales and the rest,
// alongside the two money views that already owned paths. That makes each one linkable,
// bookmarkable, reachable with the Back button, and — because the server stamps a head per
// path and lists them in the sitemap — findable from outside the site.
//
// What's a path and what's a query is the split between "which screen" and "what it's showing
// right now": the tab is the path, the collection and the open token are parameters, because
// they mean the same thing on every tab.
const TRADE_TAB_PATHS = new Set(['buy', 'sell', 'transfer', 'sales', 'dashboard']);

/** The path for a view. Buy is the marketplace's front door, so it answers at bare /trade. */
function tradePath(tab = tradeTab) {
  if (FUNDS_VIEWS.has(tab)) return `/trade/${tab}`;
  return TRADE_TAB_PATHS.has(tab) && tab !== 'buy' ? `/trade/${tab}` : '/trade';
}

/**
 * The whole address for the current view. One writer, so a tab click, a collection switch and
 * a token opening can't each invent their own version of it — which is how the money views'
 * path used to get overwritten by a bare '/trade'.
 *
 * A filter deep link (?t=Type:Value from the trait showcase) is carried through rather than
 * rebuilt: the filters are the reason that link was shared, and dropping them on the first
 * repaint would quietly undo it.
 */
function tradeUrl(tab = tradeTab) {
  const keep = new URLSearchParams(location.search);
  const p = new URLSearchParams();
  for (const v of keep.getAll('t')) p.append('t', v);
  if (keep.get('scope') === 'all') p.set('scope', 'all');
  // An open token names the collection it is in, never 'all': ids repeat across the two
  // collections, so `?coll=all&token=5` would be a link to either of two assets.
  const cv = modalToken ? coll : urlColl();
  if (cv !== 'creatures') p.set('coll', cv);
  if (modalToken) p.set('token', modalToken);
  const qs = p.toString();
  return tradePath(tab) + (qs ? `?${qs}` : '');
}

// Mirror the current view into the address bar. replaceState: opening a token, switching
// collection and repainting are all the same place seen differently, and none of them should
// cost a press of the Back button. Changing TAB does push — see openTradeTab.
function syncTradeUrl() {
  if (!appPath().startsWith('/trade')) return;
  const url = tradeUrl();
  if (appPath() + location.search !== url) history.replaceState(null, '', url);
}

// A slime's full detail (traits, rank, art) already rides in its browse row — the LAND
// token endpoint returns the PARCEL's metadata, not the slime — so shape the modal
// straight from the row, no fetch.
function slimeModalMeta(it) {
  if (!it) return null;
  return {
    isSlime: true,
    name: it.slimeName || it.parcelName,
    image: petUrl(it),
    attributes: Object.entries(it.traits || {}).map(([trait, value]) => ({ trait, value })),
    rank: it.rank,
    rankOf: browseCollectionTotal,
    coords: it.coords,
    parcelName: it.parcelName,
    // Listed parcels: the seller IS the current owner (you can't list what you don't
    // hold, and estate-locked parcels can't be listed). Unlisted parcels have no seller
    // here — openModal fills the owner in from the on-chain read.
    owner: it.seller || null,
  };
}
// Unlisted LAND has no seller in its browse row, so fetch the on-chain owner and patch
// it into the open modal. A nice-to-have — quietly do nothing if it fails or the user
// has already moved on to another token.
async function fetchLandOwner(tokenId) {
  try {
    const res = await fetch(`/api/market/land/token/${encodeURIComponent(tokenId)}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return;
    const data = await res.json();
    if (data.owner && modalMeta && !modalMeta.owner && String(modalToken) === String(tokenId)) {
      modalMeta.owner = data.owner;
      patchModal();
    }
  } catch { /* owner is optional detail — ignore */ }
}

// The wallet holding the open token: the token metadata's owner when we have it, else
// the listing's seller (you can't list what you don't hold).
function modalOwnerWallet() {
  const it = listingForToken(modalToken) || {};
  return modalMeta?.owner || it.seller || null;
}

async function maybeLoadHolderProfile(wallet) {
  const w = String(wallet || '').toLowerCase();
  if (!IS_ADDR.test(w) || holderProfileCache.has(w) || holderProfileLoading === w) return;
  holderProfileLoading = w;
  try {
    const res = await fetch(`/api/profile/by-wallet/${w}`, { headers: { Accept: 'application/json' } });
    holderProfileCache.set(w, res.ok ? ((await res.json()).profile || null) : null);
  } catch {
    holderProfileCache.set(w, null); // best-effort detail — never block the card
  } finally {
    holderProfileLoading = null;
  }
  // Still looking at the same wallet? Repaint so the card appears under the price.
  if (modalToken && String(modalOwnerWallet() || '').toLowerCase() === w) patchModal();
}

/**
 * Move the app onto `c` without disturbing the merged grid — the one thing the collection
 * switcher must NOT do here. Everything that signs reads the active collection, so opening a
 * tile in All mode has to set it first and move the wallet with it; the grid itself stays,
 * because the member never asked to leave it.
 */
/** In the merged view, point the acting collection at whatever chain the wallet is on. */
function syncCollToChain() {
  if (!browseAll || !chainId) return;
  const c = collForChainHex(chainId);
  if (c && c !== coll) { setColl(c); resetPriceGuide(); tokenOffers = null; resetSellerState(); }
}

function actOnColl(c) {
  if (!c || c === coll || !COLLECTIONS[c]) return;
  setColl(c);
  resetPriceGuide();  // LAND must never be priced off Creature comparables
  tokenOffers = null;
  resetSellerState();
  autoSwitchNetwork();
  patchWalletBar();
}

async function openModal(tokenId, itemColl, src = null) {
  if (allMode()) actOnColl(itemColl);
  modalToken = tokenId; modalMeta = null; modalLoading = true; buyState = null;
  tokenOffers = null;
  if (offerCtx === 'modal') { offerState = null; offerCtx = null; }
  acceptState = null;
  if (coll === 'creatures') loadTokenOffers(tokenId); // offers are Creatures-only for now
  syncTradeUrl();
  const slimeRow = coll === 'land' ? listingForToken(tokenId) : null;
  if (slimeRow) { // LAND detail is in the row — render immediately, no token fetch
    modalMeta = slimeModalMeta(slimeRow);
    modalLoading = false;
    openModalFrom(src);
    if (!modalMeta.owner) fetchLandOwner(tokenId); // unlisted parcel → fill owner from chain
    return;
  }
  openModalFrom(src);
  try {
    const res = await fetch(`${C().api}/token/${encodeURIComponent(tokenId)}`, { headers: { Accept: 'application/json' } });
    if (res.ok) modalMeta = await res.json();
  } catch (err) { console.error('Token detail failed:', err); }
  modalLoading = false;
  if (String(modalToken) === String(tokenId)) patchModal();
}
export function closeTradeModal() { closeModal(); }

function closeModal({ animate = true } = {}) {
  if (buyState && BUY_BUSY_PHASES.has(buyState.phase)) return; // don't lose an in-flight purchase
  const leaving = modalToken;
  const m = root()?.querySelector('#trade-modal');
  const art = m?.querySelector('.trade-modal-img');
  const card = m?.querySelector('.trade-modal-card');
  const tile = animate ? tileFor(leaving) : null;
  const shut = () => {
    modalToken = null; modalMeta = null; buyState = null;
    syncTradeUrl();
    patchModal();
  };
  // Closing runs the opening backwards: the sheet folds back into its tile and the
  // picture flies home. Only when that tile is still on screen to fly to.
  if (mo && tile && art && card) {
    mo.morph(shut, {
      kind: 'modal',
      share: [[card, 'trade-card'], [art, 'trade-art']],
      to: () => [[tile, 'trade-card'], [tile.querySelector('.trade-tile-img'), 'trade-art']],
    });
    return;
  }
  shut();
}

// The grid tile showing a token, if it's on screen right now (a tile scrolled out of view
// is nowhere to fly to).
function tileFor(tokenId) {
  if (tokenId == null) return null;
  const tile = [...(root()?.querySelectorAll('#trade-grid .trade-tile') || [])]
    .find(el => String(el.dataset.token) === String(tokenId));
  if (!tile) return null;
  const r = tile.getBoundingClientRect();
  return r.bottom > 0 && r.top < innerHeight ? tile : null;
}

// The first paint of the detail view. Opened from a tile, the tile itself becomes the
// sheet and its picture flies into the big frame (shared element transition). Without the
// View Transitions API the sheet grows out of the point you tapped instead.
function openModalFrom(src) {
  const m = root()?.querySelector('#trade-modal');
  const wasOpen = m && !m.hidden;
  const card = () => m?.querySelector('.trade-modal-card');
  const tile = src?.closest?.('.trade-tile');
  if (!mo || !m || wasOpen) { patchModal(); return; }
  if (tile) {
    const vt = mo.morph(() => { patchModal(); card()?.classList.add('is-settled'); }, {
      kind: 'modal',
      share: [[tile, 'trade-card'], [tile.querySelector('.trade-tile-img'), 'trade-art']],
      to: () => [[card(), 'trade-card'], [m.querySelector('.trade-modal-img'), 'trade-art']],
    });
    if (vt) return;
    // No transition ran (no API, reduced motion, hidden tab): the update already did.
    card()?.classList.remove('is-settled');
  } else {
    patchModal();
  }
  if (!matchMedia('(max-width: 620px)').matches && card()) {
    card().classList.add('is-settled');
    mo.growFrom(card(), tile || null);
  }
}

// On a phone the detail view is a bottom sheet: drag it down, or flick it, to close. Bound
// again whenever a full render replaces the modal element.
function bindModalSheet() {
  const card = root()?.querySelector('#trade-modal .trade-modal-card');
  if (!mo || !card || card.dataset.sheet) return;
  card.dataset.sheet = '1';
  mo.sheet(card, {
    dir: 'down',
    enabled: () => matchMedia('(max-width: 620px)').matches && !(buyState && BUY_BUSY_PHASES.has(buyState.phase)),
    onClose: () => closeModal({ animate: false }),
  });
}

// Resolve the listing for a deep-linked token the grid feed doesn't have. Creatures
// get an exact-token endpoint backed by the full listing snapshot; LAND walks its
// cursor feed (the collection's active listings span only a few pages).
async function fetchListingFor(tokenId) {
  try {
    if (coll === 'creatures') {
      const res = await fetch(`/api/market/creatures/listing/${encodeURIComponent(tokenId)}`, { headers: { Accept: 'application/json' } });
      return res.ok ? (await res.json()).listing || null : null;
    }
    let cursor = '';
    for (let page = 0; page < 5; page++) {
      const url = `${C().api}/listings${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) return null;
      const data = await res.json();
      const hit = (data.items || []).find(it => String(it.tokenId) === String(tokenId));
      if (hit) {
        // Same normalization as loadListings: orderHash plays the listingId role.
        return { listingId: hit.orderHash, protocolAddress: hit.protocolAddress, tokenId: hit.tokenId, seller: hit.seller, priceEth: hit.priceEth, totalEth: hit.priceEth, name: hit.name, image: hit.image, coords: hit.coords, rarity: null };
      }
      cursor = data.nextCursor || '';
      if (!cursor) return null;
    }
  } catch (err) { console.error('Deep-link listing lookup failed:', err); }
  return null;
}

// A brand-new listing (the Discord ping case) can trail the server snapshot by a
// minute, so retry on a short backoff before settling on "not listed". Bails the
// moment the user moves on — closes the modal, opens another token, switches worlds.
const LINK_RETRY_MS = [0, 10000, 25000];

async function openDeepLink(tokenId, opts = {}) {
  if (allMode()) actOnColl(opts.coll);
  const wantColl = coll;
  // Known-unlisted (a profile tile told us): don't enter the "brand-new listing, syncing…"
  // hunt — that message is for a listing that may still be propagating, not for an item
  // the owner simply hasn't listed. Open the detail modal straight to "Not listed".
  if (opts.knownListed === false) { linkSync = null; openModal(tokenId, opts.coll); return; }
  linkSync = tokenId;
  openModal(tokenId, opts.coll);
  const moved = () => coll !== wantColl || String(modalToken) !== String(tokenId);
  for (const ms of LINK_RETRY_MS) {
    if (ms) await new Promise(resolve => setTimeout(resolve, ms));
    if (moved()) { linkSync = null; return; }
    if (listingForToken(tokenId)?.priceEth != null) break; // the grid feed had it
    const found = await fetchListingFor(tokenId);
    if (moved()) { linkSync = null; return; }
    if (found) { linkListing = found; break; }
  }
  linkSync = null;
  patchModal();
}

// Highrise LAND token ids pack the parcel coords as (x<<16)|y — decode them so the
// slime portrait can render even when neither the listing feed nor the token metadata
// carries coords (e.g. a profile-opened unlisted parcel).
function coordsFromLandId(tokenId) {
  const n = Number(tokenId);
  if (!Number.isInteger(n) || n <= 0 || n > 0xffffffff) return null;
  const x = n >>> 16, y = n & 0xffff;
  return x > 0 && y > 0 ? { x, y } : null;
}

function modalCardHtml() {
  const it = listingForToken(modalToken) || {};
  const meta = modalMeta || {};
  let image = meta.image || it.image;
  let imgFallback = '';
  // LAND leads with its slime portrait (same as the tiles), keeping the plot render as
  // the on-error fallback — the token endpoint's image is the plot, which reads wrong
  // next to a grid full of slimes.
  if (coll === 'land') {
    const c = meta.coords || it.coords || coordsFromLandId(modalToken);
    const pet = Number.isInteger(c?.x) && Number.isInteger(c?.y) ? `/api/market/land/pet/${c.x}/${c.y}` : null;
    if (pet && image !== pet) { imgFallback = image || ''; image = pet; }
  }
  const name = meta.name || it.name || `Highrise Creature #${modalToken}`;
  const img = image
    ? `<img class="trade-modal-img" src="${esc(image)}"${imgFallback ? ` data-fallback="${esc(imgFallback)}"` : ''} alt="${esc(name)}" />`
    : `<div class="trade-modal-img trade-tile-noimg" aria-hidden="true">${ico('paw', 56)}</div>`;

  const allIn = it.totalEth ?? it.priceEth;
  const modalFiat = it.currency ? fmtListingFiat(it) : fmtFiat(allIn);
  const modalPrice = it.currency ? fmtListingAmt(it) : fmtEth(allIn);
  const price = it.priceEth != null
    ? `<div class="trade-modal-price">
         <span class="trade-modal-price-eth ${it.currency === 'usdc' ? 'is-usdc' : ''}">${esc(modalPrice)}</span>
         ${modalFiat ? `<span class="trade-modal-price-usd">${esc(modalFiat)}</span>` : ''}
         ${sourceChipHtml(it)}
         <span class="trade-modal-fees">${esc(t('trade.price.allin'))} ${tipHtml('trade.price.allin.tip')}</span>
       </div>
       ${buyAreaHtml(it)}`
    : (String(linkSync) === String(modalToken)
        ? `<div class="trade-modal-price"><span class="trade-modal-syncing"><span class="trade-mini-spin" aria-hidden="true"></span> ${esc(t('trade.modal.syncing'))}</span></div>`
        : `<div class="trade-modal-price"><span class="trade-modal-notlisted">${esc(t('trade.modal.notListed'))}</span></div>`);

  const attrs = meta.attributes || meta.traits; // creatures vs LAND field name
  const traits = modalLoading
    ? skRegion(t('trade.modal.loading'), `<div class="trade-modal-traits">${Array.from({ length: 8 }, (_, n) =>
        `<div class="trade-trait is-sk">${sk('46%', 8, { i: n >> 1 })}${sk('74%', 13, { i: (n >> 1) + 1 })}</div>`).join('')}</div>`, 'sk-traits')
    : (attrs && attrs.length
        ? `<div class="trade-modal-traits">${attrs.map(a => {
            const pctStr = fmtTraitPct(traitPctOf(a.trait, a.value));
            return `<div class="trade-trait"><span class="trade-trait-k">${esc(a.trait)}</span><span class="trade-trait-v">${esc(a.value)}${pctStr ? ` <span class="trade-trait-pct" title="${esc(t('trade.filter.rarityPct'))}">${esc(pctStr)}</span>` : ''}</span></div>`;
          }).join('')}</div>`
        : '');

  // What it's actually built from: a tile per real Highrise item, the Outfit opened up into its
  // garments. The trait list above names a look ("Colorful Cargo Goth Outfit"); this shows the
  // four wearables that look is. Art comes off the Collections trait tiles, so it costs no
  // upstream call and nothing new to bake.
  const parts = (!modalLoading && Array.isArray(meta.parts) && meta.parts.length)
    ? `<div class="trade-modal-parts">
        <span class="trade-modal-parts-h">${esc(t('trade.modal.parts').replace('{n}', String(meta.parts.length)))}</span>
        <div class="trade-parts-row">${meta.parts.map(x => `
          <figure class="trade-part" title="${esc(x.n)}">
            <span class="trade-part-shot">${x.art
              ? `<img src="/api/collections/art/trait/${encodeURIComponent(x.art)}.webp" alt="" loading="lazy" decoding="async">`
              : '<span class="trade-part-none" aria-hidden="true">?</span>'}</span>
            <figcaption class="trade-part-cap">
              <span class="trade-part-n">${esc(x.n)}</span>
              <span class="trade-part-c">${esc(x.slot)}</span>
            </figcaption>
          </figure>`).join('')}</div>
      </div>`
    : '';

  // The seller of a listed item IS its current holder, so Creature listings get an owner
  // row too (their token endpoint carries no owner field).
  const ownerWallet = meta.owner || it.seller || null;
  const owner = ownerWallet
    ? `<div class="trade-modal-meta-row">${esc(t('trade.modal.owner'))}: <code title="${esc(ownerWallet)}">${esc(shortWallet(ownerWallet))}</code>${copyBtnHtml(ownerWallet, 'trade.modal.copyOwner')}</div>`
    : '';
  // Slimes live on a parcel — show its coordinates, not the parcel's 50-digit token id.
  const idRow = meta.isSlime
    ? `<div class="trade-modal-meta-row">${esc(t('trade.land.parcel'))}: <code>${esc(meta.parcelName || `(${meta.coords?.x}, ${meta.coords?.y})`)}</code></div>`
    : `<div class="trade-modal-meta-row">${esc(t('trade.modal.tokenId'))}: <code class="trade-modal-tokenid">${esc(modalToken)}</code>${copyBtnHtml(String(modalToken), 'trade.modal.copyId')}</div>`;
  const explorer = tokenExplorerUrl(modalToken);
  // The Creature's own page in the archive: the same facts at an address you can send
  // someone, with every trait linked through to what else wears it. Read off the name,
  // not the token id, because the readable number is the one that addresses the page.
  const numbered = coll === 'creatures' ? String(meta.name || it.name || '').match(/#(\d+)/) : null;
  const codexPage = numbered
    ? `<a class="trade-modal-explorer" href="/collections/creature/${numbered[1]}">${esc(t('trade.modal.codex'))}</a>`
    : '';

  const rank = meta.rank != null
    ? `<div class="trade-modal-rank">${esc(t(meta.isSlime ? 'trade.modal.rankSlime' : 'trade.modal.rank')
        .replace('{r}', Number(meta.rank).toLocaleString())
        .replace('{t}', Number(meta.rankOf || 0).toLocaleString()))}</div>`
    : '';
  return `
    <button class="trade-modal-close" data-act="close" type="button" aria-label="${esc(t('trade.modal.close'))}">×</button>
    <div class="trade-modal-media">${img}${rankChip(meta.rank ?? it.rank)}${rarityChip(it.rarity || (meta.attributes || []).find(a => /rarity/i.test(a.trait))?.value)}</div>
    <div class="trade-modal-info">
      <h3 class="trade-modal-name">${esc(name)}</h3>
      ${rank}
      ${price}
      ${coll === 'creatures' ? modalOffersHtml(meta) : ''}
      ${holderCardHtml(ownerWallet)}
      ${owner}
      ${idRow}
      ${traits}
      ${parts}
      ${codexPage}
      <a class="trade-modal-explorer" href="${esc(explorer)}" target="_blank" rel="noopener">${esc(t('trade.modal.viewExplorer'))} ${ico('external', 13)}</a>
    </div>`;
}

// "Who holds this" — the opt-in holder profile behind the owner wallet, so a buyer can
// take a negotiation to Highrise or Discord instead of a dead-end 0x address. Renders
// only for holders who turned their profile on; silent otherwise (and while loading).
// The trust badge is the same vocabulary the profile page uses: a signature-Verified
// wallet is proof of control, a bare Highrise-link is only an association.
function holderCardHtml(wallet) {
  const w = String(wallet || '').toLowerCase();
  if (!IS_ADDR.test(w)) return '';
  const p = holderProfileCache.get(w);
  if (!p) return '';
  const initial = ((p.name || '').trim().slice(0, 1).toUpperCase().replace(/['"\\<>&`]/g, '')) || '?';
  const trust = p.verified
    ? `<span class="trade-holder-badge is-verified">${esc(t('profile.trustVerified'))}</span>`
    : `<span class="trade-holder-badge is-linked">${esc(t('profile.trustLinked'))}</span>`;
  return `
    <button type="button" class="trade-holder" data-act="holder-profile" data-slug="${esc(p.slug)}"
      aria-label="${esc(t('trade.modal.holderView'))}: ${esc(p.name)}">
      <span class="trade-holder-avatar" data-initial="${esc(initial)}" aria-hidden="true">
        ${p.avatar ? `<img src="${esc(p.avatar)}" alt="" loading="lazy" />` : esc(initial)}</span>
      <span class="trade-holder-top"><span class="trade-holder-name">${esc(p.name)}</span>${trust}</span>
      <span class="trade-holder-go" aria-hidden="true">${esc(t('trade.modal.holderView'))} →</span>
    </button>`;
}

// --- Wallet failures in a status box ---

/**
 * A caught wallet error as status-box state: { msg, detail }. `msg` is friendlyError's
 * sentence; `detail` is null when that sentence explains the failure, and otherwise holds the
 * wallet's code, a trimmed message and a support ID (walletFailure in chain.js, which also
 * reports it to the audit trail). `step` is the phase the flow was in when it threw.
 */
function failState(err, action, step, tokenId) {
  return walletFailure(err, { action, step, coll, tokenId });
}

/**
 * The small "Details" line under an error sentence, or '' when there is none. Built from
 * <small>/<b>/<code> with no span in first place, so the status box's `span:first-child`
 * icon rule can't restyle it. Every value goes through esc(): the message is the wallet's.
 */
function errDetailHtml(st) {
  const d = st?.detail;
  if (!d) return '';
  const code = d.code != null ? t('trade.err.detail.code').replace('{code}', d.innerCode ? `${d.code} / ${d.innerCode}` : d.code) : '';
  return `<small class="trade-err-detail"><b>${esc(t('trade.err.detail'))}</b>`
    + (code ? `<code>${esc(code)}</code>` : '')
    + `<span class="trade-err-detail-ref">${esc(t('trade.err.detail.ref').replace('{ref}', d.ref))}</span>`
    + (d.message ? `<span class="trade-err-detail-msg">${esc(d.message)}</span>` : '')
    + '</small>';
}

// --- Buy flow ---

function buyStatusHtml() {
  if (!buyState) return '';
  const STEP_KEY = {
    prepare: 'trade.buy.preparing',
    approve: 'trade.buy.approve',
    approveWait: 'trade.buy.approveWait',
    fulfill: 'trade.buy.confirm',
    fulfillWait: 'trade.buy.confirmWait',
  };
  if (buyState.phase === 'done') {
    return `<div class="trade-status is-ok"><span aria-hidden="true">${ico('check', 17)}</span><span>${esc(t('trade.buy.done'))} `
      + `<a href="${esc(txExplorerUrl(buyState.hash))}" target="_blank" rel="noopener">${esc(t('trade.status.view'))}</a></span></div>`;
  }
  if (buyState.phase === 'error') {
    // A funds shortfall can carry a card on-ramp CTA (LAND/Ethereum) — mint it on click.
    const onramp = buyState.onramp
      ? `<button class="trade-funds-btn" data-act="onramp" data-chain="${esc(buyState.onramp.chain)}" data-token="${esc(buyState.onramp.token)}" data-fiat="${esc(String(buyState.onramp.fiat || ''))}" type="button" style="margin-top:12px">${esc(t('trade.onramp.btn'))} ${ico('card', 15)}</button>`
      : '';
    return `<div class="trade-status is-error"><span aria-hidden="true">${ico('alert', 17)}</span><span>${esc(buyState.msg)}${errDetailHtml(buyState)}</span></div>${onramp}`;
  }
  if (buyState.phase === 'funds') return fundsHelpHtml();
  if (buyState.phase === 'gas') return gasHelpHtml();
  return `<div class="trade-status is-info"><span class="trade-mini-spin" aria-hidden="true"></span><span>${esc(t(STEP_KEY[buyState.phase] || 'trade.buy.preparing'))}</span></div>`;
}

// A warm, concrete "let's get your ETH ready" panel. The #1 confusion: the user HAS ETH,
// just on Ethereum mainnet, while trades settle on Immutable zkEVM. We acknowledge that
// kindly and show exactly what to do — never a blunt "0 ETH / wrong".
function fundsHelpHtml(f = buyState) {
  // A price bridge is underway/finished — the tracker card takes over the panel (no duplicate
  // header/quote above it, and no double frame).
  if (bridgeJob && !isGasBridge(bridgeJob) && CARD_PHASES.has(bridgeJob.phase)) return bridgeCardHtml(bridgeJob);
  // Shared by the Buy flow and the make-offer flow (`f.intent === 'offer'`): getting ETH
  // onto Immutable zkEVM is identical either way — only a few buy-specific lines swap.
  const offering = f.intent === 'offer';
  const headKey = offering ? 'trade.funds.hOffer' : 'trade.funds.h';
  const forKey  = offering ? 'trade.funds.forOffer' : 'trade.funds.forPrice';
  const footKey = offering ? 'trade.funds.bridgeFootOffer' : 'trade.funds.bridgeFoot';
  const need = fmtEthFiat(f.need);
  const imx = fmtWeiEth(f.imxBal);
  let mainnetEth = 0;
  try { mainnetEth = f.mainnetEthWei != null ? Number(BigInt(f.mainnetEthWei)) / 1e18 : 0; } catch { mainnetEth = 0; }
  // Only offer the bridge when mainnet ETH can actually fund it (input + L1 gas) — set in
  // showFundsHelp. A wallet that holds *some* mainnet ETH but not enough is routed to the
  // card top-off below, not asked to bridge an amount it can't send.
  const canBridge = f.canBridge === true;
  const hasGas = f.imxBal != null && Number(f.imxBal) / 1e18 >= 0.005;

  // IMX (gas) row — celebrate when they're already covered, gently note it when not.
  const imxRow = hasGas
    ? `<li class="is-ok"><span class="trade-funds-ic" aria-hidden="true">${ico('check', 12)}</span><div>${esc(t('trade.funds.imxGood'))}<span class="trade-funds-sub">${esc(t('trade.funds.have'))} ${esc(imx)} IMX</span></div></li>`
    : `<li><span class="trade-funds-ic" aria-hidden="true">•</span><div>${esc(t('trade.funds.imxNeed'))}<span class="trade-funds-sub">${esc(t('trade.funds.have'))} ${esc(imx)} IMX · ${esc(t('trade.funds.gasHint'))}</span></div></li>`;

  // The common, reassuring case: they have enough ETH on mainnet — it just needs to bridge over.
  if (canBridge) {
    // Quoted one-tap bridge (exact amount, in-panel) when available; deep-link fallback.
    let bridgeArea;
    if (f.quote === 'loading') {
      bridgeArea = `<div class="trade-modal-loading"><span class="trade-mini-spin" aria-hidden="true"></span> ${esc(t('trade.bridge.quote.loading'))}</div>`;
    } else if (f.quote && f.quote.tx) {
      const q = f.quote;
      const mins = q.durationSeconds ? Math.max(1, Math.ceil(q.durationSeconds / 60)) : null;
      const meta = [
        q.feeUsd != null ? t('trade.bridge.quote.fees').replace('{f}', fmtFeeUsd(q.feeUsd)) : null,
        mins != null ? t('trade.bridge.quote.mins').replace('{m}', String(mins)) : null,
        t('trade.bridge.quote.by'),
      ].filter(Boolean).join(' · ');
      const busy = bridgeJob && !BRIDGE_TERMINAL.has(bridgeJob.phase);
      bridgeArea = `
        <div class="trade-bridge-quote">
          <div class="trade-bridge-line">${esc(t('trade.bridge.quote.line').replace('{x}', fmtEthFiat(q.fromEth)).replace('{y}', fmtEthFiat(q.toEth)))}</div>
          <div class="trade-bridge-meta">${esc(meta)}</div>
          ${bridgeJob && !isGasBridge(bridgeJob) && bridgeJob.phase === 'done' ? '' : `<button class="trade-funds-btn" data-act="bridge-now" type="button" ${busy ? 'disabled' : ''}>${esc(t('trade.bridge.now'))}</button>`}
          ${bridgeStatusHtml()}
        </div>`;
    } else {
      bridgeArea = `<a class="trade-funds-btn" href="${BRIDGE_URL}" target="_blank" rel="noopener">${esc(t('trade.funds.bridgeBtn'))} ${ico('external', 14)}</a>
        <p class="trade-funds-foot">${esc(t(footKey))}</p>`;
    }
    return `
      <div class="trade-funds">
        <div class="trade-funds-h"><span aria-hidden="true">${ico('bulb', 18)}</span> ${esc(t('trade.funds.bridgeH'))} ${tipHtml('trade.funds.bridgeP')}</div>
        <ul class="trade-funds-list">
          <li><span class="trade-funds-ic" aria-hidden="true">${ico('external', 12)}</span><div>
            <b>ETH</b> — ${esc(t('trade.funds.ethTitle'))}
            <span class="trade-funds-sub">${esc(t('trade.funds.youHaveOnEth').replace('{x}', fmtEthFiat(weiToEth(f.mainnetEthWei))))} · ${esc(t('trade.funds.bridgeNeed').replace('{x}', need))}</span>
          </div></li>
          ${imxRow}
        </ul>
        ${bridgeArea}
      </div>`;
  }

  // Either no ETH anywhere, or some on mainnet but not enough to bridge (input + gas) — so
  // the answer is to ACQUIRE the difference. The card on-ramp lands ETH + IMX on Immutable
  // zkEVM in one go; the bridge stays as a secondary route for anyone who holds enough ETH
  // on another wallet/exchange. When they DO hold a little mainnet ETH, say so plainly so
  // the switch from "bridge" to "top up" doesn't read as the site losing track of it.
  // Acknowledge what they already hold on Ethereum and prompt them to top up ONLY the
  // complement (we've pre-set the card to exactly that), then bridge it all over.
  const shortNote = mainnetEth > 0
    ? `<p class="trade-funds-net">${esc(t('trade.funds.notEnoughToBridge').replace('{x}', fmtEthFiat(mainnetEth)).replace('{y}', fmtEthFiat(f.cardTopUpEth)))}</p>`
    : '';
  // The ETH row spells out the whole picture: what's needed, what's already on zkEVM, and what's
  // on Ethereum (so the "top up the difference" guidance has visible context).
  const ethElsewhere = mainnetEth > 0
    ? ` · ${esc(t('trade.funds.plusOnEth').replace('{x}', fmtEthFiat(mainnetEth)))}`
    : '';
  return `
    <div class="trade-funds">
      <div class="trade-funds-h"><span aria-hidden="true">${ico('bulb', 18)}</span> ${esc(t(headKey))} ${tipHtml('trade.funds.intro')}</div>
      <ul class="trade-funds-list">
        <li><span class="trade-funds-ic" aria-hidden="true">•</span><div><b>ETH</b> — ${esc(t(forKey))}<span class="trade-funds-sub">${esc(t('trade.funds.need'))} ≈ <b>${esc(need)}</b> · ${esc(t('trade.funds.have'))} ${esc(fmtEthFiat(weiToEth(f.ethBal)))} ${esc(t('trade.funds.onZk'))}${ethElsewhere}</span></div></li>
        ${imxRow}
      </ul>
      ${shortNote}
      <p class="trade-funds-net">${esc(t('trade.onramp.net'))}</p>
      <button class="trade-funds-btn" data-act="onramp" data-chain="ethereum" data-token="ETH" data-fiat="${esc(String(f.onrampFiat || ''))}" type="button">${esc(t('trade.onramp.btn'))} ${ico('card', 15)}</button>
      <p class="trade-funds-foot">${esc(t('trade.onramp.fundsFoot'))} · <a href="${BRIDGE_URL}" target="_blank" rel="noopener">${esc(t('trade.onramp.orBridge'))} ${ico('external', 12)}</a></p>
    </div>`;
}

// Read balances (zkEVM ETH + IMX, and mainnet ETH via the server), then show the panel.
// When the user has mainnet ETH, also ask the server for an exact-output Squid quote so
// the panel can offer one-tap bridging of precisely the shortfall.
//
// Shared by Buy (funds shortfall to PAY) and make-offer (funds shortfall to BACK a bid):
// `apply(fields)` merges into the owning state (buyState / offerState) and re-renders;
// `alive()` reports whether that state is still on the funds panel (user hasn't moved on).
async function gatherFundsHelp({ need, intent, apply, alive }) {
  apply({ phase: 'funds', intent, need, ethBal: null, imxBal: null, mainnetEthWei: null, quote: 'loading', onrampFiat: onrampFiatUsd(need + ONRAMP_BRIDGE_BUFFER_ETH) });
  const [ethBal, imxBal, elsewhere] = await Promise.all([
    readErc20(IMX_ETH_TOKEN, account),
    readNative(account),
    fetch(`/api/market/creatures/eth-elsewhere/${account}`).then(r => r.ok ? r.json() : null).catch(() => null),
  ]);
  if (!alive()) return;
  const mainnetEthWei = elsewhere?.mainnetEthWei ?? null;
  let mainnetEth = 0;
  try { mainnetEth = mainnetEthWei != null ? Number(BigInt(mainnetEthWei)) / 1e18 : 0; } catch { mainnetEth = 0; }

  // Shortfall on zkEVM (in ETH).
  const haveZk = ethBal != null ? Number(ethBal) / 1e18 : 0;
  const shortfall = Math.max(0, need - haveZk);
  // Can their mainnet ETH actually fund a bridge of the shortfall? They need the bridge
  // INPUT plus L1 gas headroom. ETH→ETH bridges ~1:1, so a quote's `fromEth` is the
  // shortfall plus Squid's fee — never less; if mainnet can't even cover shortfall + gas
  // reserve, no quote can be funded either, so don't suggest bridging an amount they don't
  // hold. Below this bar the panel shows the card top-off instead (acquire the difference).
  const canBridge = shortfall > 0 && mainnetEth >= shortfall + BRIDGE_GAS_RESERVE_ETH;
  // The card CTA buys ETH on Ethereum to then bridge. They need enough on Ethereum to bridge the
  // zkEVM shortfall PLUS the bridge fee + L1 gas (ONRAMP_BRIDGE_BUFFER_ETH) — but they may ALREADY
  // hold some mainnet ETH, so we only top up the difference (never below 0). This keeps them from
  // re-buying ETH they already have. The widget URL is minted on click; we stash the fiat here.
  const cardTopUpEth = Math.max(0, (shortfall || need) + ONRAMP_BRIDGE_BUFFER_ETH - mainnetEth);
  apply({ phase: 'funds', intent, need, ethBal, imxBal, mainnetEthWei, mainnetEth, canBridge, quote: canBridge ? 'loading' : null, cardTopUpEth, onrampFiat: onrampFiatUsd(cardTopUpEth) });
  if (!canBridge) return;

  try {
    const res = await fetch('/api/market/creatures/bridge/quote', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ address: account, needEth: shortfall.toFixed(18).replace(/0+$/, '').replace(/\.$/, '') }),
    });
    const q = res.ok ? await res.json() : null;
    if (!alive()) return;
    // Re-check against the precise quote: the bridge input (fromEth, includes Squid's fee)
    // plus L1 gas must still fit within mainnet ETH. If fees push it over the edge, fall
    // back to the top-off rather than a one-tap bridge the wallet can't sign.
    if (q && q.tx && mainnetEth < (Number(q.fromEth) || Infinity) + BRIDGE_GAS_RESERVE_ETH) {
      apply({ canBridge: false, quote: null }); return;
    }
    apply({ quote: q });
  } catch {
    if (alive()) apply({ quote: null });
  }
}

function showFundsHelp(it) {
  const need = it.totalEth ?? it.priceEth;
  return gatherFundsHelp({
    need, intent: 'buy',
    apply: fields => { buyState = { ...buyState, ...fields }; patchModal(); },
    alive: () => buyState?.phase === 'funds',
  });
}

// Make-offer equivalent: the bid amount is what must be backed on zkEVM. Renders through
// offerStatusHtml (modal for a token offer, the collection strip in browse), so it patches
// both via setOffer's targets.
function showOfferFundsHelp(need, ctx) {
  offerCtx = ctx;
  return gatherFundsHelp({
    need, intent: 'offer',
    apply: fields => { offerState = { ...offerState, ...fields }; patchModal(); patchCollStrip(); },
    alive: () => offerState?.phase === 'funds',
  });
}

// --- Gas (IMX) help — shared by Buy, Sell and Transfer ---------------------------------
// The wall almost everyone hits at least once: trades settle on Immutable zkEVM, where
// IMX is the native gas coin — and a buy, a first-time sell approval, or a transfer all
// need a little of it. Bridged ETH can't pay it. So when a wallet's IMX runs dry we show
// the same warm, one-tap path the Buy funds panel uses, but pointed at native IMX.


// Gas-bridge status, with a context-agnostic "you're set" line on completion (the buy
// "tap Buy again" copy would be wrong in Sell/Transfer). Other phases are asset-neutral,
// so they reuse the shared tracker.
// "You're all set!" was said the moment ANY gas landed, including a 5 IMX top-up against a
// 61 IMX requirement. Celebrating while the member is still blocked is worse than saying
// nothing: they go back, hit the same wall, and stop trusting the panel. So the arrival is
// checked against what the action actually needs.
//
// Its own function because two surfaces render a finished gas bridge — the tracker card that
// replaces the panel, and the status line in the quote area — and the warning has to appear
// on whichever one the member is looking at.
function gasShortfallAfterTopUpHtml() {
  const b = bridgeJob;
  if (!b || b.kind !== 'gas' || b.phase !== 'done') return '';
  const need = gasState?.needWei != null ? Number(gasState.needWei) / 1e18 : null;
  const have = gasState?.imxBal != null ? Number(gasState.imxBal) / 1e18 : null;
  if (need == null || have == null || have >= need) return '';
  return `<div class="trade-status is-warn"><span aria-hidden="true">${ico('alert', 17)}</span><span>${esc(
    t('trade.gas.bridge.doneShort').replace('{x}', fmtImx(have)).replace('{y}', fmtImx(need)))}</span></div>`;
}

function gasBridgeStatusHtml() {
  const b = bridgeJob;
  if (!b || b.kind !== 'gas') return '';
  if (b.phase === 'done') {
    const short = gasShortfallAfterTopUpHtml();
    if (short) return short;
    return `<div class="trade-status is-ok"><span aria-hidden="true">${ico('check', 17)}</span><span>${esc(t('trade.gas.bridge.done'))}</span></div>`;
  }
  return bridgeStatusHtml();
}

// The panel itself. Mirrors fundsHelpHtml's bridge branch but for native IMX. Source is
// chosen in showGasHelp: 'imx' bridges the mainnet IMX the user already holds (cheapest),
// 'eth' swaps a little mainnet ETH, null → no one-tap (prefilled Squid deep-link).
// Does the assist card stand alone? While we're offering to cover the gas, or actually
// covering it, the bridge/on-ramp options are noise — the member needs one button. They
// come back if the assist errors out.
// Does the assist card get the panel to itself? Only when the assist can actually finish the
// job. This checked `available` alone, while gasAssistHtml separately refused to render an
// offer that wouldn't cover the need (assistCovers) — so an eligible holder hitting a
// cash-out gas wall got the exclusive layout wrapped around an empty string: a header and
// nothing else. No assist, no bridge, no card, no deep-link. The coverage test has to be
// asked in both places or the two disagree.
function gasAssistExclusive(g) {
  if (!g) return false;
  if (g.assistPhase && g.assistPhase !== 'error') return true;
  return !g.assistPhase && g.assist && g.assist.available === true && assistCovers(g, g.assist);
}

// The "we'll cover it" card. Returns '' when there's nothing to say (not signed in with a
// wallet, already funded, on cooldown) — the normal funding options carry those cases.
function gasAssistHtml(g) {
  if (!g || g.assist === 'checking') return '';
  const a = g.assist || {};

  // In flight, or finished.
  if (g.assistPhase === 'sending' || g.assistPhase === 'landing') {
    const key = g.assistPhase === 'sending' ? 'trade.gas.assist.sending' : 'trade.gas.assist.landing';
    return `<div class="trade-gas-assist is-busy" role="status">
      <span class="trade-mini-spin" aria-hidden="true"></span>
      <span>${esc(t(key))}</span>
    </div>`;
  }
  if (g.assistPhase === 'done') {
    // We're about to re-run what they were doing, so don't tell them to do it themselves.
    const p = g.retry ? 'trade.gas.assist.done.resume' : 'trade.gas.assist.done.p';
    return `<div class="trade-gas-assist is-done" role="status">
      <span class="trade-gas-assist-ic" aria-hidden="true">${ico('check', 17)}</span>
      <div><b>${esc(t('trade.gas.assist.done.h'))}</b><span>${esc(t(p))}</span></div>
    </div>`;
  }
  if (g.assistPhase === 'slow') {
    return `<div class="trade-gas-assist is-busy" role="status">
      <span class="trade-gas-assist-ic" aria-hidden="true">⏳</span>
      <div><b>${esc(t('trade.gas.assist.slow.h'))}</b><span>${esc(t('trade.gas.assist.slow.p'))}</span></div>
    </div>`;
  }
  if (g.assistPhase === 'error') {
    // A passing failure gets the button back. Without it the card was a dead end for a
    // member who was still perfectly eligible — the claim is only spent on a send that
    // actually landed, so there is nothing to protect them from here. The funding options
    // below stay on screen either way, in case retrying keeps failing.
    const again = GAS_RETRY_REASONS.has(g.assistErr)
      ? `<button class="trade-funds-btn is-assist" data-act="gas-assist" type="button">${esc(t('trade.gas.assist.again'))}</button>`
      : '';
    return `<div class="trade-gas-assist is-err" role="status">
      <div class="trade-gas-assist-head">
        <span class="trade-gas-assist-ic" aria-hidden="true">${ico('alert', 17)}</span><span>${esc(assistErrText(g.assistErr))}</span>
      </div>
      ${again}
    </div>`;
  }

  // The offer, with the whole deal stated before the button. The rule is unusual enough
  // (once ever, and it spends the Creatures) that burying it would be a nasty surprise.
  if (a.available && assistCovers(g, a)) {
    return `<div class="trade-gas-assist is-offer">
      <div class="trade-gas-assist-head">
        <span class="trade-gas-assist-ic" aria-hidden="true">${ico('fuel', 17)}</span>
        <div><b>${esc(t('trade.gas.assist.h'))}</b><span>${esc(t('trade.gas.assist.p'))}</span></div>
      </div>
      ${gasAssistTermsHtml(a)}
      <button class="trade-funds-btn is-assist" data-act="gas-assist" type="button">${esc(t('trade.gas.assist.btn'))}</button>
      <p class="trade-funds-foot">${esc(t('trade.gas.assist.foot'))}</p>
    </div>`;
  }

  // Signed out, but this is exactly the member the assist exists for — say so and offer
  // the one-click sign-in. This is the highest-value moment to ask.
  //
  // Only when signing in would actually get them somewhere. This branch asked nothing at all,
  // so the card offered to "pay the network fee for you" to a member who needed 21.9 IMX and
  // already held 14.2 — two separate reasons the faucet would have paid them nothing. They
  // sign in, come back, and the offer is gone with no explanation. See assistSigninWouldHelp.
  if (a.reason === 'not_signed_in' && assistSigninWouldHelp(g, a)) {
    return `<div class="trade-gas-assist is-offer">
      <div class="trade-gas-assist-head">
        <span class="trade-gas-assist-ic" aria-hidden="true">${ico('fuel', 17)}</span>
        <div><b>${esc(t('trade.gas.assist.signin.h'))}</b><span>${esc(t('trade.gas.assist.signin.p'))}</span></div>
      </div>
      <a class="apply-discord-btn is-sm" href="/api/auth/discord/login?return=/trade">
        <span class="apply-discord-logo">${DISCORD_SVG}</span>
        <span class="apply-discord-label">${esc(t('trade.gas.assist.signin.btn'))}</span>
      </a>
    </div>`;
  }

  // Already claimed, on any of the three identities, or the Creatures are spent. Worth
  // naming so they don't hunt for a button that isn't there.
  if (GAS_USED_REASONS.has(a.reason) || a.reason === 'assets_used') {
    return `<div class="trade-gas-assist is-muted">
      <span class="trade-gas-assist-ic" aria-hidden="true">${ico('fuel', 17)}</span>
      <span>${esc(assistErrText(a.reason))}</span>
    </div>`;
  }

  return '';
}

// Would a grant actually unblock this action? A claim is once per member for good, so
// spending it on something that leaves them still short is the worst possible outcome:
// they'd have burned their one claim and still be stuck. When we know the real requirement
// (cash-out, which needs a bridge-sized amount) and it's above what we top up to, the offer
// stays hidden and the panel's bridge / card routes take over. Actions that need a rounding
// error of gas pass needWei: null and are never affected.
function assistCovers(g, a) {
  if (g?.needWei == null) return true;
  const target = Number(a?.policy?.targetImx);
  if (!Number.isFinite(target)) return true;
  return target >= Number(g.needWei) / 1e18;
}

// Would signing in actually get them a grant? Signed out, the server can't look at anything —
// it answers `not_signed_in` to everyone and hands back only the policy — so the two questions
// it would have asked have to be asked here instead, against what the browser can already see:
//
//   * would a top-up cover what this action needs (assistCovers), and
//   * is the wallet below the trigger at all? The faucet tops UP TO a target, so a wallet
//     already holding more than the trigger is paid nothing and answered `has_gas`.
//
// Get either wrong and the card promises free gas that will never arrive, which is worse than
// saying nothing: it sends someone through a Discord round-trip to reach an empty panel.
function assistSigninWouldHelp(g, a) {
  if (!assistCovers(g, a)) return false;
  const trigger = Number(a?.policy?.triggerImx);
  if (!Number.isFinite(trigger) || g?.imxBal == null) return true; // unknown — don't guess it away
  return Number(g.imxBal) / 1e18 < trigger;
}

// One claim per member, ever, checked against three identities. They all mean the same
// thing to whoever is reading it, so they read the same.
const GAS_USED_REASONS = new Set(['account_used', 'highrise_used', 'wallet_used']);

// Our fault, and passing: the sanctions list missing or out of date, an RPC read that threw, the
// float dry, a rate limit. The member still qualifies and their one claim is UNSPENT, so
// the honest answer is "ask again", not "here's how to buy your own".
// Telling them to top up themselves is the worst thing we can say to this member: the
// whole feature exists so nobody spends ~$30 on an on-ramp to unlock $0.0006 of gas, and
// for days that's exactly where a dead RPC node was sending them. See lib/sanctions.js.
const GAS_RETRY_REASONS = new Set(['screen_unavailable', 'unavailable', 'send_failed', 'faucet_empty', 'rate_limited']);
const assistErrKey = reason =>
  GAS_USED_REASONS.has(reason) ? 'trade.gas.assist.err.used'
  : reason === 'assets_used' ? 'trade.gas.assist.err.assets'
  : reason === 'blocked' ? 'trade.gas.assist.err.blocked'
  : GAS_RETRY_REASONS.has(reason) ? 'trade.gas.assist.err.retry'
  : 'trade.gas.assist.err.generic';
const assistErrText = reason => t(assistErrKey(reason));

// The terms, in three plain lines: where it goes, that it's one-off, and that it puts the
// Creatures out of action for a time. Deliberately no day count anywhere the member can
// see it: naming a window invites people to count down a rule that only ever bites someone
// trying to claim twice. It says there is a period, not how long.
function gasAssistTermsHtml(a) {
  const n = Number(a.creatures) || 0;
  const rows = [
    [ico('arrowRight', 13), t('trade.gas.assist.once.where').replace('{w}', shortWallet(a.wallet || ''))],
    ['1', t('trade.gas.assist.once.who')],
    [ico('lock', 13), (n === 1 ? t('trade.gas.assist.once.nft1') : t('trade.gas.assist.once.nft')).replace('{n}', String(n))],
  ];
  return `<ul class="trade-gas-once">
    ${rows.map(([ic, line]) => `<li><span class="trade-gas-once-ic" aria-hidden="true">${ic.startsWith('<') ? ic : esc(ic)}</span><span>${esc(line)}</span></li>`).join('')}
  </ul>`;
}

// The way out that costs nothing, offered before any way out that costs money.
//
// The canonical relay deposit is the only thing in this flow that can want tens of IMX, and a
// member who cannot cover it is shown a panel about acquiring IMX: bridge some, buy some, or
// (falsely, until now) sign in and we will hand you some. All three miss the obvious answer,
// which is that the other route needs no deposit at all. That answer was on screen only as a
// route chip whose fee line reads as a price comparison, not as the fix for the error under it.
//
// It is offered to a wallet that cannot pay the fast route's gas either, which looks wrong
// until you compare the two shortfalls. The canonical requirement is always at least the 0.05
// IMX headroom and in practice tens of IMX, which is far above what the free grant tops up to,
// so on that route there is never any free gas. The Layerswap requirement is 0.002 IMX, which
// sits comfortably inside the grant. Switching is what makes their problem solvable, so gating
// the switch on a balance the grant would supply left the one genuinely stranded member with
// nothing but a card on-ramp. Different copy, same button.
//
// Deliberately NOT exclusive: it goes above the funding options rather than replacing them.
// Someone who picked the official bridge on purpose may well want to fund it rather than be
// herded onto a route where a third party briefly holds their ETH. Offer, don't corner.
function gasRouteEscapeHtml(g) {
  if (!g || g.ctx !== 'cashout' || cashoutRoute !== 'canonical') return '';
  const st = cashoutState;
  const ls = st?.cmp?.layerswap;
  // A Layerswap quote carries no `tx` by design (the transaction is minted at create time),
  // so "is this route usable?" has to be asked of the price, not of a transaction.
  if (!ls || ls.error || ls.toEth == null) return '';
  // ...and priced for the amount in the box right now, not the one before the last edit.
  const want = cashoutAmountWei();
  if (want == null || ls.forWei !== String(want)) return '';
  // Never mid-bridge. The route chips disable themselves for the same reason, and this button
  // does the same job: switching route nulls the gas state a running top-up reports against,
  // so a member who has already signed and paid for a bridge would lose its follow-through.
  if (bridgeJob && !BRIDGE_TERMINAL.has(bridgeJob.phase)) return '';

  const canPay = g.imxBal != null && g.imxBal >= LS_MIN_GAS_WEI;
  const fee = ls.feeUsd != null
    ? ' ' + t('trade.gas.other.fee').replace('{f}', fmtFeeUsd(ls.feeUsd))
    : '';
  const head = canPay ? t('trade.gas.other.h') : t('trade.gas.other.h.low');
  const body = (canPay ? t('trade.gas.other.p') : t('trade.gas.other.p.low')) + fee;
  return `<div class="trade-gas-assist is-offer">
    <div class="trade-gas-assist-head">
      <span class="trade-gas-assist-ic" aria-hidden="true">${ico('bolt', 17)}</span>
      <div><b>${esc(head)}</b><span>${esc(body)}</span></div>
    </div>
    <button class="trade-funds-btn is-assist" data-act="cashout-route" data-route="layerswap" type="button">${esc(t('trade.gas.other.btn'))}</button>
  </div>`;
}

function gasHelpHtml() {
  // A gas bridge is underway/finished — the tracker card IS the panel now (no duplicate
  // "Almost there" header or quote line above it, and no double frame).
  //
  // The "landed, but still not enough" warning has to ride along here. It lived only on the
  // quote area further down, which this early return skips for exactly the phase that sets
  // it — so a partial top-up went on saying "You're all set!" and the warning never showed.
  if (isGasBridge(bridgeJob) && CARD_PHASES.has(bridgeJob.phase)) {
    return bridgeCardHtml(bridgeJob) + gasShortfallAfterTopUpHtml();
  }
  const g = gasState;
  if (!g) return '';
  const imx = fmtWeiEth(g.imxBal);
  const fromImx = g.from === 'imx'; // source asset for the one-tap (and the matching copy)

  const assist = gasAssistHtml(g);
  // We're handling it — one card, one button, no competing options.
  if (gasAssistExclusive(g)) {
    return `
      <div class="trade-funds trade-gas">
        <div class="trade-funds-h"><span aria-hidden="true">${ico('fuel', 18)}</span> ${esc(t('trade.gas.h'))} ${tipHtml('trade.gas.p')}</div>
        ${assist}
      </div>`;
  }

  let bridgeArea;
  if (g.from && g.quote === 'loading') {
    bridgeArea = `<div class="trade-modal-loading"><span class="trade-mini-spin" aria-hidden="true"></span> ${esc(t('trade.bridge.quote.loading'))}</div>`;
  } else if (g.from && g.quote && g.quote.tx) {
    const q = g.quote;
    const mins = q.durationSeconds ? Math.max(1, Math.ceil(q.durationSeconds / 60)) : null;
    const meta = [
      q.feeUsd != null ? t('trade.bridge.quote.fees').replace('{f}', fmtFeeUsd(q.feeUsd)) : null,
      mins != null ? t('trade.bridge.quote.mins').replace('{m}', String(mins)) : null,
      t('trade.bridge.quote.by'),
    ].filter(Boolean).join(' · ');
    const busyBridge = bridgeJob && !BRIDGE_TERMINAL.has(bridgeJob.phase);
    // The "from" side is whatever they're sending (IMX or ETH); the "to" side is always IMX.
    const fromTxt = fromImx ? fmtImx(q.fromEth) : fmtEthFiat(q.fromEth);
    bridgeArea = `
      <div class="trade-bridge-quote">
        <div class="trade-bridge-line">${esc(t('trade.gas.bridge.line').replace('{x}', fromTxt).replace('{y}', fmtImx(q.toEth)))}</div>
        <div class="trade-bridge-meta">${esc(meta)}</div>
        ${isGasBridge(bridgeJob) && bridgeJob.phase === 'done' ? '' : `<button class="trade-funds-btn" data-act="gas-bridge-now" type="button" ${busyBridge ? 'disabled' : ''}>${esc(t('trade.gas.bridge.now'))}</button>`}
        ${gasBridgeStatusHtml()}
      </div>`;
  } else if (g.from) {
    // They DO hold something on mainnet (so g.from is set) but we couldn't auto-quote —
    // offer the matching manual bridge deep-link (IMX→IMX if they hold L1 IMX, else ETH→IMX).
    bridgeArea = `<a class="trade-funds-btn" href="${g.from === 'imx' ? GAS_BRIDGE_URL_IMX : GAS_BRIDGE_URL}" target="_blank" rel="noopener">${esc(t('trade.gas.getBtn'))} ${ico('external', 14)}</a>
      <p class="trade-funds-foot">${esc(t('trade.gas.foot'))}</p>`;
  } else {
    // Nothing on mainnet to bridge — they need to ACQUIRE IMX. Card on-ramp straight to zkEVM.
    bridgeArea = `<button class="trade-funds-btn" data-act="onramp" data-chain="zkevm" data-token="IMX" type="button">${esc(t('trade.onramp.btn'))} ${ico('card', 15)}</button>
      <p class="trade-funds-foot">${esc(t('trade.onramp.gasFoot'))}</p>`;
  }

  // The reassuring note names what's actually moving, so an IMX holder isn't told we'll
  // "swap your ETH" when their IMX is right there on Ethereum.
  const note = fromImx ? t('trade.gas.bridgeNote.imx') : g.from === 'eth' ? t('trade.gas.bridgeNote') : '';
  // "You just need a little IMX" and "a tiny amount is plenty" were printed at every size of
  // need. True for a buy or a transfer, which want a rounding error of gas. Absurd directly
  // under an error saying you need 108 IMX and hold 15, which is what a member actually saw.
  // When we know the real requirement, name it instead of reassuring them about it.
  //
  // The threshold is "is this a relay deposit at all", not "is it more than 5 IMX". Keying it
  // to the top-up target left a whole band mislabelled: the canonical requirement has been
  // observed as low as 4 IMX in an Ethereum lull, and at that size the panel still said "you
  // just need a little IMX" and "a tiny amount is plenty" directly under an error asking for
  // four of them, and suppressed the refund note that explains most of it comes back. A
  // canonical need is never below the 0.05 IMX headroom; the Layerswap need is 0.002. Anything
  // above the "you're set for gas" mark is the former.
  const big = g.needWei != null && g.needWei > GAS_OK_WEI;
  const head = big ? t('trade.gas.h.big') : t('trade.gas.h');
  const sub = big
    ? t('trade.gas.needLine').replace('{x}', fmtImx(Number(g.needWei) / 1e18))
    : t('trade.funds.gasHint');
  // A big IMX figure reads as a big charge, and it isn't one: the relay fee is a deposit for
  // the Ethereum side, and Axelar refunds whatever the execution didn't use, typically within
  // a couple of minutes. Traced withdrawals fronted 4-5 IMX and kept 0.4-2. Without saying so
  // we'd have members abandoning a cash-out over money they were always going to get back.
  const refundNote = big ? `<p class="trade-funds-net">${esc(t('trade.gas.refundNote'))}</p>` : '';
  // The one-tap top-up is capped. When the requirement is above that cap, a quote for the cap
  // is not a solution and must not be presented as one — say plainly that this one tap won't
  // cover it, so nobody pays for a bridge that leaves them exactly as stuck.
  const overCap = g.needWei != null && Number(g.needWei) / 1e18 > GAS_MAX_IMX;
  const capNote = overCap
    ? `<div class="trade-status is-warn"><span aria-hidden="true">${ico('alert', 17)}</span><span>${esc(
        t('trade.gas.overCap').replace('{x}', fmtImx(GAS_MAX_IMX)))}</span></div>`
    : '';
  return `
    <div class="trade-funds trade-gas">
      ${/* The tooltip has to follow the header. Left fixed, it explained "the tiny network fee"
            and promised "a tiny amount lasts a long time" from behind a heading announcing a
            requirement of tens of IMX, which is the same contradiction the heading itself was
            split to remove. */''}
      <div class="trade-funds-h"><span aria-hidden="true">${ico('fuel', 18)}</span> ${esc(head)} ${tipHtml(big ? 'trade.gas.p.big' : 'trade.gas.p')}</div>
      <ul class="trade-funds-list">
        <li><span class="trade-funds-ic" aria-hidden="true">•</span><div>
          <b>IMX</b> — ${esc(t('trade.gas.imxLine'))}
          <span class="trade-funds-sub">${esc(t('trade.funds.have'))} ${esc(imx)} IMX · ${esc(sub)}</span>
        </div></li>
      </ul>
      ${gasRouteEscapeHtml(g)}
      ${assist}
      ${capNote}
      ${refundNote}
      ${note ? `<p class="trade-funds-net">${esc(note)}</p>` : ''}
      ${bridgeArea}
    </div>`;
}

// --- Gas assist: we cover it ---------------------------------------------------------
// Gas on zkEVM costs a fraction of a cent, but acquiring the IMX to pay it from an empty
// wallet costs ~$30 and an hour. So for signed-in Creature holders we just pay it, and
// the bridge/on-ramp below becomes the fallback rather than the only road. The server
// pays the wallet linked to the member's Highrise account and nothing else — see the
// gas-assist routes in server.js.

// Ask whether this member can have their gas covered. Never throws; a null answer just
// means the assist card doesn't render and the normal funding options show instead.
async function fetchGasAssist() {
  try {
    // Encode it: `account` comes from the injected provider, and an address is the one
    // untrusted value we splice into a URL here. The server compares it against the
    // linked wallet either way, but a stray `&` shouldn't get to invent a query param.
    const r = await fetch(`/api/market/creatures/gas/assist?address=${encodeURIComponent(account)}`, { headers: { Accept: 'application/json' } });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

// Claim it, then wait for the IMX to actually land before telling the member they're set.
// zkEVM blocks are ~2s, so this normally resolves in one or two polls.
async function handleGasAssist() {
  const g = gasState;
  if (!g || g.assistPhase === 'sending' || g.assistPhase === 'done') return;
  g.assistPhase = 'sending';
  g.assistErr = null;
  patchGas();

  let body = null;
  try {
    const r = await fetch('/api/market/creatures/gas/assist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ address: account }),
    });
    body = await r.json().catch(() => null);
    if (!r.ok) throw Object.assign(new Error('assist failed'), { reason: body?.error });
  } catch (err) {
    if (gasState !== g) return;
    g.assistPhase = 'error';
    // assistErrKey folds the three "already claimed" reasons into one message.
    g.assistErr = err.reason || 'unavailable';
    // Whatever went wrong, the member still needs gas — make sure the fallback is quoted.
    ensureGasQuote(g);
    patchGas();
    return;
  }

  if (gasState !== g) return;
  g.assistPhase = 'landing';
  g.assistTx = body?.txHash || null;
  patchGas();

  // Poll for the balance to credit. Cap the wait: the transaction is already broadcast,
  // so a slow read shouldn't leave the panel spinning forever.
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 2500));
    if (gasState !== g) return;
    const bal = await readNative(account).catch(() => null);
    if (gasState !== g) return;
    if (bal != null && bal >= GAS_MIN_WEI) {
      g.imxBal = bal;
      g.assistPhase = 'done';
      patchGas();
      resumeAfterGas(g);
      return;
    }
  }
  // Broadcast but not seen yet — say so honestly rather than claiming success.
  g.assistPhase = 'slow';
  patchGas();
}

// Pick up whatever the gas shortfall interrupted. A beat first, so "you're set for gas"
// registers before the wallet prompt appears on top of it.
function resumeAfterGas(g) {
  if (typeof g.retry !== 'function') return;
  setTimeout(() => {
    if (gasState !== g) return; // they moved on; don't drag them back
    const retry = g.retry;
    g.retry = null;             // once only — a retry that fails again must not loop
    setGasState(null);
    // The transfer panel borrows #trade-status for the gas card and strips its state class
    // (see patchGas). Hand it back before the action starts writing progress into it.
    if (g.ctx === 'transfer') {
      const el = root()?.querySelector('#trade-status');
      if (el) { el.className = 'trade-status'; el.innerHTML = ''; }
    }
    retry();
  }, 1400);
}

// Re-runs a form action against the LIVE form rather than the node captured when it failed:
// the panel is rebuilt in between, so the original node is detached by the time we retry.
const retryForm = (sel, fn) => () => { const f = root()?.querySelector(sel); if (f) fn(f); };

// Quote the self-funded fallback (bridge from mainnet) if it hasn't been quoted yet.
// Skipped while the assist path is offered, so we don't spend a Squid call on a member
// who's about to get their gas for free.
async function ensureGasQuote(g) {
  if (!g || g.quote !== 'unfetched') return; // already quoted, quoting, or known unavailable
  if (!g.from) { g.quote = null; patchGas(); return; }
  g.quote = 'loading';
  patchGas();
  let q = await fetchGasQuote(g.from, g.needWei);
  if (q == null && gasState === g) {
    await new Promise(r => setTimeout(r, 1200));
    if (gasState === g) q = await fetchGasQuote(g.from, g.needWei);
  }
  if (gasState === g) { g.quote = q; patchGas(); }
}

// Read the zkEVM IMX balance + what the wallet holds on mainnet (IMX first, then ETH),
// pick the cheapest one-tap source, and quote an exact-output top-up of GAS_TARGET_IMX.
// Renders into whichever surface the calling flow lives in (Buy modal, or the inline
// Sell/Transfer status slot).
// `retry` is what the member was actually trying to do when they ran out of gas. Once the
// IMX lands we run it for them: telling someone to "try again" immediately after we fixed
// the only thing stopping them is a pointless extra click.
// `needWei` is how much gas this particular action actually needs, when we know it. Most
// actions need a rounding error and leave it null; cash-out needs a real amount, and a free
// grant that still leaves someone short is worse than not offering one (see assistCovers).
// Every call takes a ticket. The staleness guard used to compare the CONTEXT string, and both
// cash-out routes pass the same one ('cashout'), so two overlapping calls each believed they
// were current and the slower one won. That was harmless while only the canonical route ever
// reached here, because both calls carried the same requirement. Now they can carry 0.002 IMX
// or thirty-something, four orders of magnitude apart, and every decision downstream keys off
// it: the panel header, the "you need about {x}" line, whether the free grant is offered, the
// over-cap warning, the refund note and the size of the top-up bridge. A late answer from the
// route the member has already left must not write any of them.
let gasSeq = 0;
async function showGasHelp(ctx, retry = null, needWei = null) {
  const seq = ++gasSeq;
  setGasState({ ctx, retry, needWei, imxBal: null, mainnetEthWei: null, mainnetImxWei: null, from: null, quote: 'loading', assist: 'checking', assistPhase: null });
  patchGas();
  const [imxBal, elsewhere, assist] = await Promise.all([
    readNative(account),
    fetch(`/api/market/creatures/eth-elsewhere/${account}`).then(r => r.ok ? r.json() : null).catch(() => null),
    fetchGasAssist(),
  ]);
  if (gasSeq !== seq) return; // superseded by a later call (route switch, re-quote)
  const mainnetEthWei = elsewhere?.mainnetEthWei ?? null;
  const mainnetImxWei = elsewhere?.mainnetImxWei ?? null;
  // Prefer bridging IMX they already hold on mainnet (no swap, cheaper); else swap a little
  // mainnet ETH; else there's nothing to one-tap — fall back to the deep-link.
  // "Can we one-tap this?" is a question about whether the wallet can actually FUND the
  // bridge, not whether it holds a non-zero balance. It used to be a bare `> 0n`, so a few
  // wei of leftover mainnet ETH — dust almost every wallet carries — was enough to route the
  // member into a bridge they could never sign AND to suppress the card on-ramp below, which
  // is the only route that works from an empty mainnet wallet. That is exactly the "it wont
  // let me bc i dont have enough funds" a member reported. The buy-side funds panel has
  // always checked against a gas reserve; this one now does the same.
  let hasImxL1 = false, hasEth = false;
  const reserve = BigInt(Math.round(BRIDGE_GAS_RESERVE_ETH * 1e6)) * 10n ** 12n;
  try { hasImxL1 = mainnetImxWei != null && BigInt(mainnetImxWei) > 0n && BigInt(mainnetEthWei ?? 0) >= reserve; } catch { hasImxL1 = false; }
  try { hasEth = mainnetEthWei != null && BigInt(mainnetEthWei) > reserve; } catch { hasEth = false; }
  const from = hasImxL1 ? 'imx' : hasEth ? 'eth' : null;
  // When we can cover the gas, that IS the answer — hold the self-funded quote back
  // ('unfetched') so a member who's one click from free gas doesn't burn a Squid call.
  // Any other outcome quotes the fallback immediately, as before.
  //
  // "Can cover" has to mean cover THIS action. A grant tops up to a fraction of an IMX; a
  // cash-out relay wants tens. Testing availability alone made us skip the fallback quote for
  // exactly the members the fallback existed for, and they landed on a panel with nothing in
  // it. Same test as gasAssistExclusive and gasAssistHtml, so all three agree.
  const canAssist = !!assist?.available && assistCovers({ needWei }, assist);
  setGasState({
    ctx, retry, needWei, imxBal, mainnetEthWei, mainnetImxWei, from, assist,
    assistPhase: null, assistErr: null, assistTx: null,
    quote: canAssist ? 'unfetched' : 'loading',
  });
  patchGas();

  if (canAssist) return;
  if (!from) { gasState.quote = null; patchGas(); return; }
  // The server already retries Squid's 429s (the shared integrator id rate-limits easily), but
  // give it a second window here too: a null quote is what drops the user to the empty Squid
  // deep-link, so that fallback should mean "genuinely unavailable", not "one rate-limit blip".
  let q = await fetchGasQuote(from, needWei);
  if (q == null && gasSeq === seq) {
    await new Promise(r => setTimeout(r, 1200));
    if (gasSeq === seq) q = await fetchGasQuote(from, needWei);
  }
  if (gasSeq === seq) { gasState.quote = q; patchGas(); }
}

// How much IMX a top-up should actually deliver, given what the calling action needs.
//
// This used to be the flat GAS_TARGET_IMX for every caller, which quietly made the whole
// panel useless for the one action that needs a real amount. A cash-out relay fee ran 54-215
// IMX on the day it was measured, so a member short of gas was offered 5 IMX, told "you're
// all set" when it landed, and hit the identical wall. Buys, sells and transfers still pass
// needWei null: they need a rounding error of gas and the flat target is right for them.
//
// The margin is deliberately generous, because the two ways of being wrong are not
// remotely symmetric. The relay fee is a DEPOSIT, not a price: Axelar refunds whatever the
// Ethereum-side execution didn't use, and in traced withdrawals the surplus came back about
// 100 seconds later, with the real net cost landing near 0.4-2 IMX. So overpaying costs a
// member a couple of minutes of float. Underpaying parks their ETH indefinitely: two
// withdrawals that went out underfunded on 2026-07-31 were still sitting approved and
// unexecuted nineteen days later, and that state does not heal on its own.
//
// The fee also moves violently, because it tracks Ethereum gas. On one observed day it ran
// 4.5 IMX at 0.13 gwei and 50+ IMX at 5.8 gwei for a SMALLER withdrawal, inside three hours.
// Topping up to the number we last saw is how someone pays for a bridge and is still short
// when they get back.
const GAS_NEED_MARGIN = 2.0;
function gasTopUpImx(needWei) {
  if (needWei == null) return GAS_TARGET_IMX;
  const need = Number(needWei) / 1e18;
  if (!Number.isFinite(need) || need <= 0) return GAS_TARGET_IMX;
  return Math.min(GAS_MAX_IMX, Math.max(GAS_TARGET_IMX, Math.ceil(need * GAS_NEED_MARGIN)));
}

// One gas-quote request; null on any non-OK / error (caller decides whether to retry or fall
// back to the deep-link). `needWei` is the calling action's real requirement when it has one.
async function fetchGasQuote(from, needWei = null) {
  try {
    const res = await fetch('/api/market/creatures/bridge/gas/quote', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ address: account, needImx: String(gasTopUpImx(needWei)), from }),
    });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

// Ask the server to mint a card on-ramp session URL that lands on the right chain (network is
// pinned server-side; Transak's deprecated bare URLs defaulted to ETH-on-Ethereum). chain
// 'ethereum' is LAND; 'zkevm' is Creatures, where `token` picks ETH (price) or IMX (gas).
// Returns null when the on-ramp isn't configured/available — zkEVM callers then fall back to
// ONRAMP_URL_ZKEVM, LAND omits the CTA. `amount` (in `token` units) prefills the widget's buy
// amount as an editable default. The URL is single-use and expires in ~5 min, so callers mint
// it on click (see openOnramp), never ahead of time.
async function fetchOnrampUrl(chain, token = 'ETH', fiat = 0) {
  try {
    const f = Number(fiat) > 0 ? `&fiat=${encodeURIComponent(Math.round(Number(fiat)))}` : '';
    const r = await fetch(`/api/market/onramp?chain=${encodeURIComponent(chain)}&token=${encodeURIComponent(token)}&address=${account}${f}`);
    if (!r.ok) return null;
    const j = await r.json();
    return j.url || null;
  } catch { return null; }
}

// Open the card on-ramp in a new tab. Sessions are single-use and expire in ~5 min, so we mint
// ON CLICK, not ahead. The blank tab is opened synchronously first so it still counts as a user
// gesture (popup blockers would kill a window.open that comes after the await). `fiat` (USD)
// prefills the amount. zkEVM falls back to Immutable's keyless hosted page if minting fails;
// LAND has no keyless fallback, so the tab just closes.
async function openOnramp(chain, token, fiat) {
  const tab = window.open('', '_blank');
  if (tab) tab.opener = null;
  let url = null;
  try { url = await fetchOnrampUrl(chain, token, fiat); } catch { url = null; }
  if (!url && chain === 'zkevm') url = ONRAMP_URL_ZKEVM;
  if (url) {
    // noreferrer matters: Transak 403s the widget (T-INF-201) if a Referer outside the
    // partner account's whitelist reaches it. The server also sends Referrer-Policy:
    // same-origin site-wide; this is belt-and-braces for the popup fallback path.
    if (tab) tab.location = url; else window.open(url, '_blank', 'noopener,noreferrer');
  } else if (tab) {
    tab.close();
  }
}

// Repaint the gas panel wherever it currently lives. Buy renders it inside the modal
// (buyStatusHtml), Sell inside its status row (sellStatusHtml), Transfer writes it into
// the form's status element directly.
function patchGas() {
  if (!gasState) return;
  if (gasState.ctx === 'buy')  return patchModal();
  if (gasState.ctx === 'sell') return patchSellStatus();
  // Bidding and accepting a bid both render from two surfaces at once (the token modal and
  // the browse/sell strip), so they repaint the same pair their own status lines do.
  if (gasState.ctx === 'offer')   { patchModal(); patchCollStrip(); return; }
  if (gasState.ctx === 'accept')  { patchModal(); patchSellView(); return; }
  if (gasState.ctx === 'cashout') return patchCashoutMove();
  if (gasState.ctx === 'transfer') {
    // #trade-status is hidden until it carries an is-* state class; for the full panel we
    // drop that class so the slot shows as a plain block (handleTransferSubmit restores
    // the status styling on the next attempt).
    const el = root()?.querySelector('#trade-status');
    if (el) { el.className = 'trade-gas-slot'; el.innerHTML = gasHelpHtml(); }
  }
}

// --- One-tap bridge (Squid): persistent job + live tracker ---

function saveBridge() {
  try {
    if (bridgeJob && bridgeJob.hash) localStorage.setItem(BRIDGE_STORE, JSON.stringify(bridgeJob));
    else localStorage.removeItem(BRIDGE_STORE);
  } catch { /* private mode — tracking still works for this session */ }
}
function loadSavedBridge() {
  try {
    const raw = localStorage.getItem(BRIDGE_STORE);
    if (!raw) return null;
    const j = JSON.parse(raw);
    if (!j?.hash || !j.startedAt || Date.now() - j.startedAt > 24 * 60 * 60 * 1000) {
      localStorage.removeItem(BRIDGE_STORE);
      return null;
    }
    // Only resume a bridge that's still in flight (waiting/slow). A finished job (done/error)
    // has no live purpose across a reload — restoring it just leaves a stale global that
    // suppresses the next top-up's action button and shows a day-old banner.
    //
    // The exception is a message that stalled out of relay gas. That one is NOT finished: the
    // member's ETH is sitting in an approved-but-unexecuted Axelar message and the only thing
    // that frees it is the top-up button we render off this job. Dropping it on reload deletes
    // the sole route back to their money, which is how two of these ended up untouched for
    // nineteen days. It is kept, and only it.
    if ((j.phase === 'done' || j.phase === 'error') && !j.stalled) {
      localStorage.removeItem(BRIDGE_STORE);
      return null;
    }
    return j;
  } catch { return null; }
}
function dismissBridge() {
  const wasCashout = isCashout(bridgeJob);
  setBridgeJobRaw(null);
  try { localStorage.removeItem(BRIDGE_STORE); } catch { /* fine */ }
  patchBridgeBanner();
  patchModal();
  // Whichever money view is up re-reads its balances: the move just changed them, so the
  // refreshed screen should offer what is actually left. Each view ignores the call when
  // it is not the one on screen.
  cashOutBridgeDismissed(wasCashout);
  addFundsBridgeDismissed();
}

function fmtElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// A cash-out runs the same rails the other way (zkEVM → mainnet) — dir 'out' flips the
// source-chain explorer, the route chips and the copy everywhere below.
const isOutBridge = b => b?.dir === 'out';

function bridgeLinksHtml(b) {
  if (!b?.hash) return '';
  const axelar = b.axelarUrl || `https://axelarscan.io/gmp/${b.hash}`;
  const src = isOutBridge(b)
    ? `<a href="${EXPLORER}/tx/${esc(b.hash)}" target="_blank" rel="noopener">${esc(t('trade.bridge.zkExplorer'))}</a>`
    : `<a href="https://etherscan.io/tx/${esc(b.hash)}" target="_blank" rel="noopener">${esc(t('trade.bridge.etherscan'))}</a>`;
  return `${src}
    · <a href="${esc(axelar)}" target="_blank" rel="noopener">${esc(t('trade.bridge.axelar'))}</a>`;
}

// --- Bridge tracker card (Squid-inspired, Highrise-branded) --------------------------------
// A self-contained card that becomes the focal element of the funds/gas panel while a bridge
// is underway — the panel drops its own quote/CTA chrome for it (see gasHelpHtml/fundsHelpHtml).
// Covers every card phase: waiting/slow (live stepper) and done/error (hero result).
const ETA_MINS = b => (b.mins ? `~${b.mins} ${t('trade.bridge.min')}` : t('trade.bridge.mins.few'));

// Amount in its own units — "0.0004 ETH" / "5.05 IMX".
function fmtBridgeAmt(v, sym) {
  if (v == null) return '—';
  return sym === 'IMX' ? fmtImx(v) : fmtEth(v);
}
// One token avatar (real brand mark); `gas` adds the ⛽ spark on the destination coin.
function bridgeCoinHtml(sym, gas) {
  const imx = sym === 'IMX';
  return `<span class="trade-bcoin trade-bcoin-${imx ? 'imx' : 'eth'}">
    <img src="${imx ? '/img/brands/imx.png' : '/img/brands/eth.png'}" alt="" width="30" height="30">
    ${gas ? `<span class="trade-bcoin-spark" aria-hidden="true">${ico('fuel', 12)}</span>` : ''}
  </span>`;
}
// Source → destination token pair for the card header.
function bridgePairHtml(b) {
  const gas = isGasBridge(b);
  return `<div class="trade-bpair" aria-hidden="true">
    ${bridgeCoinHtml(b.fromSym || 'ETH')}
    <span class="trade-bpair-arrow">→</span>
    ${bridgeCoinHtml(b.toSym || (gas ? 'IMX' : 'ETH'), gas)}
  </div>`;
}
// The Squid-style from→to detail rows (Send/receive · Route · Time), or the summary on done.
function bridgeRowsHtml(b, done) {
  const gas = isGasBridge(b), out = isOutBridge(b);
  const fromSym = b.fromSym || 'ETH', toSym = b.toSym || (gas ? 'IMX' : 'ETH');
  const chip = (img, name) => `<span class="trade-bchip"><img src="${img}" alt="" width="14" height="14">${esc(name)}</span>`;
  const eth = chip('/img/brands/eth.png', 'Ethereum'), imm = chip('/img/brands/immutable.png', 'Immutable');
  const row = (ic, lbl, val) => `<div class="trade-brow"><span class="trade-brow-ic" aria-hidden="true">${ic}</span><span class="trade-brow-lbl">${esc(lbl)}</span><span class="trade-brow-val">${val}</span></div>`;
  const clock = `<b data-bridge-elapsed>${esc(fmtElapsed(Date.now() - b.startedAt))}</b>`;
  const rows = [];
  if (done) {
    rows.push(row(ico('check', 15), t('trade.bridge.row.received'), `<span class="trade-brow-to">${esc(fmtBridgeAmt(b.toEth, toSym))}</span>`));
    rows.push(row(ico('chain', 15), t('trade.bridge.row.on'), out ? eth : imm));
    rows.push(row('◷', t('trade.bridge.row.took'), clock));
  } else {
    if (b.fromEth != null) rows.push(row('↔', t('trade.bridge.row.sendrecv'), `${esc(fmtBridgeAmt(b.fromEth, fromSym))} <span class="trade-brow-sep">→</span> <span class="trade-brow-to">~${esc(fmtBridgeAmt(b.toEth, toSym))}</span>`));
    rows.push(row(ico('chain', 15), t('trade.bridge.row.route'), out ? `${imm}<span class="trade-brow-sep">→</span>${eth}` : `${eth}<span class="trade-brow-sep">→</span>${imm}`));
    rows.push(row('◷', t('trade.bridge.row.time'), `${clock} ${esc(t('trade.bridge.elapsed'))} <span class="trade-brow-sep">→</span> <span class="trade-brow-to">${esc(ETA_MINS(b))}</span>`));
  }
  return `<div class="trade-brows">${rows.join('')}</div>`;
}
// Step labels for the live stepper — the source/destination pair flips with direction.
function bridgeStepKeys(b) {
  return isOutBridge(b)
    ? ['trade.bridge.step1.out', 'trade.bridge.step2.out', 'trade.bridge.step3']
    : ['trade.bridge.step1', 'trade.bridge.step2', 'trade.bridge.step3'];
}
function bridgeCardHtml(b) {
  const gas = isGasBridge(b), out = isOutBridge(b);
  if (b.phase === 'done') {
    return `<div class="trade-bcard is-ok" role="status" aria-live="polite">
      <div class="trade-bcard-hd"><div class="trade-bcard-badge" aria-hidden="true">${ico('check', 20)}</div>
        <h4>${esc(t(gas ? 'trade.gas.bridge.done'
          : out ? (b.queuedDelivery ? 'trade.cashout.move.queued' : b.deliveryUnsure ? 'trade.cashout.move.doneUnsure' : 'trade.cashout.move.done')
          : 'trade.bridge.done'))}</h4>
        ${out ? `<p>${esc(t(b.queuedDelivery ? 'trade.cashout.move.queuedSub'
          : b.deliveryUnsure ? 'trade.cashout.move.doneUnsureSub' : 'trade.cashout.move.doneSub'))}</p>` : ''}</div>
      <div class="trade-bcard-body">${bridgeRowsHtml(b, true)}
        ${out ? `<button class="trade-bcard-btn is-ghost" data-act="add-eth-mainnet" type="button">${esc(t('trade.cashout.move.seeInMM'))}</button>` : ''}
        ${/* The moment the money lands is the moment "so where do I actually sell this?"
              arrives, and it used to be answered by one sentence ending "as usual". Send
              them to the comparison in the guide rather than leaving them to search. */''}
        ${out ? `<button class="trade-bcard-btn is-ghost" data-act="cashout-howto" type="button">${esc(t('trade.cashout.move.whereSell'))}</button>` : ''}
        <button class="trade-bcard-btn" data-act="bridge-dismiss" type="button">${esc(t('trade.bridge.card.done'))}</button>
        <div class="trade-bcard-links">${bridgeLinksHtml(b)}</div></div></div>`;
  }
  if (b.phase === 'error') {
    return `<div class="trade-bcard is-bad" role="alert">
      <div class="trade-bcard-hd"><div class="trade-bcard-badge" aria-hidden="true">!</div>
        <h4>${esc(t('trade.bridge.card.failedH'))}</h4>
        <p>${esc(b.msg || t('trade.bridge.failed'))}</p></div>
      <div class="trade-bcard-body">
        <button class="trade-bcard-btn is-retry" data-act="bridge-dismiss" type="button">${esc(t('trade.bridge.card.retry'))}</button>
        <div class="trade-bcard-links">${bridgeLinksHtml(b)}</div></div></div>`;
  }
  // Live — waiting / slow.
  const idx = { submitted: 0, src_confirmed: 1, bridging: 1, arrived: 2 }[b.stage] ?? 0;
  const fill = idx * (100 / 3); // node centres sit at 1/6, 3/6, 5/6 — fill runs centre-to-centre
  const steps = bridgeStepKeys(b).map((k, i) => {
    const cls = i < idx ? 'is-done' : i === idx ? 'is-active' : '';
    const ic = i < idx ? ico('check', 13) : i === idx ? '<span class="trade-mini-spin" aria-hidden="true"></span>' : '·';
    return `<div class="trade-bstep ${cls}"><span class="trade-bstep-dot">${ic}</span><span class="trade-bstep-lbl">${esc(t(k))}</span></div>`;
  }).join('');
  return `<div class="trade-bcard" role="status" aria-live="polite">
    <div class="trade-bcard-hd">
      ${bridgePairHtml(b)}
      <h4>${esc(t(gas ? 'trade.gas.bridgebar.bridging' : out ? 'trade.cashout.move.bridging' : 'trade.bridgebar.bridging'))}</h4>
      <p>${esc(t(gas ? 'trade.gas.card.sub' : out ? 'trade.cashout.move.card.sub' : 'trade.bridge.card.sub'))}</p>
      ${b.phase === 'slow' ? `<span class="trade-bcard-slow">${esc(t('trade.bridgebar.slowTag'))}</span>` : ''}
    </div>
    <div class="trade-bcard-body">
      <div class="trade-bsteps"><span class="trade-bsteps-fill" style="width:${fill}%"></span>${steps}</div>
      ${bridgeRowsHtml(b, false)}
      <div class="trade-bcard-links">${bridgeLinksHtml(b)}</div>
    </div></div>`;
}

// Slim always-visible banner (under the wallet bar) so the bridge stays in view —
// and survives — wherever the user goes. Dismissible once terminal.
function bridgeBannerHtml() {
  const b = bridgeJob;
  if (!b || (!b.hash && !BRIDGE_TERMINAL.has(b.phase))) return '';
  // While a money view is showing this same job as a full tracker card, the slim banner is
  // a duplicate — same job, two progress lines, two dismiss buttons. Stand down, but ONLY
  // for the view that owns the job: the banner is the only tracker left the moment they
  // navigate away, and a top-up bridging while they read the cash-out page still needs it.
  if (onFundsView() && CARD_PHASES.has(b.phase)
    && (tradeTab === 'cash-out' ? isCashout(b) : !isOutBridge(b))) return '';
  const stepKeys = bridgeStepKeys(b);
  const stageKey = { submitted: stepKeys[0], src_confirmed: stepKeys[1], bridging: stepKeys[1], arrived: stepKeys[2] }[b.stage] || stepKeys[0];
  const dismiss = BRIDGE_TERMINAL.has(b.phase)
    ? `<button class="trade-bridgebar-x" data-act="bridge-dismiss" type="button" aria-label="${esc(t('trade.bridgebar.dismiss'))}">×</button>` : '';
  if (b.phase === 'done') {
    return `<div class="trade-bridgebar is-ok"><span aria-hidden="true">${ico('check', 16)}</span><span>${esc(t(isGasBridge(b) ? 'trade.gas.bridgebar.done' : isOutBridge(b) ? 'trade.cashout.move.bardone' : 'trade.bridgebar.done'))}</span><span class="trade-bridgebar-links">${bridgeLinksHtml(b)}</span>${dismiss}</div>`;
  }
  if (b.phase === 'error') {
    return `<div class="trade-bridgebar is-bad"><span aria-hidden="true">${ico('alert', 16)}</span><span>${esc(b.msg || t('trade.bridge.failed'))}</span><span class="trade-bridgebar-links">${bridgeLinksHtml(b)}</span>${dismiss}</div>`;
  }
  const slow = b.phase === 'slow' ? ` ${esc(t('trade.bridgebar.slowTag'))}` : '';
  const coin = sym => sym === 'IMX' ? '/img/brands/imx.png' : '/img/brands/eth.png';
  return `
    <div class="trade-bridgebar" role="status" aria-live="polite">
      <span class="trade-bbar-pair" aria-hidden="true">
        <img src="${coin(b.fromSym || 'ETH')}" alt="" width="20" height="20">
        <img src="${coin(b.toSym || (isGasBridge(b) ? 'IMX' : 'ETH'))}" alt="" width="20" height="20">
      </span>
      <span class="trade-bbar-txt">${esc(t(isGasBridge(b) ? 'trade.gas.bridgebar.bridging' : isOutBridge(b) ? 'trade.cashout.move.bridging' : 'trade.bridgebar.bridging'))} — ${esc(t(stageKey))}${slow}</span>
      <span class="trade-bbar-bar" aria-hidden="true"><i data-bridge-bar></i></span>
      <span class="trade-bbar-time"><b data-bridge-elapsed>${esc(fmtElapsed(Date.now() - b.startedAt))}</b>${b.mins ? ` / ~${esc(String(b.mins))} min` : ''}</span>
      <span class="trade-bridgebar-links">${bridgeLinksHtml(b)}</span>
      ${dismiss}
    </div>`;
}
function patchBridgeBanner() {
  const el = root()?.querySelector('#trade-bridgebar-slot');
  if (el) el.innerHTML = bridgeBannerHtml();
}

// 1-second UI tick for the elapsed clocks + ETA bars (panel + banner) — direct DOM
// writes, no re-render.
let bridgeTickTimer = null;
function startBridgeTicker() {
  if (bridgeTickTimer) return;
  bridgeTickTimer = setInterval(() => {
    const b = bridgeJob;
    if (!b || !['waiting', 'slow'].includes(b.phase) || !root()) { clearInterval(bridgeTickTimer); bridgeTickTimer = null; return; }
    root().querySelectorAll('[data-bridge-elapsed]').forEach(el => { el.textContent = fmtElapsed(Date.now() - b.startedAt); });
    if (b.mins) {
      const w = `${Math.min(96, ((Date.now() - b.startedAt) / (b.mins * 60000)) * 100)}%`;
      root().querySelectorAll('[data-bridge-bar]').forEach(el => { el.style.width = w; });
    }
  }, 1000);
}

function bridgeStatusHtml() {
  const b = bridgeJob;
  if (!b) return '';
  // waiting/slow/done/error render as the full card; the brief switch/approve/confirm/back
  // phases (before a tx hash exists) stay a small inline status line under the quote.
  if (CARD_PHASES.has(b.phase)) return bridgeCardHtml(b);
  const STEP = isOutBridge(b)
    ? { switch: 'trade.cashout.move.switch', approve: 'trade.cashout.move.approve', confirm: 'trade.cashout.move.confirm' }
    : { switch: 'trade.bridge.switch', confirm: 'trade.bridge.confirm', back: 'trade.bridge.back' };
  return `<div class="trade-status is-info"><span class="trade-mini-spin" aria-hidden="true"></span><span>${esc(t(STEP[b.phase]))}</span></div>`;
}

function setBridgeJob(patchFields) {
  setBridgeJobRaw({ ...bridgeJob, ...patchFields });
  saveBridge();
  patchModal();
  patchBridgeBanner();
  patchGas(); // keep the inline Sell/Transfer gas panels in step with the bridge
  patchCashout(); // and the cash-out modal's move screen / tracker card
  patchTopup(); // and the Add-funds modal
  if (patchFields.phase === 'done') {
    refreshAfterBridge();
    // A self-funded gas top-up landing is the same event as the free assist landing, and it
    // deserves the same follow-through. It never got it: only the assist path called
    // resumeAfterGas, so someone who paid for their own IMX came back to a panel still
    // showing the old shortfall and a dead button, with no clue that the thing they just
    // bought had fixed it. Re-read the balance first, so both this and the completion copy
    // are judging against what actually arrived rather than what we knew before.
    if (bridgeJob?.kind === 'gas' && gasState) {
      const g = gasState;
      readNative(account).then(bal => {
        if (gasState !== g) return;
        if (bal != null) g.imxBal = bal;
        patchGas();
        const need = g.needWei != null ? BigInt(g.needWei) : null;
        if (need == null || (bal != null && bal >= need)) resumeAfterGas(g);
      }).catch(() => {});
    }
  }
}

// A bridge just landed funds on zkEVM (the ETH ERC-20 for a price bridge, native IMX for a
// gas top-up). Refresh the wallet-bar balances so the new funds show WITHOUT a reload — the
// old code only repainted the tracker, leaving the balances stale until the next full render.
// Staggered because the injected wallet provider can serve a cached balance for a beat after
// the mainnet→zkEVM switch dance, until it sees a fresh block.
let bridgeRefreshTimers = [];
function refreshAfterBridge() {
  bridgeRefreshTimers.forEach(clearTimeout);
  refreshBalance();
  bridgeRefreshTimers = [4000, 10000, 20000].map(ms => setTimeout(() => { if (account) refreshBalance(); }, ms));
}

// A gas bridge moves native IMX (not the ETH ERC-20), so it lands in a different balance
// and gets its own copy. kind defaults to 'eth' for older persisted jobs. A cash-out is
// the reverse direction entirely (zkEVM ETH → mainnet ETH).
const isGasBridge = b => (b || bridgeJob)?.kind === 'gas';
const isCashout = b => (b || bridgeJob)?.kind === 'cashout';

// One server-side status read for a job (a fresh signal from the provider, not the wallet's
// cached balance). Timed out so it can't hang the caller; returns the parsed payload or null.
//
// A Layerswap cash-out is tracked by its swap id rather than the tx hash: the transfer is a
// bare ERC-20 send, so the hash means nothing to anyone but the source chain. Both providers
// answer in the same `stage` vocabulary, so everything downstream of here is shared.
async function fetchBridgeStatus(job) {
  try {
    if (job.swapId) {
      const r = await fetch(`/api/market/creatures/cashout/ls/status?id=${encodeURIComponent(job.swapId)}`, { signal: AbortSignal.timeout(9000) });
      if (!r.ok) return null;
      const s = await r.json();
      // Layerswap has no Axelar message to link to, so the source-chain tx stands in as
      // "show me the proof" — the tracker renders whichever url it is handed.
      return { stage: s.stage, axelarUrl: s.destUrl || s.srcUrl || null };
    }
    const dir = job.dir === 'out' ? '&dir=out' : '';
    const r = await fetch(`/api/market/creatures/bridge/status?tx=${job.hash}&quoteId=${encodeURIComponent(job.quoteId || '')}&requestId=${encodeURIComponent(job.requestId || '')}${dir}`, { signal: AbortSignal.timeout(9000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
// The live job for a given transaction, or null once it's finished / been replaced.
//
// Identity is the TX HASH, never the object: setBridgeJob assigns a brand-new object on
// every update (`bridgeJob = {...bridgeJob, ...fields}`), so an `=== job` check goes false
// the instant anything about the job changes — including its own stage advancing. That is
// what froze the tracker: the first stage update made the poll loop believe it had been
// superseded, so it stopped, and only the visibilitychange kick moved it again.
const liveBridge = hash => (bridgeJob?.hash && bridgeJob.hash === hash && bridgeJob.phase === 'waiting') ? bridgeJob : null;

// Apply a status payload to the active job. Returns true when the bridge is resolved (done /
// error) or the job is no longer active — i.e. the tracking loop should stop.
function applyBridgeStatus(hash, s) {
  const job = liveBridge(hash);
  if (!job) return true; // finished or superseded — stop tracking
  // Layerswap could not fill the swap and sent the ETH back to the wallet it came from.
  // That is not "failed" as far as the member is concerned — nothing is lost and nothing
  // needs chasing — so it gets its own wording rather than the generic bridge failure.
  if (s.stage === 'refunded') { setBridgeJob({ phase: 'error', msg: t('trade.cashout.route.refunded'), axelarUrl: s.axelarUrl || job.axelarUrl }); return true; }
  if (s.stage === 'failed' || s.stage === 'failed_src') { setBridgeJob({ phase: 'error', msg: t('trade.bridge.failed'), axelarUrl: s.axelarUrl || job.axelarUrl }); return true; }
  // Out of relay gas. Recoverable, but only by calling addNativeGas on the source chain's gas
  // service, which nobody discovers unaided: two cash-outs left underfunded on 2026-07-31 were
  // still approved and unexecuted nineteen days later. Keep the log index so the panel can
  // offer the top-up as a button instead of just naming the problem.
  if (s.stage === 'needs_gas') {
    setBridgeJob({ phase: 'error', msg: t('trade.bridge.needsGas'), axelarUrl: s.axelarUrl || job.axelarUrl,
      stalled: true });
    return true;
  }
  // Squid reports the funds have landed on zkEVM — complete NOW rather than waiting on the
  // wallet balance read, which the injected provider can serve stale after the chain switch
  // (the old bug: tracker never flipped to done until a reload).
  if (s.stage === 'arrived') {
    // For a CANONICAL cash-out, "executed" is not the same as "paid out". When the root
    // bridge's flow-rate guard is on, or the amount is over the per-transfer threshold, the
    // Ethereum-side message executes and then parks the ETH in a 24-hour queue that the
    // member has to release with their own mainnet transaction. Axelar reports that as
    // executed, and we were turning it into "Your ETH landed on Ethereum! 🎉" — the single
    // most misleading thing this screen could say. Confirm before celebrating.
    if (job.kind === 'cashout' && !job.swapId) {
      setBridgeJob({ stage: 'arrived', axelarUrl: s.axelarUrl || job.axelarUrl });
      confirmCanonicalDelivery(job.hash);
      return true;
    }
    setBridgeJob({ phase: 'done', stage: 'arrived', axelarUrl: s.axelarUrl || job.axelarUrl });
    return true;
  }
  if (s.stage !== job.stage || (s.axelarUrl && s.axelarUrl !== job.axelarUrl)) setBridgeJob({ stage: s.stage, axelarUrl: s.axelarUrl || job.axelarUrl });
  return false;
}

// Background tabs get their timers throttled to ~once a minute, so while the user watches the
// bridge on Axelarscan the poll loop below is asleep. Kick one immediate status check the
// moment they return, so the tracker resolves on focus instead of up to a minute later.
let bridgeVisibilityWired = false;
function wireBridgeVisibility() {
  if (bridgeVisibilityWired || typeof document === 'undefined') return;
  bridgeVisibilityWired = true;
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    const job = bridgeJob;
    if (!job?.hash || job.phase !== 'waiting') return;
    const s = await fetchBridgeStatus(job);
    if (s) applyBridgeStatus(job.hash, s);
  });
}

// The tracking loop — independent of any screen. Resumable: runs off bridgeJob alone,
// so it works identically right after sending and after a page reload mid-bridge.
let trackingHash = null; // the tx one loop is already following
async function trackBridge() {
  const start = bridgeJob;
  if (!start?.hash) return;
  const hash = start.hash; // the loop's identity for the whole run — see liveBridge()
  if (trackingHash === hash) return; // a loop is already on this one; don't double the polling
  trackingHash = hash;
  startBridgeTicker();
  wireBridgeVisibility();
  const needWei = BigInt(start.needWei);
  // Only immutable fields come off the starting snapshot; everything mutable is re-read
  // from liveBridge(hash) inside the loop.
  const { startedAt, mins } = start;
  // Wait ≥25 min (or 2× ETA) from when the bridge STARTED, with a 10-min floor from
  // now so a just-resumed old job still gets a fair polling window.
  const deadline = Math.max(startedAt + Math.max(25 * 60 * 1000, (mins || 0) * 120000), Date.now() + 10 * 60 * 1000);
  let tick = 0;
  // A read through the wallet provider can HANG indefinitely (zkEVM RPC slow/unresponsive, or
  // the tab backgrounded) — that must never stall the loop, or the reliable server-side status
  // poll never runs and the tracker sticks until a reload (the reported bug). So cap every
  // wallet read, and poll status FIRST.
  const readWithTimeout = (p, ms) => Promise.race([Promise.resolve(p).catch(() => null), new Promise(res => setTimeout(() => res(null), ms))]);
  try {
    while (Date.now() < deadline) {
      // Re-read the job every pass: it's a fresh object after each update, so anything held
      // across an await is stale by definition.
      let cur = liveBridge(hash);
      if (!cur) return;
      // PRIMARY signal — server-side Squid status. Every ~20s, and BEFORE the wallet read so a
      // slow read can't keep it from ever running.
      if (tick % 2 === 0) {
        const s = await fetchBridgeStatus(cur);
        if (s && applyBridgeStatus(hash, s)) return;
        cur = liveBridge(hash);
        if (!cur) return;
      }
      // SECONDARY signal — the balance actually crediting (covers the rare case Squid's status
      // lags the chain). Capped so a hung provider read can't freeze the loop. Not for
      // cash-outs: their destination balance lives on Ethereum mainnet, which the wallet
      // (sitting on zkEVM) can't read — Squid's status is the only signal there.
      if (cur.dir !== 'out' && needWei > 0n) {
        const read = isGasBridge(cur) ? readNative(cur.account) : readErc20(IMX_ETH_TOKEN, cur.account);
        const bal = await readWithTimeout(read, 9000);
        if (!liveBridge(hash)) return;
        if (bal != null && bal >= needWei) return setBridgeJob({ phase: 'done', stage: 'arrived' });
      }
      tick++;
      await new Promise(r => setTimeout(r, 10000));
    }
    if (liveBridge(hash)) setBridgeJob({ phase: 'slow' });
  } finally {
    // Release the slot however we leave — resolved, superseded, or timed out — so a resume
    // can pick this transaction up again.
    if (trackingHash === hash) trackingHash = null;
  }
}

// Send the prepared Squid bridge tx, then hand off to the resumable tracker. Shared by
// the ETH price bridge (Buy) and the IMX gas top-up (Buy/Sell/Transfer); `kind` and the
// arrival target `needWei` are all that differ.
async function runBridge(q, { kind, needWei, fromSym = 'ETH', toSym = 'ETH', fromChainHex = '0x1' }) {
  if (!q || q === 'loading' || !q.tx) return;
  if (bridgeJob && !BRIDGE_TERMINAL.has(bridgeJob.phase)) return; // one bridge at a time
  try {
    setBridgeJobRaw({ phase: 'switch', account, mins: null, startedAt: Date.now(), kind, fromSym, toSym, fromEth: q.fromEth, toEth: q.toEth });
    patchModal();
    patchGas();
    // Both hops go through switchToChain, NOT the raw request: it sets expectedChainHex so
    // the chainChanged echo is recognised as ours. Switching directly made the handler treat
    // it as an external change and run a full render(), which tore down and rebuilt this very
    // modal (twice per bridge, once per hop) — the "Add funds re-opens itself" bug.
    // The source chain, which is Ethereum for every Squid route we quote but is passed in
    // rather than assumed: the funding flow can start on an L2 now (see runTopupLayerswap),
    // and a hardcoded mainnet switch there would sign the deposit on the wrong network.
    await switchToChain(fromChainHex);
    setBridgeJob({ phase: 'confirm' });
    const hash = await eth().request({
      method: 'eth_sendTransaction',
      params: [{ from: account, to: q.tx.to, data: q.tx.data, value: q.tx.value, ...(q.tx.gas ? { gas: q.tx.gas } : {}) }],
    });
    setBridgeJob({ phase: 'back', hash });
    await switchToChain(ZK_CHAIN_ID_HEX); // back to Immutable zkEVM
    const mins = q.durationSeconds ? Math.max(1, Math.ceil(q.durationSeconds / 60)) : null;
    setBridgeJob({
      phase: 'waiting', hash, mins, startedAt: Date.now(), stage: 'submitted', kind,
      axelarUrl: null, needWei: needWei.toString(), quoteId: q.quoteId || '', requestId: q.requestId || '', account,
      fromSym, toSym, fromEth: q.fromEth, toEth: q.toEth,
    });
    trackBridge();
  } catch (err) {
    console.error('Bridge failed:', err);
    setBridgeJob({ phase: 'error', msg: friendlyError(err) });
  }
}

function handleBridgeNow() {
  // The funds panel is shared: it's driven by buyState during a Buy and offerState during a
  // make-offer. Bridge whichever one is currently showing it.
  const f = offerState?.phase === 'funds' ? offerState : buyState;
  const needWei = BigInt(Math.round((f?.need ?? 0) * 1e6)) * 10n ** 12n; // arrive when the ETH amount is covered
  return runBridge(f?.quote, { kind: 'eth', needWei });
}

function handleGasBridgeNow() {
  // Arrive when the amount we actually QUOTED has landed, not a flat 5 IMX. The two used to
  // be assumed equal, so a cash-out top-up of 80 IMX reported success the moment 5 arrived
  // and the member went back to a wall. Prefer the quote's own output; fall back to the
  // requirement, then to the flat target.
  const quoted = Number(gasState?.quote?.toEth);
  const target = Number.isFinite(quoted) && quoted > 0 ? quoted : gasTopUpImx(gasState?.needWei);
  const needWei = BigInt(Math.round(target * 1e6)) * 10n ** 12n;
  return runBridge(gasState?.quote, { kind: 'gas', needWei, fromSym: gasState?.from === 'imx' ? 'IMX' : 'ETH', toSym: 'IMX' });
}

// No wallet injected. On a computer that means no extension: install one. On a touch screen
// it almost never does: the member has the MetaMask app and opened this page in Safari or
// Chrome, where no extension exists to inject anything, so "install MetaMask" sends them in a
// circle (the club answered exactly this in Discord, tap by tap). Offer the app's own browser
// instead: the deep link opens this very page inside it, and the guide shows the taps for
// anyone who'd rather see them first.
const onTouchScreen = () => window.matchMedia('(pointer: coarse)').matches;
const mmDeepLink = () => `https://link.metamask.io/dapp/${location.host}${location.pathname}${location.search}`;
// { msg, act, how }: the notice, the MetaMask-styled action, and (phones only) the guide link.
function noWalletParts(style = '') {
  const btn = (href, label, extra = '') => `<a class="trade-mm-btn is-sm" href="${esc(href)}"${extra}${style}>
        <img class="trade-mm-logo" src="${METAMASK_IMG}" alt="" /><span>${esc(t(label))}</span></a>`;
  return onTouchScreen()
    ? { msg: t('trade.bar.phone'), act: btn(mmDeepLink(), 'trade.phone.open'),
        how: `<a class="trade-bar-how" href="/guides/marketplace/phone">${esc(t('trade.phone.how'))}</a>` }
    : { msg: t('trade.bar.install'), act: btn('https://metamask.io/download/', 'trade.install.btn', ' target="_blank" rel="noopener"'), how: '' };
}

function buyAreaHtml(it) {
  if (buyState?.phase === 'done') return buyStatusHtml();
  if (account && it.seller && it.seller.toLowerCase() === account) {
    return `<p class="trade-modal-own">${esc(t('trade.buy.own'))}</p>`;
  }
  const busyNow = buyState && BUY_BUSY_PHASES.has(buyState.phase);
  let btn;
  if (!eth()) {
    btn = onTouchScreen()
      ? `<a class="trade-send trade-buy-btn" href="${esc(mmDeepLink())}">${esc(t('trade.phone.open'))}</a>`
      : `<a class="trade-send trade-buy-btn" href="https://metamask.io/download/" target="_blank" rel="noopener">${esc(t('trade.install.btn'))}</a>`;
  } else if (!account) {
    btn = `<button class="trade-send trade-buy-btn" data-act="connect" type="button">${esc(t('trade.buy.connect'))}</button>`;
  } else if (!onRightChain()) {
    btn = `<button class="trade-send trade-buy-btn" data-act="switch" type="button">${esc(t('trade.net.switch'))}</button>`;
  } else {
    btn = `<button class="trade-send trade-buy-btn" data-act="buy" data-listing="${esc(it.listingId)}" type="button" ${busyNow ? 'disabled' : ''}>
      ${esc(t('trade.buy.btn'))} · ${esc(fmtEthFiat(it.totalEth ?? it.priceEth))}</button>`;
  }
  const gasNote = coll === 'land' ? `<p class="trade-beta-micro">${esc(t('trade.land.gasMicro'))}</p>` : '';
  return `<div class="trade-buy">${btn}${gasNote}${buyStatusHtml()}</div>`;
}

function setBuy(phase, extra) {
  buyState = { phase, ...extra };
  patchModal();
  if (phase === 'done') requestAnimationFrame(boughtMoment);
}

// The end of a purchase is the part people remember, so it gets the biggest moment on the
// site: club confetti out of the artwork, then the artwork flies to the Dashboard tab,
// which is where it now lives. A tick in a status line is easy to miss; a Creature flying
// across the screen is not.
function boughtMoment() {
  if (!mo) return;
  const art = root()?.querySelector('#trade-modal .trade-modal-img');
  const status = root()?.querySelector('#trade-modal .trade-status.is-ok') || art;
  mo.celebrate(status, { count: 34 });
  const dash = root()?.querySelector('[data-act="trade-tab"][data-tab="dashboard"]');
  if (art && dash) setTimeout(() => mo.flyTo(art, dash, { size: 40 }), 420);
}

// Server prepare-error codes → friendly copy.
function buyServerError(code) {
  const KEY = {
    not_found: 'trade.err.gone', not_active: 'trade.err.gone',
    insufficient: 'trade.err.funds', rate_limited: 'trade.err.rate',
    own_listing: 'trade.buy.own', blocked_account: 'trade.err.osBlocked',
    blocked_stolen: 'trade.err.blockedStolen',
  };
  // skey() swaps in the LAND variant when buying a parcel ("...another parcel", mainnet
  // wording) and falls back to the Creature copy otherwise.
  return t(skey(KEY[code] || 'trade.err.unavailable'));
}


// A listing that turned out to be already sold/cancelled: remove it from the local grid
// now (instant feedback) and pull a fresh page so it's gone everywhere.
function dropStaleListing(listingId) {
  listings = listings.filter(l => l.listingId !== listingId);
  patchGrid();
  loadListings(true);
}

// What a LAND buy needs on hand for mainnet gas, on top of the price. This used to be a flat
// 0.01 ETH, which at an ordinary base fee is roughly ten times the real cost and turned away
// buyers who could comfortably afford the parcel. So quote gas live off the wallet's own node
// and size the cushion from the work the transaction actually does. Doubled to match what the
// wallet itself will demand: MetaMask sets maxFeePerGas at roughly twice the base fee and
// refuses to sign unless the balance covers value plus that maximum, so a tighter figure here
// would only wave the buyer through into a wallet-side rejection. Clamped, so a junk read
// neither waves an empty wallet through nor blocks a funded one. A null read (older wallet, RPC
// hiccup) falls back to the same fixed figure the transfer flow uses. All this check decides is
// whether we stop the buyer early and offer a top-up.
const L1_BUY_GAS     = 250000n;  // a Seaport fulfilment, with headroom
const L1_APPROVE_GAS = 60000n;   // the one-time conduit approval a USDC buy signs first
const landGasWei = (gasWei, units) => (gasWei == null ? L1_RESERVE_FALLBACK_WEI : clampL1(units * gasWei * 2n));

// LAND buy: Ethereum mainnet, native-ETH value transaction, no approvals. The
// prepared calldata is zone-bound to this buyer, so it can't be hijacked.
async function handleBuyLand(it) {
  const isUsdc = it.currency === 'usdc';
  try {
    setBuy('prepare');
    // Switch to mainnet first so the pre-flight reads the AUTHORITATIVE balance straight
    // from the wallet — the exact figure MetaMask shows and uses to fund the tx. A
    // third-party RPC (e.g. Blockscout) can lag a recent top-up and wrongly block a funded
    // buyer; the wallet's own read never does. null = read failed → let it through
    // (the wallet still guards at signing).
    await switchToChain('0x1');
    if (isUsdc) {
      // USDC listing: the price is paid in mainnet USDC (6 decimals); only gas is native ETH.
      // Check the USDC balance and keep a small ETH cushion for the approval + fulfil gas.
      // (A USDC buyer on-ramp is a follow-up — a buyer must already hold USDC on Ethereum.)
      const [usdcBal, ethBal, gasWei] = await Promise.all([readErc20(USDC_MAINNET_TOKEN, account), readNative(account), readGasPrice()]);
      const needUnits = BigInt(Math.round((it.totalAmt ?? it.priceAmt ?? 0) * 1e6));
      if (usdcBal != null && usdcBal < needUnits) { setBuy('error', { msg: t('trade.err.needUsdcLand').replace('{x}', fmtListingAmt(it)), onramp: { chain: 'ethereum', token: 'USDC', fiat: onrampFiatUsd(Math.max(1, (it.totalAmt ?? it.priceAmt ?? 0) - Number(usdcBal) / 1e6)) } }); return; }
      const gasFloorWei = landGasWei(gasWei, L1_BUY_GAS + L1_APPROVE_GAS); // approval AND fulfilment
      if (ethBal != null && ethBal < gasFloorWei) {
        setBuy('error', { msg: t('trade.err.landGas'), onramp: { chain: 'ethereum', token: 'ETH', fiat: onrampFiatUsd(Number(gasFloorWei) / 1e18) } });
        return;
      }
    } else {
      const [balWei, gasWei] = await Promise.all([readNative(account), readGasPrice()]);
      const needWei = BigInt(Math.round((it.totalEth ?? it.priceEth) * 1e6)) * 10n ** 12n + landGasWei(gasWei, L1_BUY_GAS);
      if (balWei != null && balWei < needWei) {
        // Short on mainnet ETH — offer a card on-ramp that delivers ETH straight to Ethereum
        // (Transak, if configured). Minted on click; stash the shortfall (in USD) to prefill.
        const shortEth = Number(needWei - balWei) / 1e18;
        setBuy('error', { msg: t('trade.err.landFunds').replace('{x}', fmtEth(Number(needWei) / 1e18)).replace('{y}', fmtEth(Number(balWei) / 1e18)), onramp: { chain: 'ethereum', token: 'ETH', fiat: onrampFiatUsd(shortEth) } });
        return;
      }
    }

    const res = await fetch('/api/market/land/buy/prepare', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ orderHash: it.listingId, protocolAddress: it.protocolAddress, takerAddress: account }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBuy('error', { msg: buyServerError(data.error) });
      // OpenSea already knows it's filled/cancelled — drop the stale tile + refresh the grid.
      if (data.error === 'not_active' || data.error === 'not_found') dropStaleListing(it.listingId);
      return;
    }

    // A USDC buy carries a one-time conduit approval BEFORE the fulfilment (native ETH buys are
    // a single tx). Approve first (no pre-flight simulate — a plain ERC-20 approve won't revert),
    // then simulate + send the fulfilment.
    for (const tx of (data.transactions || [])) {
      const isApproval = tx.purpose === 'APPROVAL';
      if (isApproval) {
        setBuy('approve');
        const ah = await eth().request({ method: 'eth_sendTransaction', params: [{ from: account, to: tx.to, data: tx.data, value: undefined }] });
        setBuy('approveWait', { hash: ah });
        const ar = await waitForReceipt(ah);
        if (!ar || ar.status !== '0x1') { setBuy('error', { msg: t(skey('trade.err.txFailed')) }); return; }
        continue;
      }
      setBuy('fulfill');
      // Simulate before signing. OpenSea can still hand out a "fulfillable" order for a few
      // seconds after a sale, but Seaport reverts an already-filled order — so estimateGas
      // reverts here. Bail with a clear message + refresh instead of charging the buyer gas
      // for a doomed tx (funds are never at risk — Seaport reverts atomically either way).
      try {
        await eth().request({ method: 'eth_estimateGas', params: [{ from: account, to: tx.to, data: tx.data, value: tx.value && tx.value !== '0x0' ? tx.value : '0x0' }] });
      } catch (simErr) {
        console.warn('LAND buy pre-flight reverted (likely just sold):', simErr?.message);
        setBuy('error', { msg: t(skey('trade.err.gone')) });
        dropStaleListing(it.listingId);
        return;
      }
      const hash = await eth().request({
        method: 'eth_sendTransaction',
        params: [{ from: account, to: tx.to, data: tx.data, value: tx.value && tx.value !== '0x0' ? tx.value : undefined }],
      });
      setBuy('fulfillWait', { hash });
      const receipt = await waitForReceipt(hash);
      // A revert here means someone won the same-block race; funds are safe, only gas spent.
      if (!receipt || receipt.status !== '0x1') { setBuy('error', { msg: t(skey('trade.err.txFailed')) }); dropStaleListing(it.listingId); return; }
      setBuy('done', { hash });
      listings = listings.filter(l => l.listingId !== it.listingId);
      patchGrid();
      notePendingOwned(it); // show it in Sell/Transfer NOW — OpenSea's owner index lags a buy by minutes
      refreshAfterTx(); // they gained a LAND (+ it left the market) — refresh, then retry as OpenSea indexes
      return;
    }
    setBuy('error', { msg: t('trade.err.unavailable') });
  } catch (err) {
    console.error('LAND buy failed:', err);
    setBuy('error', failState(err, 'buy', buyState?.phase, it.tokenId));
  }
}

async function handleBuy(listingId) {
  if (buyState && BUY_BUSY_PHASES.has(buyState.phase)) return;
  const it = listings.find(l => l.listingId === listingId)
    || (linkListing?.listingId === listingId ? linkListing : null);
  if (!it) return;
  if (coll === 'land') return handleBuyLand(it);

  try {
    setBuy('prepare');

    // Pre-flight FIRST: verify the on-chain balances ourselves before any server or
    // wallet round-trip — a real shortfall goes straight to the friendly funds panel
    // (balances + bridge quote). Also means any wallet-side "insufficient" alert that
    // appears later is a false positive (MetaMask's custom-network reads can lag).
    // Currency-aware: a USDC listing is paid in USDC (6 decimals), not ETH — so check the
    // USDC balance and skip the ETH bridge helper (a USDC buyer on-ramp is a follow-up).
    if (it.currency === 'usdc') {
      const [usdcBal, imxBal] = await Promise.all([readErc20(IMX_USDC_TOKEN, account), readNative(account)]);
      const need = it.totalAmt ?? it.priceAmt ?? 0;
      const needUnits = BigInt(Math.round(need * 1e6));
      // Short on USDC → offer a card on-ramp that delivers USDC to zkEVM (if Transak lists it),
      // prefilled with the shortfall in dollars.
      if (usdcBal != null && usdcBal < needUnits) { setBuy('error', { msg: t('trade.err.needUsdc').replace('{x}', fmtListingAmt(it)), onramp: { chain: 'zkevm', token: 'USDC', fiat: onrampFiatUsd(Math.max(1, need - Number(usdcBal) / 1e6)) } }); return; }
      if (imxBal != null && imxBal < GAS_MIN_WEI) { setBuy('gas'); showGasHelp('buy', () => handleBuy(listingId)); return; }
    } else {
      const [zkEthBal, imxBal] = await Promise.all([readErc20(IMX_ETH_TOKEN, account), readNative(account)]);
      const needWei = BigInt(Math.round((it.totalEth ?? it.priceEth) * 1e6)) * 10n ** 12n;
      if (zkEthBal != null && zkEthBal < needWei) { await showFundsHelp(it); return; }
      // Has the ETH but no gas — the exact wall in the Discord report. Same guided IMX
      // top-up the Sell/Transfer flows now use, instead of a terse "add some IMX".
      if (imxBal != null && imxBal < GAS_MIN_WEI) { setBuy('gas'); showGasHelp('buy', () => handleBuy(listingId)); return; }
    }

    // Up to a couple of passes: a first-time buyer's ERC-20 spend approval must be MINED
    // before the fulfilment can be built (estimateGas needs the allowance in place), so
    // the first prepare returns just the approval; we re-prepare once it confirms.
    for (let pass = 0; pass < 3; pass++) {
      setBuy('prepare');
      const res = await fetch('/api/market/creatures/buy/prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ listingId, takerAddress: account }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.error === 'insufficient') { await showFundsHelp(it); return; }
        setBuy('error', { msg: buyServerError(data.error) });
        return;
      }

      for (const tx of (data.transactions || [])) {
        const isApproval = tx.purpose === 'APPROVAL';
        setBuy(isApproval ? 'approve' : 'fulfill');
        const hash = await eth().request({
          method: 'eth_sendTransaction',
          params: [{ from: account, to: tx.to, data: tx.data, value: tx.value && tx.value !== '0x0' ? tx.value : undefined }],
        });
        setBuy(isApproval ? 'approveWait' : 'fulfillWait', { hash });
        const receipt = await waitForReceipt(hash);
        if (!receipt || receipt.status !== '0x1') { setBuy('error', { msg: t('trade.err.txFailed') }); return; }
        if (!isApproval) {
          setBuy('done', { hash });
          listings = listings.filter(l => l.listingId !== listingId); // it's sold — drop from the grid
          patchGrid();
          notePendingOwned(it); // show it in Sell/Transfer NOW — the owner index lags a buy
          refreshAfterTx(); // they gained a Creature (+ it left the market) — refresh, then retry as Immutable indexes
          return;
        }
      }
      // Only the spend approval this pass — re-prepare to fetch the now-buildable fulfilment.
      if (!data.needsRefulfill) break;
    }
    // No FULFILL_ORDER transaction came back — treat as unavailable rather than charge nothing silently.
    setBuy('error', { msg: t('trade.err.unavailable') });
  } catch (err) {
    console.error('Buy failed:', err);
    setBuy('error', failState(err, 'buy', buyState?.phase, it.tokenId));
  }
}

// --- Offers (bids + collection "floor" offers) ---

async function loadCollOffers({ force = false } = {}) {
  // Already asking: a repaint is satisfied by the answer on its way; only a caller that
  // needs data newer than right now (force) earns a second read after this one lands.
  if (collOffersLoading) { if (force) collOffersAgain = true; return; }
  collOffersLoading = true;
  clearTimeout(collOffersRetryTimer); collOffersRetryTimer = null; // supersede any pending auto-retry
  const reqColl = 'creatures'; // captured at send time — see applyHealth
  try {
    const res = await fetch('/api/market/creatures/offers/collection', { headers: { Accept: 'application/json' } });
    // A 503 still carries a health envelope, so read the body before deciding.
    const data = await res.json().catch(() => null);
    applyHealth(data, reqColl);
    if (!res.ok) throw new Error(`offers/collection HTTP ${res.status}`);
    // `offers: null` means the server could not read the book. That is NOT an empty book,
    // and must not overwrite what we already have with "none right now".
    if (data?.offers == null) throw new Error('offers unavailable');
    collOffers = data.offers;
    collOffersError = false;
    collOffersRetryAttempt = 0; // healthy again — reset the backoff
  } catch (err) {
    // Don't blank a populated strip into a misleading "none right now" — keep the last
    // good offers (stale-while-error) and flag the failure so an EMPTY strip can say so.
    console.error('Load collection offers failed:', err.message);
    collOffersError = true;
    if (collOffers == null) collOffers = [];
    scheduleCollOffersRetry(); // self-heal without the user tapping Refresh
  } finally {
    collOffersLoading = false;
  }
  patchCollStrip();
  patchSellView();
  if (collOffersAgain) { collOffersAgain = false; loadCollOffers({ force: true }); }
}

// Auto-recover a failed offers load: re-fetch on a capped backoff (4s → 8s → 16s →
// 30s…) until it succeeds. One timer at a time; a manual Refresh or any successful
// load supersedes it and resets the backoff. The timer skips firing when the
// Creatures strip isn't the active view, so we never poll needlessly in the background.
function scheduleCollOffersRetry() {
  if (collOffersRetryTimer) return;
  const delay = Math.min(30000, 4000 * 2 ** collOffersRetryAttempt);
  collOffersRetryAttempt++;
  collOffersRetryTimer = setTimeout(() => {
    collOffersRetryTimer = null;
    if (coll === 'creatures' && root()) loadCollOffers();
  }, delay);
}

// LAND standing offers (read-only for now) — same shape + self-healing as the Creature set.
async function loadLandCollOffers({ force = false } = {}) {
  if (landCollOffersLoading) { if (force) landCollOffersAgain = true; return; }
  landCollOffersLoading = true;
  clearTimeout(landCollOffersRetryTimer); landCollOffersRetryTimer = null;
  try {
    const res = await fetch('/api/market/land/offers/collection', { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => null);
    applyHealth(data, 'land');
    if (!res.ok) throw new Error(`land offers/collection HTTP ${res.status}`);
    // Same rule as the Creature book: null means we could not read it, not "none standing".
    if (data?.offers == null) throw new Error('land offers unavailable');
    landCollOffers = data.offers;
    landCollOffersError = false;
    landCollOffersRetryAttempt = 0;
  } catch (err) {
    console.error('Load LAND collection offers failed:', err.message);
    landCollOffersError = true;
    if (landCollOffers == null) landCollOffers = [];
    scheduleLandCollOffersRetry();
  } finally {
    landCollOffersLoading = false;
  }
  patchLandOfferStrip();
  patchSellView(); // the LAND instant-sell card on the Sell tab reads these too
  if (landCollOffersAgain) { landCollOffersAgain = false; loadLandCollOffers({ force: true }); }
}
function scheduleLandCollOffersRetry() {
  if (landCollOffersRetryTimer) return;
  const delay = Math.min(30000, 4000 * 2 ** landCollOffersRetryAttempt);
  landCollOffersRetryAttempt++;
  landCollOffersRetryTimer = setTimeout(() => {
    landCollOffersRetryTimer = null;
    if (coll === 'land' && root()) loadLandCollOffers();
  }, delay);
}
// The user's own offers. On failure these stay UNKNOWN (null + an error flag), never [].
// An empty list here reads as "you have nothing standing", which invites someone to bid
// again on top of a bid they already have out. `myOffersError` exists so render() can tell
// "never loaded" from "tried and failed" and doesn't re-fire the load forever.
async function loadMyOffers({ force = false } = {}) {
  if (!account) { myOffers = null; myOffersError = false; return; }
  if (myOffersLoading) { if (force) myOffersAgain = true; return; }
  myOffersLoading = true;
  const reqAccount = account, reqColl = 'creatures'; // captured at send time
  try {
    const res = await fetch(`/api/market/creatures/offers/mine/${reqAccount}`, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => null);
    if (reqAccount !== account) return;              // user switched wallets mid-flight
    applyHealth(data, reqColl);
    if (!res.ok || data?.offers == null) throw new Error(`offers/mine HTTP ${res.status}`);
    myOffers = data.offers;
    myOffersError = false;
  } catch (err) {
    console.error('Load my offers failed:', err.message);
    if (reqAccount === account) { myOffers = null; myOffersError = true; }
  } finally {
    myOffersLoading = false;
  }
  patchCollStrip();
  // The dashboard lists these too ("bids you have out"). It used to show them only when some
  // other read happened to repaint it afterwards, so a bidder with no offers coming in never
  // saw their own.
  if (tradeTab === 'dashboard') patchDashboardView();
  if (myOffersAgain) { myOffersAgain = false; loadMyOffers({ force: true }); }
}
async function loadLandMyOffers({ force = false } = {}) {
  if (!account) { landMyOffers = null; landMyOffersError = false; return; }
  if (landMyOffersLoading) { if (force) landMyOffersAgain = true; return; }
  landMyOffersLoading = true;
  const reqAccount = account, reqColl = 'land';
  try {
    const res = await fetch(`/api/market/land/offers/mine/${reqAccount}`, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => null);
    if (reqAccount !== account) return;
    applyHealth(data, reqColl);
    if (!res.ok || data?.offers == null) throw new Error(`land offers/mine HTTP ${res.status}`);
    landMyOffers = data.offers;
    landMyOffersError = false;
  } catch (err) {
    console.error('Load LAND my offers failed:', err.message);
    if (reqAccount === account) { landMyOffers = null; landMyOffersError = true; }
  } finally {
    landMyOffersLoading = false;
  }
  patchLandOfferStrip();
  if (landMyOffersAgain) { landMyOffersAgain = false; loadLandMyOffers({ force: true }); }
}
let tokenOffersLoadingFor = null; // which token's book is currently in the air
async function loadTokenOffers(tokenId) {
  if (String(tokenOffersLoadingFor) === String(tokenId)) return; // already asking
  tokenOffersLoadingFor = tokenId;
  tokenOffers = null;
  tokenOffersError = false;
  try {
    const res = await fetch(`/api/market/creatures/offers/token/${encodeURIComponent(tokenId)}`, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => null);
    applyHealth(data, 'creatures');
    if (!res.ok || data?.offers == null) throw new Error(`offers/token HTTP ${res.status}`);
    if (String(modalToken) === String(tokenId)) { tokenOffers = data.offers; patchModal(); }
  } catch (err) {
    console.error('Load token offers failed:', err.message);
    // Unknown, not empty: a seller reads this book to decide whether to accept.
    if (String(modalToken) === String(tokenId)) { tokenOffers = null; tokenOffersError = true; patchModal(); }
  } finally {
    if (String(tokenOffersLoadingFor) === String(tokenId)) tokenOffersLoadingFor = null;
  }
}

function offerStatusHtml() {
  if (!offerState) return '';
  const STEP = {
    prepare: 'trade.offer.preparing', approve: 'trade.offer.approve', approveWait: 'trade.offer.approveWait',
    sign: 'trade.offer.sign', create: 'trade.offer.create',
  };
  if (offerState.phase === 'done')  return `<div class="trade-status is-ok"><span aria-hidden="true">${ico('check', 17)}</span><span>${esc(t('trade.offer.done'))}</span></div>`;
  // Offer is short on zkEVM ETH — reuse the Buy flow's warm funds panel (balances +
  // one-tap bridge / card top-off), themed for the offer intent.
  if (offerState.phase === 'funds') return fundsHelpHtml(offerState);
  // Backing the bid is one thing; paying for the approval that a first-time bid needs is
  // another, and it's paid in IMX.
  if (offerState.phase === 'gas')   return gasHelpHtml();
  if (offerState.phase === 'error') return `<div class="trade-status is-error"><span aria-hidden="true">${ico('alert', 17)}</span><span>${esc(offerState.msg)}${errDetailHtml(offerState)}</span></div>`;
  return `<div class="trade-status is-info"><span class="trade-mini-spin" aria-hidden="true"></span><span>${esc(t(STEP[offerState.phase]))}</span></div>`;
}
function acceptStatusHtml() {
  if (!acceptState) return '';
  const STEP = {
    prepare: 'trade.accept.preparing', approve: 'trade.accept.approve', approveWait: 'trade.accept.approveWait',
    fulfill: 'trade.accept.confirm', fulfillWait: 'trade.accept.confirmWait',
  };
  if (acceptState.phase === 'done') {
    // Proceeds land as the zkEVM ETH token — invisible in MetaMask until it's added, and on
    // a different network than mainnet. Say where it is + offer to add it / bridge it out, so
    // sellers don't go hunting (and accidentally move the wrong thing).
    const amt = acceptState.netEth != null ? fmtEthFiat(acceptState.netEth) : null;
    const explorer = acceptState.hash ? `<a class="trade-sold-btn" href="${esc(EXPLORER)}/tx/${esc(acceptState.hash)}" target="_blank" rel="noopener">${esc(t('trade.status.view'))} ${ico('external', 12)}</a>` : '';
    return `<div class="trade-status is-ok trade-sold">
        <div class="trade-sold-top"><span aria-hidden="true">${ico('check', 18)}</span><span>${esc(amt ? t('trade.accept.doneAmt').replace('{x}', amt) : t('trade.accept.done'))}</span></div>
        <p class="trade-sold-where">${esc(t('trade.accept.doneWhere'))}</p>
        <div class="trade-sold-actions">
          <button class="trade-sold-btn is-primary" data-act="cashout-open" data-step="move" type="button">${esc(t('trade.accept.cashout'))}</button>
          <button class="trade-sold-btn" data-act="add-eth-token" type="button">${esc(t('trade.accept.addToken'))}</button>
          ${explorer}
        </div>
      </div>`;
  }
  // Selling into a bid is an on-chain fulfilment on zkEVM, so it always costs IMX — and a
  // holder with an empty wallet being offered money is exactly who gets stuck here.
  if (acceptState.phase === 'gas')   return gasHelpHtml();
  if (acceptState.phase === 'error') return `<div class="trade-status is-error"><span aria-hidden="true">${ico('alert', 17)}</span><span>${esc(acceptState.msg)}${errDetailHtml(acceptState)}</span></div>`;
  return `<div class="trade-status is-info"><span class="trade-mini-spin" aria-hidden="true"></span><span>${esc(t(STEP[acceptState.phase]))}</span></div>`;
}

// Every offer on screen, wherever it is being shown: the browse strip, the token modal, the
// Sell tab's instant-sell card, your own outstanding bids, and the dashboard. Accepting reads
// the row back out of here, so a surface that renders offers without being listed here would
// show an Accept button that reports the offer as already gone.
function offerById(offerId) {
  return [...(collOffers || []), ...(tokenOffers || []), ...(myOffers || []), ...(sellPickOffers || []),
    ...(recvOffers || []), ...(recvMeta?.collectionOffer ? [recvMeta.collectionOffer] : [])]
    .find(o => o.offerId === offerId);
}

// Sale confirmation gate. Instant-sell takes the BEST STANDING offer at click time, and
// those move — so before any wallet popup we show the exact, current payout and make the
// user confirm. (A holder once expected a price they'd seen earlier and was surprised by
// the lower live one; this removes that surprise — the sale is final and can't be undone.)
function askAccept(offerId, tokenId) {
  if (acceptBusyId) return;
  const offer = offerById(offerId);
  if (!offer) { // it was taken/cancelled between render and click — refresh instead of confirming a ghost
    loadCollOffers({ force: true });
    if (modalToken) loadTokenOffers(modalToken);
    if (tradeTab === 'dashboard') loadOffersReceived();
    return;
  }
  pendingAccept = { kind: 'creature', offerId, tokenId: tokenId ?? null, netEth: offer.netEth };
  patchConfirmAccept();
}
function confirmAcceptInner() {
  if (!pendingAccept) return '';
  return `
    <span class="trade-confirm-ico" aria-hidden="true">${ico('bolt', 20)}</span>
    <h3 class="trade-confirm-h">${esc(t('trade.confirm.h'))}</h3>
    <p class="trade-confirm-amt">${esc(fmtEthFiat(pendingAccept.netEth))}</p>
    <p class="trade-confirm-sub">${esc(t(pendingAccept.kind === 'land' ? 'trade.confirm.sub.land' : 'trade.confirm.sub'))}</p>
    <p class="trade-confirm-note">${esc(t('trade.confirm.note'))}</p>
    <div class="trade-confirm-actions">
      <button class="apply-btn-ghost" data-act="accept-cancel" type="button">${esc(t('trade.confirm.cancel'))}</button>
      <button class="trade-send" data-act="accept-confirm" type="button">${esc(t('trade.confirm.ok'))}</button>
    </div>`;
}
function confirmAcceptHtml() {
  if (!pendingAccept) return '';
  return `
    <div class="trade-modal trade-confirm" role="dialog" aria-modal="true" aria-label="${esc(t('trade.confirm.aria'))}">
      <div class="trade-modal-backdrop" data-act="accept-cancel"></div>
      <div class="trade-confirm-card">${confirmAcceptInner()}</div>
    </div>`;
}
// Contents only while it's up — `.trade-confirm-card` carries apply-rise, so rebuilding the
// node replays the entrance every time the payout figure refreshes. Same fix as patchTopup.
function patchConfirmAccept() {
  const card = pendingAccept ? root()?.querySelector('#trade-confirm-slot .trade-confirm-card') : null;
  if (card) card.innerHTML = confirmAcceptInner();
  else {
    const slot = root()?.querySelector('#trade-confirm-slot');
    if (slot) slot.innerHTML = confirmAcceptHtml();
  }
  document.body.classList.toggle('trade-modal-open', !!pendingAccept || !!modalToken);
  applyTradingPause();
}

// Add the zkEVM ETH token to MetaMask so a seller can actually SEE their proceeds (it's an
// ERC-20, so it won't appear under the native balance). No-op if the user dismisses.
async function addEthToken() {
  if (!eth()) return;
  try {
    await eth().request({ method: 'wallet_watchAsset', params: { type: 'ERC20', options: { address: IMX_ETH_TOKEN, symbol: 'ETH', decimals: 18 } } });
  } catch (err) { if (err?.code !== 4001) console.error('watchAsset failed:', err.message); }
}
// WETH (a seller's LAND-offer proceeds) is an ERC-20 on mainnet — add it so they can see it.
async function addWethToken() {
  if (!eth()) return;
  try {
    await eth().request({ method: 'wallet_watchAsset', params: { type: 'ERC20', options: { address: WETH_TOKEN, symbol: 'WETH', decimals: 18 } } });
  } catch (err) { if (err?.code !== 4001) console.error('watchAsset WETH failed:', err.message); }
}
// After a cash-out lands: flip MetaMask to Ethereum so the arrived ETH is immediately
// visible — "where did my money go?" is the #1 post-bridge panic, and native mainnet ETH
// needs no watchAsset, just the right network selected.
async function showEthOnMainnet() {
  if (!eth()) return;
  try {
    await switchToChain('0x1');
    render();
  } catch (err) { if (err?.code !== 4001) console.error('mainnet switch failed:', err.message); }
}
// One-tap WETH → native ETH unwrap (withdraw): turns a seller's WETH proceeds into plain ETH,
// 1:1, gas only — no DEX/swap. Unwraps the full WETH balance.
// The unwrap button now appears in three places (the sold card, the cash-out guide, and
// the WETH chip on the Transfer money card), so its status has to reach all three.
function setUnwrap(phase, extra) { setUnwrapState({ phase, ...extra }); patchSellView(); patchCashout(); patchTransferSide(); }
async function handleUnwrapWeth() {
  if (unwrapState && (unwrapState.phase === 'send' || unwrapState.phase === 'wait')) return;
  try {
    await switchToChain('0x1'); // WETH is on Ethereum mainnet
    const bal = await readErc20(WETH_TOKEN, account);
    if (bal == null || bal <= 0n) { setUnwrap('error', { msg: t('trade.unwrap.none') }); return; }
    setUnwrap('send', { amtEth: weiToEth(bal) });
    const hash = await eth().request({ method: 'eth_sendTransaction', params: [{ from: account, to: WETH_TOKEN, data: SEL_WETH_WITHDRAW + word(bal) }] });
    setUnwrap('wait', { hash, amtEth: weiToEth(bal) });
    const receipt = await waitForReceipt(hash);
    if (!receipt || receipt.status !== '0x1') { setUnwrap('error', { msg: t('trade.err.txFailed') }); return; }
    setUnwrap('done', { hash, amtEth: weiToEth(bal) });
    refreshBalance();
    refreshXferBalances(); // the WETH chip just emptied into the ETH one; no-ops elsewhere
  } catch (err) {
    console.error('Unwrap WETH failed:', err);
    setUnwrap('error', { msg: friendlyError(err) });
  }
}
function unwrapStatusHtml() {
  if (!unwrapState) return '';
  if (unwrapState.phase === 'done') {
    const amt = unwrapState.amtEth != null ? fmtEthFiat(unwrapState.amtEth) : null;
    return `<div class="trade-status is-ok"><span aria-hidden="true">${ico('check', 17)}</span><span>${esc(amt ? t('trade.unwrap.doneAmt').replace('{x}', amt) : t('trade.unwrap.done'))}</span></div>`;
  }
  if (unwrapState.phase === 'error') return `<div class="trade-status is-error"><span aria-hidden="true">${ico('alert', 17)}</span><span>${esc(unwrapState.msg)}</span></div>`;
  return `<div class="trade-status is-info"><span class="trade-mini-spin" aria-hidden="true"></span><span>${esc(t('trade.unwrap.busy'))}</span></div>`;
}

// --- LAND offer accept (sell a parcel into a standing bid; mainnet + WETH) ---
// Separate from the Creature accept: different chain, different proceeds token, and OpenSea
// hands us a ready fulfilment (no local gas estimation), so it's a straight approve→fulfil.
function setLandAccept(phase, extra) { landAcceptState = { phase, ...extra }; patchSellView(); }
function landAcceptServerError(code) {
  const KEY = {
    not_owner: 'trade.err.notOwner', not_found: 'trade.err.offerGone', not_active: 'trade.err.offerGone',
    rate_limited: 'trade.err.rate', blocked_account: 'trade.err.osBlocked', disabled: 'trade.err.sellDisabled',
    blocked_stolen: 'trade.err.blockedStolen',
  };
  return t(KEY[code] || 'trade.err.acceptUnavailable');
}
function askAcceptLand(orderHash, protocolAddress, tokenId) {
  if (landAcceptBusy) return;
  const offer = (landCollOffers || []).find(o => o.offerId === orderHash) || landCollOffers?.[0];
  if (!offer) { loadLandCollOffers(); return; } // vanished between render + click
  pendingAccept = { kind: 'land', orderHash, protocolAddress: protocolAddress || offer.protocolAddress, tokenId, netEth: offer.netEth };
  patchConfirmAccept();
}
function landAcceptStatusHtml() {
  if (!landAcceptState) return '';
  const STEP = {
    prepare: 'trade.accept.preparing', approve: 'trade.accept.approve', approveWait: 'trade.accept.approveWait',
    fulfill: 'trade.accept.confirm', fulfillWait: 'trade.accept.confirmWait',
  };
  if (landAcceptState.phase === 'done') {
    const amt = landAcceptState.netEth != null ? fmtEthFiat(landAcceptState.netEth) : null;
    const explorer = landAcceptState.hash ? `<a class="trade-sold-btn" href="https://etherscan.io/tx/${esc(landAcceptState.hash)}" target="_blank" rel="noopener">${esc(t('trade.status.view'))} ${ico('external', 12)}</a>` : '';
    const unwrapBusy = unwrapState && (unwrapState.phase === 'send' || unwrapState.phase === 'wait');
    return `<div class="trade-status is-ok trade-sold">
        <div class="trade-sold-top"><span aria-hidden="true">${ico('check', 18)}</span><span>${esc(amt ? t('trade.accept.doneAmt').replace('{x}', amt) : t('trade.accept.done'))}</span></div>
        <p class="trade-sold-where">${esc(t('trade.landaccept.doneWhere'))}</p>
        <div class="trade-sold-actions">
          <button class="trade-sold-btn" data-act="unwrap-weth" type="button" ${unwrapBusy ? 'disabled' : ''}>${esc(t('trade.landaccept.unwrap'))}</button>
          <button class="trade-sold-btn" data-act="add-weth-token" type="button">${esc(t('trade.landaccept.addToken'))}</button>
          ${explorer}
        </div>
        ${unwrapStatusHtml()}
      </div>`;
  }
  if (landAcceptState.phase === 'error') return `<div class="trade-status is-error"><span aria-hidden="true">${ico('alert', 17)}</span><span>${esc(landAcceptState.msg)}${errDetailHtml(landAcceptState)}</span></div>`;
  return `<div class="trade-status is-info"><span class="trade-mini-spin" aria-hidden="true"></span><span>${esc(t(STEP[landAcceptState.phase]))}</span></div>`;
}
async function handleAcceptLandOffer(orderHash, protocolAddress, tokenId, netEth) {
  if (landAcceptBusy) return;
  landAcceptBusy = true;
  setUnwrapState(null); // fresh sale — drop any prior unwrap result from the done panel
  try {
    await switchToChain('0x1'); // LAND settles on Ethereum mainnet
    setLandAccept('prepare');
    const res = await fetch('/api/market/land/offer/accept/prepare', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ orderHash, protocolAddress, tokenId, takerAddress: account }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error('Accept LAND offer: prepare rejected', { orderHash, status: res.status, code: data.error });
      setLandAccept('error', { msg: landAcceptServerError(data.error) });
      if (['not_active', 'not_found'].includes(data.error)) loadLandCollOffers();
      return;
    }
    for (const tx of (data.transactions || [])) {
      const isApproval = tx.purpose === 'APPROVAL';
      setLandAccept(isApproval ? 'approve' : 'fulfill');
      // Pre-flight the fulfilment (mainnet gas is real) — if the offer was just taken or
      // became unfunded, estimateGas reverts and we bail with a clear message, no gas spent.
      if (!isApproval) {
        try {
          await eth().request({ method: 'eth_estimateGas', params: [{ from: account, to: tx.to, data: tx.data, value: tx.value && tx.value !== '0x0' ? tx.value : '0x0' }] });
        } catch (simErr) {
          console.warn('LAND accept pre-flight reverted (offer likely gone):', simErr?.message);
          setLandAccept('error', { msg: t('trade.err.offerGone') });
          loadLandCollOffers();
          return;
        }
      }
      const hash = await eth().request({ method: 'eth_sendTransaction', params: [{ from: account, to: tx.to, data: tx.data, value: tx.value && tx.value !== '0x0' ? tx.value : undefined }] });
      setLandAccept(isApproval ? 'approveWait' : 'fulfillWait', { hash });
      const receipt = await waitForReceipt(hash);
      if (!receipt || receipt.status !== '0x1') { setLandAccept('error', { msg: t('trade.err.txFailed') }); return; }
      if (!isApproval) {
        setLandAccept('done', { hash, netEth });
        sellSel = null;
        dropPendingOwned(tokenId); // if it was a fresh buy, don't let the optimistic copy resurrect it
        refreshAfterTx(); // sold a parcel — refresh holdings, retry as OpenSea indexes
        loadLandCollOffers();
        return;
      }
    }
    setLandAccept('error', { msg: t('trade.err.acceptUnavailable') });
  } catch (err) {
    console.error('Accept LAND offer failed:', err);
    setLandAccept('error', failState(err, 'accept', landAcceptState?.phase, tokenId));
  } finally {
    landAcceptBusy = false;
    patchSellView();
  }
}

// Offer rows for the token modal: list + accept (owner) or make-an-offer (everyone else).
function modalOffersHtml(meta) {
  const isOwner = account && meta?.owner && meta.owner === account;
  // null means loading OR we couldn't read the book. Those look identical to the user
  // otherwise, and "no offers" would be an outright false statement in the second case.
  const rows = tokenOffersError
    ? `<div class="trade-modal-loading">${esc(t('trade.health.offersUnknown'))}</div>`
    : tokenOffers === null
    ? `<div class="trade-modal-loading"><span class="trade-mini-spin" aria-hidden="true"></span> ${esc(t('trade.offers.loading'))}</div>`
    : (tokenOffers.length
        ? `<ul class="trade-offer-list">${tokenOffers.slice(0, 3).map((o, i) => `
            <li${i === 0 ? ' class="is-top"' : ''}>
              <div class="trade-offer-main">
                <span class="trade-offer-price ${o.currency === 'usdc' ? 'is-usdc' : ''}">${esc(fmtOfferLine(o))}</span>
                <span class="trade-offer-meta">${esc(t('trade.offers.net').replace('{x}', fmtOfferNetLine(o)))} · ${esc(t('trade.offers.from'))} ${bidderHtml(o)}</span>
              </div>
              ${isOwner ? `<button class="trade-offer-accept" data-act="accept-offer" data-offer="${esc(o.offerId)}" type="button" ${acceptBusyId ? 'disabled' : ''}>${esc(acceptBusyId === o.offerId ? t('trade.accept.busy') : t('trade.offers.accept'))}</button>` : ''}
            </li>`).join('')}</ul>`
        : `<p class="trade-offers-none">${esc(t('trade.offers.none'))}</p>`);

  const makeBusy = offerState && OFFER_BUSY.has(offerState.phase);
  normOfferUnit();
  const isUsdcOffer = offerCurrency === 'usdc';
  const offerPh = isUsdcOffer ? '250' : (offerUnit === 'eth' ? t('trade.offers.make.ph') : t('trade.offers.make.phFiat'));
  const makeForm = !isOwner && account && onZk()
    ? `<form class="trade-offer-form" id="trade-offer-form" data-writes data-token="${esc(modalToken)}" novalidate>
        ${offerCurrencyPickerHtml()}
        <input id="trade-offer-price" type="text" inputmode="decimal" placeholder="${esc(offerPh)}" autocomplete="off" />
        ${isUsdcOffer
          ? `<span class="trade-price-unit trade-cur-fixed">USDC</span>`
          : `<select id="trade-offer-unit" class="seg-select trade-offer-unit" aria-label="${esc(t('trade.sell.unitAria'))}" ${fiatReady() ? '' : 'disabled'}>${offerUnitOptions()}</select>`}
        <button class="trade-offer-btn" type="submit" ${makeBusy ? 'disabled' : ''}>${esc(t('trade.offers.make.btn'))}</button>
        <span class="trade-offer-conv" id="trade-offer-conv">${esc(isUsdcOffer ? '' : offerConvHtml(''))}</span>
      </form>`
    : '';

  return `
    <div class="trade-offers">
      <h4 class="trade-offers-h">${esc(t('trade.offers.h'))}</h4>
      ${rows}
      ${isOwner ? acceptStatusHtml() : ''}
      ${makeForm}
      ${offerCtx === 'modal' ? offerStatusHtml() : ''}
    </div>`;
}

// Collection-offer strip on the Buy tab: top standing offer + place-your-own + manage yours.
function collStripHtml() {
  const top = collOffers?.[0];
  const makeBusy = offerState && OFFER_BUSY.has(offerState.phase);
  normOfferUnit();
  const mineRows = (myOffers && myOffers.length)
    ? `<div class="trade-myoffers">
        <span class="trade-myoffers-h">${esc(t('trade.coll.mine.h'))}</span>
        ${myOffers.map(o => `
          <span class="trade-myoffer-chip ${o.funded === false ? 'is-unfunded' : ''}">
            ${o.funded === false ? `<span class="trade-myoffer-warn" title="${esc(t('trade.coll.unfunded'))}" aria-label="${esc(t('trade.coll.unfunded'))}">${ico('alert', 13)}</span>` : ''}
            ${esc(o.collection ? t('trade.coll.chipAny') : `#…${String(o.tokenId).slice(-4)}`)} · <span class="${o.currency === 'usdc' ? 'is-usdc' : ''}">${esc(fmtOfferLine(o))}</span>
            <button data-act="cancel-offer" data-offer="${esc(o.offerId)}" type="button" aria-label="${esc(t('trade.coll.cancel'))}" ${acceptBusyId ? 'disabled' : ''}>×</button>
          </span>`).join('')}
      </div>`
    : '';
  const isUsdcOffer = offerCurrency === 'usdc';
  return `
    <div class="trade-colloffer" id="trade-colloffer">
      <div class="trade-colloffer-row">
        <div class="trade-colloffer-info">
          <span class="trade-colloffer-label">${esc(t('trade.coll.top'))} ${tipHtml('trade.coll.make.p')}</span>
          <span class="trade-colloffer-price ${top?.currency === 'usdc' ? 'is-usdc' : ''}">${top ? esc(fmtOfferLine(top)) : esc(t(collOffersError ? 'trade.coll.loadErr' : 'trade.coll.none'))}</span>
        </div>
        ${account && onZk() ? `
          <form class="trade-offer-form is-inline" id="trade-coll-offer-form" data-writes novalidate>
            ${offerCurrencyPickerHtml()}
            <input id="trade-coll-offer-price" type="text" inputmode="decimal" placeholder="${esc(isUsdcOffer ? '250' : (offerUnit === 'eth' ? t('trade.offers.make.ph') : t('trade.offers.make.phFiat')))}" autocomplete="off" />
            ${isUsdcOffer
              ? `<span class="trade-price-unit trade-cur-fixed">USDC</span>`
              : `<select id="trade-coll-offer-unit" class="seg-select trade-offer-unit" aria-label="${esc(t('trade.sell.unitAria'))}" ${fiatReady() ? '' : 'disabled'}>${offerUnitOptions()}</select>`}
            <button class="trade-offer-btn" type="submit" ${makeBusy ? 'disabled' : ''}>${esc(t('trade.coll.make.btn'))}</button>
            <span class="trade-offer-conv" id="trade-coll-offer-conv">${esc(isUsdcOffer ? '' : offerConvHtml(''))}</span>
          </form>` : `<span class="trade-colloffer-hint">${esc(t('trade.coll.connectHint'))}</span>`}
      </div>
      ${offerCtx === 'browse' ? offerStatusHtml() : ''}
      ${mineRows}
    </div>`;
}
function patchCollStrip() {
  const el = root()?.querySelector('#trade-colloffer');
  if (el) el.outerHTML = collStripHtml();
  applyTradingPause();
}

// LAND standing-offer strip (read-only, Phase 1): surfaces the top OpenSea collection bid
// so holders can see real demand. Selling into / creating these comes in later phases.
// Reuses the Creature strip's classes for a consistent look.
function landOfferStripHtml() {
  if (coll !== 'land') return '';
  const top = landCollOffers?.[0];
  const makeBusy = landOfferState && OFFER_BUSY.has(landOfferState.phase);
  const mineRows = (landMyOffers && landMyOffers.length)
    ? `<div class="trade-myoffers">
        <span class="trade-myoffers-h">${esc(t('trade.coll.mine.h'))}</span>
        ${landMyOffers.map(o => `
          <span class="trade-myoffer-chip">
            ${esc(t('trade.coll.chipAny'))} · <span class="${o.currency === 'usdc' ? 'is-usdc' : ''}">${esc(fmtOfferLine(o))}</span>
            <button data-act="cancel-land-offer" data-offer="${esc(o.offerId)}" type="button" aria-label="${esc(t('trade.coll.cancel'))}" ${cancelBusy ? 'disabled' : ''}>×</button>
          </span>`).join('')}
      </div>`
    : '';
  const isUsdcOffer = offerCurrency === 'usdc';
  return `
    <div class="trade-colloffer" id="trade-landoffer">
      <div class="trade-colloffer-row">
        <div class="trade-colloffer-info">
          <span class="trade-colloffer-label">${esc(t('trade.landoffer.top'))} ${tipHtml('trade.landoffer.tip')}</span>
          <span class="trade-colloffer-price ${top?.currency === 'usdc' ? 'is-usdc' : ''}">${top ? esc(fmtOfferLine(top)) : esc(t(landCollOffersError ? 'trade.coll.loadErr' : 'trade.coll.none'))}</span>
        </div>
        ${account ? `
          <form class="trade-offer-form is-inline" id="trade-land-offer-form" data-writes novalidate>
            ${offerCurrencyPickerHtml()}
            <input id="trade-land-offer-price" type="text" inputmode="decimal" placeholder="${esc(isUsdcOffer ? '250' : t('trade.offers.make.ph'))}" autocomplete="off" />
            ${isUsdcOffer ? `<span class="trade-price-unit trade-cur-fixed">USDC</span>` : ''}
            <button class="trade-offer-btn" type="submit" ${makeBusy ? 'disabled' : ''}>${esc(t('trade.landoffer.make.btn'))}</button>
          </form>` : `<span class="trade-colloffer-hint">${esc(t('trade.coll.connectHint'))}</span>`}
      </div>
      ${landOfferStatusHtml()}
      ${mineRows}
    </div>`;
}
function patchLandOfferStrip() {
  const el = root()?.querySelector('#trade-landoffer');
  if (el) el.outerHTML = landOfferStripHtml();
  applyTradingPause();
}

// Instant-sell card on the Sell tab. Targets the best SPECIFIC offer on the picked
// Creature — collection-bid accepts are broken in the current Immutable SDK (criteria
// resolution bug; reported), so the collection top is shown for context only.
async function fetchSellPickOffers(tokenId) {
  try {
    const res = await fetch(`/api/market/creatures/offers/token/${encodeURIComponent(tokenId)}`, { headers: { Accept: 'application/json' } });
    const offers = res.ok ? ((await res.json()).offers || []) : [];
    if (String(sellSel) === String(tokenId)) { sellPickOffers = offers; patchSellInstant(); }
  } catch { if (String(sellSel) === String(tokenId)) { sellPickOffers = []; patchSellInstant(); } }
}

function instantSellHtml() {
  // Best payout wins: top direct offer on the picked Creature vs top collection-wide
  // offer (per-Creature; multi-unit bids fill one at a time).
  const spec = sellSel != null && Array.isArray(sellPickOffers) && sellPickOffers.length ? sellPickOffers[0] : null;
  const coll = collOffers?.[0] || null;
  const best = spec && coll ? (spec.netEth >= coll.netEth ? spec : coll) : (spec || coll);
  if (!best) return '';
  const busy = acceptState && ACCEPT_BUSY.has(acceptState.phase);
  let action;
  if (sellSel != null && sellPickOffers === null) {
    action = `<div class="trade-modal-loading"><span class="trade-mini-spin" aria-hidden="true"></span> ${esc(t('trade.offers.loading'))}</div>`;
  } else if (sellSel != null) {
    action = `<button class="trade-send trade-instant-btn" data-act="instant-sell" data-offer="${esc(best.offerId)}" type="button" ${busy ? 'disabled' : ''}>
      ${esc(t('trade.instant.btn').replace('{x}', fmtEthFiat(best.netEth)))}</button>`;
  } else {
    action = `<button class="trade-send trade-instant-btn" type="button" disabled>
        ${esc(t('trade.instant.btn').replace('{x}', fmtEthFiat(best.netEth)))}</button>
      <p class="trade-beta-micro">${esc(t('trade.instant.pick'))}</p>`;
  }
  return `
    <div class="trade-instant">
      <div class="trade-instant-head">
        <span class="trade-instant-ico" aria-hidden="true">${ico('bolt', 18)}</span>
        <div>
          <b>${esc(t('trade.instant.h'))} </b>${tipHtml('trade.instant.tip')}
          <p>${esc(t(best === spec ? 'trade.instant.lineSpecific' : 'trade.instant.line').replace('{x}', fmtEthFiat(best.priceEth)).replace('{y}', fmtEthFiat(best.netEth)))}</p>
        </div>
      </div>
      ${action}
      ${offerCtx !== 'modal' ? acceptStatusHtml() : ''}
    </div>`;
}

// LAND instant-sell card (Sell tab): sell the picked parcel into the top standing offer.
// Only a collection-wide offer exists for LAND (no per-token bids surfaced), so the top is
// the target. The button carries the offer hash + protocol + picked tokenId for the accept.
function landInstantSellHtml() {
  const best = landCollOffers?.[0] || null;
  if (!best) return '';
  const busy = landAcceptBusy;
  let action;
  if (sellSel != null) {
    action = `<button class="trade-send trade-instant-btn" data-act="land-instant-sell" data-offer="${esc(best.offerId)}" data-protocol="${esc(best.protocolAddress)}" data-token="${esc(sellSel)}" type="button" ${busy ? 'disabled' : ''}>
      ${esc(t('trade.instant.btn').replace('{x}', fmtEthFiat(best.netEth)))}</button>`;
  } else {
    action = `<button class="trade-send trade-instant-btn" type="button" disabled>
        ${esc(t('trade.instant.btn').replace('{x}', fmtEthFiat(best.netEth)))}</button>
      <p class="trade-beta-micro">${esc(t('trade.landinstant.pick'))}</p>`;
  }
  return `
    <div class="trade-instant">
      <div class="trade-instant-head">
        <span class="trade-instant-ico" aria-hidden="true">${ico('bolt', 18)}</span>
        <div>
          <b>${esc(t('trade.instant.h'))} </b>${tipHtml('trade.landinstant.tip')}
          <p>${esc(t('trade.landinstant.line').replace('{x}', fmtEthFiat(best.priceEth)).replace('{y}', fmtEthFiat(best.netEth)))}</p>
        </div>
      </div>
      ${action}
      ${landAcceptStatusHtml()}
    </div>`;
}

function offerServerError(code) {
  const KEY = {
    insufficient: 'trade.err.offerFunds', bad_price: 'trade.err.badPrice',
    rate_limited: 'trade.err.rate', own_listing: 'trade.err.ownOffer',
    not_found: 'trade.err.offerGone', not_active: 'trade.err.offerGone',
    currency_unsupported: 'trade.err.curUnsupported',
  };
  return t(KEY[code] || 'trade.err.offerUnavailable');
}
// Accept-side mapping: here 'insufficient' means the BIDDER's offer is no longer
// funded — very different from the make-offer context.
function acceptServerError(code) {
  const KEY = {
    // 'taker_float' fires (mislabeled by seaport-js) when accepting COLLECTION bids —
    // an SDK criteria-resolution bug, independent of balances. Specific offers work.
    taker_float: 'trade.err.collAccept',
    insufficient: 'trade.err.offerUnfunded', rate_limited: 'trade.err.rate',
    own_listing: 'trade.err.ownOffer', not_found: 'trade.err.offerGone',
    not_active: 'trade.err.offerGone', bad_token: 'trade.err.notOwner',
  };
  return t(KEY[code] || 'trade.err.acceptUnavailable');
}

function setOffer(phase, extra) {
  offerState = { phase, ...extra }; patchModal(); patchCollStrip();
  if (phase === 'done' && mo) requestAnimationFrame(() => mo.celebrate(root()?.querySelector('.trade-status.is-ok'), { count: 18 }));
}
function setAccept(phase, extra) { acceptState = { phase, ...extra }; patchModal(); patchSellView(); patchDashboardView(); }

// Place an offer: prepare → (one-time ERC20 approval) → sign typed data → create.
async function handleMakeOffer(tokenId, priceRaw, ctx) {
  if (offerState && OFFER_BUSY.has(offerState.phase)) return;
  offerCtx = ctx;
  // Resolve the typed price to {currency, price}: USDC in dollars, ETH via the unit conversion.
  const pay = offerPricePayload(priceRaw);
  if (!pay.ok) return setOffer('error', { msg: pay.msg });
  const price = pay.price;

  try {
    setOffer('prepare');

    // Pre-flight FIRST: an offer must be BACKED by the offer currency (the SDK refuses to create
    // a bid the maker can't currently cover — that rejection surfaced as a misleading "Buying is
    // temporarily unavailable"). A USDC offer needs USDC (6 dec); an ETH offer needs zkEVM ETH —
    // on an ETH shortfall we open the warm funds panel (they may hold it on mainnet); a USDC
    // shortfall shows a plain "top up USDC" (a USDC on-ramp is a separate follow-up).
    if (pay.currency === 'usdc') {
      const usdcBal = await readErc20(IMX_USDC_TOKEN, account);
      const needUnits = BigInt(Math.round(Number(price) * 1e6));
      if (usdcBal != null && usdcBal < needUnits) return setOffer('error', { msg: t('trade.err.needUsdc').replace('{x}', `${price} USDC`) });
    } else {
      const zkEthBal = await readErc20(IMX_ETH_TOKEN, account);
      const needWei = BigInt(Math.round(Number(price) * 1e6)) * 10n ** 12n;
      if (zkEthBal != null && zkEthBal < needWei) return showOfferFundsHelp(Number(price), ctx);
    }

    const res = await fetch('/api/market/creatures/offer/prepare', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ makerAddress: account, currency: pay.currency, price, ...(tokenId != null ? { tokenId } : {}) }),
    });
    const data = await res.json().catch(() => ({}));
    // Server-confirmed shortfall (e.g. balance moved between the check above and prepare) —
    // route to the same funds panel rather than the bare insufficient-funds text.
    if (!res.ok) {
      if (data.error === 'insufficient') return pay.currency === 'usdc' ? setOffer('error', { msg: t('trade.err.needUsdc').replace('{x}', `${price} USDC`) }) : showOfferFundsHelp(Number(price), ctx);
      return setOffer('error', { msg: offerServerError(data.error) });
    }

    let signature = null;
    for (const action of (data.actions || [])) {
      if (action.type === 'TRANSACTION') {
        // A first-time bid needs an ERC-20 approval, which is a real zkEVM write and costs
        // native IMX. A repeat bid is signature-only and free, so the gate lives here rather
        // than up front — checking earlier would block bidders who need no gas at all.
        const imxBal = await readNative(account);
        if (imxBal != null && imxBal < GAS_MIN_WEI) {
          setOffer('gas');
          showGasHelp('offer', () => handleMakeOffer(tokenId, priceRaw, ctx));
          return;
        }
        setOffer('approve');
        const hash = await eth().request({ method: 'eth_sendTransaction', params: [{ from: account, to: action.to, data: action.data, value: action.value && action.value !== '0x0' ? action.value : undefined }] });
        setOffer('approveWait');
        const receipt = await waitForReceipt(hash);
        if (!receipt || receipt.status !== '0x1') return setOffer('error', { msg: t('trade.err.txFailed') });
      } else if (action.type === 'SIGNABLE') {
        setOffer('sign');
        signature = await signTypedData(action.typedData);
      }
    }
    if (!signature) return setOffer('error', { msg: t('trade.err.offerUnavailable') });

    setOffer('create');
    const createRes = await fetch('/api/market/creatures/offer/create', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ orderComponents: data.orderComponents, orderHash: data.orderHash, signature, collection: tokenId == null }),
    });
    const created = await createRes.json().catch(() => ({}));
    if (!createRes.ok) {
      if (created.error === 'insufficient') return showOfferFundsHelp(Number(price), ctx);
      return setOffer('error', { msg: offerServerError(created.error) });
    }

    setOffer('done');
    loadMyOffers({ force: true });
    if (tokenId != null) loadTokenOffers(tokenId); else loadCollOffers({ force: true });
  } catch (err) {
    console.error('Make offer failed:', err);
    setOffer('error', failState(err, 'offer', offerState?.phase, tokenId));
  }
}

// --- LAND make-offer (create a collection bid; mainnet + WETH) ---
// Like the Creature make-offer but settles in WETH: prepare may include a one-time wrap
// (ETH→WETH for the shortfall) and a conduit approval before the gasless signature.
function setLandOffer(phase, extra) { landOfferState = { phase, ...extra }; patchLandOfferStrip(); }
function landOfferServerError(code) {
  const KEY = {
    bad_price: 'trade.err.badPrice', rate_limited: 'trade.err.rate',
    blocked_account: 'trade.err.osBlocked', disabled: 'trade.err.offerDisabled',
    blocked_stolen: 'trade.err.blockedStolen',
  };
  return t(KEY[code] || 'trade.err.acceptUnavailable');
}
function landOfferStatusHtml() {
  if (!landOfferState) return '';
  const STEP = {
    prepare: 'trade.offer.preparing', wrap: 'trade.landoffer.wrap', wrapWait: 'trade.landoffer.wrapWait',
    approve: 'trade.landoffer.approve', approveWait: 'trade.offer.approveWait',
    sign: 'trade.landoffer.sign', create: 'trade.offer.create',
  };
  if (landOfferState.phase === 'done')  return `<div class="trade-status is-ok"><span aria-hidden="true">${ico('check', 17)}</span><span>${esc(t('trade.landoffer.done'))}</span></div>`;
  if (landOfferState.phase === 'error') return `<div class="trade-status is-error"><span aria-hidden="true">${ico('alert', 17)}</span><span>${esc(landOfferState.msg)}${errDetailHtml(landOfferState)}</span></div>`;
  return `<div class="trade-status is-info"><span class="trade-mini-spin" aria-hidden="true"></span><span>${esc(t(STEP[landOfferState.phase] || 'trade.offer.preparing'))}</span></div>`;
}
async function handleMakeLandOffer(priceRaw) {
  if (landOfferState && OFFER_BUSY.has(landOfferState.phase)) return;
  if (!account) return setLandOffer('error', { msg: t('trade.coll.connectHint') });
  const pay = offerPricePayload(priceRaw);
  if (!pay.ok) return setLandOffer('error', { msg: pay.msg });
  const price = pay.price;
  try {
    await switchToChain('0x1'); // offers settle on Ethereum mainnet
    setLandOffer('prepare');
    const res = await fetch('/api/market/land/offer/prepare', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ makerAddress: account, currency: pay.currency, price }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return setLandOffer('error', { msg: landOfferServerError(data.error) });

    let signature = null;
    for (const action of (data.actions || [])) {
      if (action.type === 'TRANSACTION') {
        const isWrap = action.purpose === 'WRAP';
        setLandOffer(isWrap ? 'wrap' : 'approve');
        // Before the wrap, make sure they actually hold the native ETH to wrap — otherwise
        // MetaMask throws a cryptic "insufficient funds"; this says exactly what's needed.
        if (isWrap) {
          const need = BigInt(action.value || '0x0');
          const ethBal = await readNative(account);
          if (ethBal != null && ethBal < need) {
            return setLandOffer('error', { msg: t('trade.landoffer.needEth').replace('{x}', fmtEthFiat(weiToEth(need))) });
          }
        }
        const hash = await eth().request({ method: 'eth_sendTransaction', params: [{ from: account, to: action.to, data: action.data, value: action.value && action.value !== '0x0' ? action.value : undefined }] });
        setLandOffer(isWrap ? 'wrapWait' : 'approveWait');
        const receipt = await waitForReceipt(hash);
        if (!receipt || receipt.status !== '0x1') return setLandOffer('error', { msg: t('trade.err.txFailed') });
      } else if (action.type === 'SIGNABLE') {
        setLandOffer('sign');
        signature = await signTypedData(action.typedData);
      }
    }
    if (!signature) return setLandOffer('error', { msg: t('trade.err.acceptUnavailable') });

    setLandOffer('create');
    const createRes = await fetch('/api/market/land/offer/create', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ orderParameters: data.orderParameters, signature, criteria: data.criteria }),
    });
    const created = await createRes.json().catch(() => ({}));
    if (!createRes.ok) return setLandOffer('error', { msg: landOfferServerError(created.error) });

    setLandOffer('done');
    loadLandCollOffers();
    loadLandMyOffers(); // surface the offer you just placed in "your offers"
  } catch (err) {
    console.error('Make LAND offer failed:', err);
    setLandOffer('error', failState(err, 'offer', landOfferState?.phase));
  }
}

// Accept an offer (sell a Creature into it): prepare → (NFT approval) → fill → receipt.
async function handleAcceptOffer(offerId, tokenId) {
  if (acceptBusyId) return;
  acceptBusyId = offerId;
  const offer = offerById(offerId);
  // Collection bids need to know WHICH Creature is being sold into them, and
  // multi-unit bids (buy N creatures) are filled one at a time.
  const fillToken = tokenId ?? (offer?.collection ? sellSel : null);
  const amountToFill = offer && offer.units > 1 ? '1' : null;
  try {
    // Accepting is always an on-chain fulfilment on zkEVM (plus approvals on a first sale),
    // so it always costs native IMX. Check before the prepare round trip, not after: a
    // holder with an empty wallet being offered money is the single most likely person to
    // be stuck here, and the old path handed them a raw MetaMask failure.
    const imxBal = await readNative(account);
    if (imxBal != null && imxBal < GAS_MIN_WEI) {
      setAccept('gas');
      showGasHelp('accept', () => handleAcceptOffer(offerId, tokenId));
      return;
    }
    // Up to a couple of passes: the first prepare may return ERC-20 / NFT approvals that
    // must be MINED before the fulfilment can be built — accepting a bid pulls the routed
    // creator royalty from the seller's ERC-20, so a first-time seller has an approval
    // pending. Once it confirms we re-prepare and the FULFILL_ORDER comes back buildable.
    for (let pass = 0; pass < 3; pass++) {
      setAccept('prepare');
      const res = await fetch('/api/market/creatures/offer/accept/prepare', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          offerId, takerAddress: account,
          ...(fillToken != null ? { tokenId: fillToken } : {}),
          ...(amountToFill != null ? { amountToFill } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        console.error('Accept offer: prepare rejected', { offerId, status: res.status, code: data.error });
        setAccept('error', { msg: acceptServerError(data.error) });
        // A stale (unfunded/filled/cancelled/changed) offer should vanish from the UI promptly.
        if (['insufficient', 'not_found', 'not_active', 'taker_float'].includes(data.error)) {
          loadCollOffers({ force: true });
          if (modalToken) loadTokenOffers(modalToken);
          if (tradeTab === 'dashboard') loadOffersReceived();
        }
        return;
      }

      for (const tx of (data.transactions || [])) {
        const isApproval = tx.purpose === 'APPROVAL';
        setAccept(isApproval ? 'approve' : 'fulfill');
        const hash = await eth().request({ method: 'eth_sendTransaction', params: [{ from: account, to: tx.to, data: tx.data, value: tx.value && tx.value !== '0x0' ? tx.value : undefined }] });
        setAccept(isApproval ? 'approveWait' : 'fulfillWait', { hash });
        const receipt = await waitForReceipt(hash);
        if (!receipt || receipt.status !== '0x1') { setAccept('error', { msg: t('trade.err.txFailed') }); return; }
        if (!isApproval) {
          setAccept('done', { hash, netEth: offer?.netEth });
          sellSel = null;
          if (fillToken != null) dropPendingOwned(fillToken); // fresh buy sold straight into a bid — don't resurrect it
          refreshAfterTx(); // sold a Creature into a bid — refresh holdings/balance, retry as Immutable indexes
          loadCollOffers({ force: true });
          if (modalToken) loadTokenOffers(modalToken);
          if (tradeTab === 'dashboard') loadOffersReceived(); // that Creature is sold — drop its other bids
          return;
        }
      }
      // Only approvals this pass — re-prepare so the now-buildable fulfilment comes back.
      if (!data.needsRefulfill) break;
    }
    console.error('Accept offer: prepare returned no fulfilment transaction', { offerId });
    setAccept('error', { msg: t('trade.err.acceptUnavailable') });
  } catch (err) {
    console.error('Accept offer failed:', err);
    setAccept('error', failState(err, 'accept', acceptState?.phase, tokenId));
  } finally {
    acceptBusyId = null;
    patchModal(); patchSellView(); patchCollStrip(); patchDashboardView();
  }
}

// Cancel one of your own offers (gasless: sign the cancel payload).
async function handleCancelOffer(offerId) {
  if (acceptBusyId) return;
  acceptBusyId = offerId; patchCollStrip();
  try {
    await cancelCreatureOrders([offerId], offerServerError);
    myOffers = (myOffers || []).filter(o => o.offerId !== offerId);
    loadCollOffers({ force: true });
  } catch (err) {
    console.error('Cancel offer failed:', err);
    setPendingFlash(err.friendly || friendlyError(err));
  } finally {
    acceptBusyId = null;
    if (pendingFlash) render(); else patchCollStrip();
  }
}

function modalHtml() {
  return `
    <div id="trade-modal" class="trade-modal" ${modalToken ? '' : 'hidden'} role="dialog" aria-modal="true" aria-label="${esc(t('trade.modal.aria'))}">
      <div class="trade-modal-backdrop" data-act="close"></div>
      <div class="trade-modal-card${modalToken ? ' is-settled' : ''}">${modalToken ? modalCardHtml() : ''}</div>
    </div>`;
}
function patchModal() {
  const m = root()?.querySelector('#trade-modal');
  if (!m) return;
  m.hidden = !modalToken;
  document.body.classList.toggle('trade-modal-open', !!modalToken);
  m.querySelector('.trade-modal-card').innerHTML = modalToken ? modalCardHtml() : '';
  // Closed, the next open plays its entrance again; open, repaints never replay it.
  if (!modalToken) m.querySelector('.trade-modal-card').classList.remove('is-settled');
  bindModalSheet();
  // Focus the dialog on open only — status repaints during a buy must not steal focus.
  if (modalToken && !m.contains(document.activeElement)) m.querySelector('.trade-modal-close')?.focus();
  // Resolve the holder behind the owner wallet (cached; repaints itself when it lands).
  if (modalToken) maybeLoadHolderProfile(modalOwnerWallet());
  applyTradingPause();
}

// --- Wallet bar + actions ---
function flashBanner() {
  if (!pendingFlash) return '';
  const m = takeFlash();
  return `<div class="apply-alert" role="alert"><span aria-hidden="true">${ico('alert', 17)}</span><span>${esc(m)}</span></div>`;
}

// Compact wallet chip — lives inside the command bar, not a row of its own.
function walletBarHtml() {
  if (!eth()) {
    const nw = noWalletParts();
    return `<div class="trade-bar"><span class="trade-bar-msg">${esc(nw.msg)}</span>${nw.act}${nw.how}</div>`;
  }
  if (!account) {
    return `<div class="trade-bar">
      <span class="trade-bar-msg">${esc(t('trade.bar.connectPrompt'))}</span>
      <button class="trade-mm-btn is-sm" data-act="connect" type="button" ${busy ? 'disabled' : ''}>
        <img class="trade-mm-logo" src="${METAMASK_IMG}" alt="" /><span>${esc(busy ? t('trade.connecting') : t('trade.connect.btn'))}</span></button>
    </div>`;
  }
  // Wrong network is an action, not a status — the pill itself switches. The chip carries
  // both a full label (desktop) and a short one (mobile, where "Immutable zkEVM" beside the
  // address would overflow the wallet row); CSS shows one or the other.
  // In the merged view BOTH chains are the right chain, so the pill names the one the wallet
  // is on instead of calling it wrong. It only goes red on a chain neither collection uses.
  const onKnown = !!collForChainHex(chainId);
  const netColl = allMode() ? (collForChainHex(chainId) || coll) : coll;
  const netFull = netColl === 'land' ? t('trade.net.eth') : t('trade.net.ok');
  const netShort = netColl === 'land' ? t('trade.net.eth.short') : t('trade.net.ok.short');
  const netOk = allMode() ? onKnown : onRightChain();
  const net = netOk
    ? `<span class="trade-net is-ok" ${allMode() ? `title="${esc(t('trade.net.allTitle'))}"` : ''}><span class="trade-net-full">${esc(netFull)}</span><span class="trade-net-short">${esc(netShort)}</span></span>`
    : `<button class="trade-net is-bad" data-act="switch" type="button" title="${esc(t('trade.net.switch'))}">${esc(t('trade.net.bad'))}</button>`;
  // Live on-chain balances straight from the RPC — the user's ground truth when a
  // wallet UI mis-reports (e.g. MetaMask's phantom "insufficient IMX" on custom nets).
  // Seed from the last-known values so a re-render doesn't flash '—' while the async
  // reads run; refreshBalance() overwrites (and re-caches) right after.
  const seed = balCache.get(`${account}|${coll}`) || {};
  // Merged view: both chains at once. The wallet can only see the one it is on, so the other
  // side is read server-side (/api/market/all/balances) — see refreshAllBalances. Each figure
  // is its own element so a partial read fills in what it has and leaves the rest at '—'.
  const bal = allMode() ? allBalsHtml() : coll === 'land'
    ? `<span class="trade-bar-bal" title="${esc(t('trade.balance.landLabel'))}"><img class="trade-bal-ico" src="${COLL_ICONS.land}" alt="" aria-hidden="true" /> <b id="trade-bal">${esc(seed.count ?? '—')}</b></span>
       <span class="trade-bar-bal">ETH <b id="trade-bal-eth">${esc(seed.eth ?? '—')}</b></span>`
    : (onZk()
        ? `<span class="trade-bar-bal" title="${esc(t('trade.balance.label'))}"><img class="trade-bal-ico" src="${COLL_ICONS.creatures}" alt="" aria-hidden="true" /> <b id="trade-bal">${esc(seed.count ?? '—')}</b></span>
           <span class="trade-bar-bal">ETH <b id="trade-bal-eth">${esc(seed.eth ?? '—')}</b></span>
           <span class="trade-bar-bal">IMX <b id="trade-bal-imx">${esc(seed.imx ?? '—')}</b></span>`
        : '');
  return `<div class="trade-bar is-connected">
    <img class="trade-mm-dot" src="${METAMASK_IMG}" alt="" />
    <code class="trade-addr" title="${esc(account)}">${esc(shortWallet(account))}</code>
    <button class="trade-switch" data-act="switch-account" type="button" ${busy ? 'disabled' : ''}
      title="${esc(t('trade.switch.title'))}" aria-label="${esc(t('trade.switch.title'))}">
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M6.99 11 3 15l3.99 4v-3H14v-2H6.99v-3zM21 9l-3.99-4v3H10v2h7.01v3L21 9z"/></svg>
    </button>
    ${net}${bal ? `<span class="trade-bar-bals">${bal}</span>` : ''}
    ${onRightChain() ? `<button class="trade-cashout-pill trade-topup-pill" data-act="topup-open" type="button" title="${esc(t(coll === 'land' ? 'trade.topup.barTitle.land' : 'trade.topup.barTitle'))}"><span aria-hidden="true">${ico('fundsIn', 15)}</span> ${esc(t('trade.topup.barBtn'))}</button>` : ''}
    ${onRightChain() ? `<button class="trade-cashout-pill" data-act="cashout-open" type="button" title="${esc(t(coll === 'land' ? 'trade.cashout.barTitle.land' : 'trade.cashout.barTitle'))}"><span aria-hidden="true">${ico('fundsOut', 15)}</span> ${esc(t('trade.cashout.barBtn'))}</button>` : ''}
    <button class="apply-logout" data-act="disconnect" type="button">${esc(t('trade.disconnect'))}</button>
  </div>`;
}

// --- Filter bar (Creatures explorer) ---
// Browse like a pro: name search, rarity tiers, every trait as a faceted popover,
// price range, and sort — all server-filtered against the full listing snapshot.

// In the merged browse both collections bring an Eyes drawer, and they are not the same
// drawer, so the server namespaces every facet type: 'c:Eyes', 'l:Eyes'. These three read the
// prefix back off. Outside All mode the names are bare and every one of them is a no-op.
const FACET_COLL = { c: 'creatures', l: 'land' };
/** The collection a facet type belongs to, or null when the name isn't namespaced. */
function facetColl(type) {
  const m = /^([cl]):/.exec(type || '');
  return m ? FACET_COLL[m[1]] : null;
}
/** The drawer's own name, without the collection in front of it. */
const facetName = type => String(type || '').replace(/^[cl]:/, '');
/** Does this facet type belong to `c`? Bare names belong to whatever is on screen. */
const facetIn = (type, c) => (facetColl(type) ?? c) === c;

function rarityFacet() {
  // Live counts come from the server; the tier vocabulary is stable so the chips can
  // render (uncounted) before the first response lands.
  const f = (curFacets() || []).find(x => /rarity/i.test(facetName(x.type)));
  // Bare 'Rarity' before the first response; 'c:Rarity' once the merged facets land — either
  // way the chips post back the exact type the server will match on.
  const fallback = allMode() ? 'c:Rarity' : 'Rarity';
  return { type: f?.type || fallback, counts: new Map((f?.values || []).map(({ v, n }) => [v, n])) };
}

function traitSelected(type, v) { return flt.traits.get(type)?.has(v) || false; }

function toggleTrait(type, v) {
  const cur = flt.traits.get(type) || new Set();
  if (cur.has(v)) cur.delete(v); else cur.add(v);
  if (cur.size) flt.traits.set(type, cur); else flt.traits.delete(type);
}

function rarityChipsHtml() {
  const { type, counts } = rarityFacet();
  return RARITY_TIERS.map(tier => {
    const sel = traitSelected(type, tier);
    // A tier absent from the facets has zero listings — render it disabled, same as
    // an explicit zero (before the first response, counts are unknown: leave enabled).
    const n = curFacets() ? (counts.get(tier) ?? 0) : null;
    return `<button type="button" class="trade-flt-rchip ${sel ? 'is-on' : ''}" data-r="${tier.toLowerCase()}"
      data-act="flt-val" data-type="${esc(type)}" data-val="${esc(tier)}" aria-pressed="${sel}" ${n === 0 && !sel ? 'disabled' : ''}>
      <span class="trade-flt-rdot" aria-hidden="true"></span>${esc(tier)}${n != null ? `<span class="trade-flt-n">${n}</span>` : ''}
    </button>`;
  }).join('');
}

// LAND plot tier ("Tier" facet) as its own chip group — Standard / Premium, always
// visible, each with its collection-wide share AND the parcel count behind it. Same
// toggle mechanism as any trait value (data-act="flt-val"), so it reuses the existing
// filter handler.
function tierFacet() {
  return (curFacets() || []).find(x => facetName(x.type) === 'Tier') || null;
}
function tierChipsHtml() {
  const vals = new Map((tierFacet()?.values || []).map(o => [o.v, o]));
  return TIER_VALUES.map(name => {
    const o = vals.get(name);
    const tierType = tierFacet()?.type || (allMode() ? 'l:Tier' : 'Tier');
    const sel = traitSelected(tierType, name);
    const n = curFacets() ? (o?.n ?? 0) : null; // unknown before first response → enabled
    // Collection browse pairs each tier's share with the count it's computed from — both
    // describe the whole collection, so the two numbers read as one fact and don't shift
    // when you toggle On sale / All LAND. Wallet and profile views have no collection
    // stats (facets are per-holder), so they show the holder's plot COUNT alone.
    const pct = o ? fmtTraitPct(o.pct) : '';
    const total = o?.total ?? null;             // collection-wide, the number the % is of
    const cnt = total != null ? total : (pct ? null : n);
    // Grouped in the language the PAGE is in, not the browser's (a pt visitor reading an
    // English page should still see 2,568) — same rule as i18n.js's number elements.
    const cntStr = cnt != null ? cnt.toLocaleString(getCurrentLang()) : '';
    // Only the collection number gets the "in the collection" wording. A wallet or profile
    // view is showing that holder's plots, so it stays bare rather than claiming otherwise.
    const cntTitle = total != null ? t('trade.filter.tierCount').replace('{n}', cntStr) : '';
    const aria = pct && cntStr
      ? t('trade.filter.tierChipAria').replace('{t}', name).replace('{n}', cntStr).replace('{p}', pct) : '';
    return `<button type="button" class="trade-flt-rchip ${sel ? 'is-on' : ''}" data-tier="${esc(name.toLowerCase())}"
      data-act="flt-val" data-type="${esc(tierType)}" data-val="${esc(name)}" aria-pressed="${sel}"
      ${aria ? `aria-label="${esc(aria)}"` : ''} ${n === 0 && !sel ? 'disabled' : ''}>
      <span class="trade-flt-rdot" aria-hidden="true"></span>${esc(name)}${pct
        ? `<span class="trade-flt-pct" title="${esc(t('trade.filter.rarityPct'))}">${esc(pct)}</span>` : ''}${cntStr
        ? `<span class="trade-flt-n" ${cntTitle ? `title="${esc(cntTitle)}"` : ''}>${esc(cntStr)}</span>` : ''}
    </button>`;
  }).join('');
}

function traitPopHtml(f) {
  return `<div class="trade-flt-pop" role="listbox" aria-label="${esc(f.type)}">
    ${f.values.map(({ v, n, pct }) => {
      const sel = traitSelected(f.type, v);
      const pctStr = fmtTraitPct(pct);
      return `<button type="button" class="trade-flt-opt ${sel ? 'is-on' : ''}" role="option" aria-selected="${sel}"
        data-act="flt-val" data-type="${esc(f.type)}" data-val="${esc(v)}" ${n === 0 && !sel ? 'disabled' : ''}>
        <span class="trade-flt-check" aria-hidden="true">${sel ? ico('check', 13) : ''}</span>
        <span class="trade-flt-optv">${esc(v)}</span>${pctStr ? `<span class="trade-flt-pct" title="${esc(t('trade.filter.rarityPct'))}">${esc(pctStr)}</span>` : ''}<span class="trade-flt-n">${n}</span>
      </button>`;
    }).join('')}
  </div>`;
}

// --- Trait search ------------------------------------------------------------------------
// Thirteen dropdowns hold 466 trait values between them, which turns "show me the Glowing
// Torn Socket Eyes ones" into a hunt for the right drawer first. This searches every drawer
// at once: type a few letters and pick from the matches, whatever slot they belong to.

const TRAIT_HITS_MAX = 60; // a longer list than this is a sign to keep typing, not to scroll

// Every facet value whose name (or its slot's name) contains the query. Rarity is excluded —
// it has its own always-visible chip group, and repeating it here would just be a second
// place to click the same two tiers.
function traitSearchHits(q) {
  const needle = q.toLowerCase();
  const hits = [];
  for (const f of curFacets() || []) {
    if (/rarity/i.test(f.type)) continue;
    const typeAt = f.type.toLowerCase().indexOf(needle);
    for (const val of f.values) {
      const at = String(val.v).toLowerCase().indexOf(needle);
      if (at < 0 && typeAt < 0) continue;
      hits.push({ type: f.type, v: val.v, n: val.n, pct: val.pct, at });
    }
  }
  // A hit on the value itself beats a hit on the slot name; an earlier match beats a later
  // one ("Bat" should lead with "Bat Nose", not "Big Pierced Bat Ears"); then alphabetical,
  // which is how the dropdowns order their values too.
  //
  // Deliberately NOT ranked by match count. Those counts are live — picking one Hair value
  // drops every other slot's count — so ranking by them re-sorted the whole list under the
  // cursor on every tick, and the second value you wanted had moved. The count still shows
  // on each row; it just doesn't decide where the row sits.
  hits.sort((a, b) =>
    (a.at < 0) - (b.at < 0)
    || (a.at < 0 ? 0 : a.at - b.at)
    || String(a.v).localeCompare(String(b.v)));
  return hits;
}

// Escape first, then mark the match — done the other way round, an <em> in the highlight
// would be escaped along with the text and show up as tags.
function markMatch(value, q) {
  const str = String(value);
  const at = q ? str.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (at < 0) return esc(str);
  return `${esc(str.slice(0, at))}<mark class="trade-flt-mark">${esc(str.slice(at, at + q.length))}</mark>${esc(str.slice(at + q.length))}`;
}

function traitSearchHtml() {
  if (!curFacets()) return `<span class="trade-flt-loading">${esc(t('trade.filter.loading'))}</span>`;
  const hits = traitSearchHits(traitQ);
  if (!hits.length) {
    return `<p class="trade-flt-nohits">${esc(t('trade.filter.traitNoHits').replace('{q}', traitQ))}</p>`;
  }
  const shown = hits.slice(0, TRAIT_HITS_MAX);
  const more = hits.length - shown.length;
  return `<div class="trade-flt-hits" role="listbox" aria-label="${esc(t('trade.filter.traitSearch'))}">
    ${shown.map(h => {
      const sel = traitSelected(h.type, h.v);
      const pctStr = fmtTraitPct(h.pct);
      return `<button type="button" class="trade-flt-opt trade-flt-hit ${sel ? 'is-on' : ''}" role="option"
        aria-selected="${sel}" data-act="flt-val" data-type="${esc(h.type)}" data-val="${esc(h.v)}"
        ${h.n === 0 && !sel ? 'disabled' : ''}>
        <span class="trade-flt-check" aria-hidden="true">${sel ? ico('check', 13) : ''}</span>
        <span class="trade-flt-optv"><span class="trade-flt-hit-v">${markMatch(h.v, traitQ)}</span><span class="trade-flt-hit-type">${
          facetColl(h.type) ? `${collIco(facetColl(h.type))} ` : ''}${esc(facetName(h.type))}</span></span>
        ${pctStr ? `<span class="trade-flt-pct" title="${esc(t('trade.filter.rarityPct'))}">${esc(pctStr)}</span>` : ''}
        <span class="trade-flt-n">${h.n}</span>
      </button>`;
    }).join('')}
    ${more > 0 ? `<p class="trade-flt-hits-more">${esc(t('trade.filter.traitMore').replace('{n}', more.toLocaleString()))}</p>` : ''}
  </div>`;
}

function traitDropsHtml() {
  // A search replaces the drawers with its results — the drawers are how you browse the
  // vocabulary, the search is how you skip it.
  if (traitQ) return traitSearchHtml();
  if (!curFacets()) return `<span class="trade-flt-loading">${esc(t('trade.filter.loading'))}</span>`;
  // 'Tier' is rendered as its own chip group (see tierChipsHtml), so keep it out here.
  const drawers = curFacets().filter(f => !/rarity/i.test(facetName(f.type)) && facetName(f.type) !== 'Tier');
  const one = f => {
    const selCount = flt.traits.get(f.type)?.size || 0;
    const open = openFacet === f.type;
    return `
    <div class="trade-flt-dd ${open ? 'is-open' : ''}">
      <button type="button" class="trade-flt-ddbtn ${selCount ? 'has-sel' : ''}" data-act="flt-open" data-type="${esc(f.type)}"
        aria-expanded="${open}" aria-haspopup="listbox">
        ${esc(facetName(f.type))}${selCount ? `<span class="trade-flt-badge">${selCount}</span>` : ''}<span class="trade-flt-caret" aria-hidden="true">▾</span>
      </button>
      ${open ? traitPopHtml(f) : ''}
    </div>`;
  };
  if (!allMode()) return drawers.map(one).join('');
  // Two vocabularies, so say whose is whose. Without the headings a member reads two Eyes
  // buttons side by side and can only tell them apart by opening both.
  return scopeColls().map(c => {
    const mine = drawers.filter(f => facetIn(f.type, c));
    if (!mine.length) return '';
    return `<div class="trade-flt-group">
      <h5 class="trade-flt-grouph">${collIco(c)}<span>${esc(t(COLLECTIONS[c].labelKey))}</span></h5>
      ${mine.map(one).join('')}
    </div>`;
  }).join('');
}

// "On sale ⟷ All …" — a view mode beside the filters, not one of them. The "All"
// label is dataset-specific ("All Creatures" vs "All Slimes").
function scopeSegHtml() {
  const ds = browseDataset();
  const opts = [['listed', 'trade.filter.scopeListed'], ['all', ds.scopeAll]];
  return opts.map(([v, key]) => `
    <button type="button" role="tab" class="seg-btn ${flt.scope === v ? 'is-active' : ''}"
      aria-selected="${flt.scope === v}" data-act="flt-scope" data-scope="${v}">${esc(t(key))}</button>`).join('');
}

// Filters that narrow WITHIN a wallet's holdings (the address itself isn't one of them).
function extraFiltersActive() {
  return !!(flt.min || flt.max || flt.traits.size);
}

function countLineHtml() {
  // Everything here is response-time state (browse*) — mixing in live flt state mid-
  // fetch produced nonsense like "103 in the collection". Dim it while a fetch runs.
  if (tradeTab === 'sales') return salesCountHtml();
  const ds = browseDataset();
  if (browseOwner || browseOwnerProfile) {
    if (browseTotal == null || browseOwnedTotal == null) return '';
    const key = extraFiltersActive() ? 'trade.wallet.countFiltered' : 'trade.wallet.count';
    return `<span class="trade-flt-count ${listingsLoading ? 'is-stale' : ''}" role="status">${esc(t(key)
      .replace('{n}', browseTotal.toLocaleString()).replace('{total}', browseOwnedTotal.toLocaleString()))}</span>`;
  }
  const allScope = browseScope === 'all';
  const denom = allScope ? browseCollectionTotal : browseListedTotal;
  if (browseTotal == null || denom == null) return '';
  const key = browseHadFilters ? ds.countFiltered : (allScope ? ds.countCollection : ds.countAll);
  // The server indexes a fixed number of listings per sweep. Past that it says so, and the
  // count and floor on screen describe only the slice it holds — say that rather than
  // quietly under-report the market.
  const note = browseIndexing && flt.scope === 'all'
    ? ` <span class="trade-flt-note">${esc(t(ds.indexing))}</span>`
    : browseTruncated
      ? ` <span class="trade-flt-note">${esc(t('trade.browse.truncated').replace('{n}', (browseListedTotal ?? 0).toLocaleString()))}</span>`
      : '';
  return `<span class="trade-flt-count ${listingsLoading ? 'is-stale' : ''}" role="status">${esc(t(key)
    .replace('{n}', browseTotal.toLocaleString()).replace('{total}', denom.toLocaleString()))}</span>${note}`;
}

function activeChipsHtml() {
  const chips = [];
  // A wallet address (or a matched profile username) isn't a text filter — the owner
  // banner represents it instead.
  if (flt.q && !isWalletQuery(flt.q) && !browseOwnerProfile) chips.push({ k: 'q', label: `“${flt.q}”` });
  if (flt.min) chips.push({ k: 'min', label: `≥ ${flt.min} ETH` });
  if (flt.max) chips.push({ k: 'max', label: `≤ ${flt.max} ETH` });
  for (const [type, vals] of flt.traits) for (const v of vals) chips.push({ k: 't', type, v, label: `${facetName(type)}: ${v}` });
  const count = countLineHtml();
  if (!chips.length) return count;
  return `${count}${chips.map(c => `
    <button type="button" class="trade-flt-chip" data-act="flt-rm" data-kind="${c.k}"
      ${c.type ? `data-type="${esc(c.type)}" data-val="${esc(c.v)}"` : ''} aria-label="${esc(t('trade.filter.removeAria').replace('{f}', c.label))}">
      ${esc(c.label)}<span class="trade-flt-x" aria-hidden="true">×</span>
    </button>`).join('')}
    <button type="button" class="trade-flt-clearall" data-act="flt-clear">${esc(t('trade.filter.clear'))}</button>`;
}

// The "you're looking at one wallet's holdings" banner — shown whenever a wallet address
// resolved. Carries the count, the (copyable) address, and a one-tap way back to browsing.
function walletBannerHtml() {
  // Profile-username match: show whose collection this is + a link to their full profile.
  if (browseOwnerProfile) {
    const noun = t(allMode() ? 'trade.wallet.nounAll' : coll === 'land' ? 'trade.wallet.nounLand' : 'trade.wallet.noun');
    const n = (browseOwnedTotal ?? 0).toLocaleString();
    return `<div class="trade-wallet-banner is-profile" role="status">
      <svg class="trade-wallet-ico" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
        <circle cx="12" cy="8" r="4" fill="none" stroke="currentColor" stroke-width="2"/>
        <path d="M4 20c1.4-3.6 4.4-5.5 8-5.5s6.6 1.9 8 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
      </svg>
      <span class="trade-wallet-txt">${esc(t('trade.profileSearch.showing').replace('{name}', browseOwnerProfile.name).replace('{n}', n).replace('{noun}', noun))}</span>
      <button type="button" class="trade-wallet-addr trade-profile-link" data-act="open-profile" data-slug="${esc(browseOwnerProfile.slug)}">${esc(t('trade.profileSearch.view'))}</button>
      <button type="button" class="trade-wallet-clear" data-act="flt-rm" data-kind="q">${esc(t('trade.wallet.clear'))}</button>
    </div>`;
  }
  if (!browseOwner) return '';
  const noun = t(allMode() ? 'trade.wallet.nounAll' : coll === 'land' ? 'trade.wallet.nounLand' : 'trade.wallet.noun');
  const n = (browseOwnedTotal ?? 0).toLocaleString();
  return `<div class="trade-wallet-banner" role="status">
    <svg class="trade-wallet-ico" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
      <rect x="3" y="6" width="18" height="13" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/>
      <path d="M3 9h13a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H3" fill="none" stroke="currentColor" stroke-width="2"/>
      <circle cx="16.5" cy="12.5" r="1.3" fill="currentColor"/>
    </svg>
    <span class="trade-wallet-txt">${esc(t('trade.wallet.showing').replace('{n}', n).replace('{noun}', noun))}</span>
    <span class="trade-wallet-addr">${esc(shortWallet(browseOwner))}${copyBtnHtml(browseOwner, 'trade.wallet.copyAria')}</span>
    <button type="button" class="trade-wallet-clear" data-act="flt-rm" data-kind="q">${esc(t('trade.wallet.clear'))}</button>
  </div>`;
}

// Filter sidebar (desktop) / slide-up sheet (mobile): rarity, price and every trait
// as an inline accordion. Search/scope/sort live in the toolbar above the grid.
function filterSideHtml() {
  const pr = browsePriceRange;
  return `
  <aside class="trade-side ${fltOpenMobile ? 'is-open' : ''}" id="trade-side" aria-label="${esc(t('trade.filter.toggle'))}">
    <div class="trade-side-backdrop" data-act="flt-drawer"></div>
    <div class="trade-side-card">
      <div class="trade-side-head">
        <h3 class="trade-side-title">${esc(t('trade.filter.toggle'))}</h3>
        <button type="button" class="trade-flt-clearall" data-act="flt-clear">${esc(t('trade.filter.clear'))}</button>
        <button type="button" class="trade-side-x" data-act="flt-drawer" aria-label="${esc(t('trade.modal.close'))}">×</button>
      </div>
      ${browseDataset().hasRarityChips ? `<div class="trade-side-sec">
        <h4 class="trade-side-h">${esc(t('trade.filter.rarityH'))}</h4>
        <div class="trade-flt-rar" id="flt-rar" role="group" aria-label="${esc(t('trade.filter.rarityAria'))}">${rarityChipsHtml()}</div>
      </div>` : ''}
      ${coll === 'land' || allMode() ? `<div class="trade-side-sec">
        <h4 class="trade-side-h">${esc(t(allMode() ? 'trade.filter.tierHAll' : 'trade.filter.tierH'))}</h4>
        <div class="trade-flt-rar" id="flt-tier" role="group" aria-label="${esc(t('trade.filter.tierAria'))}">${tierChipsHtml()}</div>
      </div>` : ''}
      <div class="trade-side-sec">
        <h4 class="trade-side-h">${esc(t('trade.filter.priceH'))}</h4>
        <div class="trade-flt-price" role="group" aria-label="${esc(t('trade.filter.priceAria'))}">
          <input id="flt-min" inputmode="decimal" autocomplete="off" placeholder="${pr ? esc(String(pr.min)) : 'min'}" value="${esc(flt.min)}" aria-label="${esc(t('trade.filter.minAria'))}" />
          <span class="trade-flt-dash" aria-hidden="true">–</span>
          <input id="flt-max" inputmode="decimal" autocomplete="off" placeholder="${pr ? esc(String(pr.max)) : 'max'}" value="${esc(flt.max)}" aria-label="${esc(t('trade.filter.maxAria'))}" />
          <span class="trade-flt-eth" aria-hidden="true">ETH</span>
        </div>
      </div>
      <div class="trade-side-sec">
        <h4 class="trade-side-h">${esc(t('trade.filter.traitsH'))}</h4>
        <!-- Deliberately OUTSIDE #flt-traits: patchFilters() rewrites that node on every
             keystroke, and an input inside it would lose focus and caret each time. -->
        <label class="trade-flt-search is-mini">
          <svg class="trade-flt-sico" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="2"/><path d="M16.5 16.5L21 21" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          <input id="flt-tq" type="search" autocomplete="off" enterkeyhint="search" placeholder="${esc(t('trade.filter.traitSearch'))}" value="${esc(traitQ)}" aria-label="${esc(t('trade.filter.traitSearch'))}" />
          <button type="button" class="trade-flt-sclear" data-act="flt-tq-clear" aria-label="${esc(t('trade.filter.traitSearchClear'))}" ${traitQ ? '' : 'hidden'}>×</button>
        </label>
        <div class="trade-flt-traits" id="flt-traits">${traitDropsHtml()}</div>
        <!-- These dropdowns are 466 trait names with no pictures. The showcase is the same
             vocabulary with the art beside it, and it links back here filtered, so anyone
             who doesn't already know what "Glowing Torn Socket Eyes" looks like can go see. -->
        ${coll === 'creatures' || allMode() ? `<a class="trade-flt-see" href="/collections/traits">${
          esc(t('trade.filter.seeTraits'))}<span class="cta-arrow" aria-hidden="true">→</span></a>` : ''}
      </div>
      <button type="button" class="trade-send trade-side-done" data-act="flt-drawer">${esc(t('trade.filter.done'))}</button>
    </div>
  </aside>`;
}

// Slim toolbar above the grid: scope, search, sort — plus the sheet toggle on mobile.
function browseToolbarHtml() {
  const sorts = [['price-asc', 'sortPriceAsc'], ['price-desc', 'sortPriceDesc'], ['rarity', 'sortRarity'], ['newest', 'sortNewest']];
  return `
  <div class="trade-toolbar">
    <div class="seg trade-flt-scope" id="flt-scope" role="tablist" aria-label="${esc(t('trade.filter.scopeAria'))}">${scopeSegHtml()}</div>
    <label class="trade-flt-search">
      <svg class="trade-flt-sico" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="2"/><path d="M16.5 16.5L21 21" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      <input id="flt-q" type="search" autocomplete="off" enterkeyhint="search" placeholder="${esc(t('trade.filter.search'))}" value="${esc(flt.q)}" aria-label="${esc(t('trade.filter.search'))}" />
    </label>
    <select id="flt-sort" class="seg-select trade-flt-sort" aria-label="${esc(t('trade.filter.sortAria'))}">
      ${sorts.map(([v, k]) => `<option value="${v}" ${flt.sort === v ? 'selected' : ''}>${esc(t('trade.filter.' + k))}</option>`).join('')}
    </select>
    <button type="button" class="apply-btn-ghost trade-flt-toggle" data-act="flt-drawer" aria-expanded="${fltOpenMobile}" aria-controls="trade-side">
      ${esc(t('trade.filter.toggle'))}${fltCount() ? `<span class="trade-flt-badge">${fltCount()}</span>` : ''}
    </button>
  </div>
  <div class="trade-flt-active" id="flt-active">${activeChipsHtml()}</div>`;
}

// Re-render the dynamic parts of the filter UI (facet counts, chips, badges) WITHOUT
// touching the text inputs — focus and caret must survive every keystroke. The parts
// live in two places now (sidebar + toolbar), so query each by id from the root.
// A facet dropdown list has to be rebuilt wholesale on every pick (the badges and per-value
// counts all move), which re-creates any OPEN popover and replays its 0.18s enter. The
// popover was already on screen, so that reads as it closing and reopening under the cursor
// — the thing the outside-click handler above is explicitly trying to avoid ("picking three
// Eyes values shouldn't take three reopens"). Suppress the replay when the SAME facet stays
// open; a popover that genuinely just appeared still animates.
function keepFacetPopStill(container, wasOpenType, nowOpenType) {
  if (!container || !wasOpenType || wasOpenType !== nowOpenType) return;
  container.querySelector('.trade-flt-pop')?.classList.add('is-static');
}
const openFacetInDom = r => r?.querySelector('.trade-flt-dd.is-open .trade-flt-ddbtn')?.dataset.type || null;

// Where each scrollable trait list was left. The rebuild above re-creates them, which put a
// member who had scrolled to the fortieth Eyes value back at the top of the list — and they
// had to scroll there again to pick the second one. It's the same list either side of the
// rebuild; only the counts moved.
const FACET_SCROLLERS = '.trade-flt-pop, .trade-flt-hits';
// Keyed by what the list is showing, not by its position among siblings: only the open facet
// renders a popover, so the key survives a rebuild that reorders everything around it.
const facetScrollKey = el => (el.classList.contains('trade-flt-hits')
  ? 'hits'
  : `pop:${el.closest('.trade-flt-dd')?.querySelector('.trade-flt-ddbtn')?.dataset.type || ''}`);
function readFacetScroll(container) {
  const at = new Map();
  for (const el of container?.querySelectorAll(FACET_SCROLLERS) || []) {
    if (el.scrollTop) at.set(facetScrollKey(el), el.scrollTop);
  }
  return at;
}
function restoreFacetScroll(container, at) {
  if (!at || !at.size) return;
  for (const el of container?.querySelectorAll(FACET_SCROLLERS) || []) {
    const top = at.get(facetScrollKey(el));
    if (top) el.scrollTop = top;
  }
}

function patchFilters() {
  const r = root();
  if (!r || !isBrowseView()) return;
  const wasOpen = openFacetInDom(r);
  const sc  = r.querySelector('#flt-scope');   if (sc)  sc.innerHTML = scopeSegHtml();
  const rar = r.querySelector('#flt-rar');     if (rar) rar.innerHTML = rarityChipsHtml();
  const tier = r.querySelector('#flt-tier');   if (tier) tier.innerHTML = tierChipsHtml();
  const tr  = r.querySelector('#flt-traits');
  if (tr) {
    const scrolled = readFacetScroll(tr);
    tr.innerHTML = traitDropsHtml();
    keepFacetPopStill(tr, wasOpen, openFacet);
    restoreFacetScroll(tr, scrolled);
  }
  const act = r.querySelector('#flt-active');  if (act) act.innerHTML = activeChipsHtml();
  const wb  = r.querySelector('#trade-wallet-slot'); if (wb) wb.innerHTML = walletBannerHtml();
  const tog = r.querySelector('.trade-flt-toggle');
  if (tog) tog.innerHTML = `${esc(t('trade.filter.toggle'))}${fltCount() ? `<span class="trade-flt-badge">${fltCount()}</span>` : ''}`;
  if (browsePriceRange) {
    const mn = r.querySelector('#flt-min'); if (mn) mn.placeholder = String(browsePriceRange.min);
    const mx = r.querySelector('#flt-max'); if (mx) mx.placeholder = String(browsePriceRange.max);
  }
}

// The trait search's × only shows while there's something to clear.
function syncTraitSearchClear() {
  const btn = root()?.querySelector('[data-act="flt-tq-clear"]');
  if (btn) btn.hidden = !traitQ;
}

// Push state back into the inputs after a programmatic change (chip ×, clear all).
function syncFilterInputs() {
  const r = root();
  if (!r) return;
  const q  = r.querySelector('#flt-q');   if (q)  q.value = flt.q;
  const mn = r.querySelector('#flt-min'); if (mn) mn.value = flt.min;
  const mx = r.querySelector('#flt-max'); if (mx) mx.value = flt.max;
  const tq = r.querySelector('#flt-tq'); if (tq) { tq.value = traitQ; syncTraitSearchClear(); }
}

// Mobile filter sheet open/close — one place owns the class + body scroll lock.
function setFltSheet(open) {
  fltOpenMobile = open;
  document.body.classList.toggle('trade-sheet-open', open);
  const r = root();
  r?.querySelector('#trade-side')?.classList.toggle('is-open', open);
  r?.querySelector('.trade-flt-toggle')?.setAttribute('aria-expanded', String(open));
}

// --- Inventory filter (Sell & Transfer pickers) ---
// Same faceted search as Browse, but run client-side over the owned set (server-enriched
// with traits + rank). Reuses the .trade-flt-* styling; no price/scope (your items aren't
// all priced/listed). Trait popovers share `openFacet` with Browse — only one tab shows
// at a time. The match/facet logic mirrors the server's browseMatch/computeBrowseFacets.

// The pickable owned set for the active tab (owned minus your active listings — you can't
// sell or transfer something that's already listed). Same base for Sell and Transfer.
function invBase() {
  if (!Array.isArray(owned)) return [];
  const listedIds = new Set((mine || []).map(l => String(l.tokenId)));
  return owned.filter(o => !listedIds.has(String(o.tokenId)));
}
function invTraitSelected(type, v) { return invFlt.traits.get(type)?.has(v) || false; }
function invToggleTrait(type, v) {
  const cur = invFlt.traits.get(type) || new Set();
  if (cur.has(v)) cur.delete(v); else cur.add(v);
  if (cur.size) invFlt.traits.set(type, cur); else invFlt.traits.delete(type);
}
function invActive() { return !!(invFlt.q || invFlt.traits.size); }
// OR within a trait type, AND across types (skipType lets faceting count "if I also pick this").
function invMatch(it, skipType) {
  if (invFlt.q) {
    const hay = `${it.slimeName || ''} ${it.name || ''} ${it.tokenId} ${it.coords ? `${it.coords.x} ${it.coords.y}` : ''}`.toLowerCase();
    if (!hay.includes(invFlt.q.toLowerCase())) return false;
  }
  for (const [type, vals] of invFlt.traits) {
    if (type === skipType) continue;
    if (!vals.has((it.traits || {})[type])) return false;
  }
  return true;
}
function computeInvFacets() {
  const base = invBase();
  const types = new Map(); // type -> Map(value -> count)
  for (const it of base) for (const [type, v] of Object.entries(it.traits || {})) {
    if (v == null || v === '') continue;
    if (!types.has(type)) types.set(type, new Map());
    const m = types.get(type); if (!m.has(v)) m.set(v, 0);
  }
  for (const [type, vals] of types) for (const it of base) {
    const v = (it.traits || {})[type];
    if (v != null && v !== '' && invMatch(it, type)) vals.set(v, (vals.get(v) || 0) + 1);
  }
  const out = [];
  for (const [type, vals] of types) {
    const values = [...vals.entries()].map(([v, n]) => ({ v, n }));
    if (/rarity/i.test(type)) values.sort((a, b) => (RARITY_TIERS.indexOf(a.v) + 1 || 99) - (RARITY_TIERS.indexOf(b.v) + 1 || 99));
    else values.sort((a, b) => a.v.localeCompare(b.v));
    out.push({ type, values });
  }
  out.sort((a, b) => a.type.localeCompare(b.type));
  return out;
}
// "Rarest first" uses a statistical rank when present (LAND slimes carry one), else the
// Rarity tier (Creatures expose it as a trait), else token number as a stable tiebreak.
function invRarityRank(it) {
  if (it.rank != null) return it.rank;
  const tier = it.traits && Object.entries(it.traits).find(([k]) => /rarity/i.test(k))?.[1];
  const i = RARITY_TIERS.indexOf(tier);
  return i === -1 ? Number.MAX_SAFE_INTEGER : i;
}
function invFilteredItems() {
  const items = invBase().filter(it => invMatch(it, null));
  const byNum = (a, b) => { try { const d = BigInt(a.tokenId) - BigInt(b.tokenId); return d < 0n ? -1 : d > 0n ? 1 : 0; } catch { return String(a.tokenId).localeCompare(String(b.tokenId)); } };
  // By the slime's name, the way a holder with a hundred parcels looks for one of them. A
  // parcel with no name yet goes last either way round, so it never opens the list.
  const byPet = dir => (a, b) => {
    const x = petNameOf(a), y = petNameOf(b);
    if (!x || !y) return x ? -1 : y ? 1 : byNum(a, b);
    return dir * x.localeCompare(y, undefined, { sensitivity: 'base', numeric: true }) || byNum(a, b);
  };
  const sort = INV_PET_SORTS.has(invFlt.sort) && coll !== 'land' ? 'rank' : invFlt.sort;
  if (sort === 'num-desc') items.sort((a, b) => byNum(b, a));
  else if (sort === 'rank') items.sort((a, b) => (invRarityRank(a) - invRarityRank(b)) || byNum(a, b));
  else if (sort === 'pet-asc') items.sort(byPet(1));
  else if (sort === 'pet-desc') items.sort(byPet(-1));
  else items.sort(byNum); // num-asc
  return items;
}
// The sorts only LAND has: a Creature's name is its number, which the number sorts cover.
const INV_PET_SORTS = new Set(['pet-asc', 'pet-desc']);

function invRarityChipsHtml() {
  const facet = (invFacets || []).find(x => /rarity/i.test(x.type));
  if (!facet) return '';
  const counts = new Map(facet.values.map(({ v, n }) => [v, n]));
  return RARITY_TIERS.map(tier => {
    const sel = invTraitSelected(facet.type, tier);
    const n = counts.get(tier) ?? 0;
    if (n === 0 && !sel) return ''; // only tiers actually present in your inventory
    return `<button type="button" class="trade-flt-rchip ${sel ? 'is-on' : ''}" data-r="${tier.toLowerCase()}"
      data-act="inv-val" data-type="${esc(facet.type)}" data-val="${esc(tier)}" aria-pressed="${sel}">
      <span class="trade-flt-rdot" aria-hidden="true"></span>${esc(tier)}<span class="trade-flt-n">${n}</span>
    </button>`;
  }).join('');
}
function invTraitPopHtml(f) {
  return `<div class="trade-flt-pop" role="listbox" aria-label="${esc(f.type)}">
    ${f.values.map(({ v, n }) => {
      const sel = invTraitSelected(f.type, v);
      return `<button type="button" class="trade-flt-opt ${sel ? 'is-on' : ''}" role="option" aria-selected="${sel}"
        data-act="inv-val" data-type="${esc(f.type)}" data-val="${esc(v)}" ${n === 0 && !sel ? 'disabled' : ''}>
        <span class="trade-flt-check" aria-hidden="true">${sel ? ico('check', 13) : ''}</span>
        <span class="trade-flt-optv">${esc(v)}</span><span class="trade-flt-n">${n}</span>
      </button>`;
    }).join('')}
  </div>`;
}
function invTraitDropsHtml() {
  // Show every trait type as an accordion entry (same as the Buy sidebar) — a single value
  // is fine here; it just opens to the one value you hold.
  return (invFacets || []).filter(f => !/rarity/i.test(f.type) && f.values.length).map(f => {
    const selCount = invFlt.traits.get(f.type)?.size || 0;
    const open = openFacet === f.type;
    return `
    <div class="trade-flt-dd ${open ? 'is-open' : ''}">
      <button type="button" class="trade-flt-ddbtn ${selCount ? 'has-sel' : ''}" data-act="inv-open" data-type="${esc(f.type)}"
        aria-expanded="${open}" aria-haspopup="listbox">
        ${esc(f.type)}${selCount ? `<span class="trade-flt-badge">${selCount}</span>` : ''}<span class="trade-flt-caret" aria-hidden="true">▾</span>
      </button>
      ${open ? invTraitPopHtml(f) : ''}
    </div>`;
  }).join('');
}
function invActiveChipsHtml() {
  const chips = [];
  if (invFlt.q) chips.push({ k: 'q', label: `“${invFlt.q}”` });
  for (const [type, vals] of invFlt.traits) for (const v of vals) chips.push({ k: 't', type, v, label: `${type}: ${v}` });
  const total = invBase().length;
  const count = total ? `<span class="trade-flt-count">${esc(t('trade.filter.invCount').replace('{n}', invFilteredItems().length).replace('{total}', total))}</span>` : '';
  if (!chips.length) return count;
  return `${count}${chips.map(c => `
    <button type="button" class="trade-flt-chip" data-act="inv-rm" data-kind="${c.k}"
      ${c.type ? `data-type="${esc(c.type)}" data-val="${esc(c.v)}"` : ''} aria-label="${esc(t('trade.filter.removeAria').replace('{f}', c.label))}">
      ${esc(c.label)}<span class="trade-flt-x" aria-hidden="true">×</span>
    </button>`).join('')}
    <button type="button" class="trade-flt-clearall" data-act="inv-clear">${esc(t('trade.filter.clear'))}</button>`;
}
function invFltCount() {
  let n = invFlt.q ? 1 : 0;
  for (const vals of invFlt.traits.values()) n += vals.size;
  return n;
}
// Is there an inventory worth showing the filter sidebar for? (owned loaded + has facets)
function invHasFilters() {
  return Array.isArray(owned) && invBase().length >= 1 && (invFacets || []).some(f => f.values.length);
}
// The Sell/Transfer filter SIDEBAR — same markup + classes as the Buy sidebar
// (filterSideHtml), minus the Price section (your items aren't priced). Rarity shows for
// Creatures; LAND has none. Traits render as the vertical accordion via .trade-side CSS.
function invFilterSideHtml() {
  const hasRarity = coll === 'creatures' && (invFacets || []).some(f => /rarity/i.test(f.type));
  const drops = invTraitDropsHtml();
  return `
  <aside class="trade-side ${fltOpenMobile ? 'is-open' : ''}" id="trade-side" aria-label="${esc(t('trade.filter.toggle'))}">
    <div class="trade-side-backdrop" data-act="flt-drawer"></div>
    <div class="trade-side-card">
      <div class="trade-side-head">
        <h3 class="trade-side-title">${esc(t('trade.filter.toggle'))}</h3>
        <button type="button" class="trade-flt-clearall" data-act="inv-clear">${esc(t('trade.filter.clear'))}</button>
        <button type="button" class="trade-side-x" data-act="flt-drawer" aria-label="${esc(t('trade.modal.close'))}">×</button>
      </div>
      ${hasRarity ? `<div class="trade-side-sec">
        <h4 class="trade-side-h">${esc(t('trade.filter.rarityH'))}</h4>
        <div class="trade-flt-rar" id="inv-rar" role="group" aria-label="${esc(t('trade.filter.rarityAria'))}">${invRarityChipsHtml()}</div>
      </div>` : ''}
      ${drops ? `<div class="trade-side-sec">
        <h4 class="trade-side-h">${esc(t('trade.filter.traitsH'))}</h4>
        <div class="trade-flt-traits" id="inv-traits">${drops}</div>
      </div>` : ''}
      <button type="button" class="trade-send trade-side-done" data-act="flt-drawer">${esc(t('trade.filter.done'))}</button>
    </div>
  </aside>`;
}
// The Sell/Transfer toolbar — same markup as the Buy toolbar (browseToolbarHtml), minus
// the on-sale/all scope toggle. Search + inventory sorts + the mobile Filters button.
function invToolbarHtml() {
  const sorts = [['rank', 'sortRarity'],
    ...(coll === 'land' ? [['pet-asc', 'sortPetAsc'], ['pet-desc', 'sortPetDesc']] : []),
    ['num-asc', 'sortNumAsc'], ['num-desc', 'sortNumDesc']];
  const searchLbl = t(skey('trade.filter.searchInv'));
  return `
  <div class="trade-toolbar">
    <label class="trade-flt-search">
      <svg class="trade-flt-sico" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="2"/><path d="M16.5 16.5L21 21" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      <input id="inv-q" type="search" autocomplete="off" enterkeyhint="search" placeholder="${esc(searchLbl)}" value="${esc(invFlt.q)}" aria-label="${esc(searchLbl)}" />
    </label>
    <select id="inv-sort" class="seg-select trade-flt-sort" aria-label="${esc(t('trade.filter.sortAria'))}">
      ${sorts.map(([v, k]) => `<option value="${v}" ${invFlt.sort === v ? 'selected' : ''}>${esc(t('trade.filter.' + k))}</option>`).join('')}
    </select>
    <button type="button" class="apply-btn-ghost trade-refresh" data-act="seller-refresh">${esc(t('trade.refresh'))}</button>
    <button type="button" class="apply-btn-ghost trade-flt-toggle" data-act="flt-drawer" aria-expanded="${fltOpenMobile}" aria-controls="trade-side">
      ${esc(t('trade.filter.toggle'))}${invFltCount() ? `<span class="trade-flt-badge">${invFltCount()}</span>` : ''}
    </button>
  </div>
  <div class="trade-flt-active" id="inv-active">${invActiveChipsHtml()}</div>`;
}
// Re-render the live filter bits + the picker WITHOUT touching the search input (focus +
// caret survive every keystroke), mirroring how patchFilters works for Browse.
function patchInvFilter() {
  const r = root(); if (!r) return;
  const wasOpen = openFacetInDom(r);
  invFacets = computeInvFacets();
  const rar = r.querySelector('#inv-rar');    if (rar) rar.innerHTML = invRarityChipsHtml();
  const tr  = r.querySelector('#inv-traits');
  if (tr) {
    const scrolled = readFacetScroll(tr);
    tr.innerHTML = invTraitDropsHtml();
    keepFacetPopStill(tr, wasOpen, openFacet);
    restoreFacetScroll(tr, scrolled);
  }
  const act = r.querySelector('#inv-active'); if (act) act.innerHTML = invActiveChipsHtml();
  const tog = r.querySelector('.trade-flt-toggle');
  if (tog) tog.innerHTML = `${esc(t('trade.filter.toggle'))}${invFltCount() ? `<span class="trade-flt-badge">${invFltCount()}</span>` : ''}`;
  const pick = r.querySelector('#trade-pick-wrap');
  if (pick) pick.innerHTML = tradeTab === 'transfer' ? transferPickerHtml() : sellPickerHtml();
}
function resetInvFilter() { invFlt = { q: '', traits: new Map(), sort: 'rank' }; invFacets = null; }
// Close-popover repaint routes to the right tab (Esc / outside-click share `openFacet`).
function repaintFacetUI() { (tradeTab === 'sell' || tradeTab === 'transfer') ? patchInvFilter() : patchFilters(); }

function browseHtml() {
  const subTip = allMode() ? 'trade.browse.subAll' : coll === 'land' ? 'trade.land.subSlimes' : 'trade.browse.sub';
  return `<section class="trade-browse has-side">
    ${filterSideHtml()}
    <div class="trade-main">
      <div class="trade-results-head">
        <h3 class="trade-browse-h">${esc(t('trade.browse.h'))} ${tipHtml(subTip)}</h3>
        <div class="trade-browse-actions">
          <select class="seg-select trade-currency" id="trade-currency" aria-label="${esc(t('trade.currency.aria'))}">
            ${CURRENCIES.map(c => `<option value="${c}" ${currency === c ? 'selected' : ''}>${c.toUpperCase()}</option>`).join('')}
          </select>
          <button class="apply-btn-ghost trade-refresh" data-act="refresh" type="button">${esc(t('trade.refresh'))}</button>
        </div>
      </div>
      ${browseToolbarHtml()}
      <div id="trade-wallet-slot">${walletBannerHtml()}</div>
      ${allMode() ? '' : coll === 'creatures' ? collStripHtml() : landOfferStripHtml()}
      <div class="trade-grid" id="trade-grid">${gridInnerHtml()}</div>
      <div class="trade-loadmore" id="trade-loadmore">${loadMoreHtml()}</div>
    </div>
  </section>`;
}

// --- Sales History (collection-wide completed sales, shares the Browse filter bar) --------
// The Buy tab shows what sellers ASK; this shows what buyers PAID — real comparables for
// price discovery. It reuses `flt` (search / price / traits carry straight over from Browse)
// plus its own time-ordered sort, and renders the same filter sidebar so tweaking a filter
// here narrows the sold set exactly as it narrows the listings next door.

// Wire format mirrors browseQuery, minus scope (a sale is a sale) and with the sales sort.
function salesQuery(page) {
  const p = new URLSearchParams();
  if (flt.q) p.set('q', flt.q);
  if (flt.min) p.set('min', flt.min);
  if (flt.max) p.set('max', flt.max);
  for (const [type, vals] of flt.traits) for (const v of vals) p.append('t', `${type}:${v}`);
  if (salesSort !== 'recent') p.set('sort', salesSort);
  // The parameter only ever rides when it narrows the view AWAY from what the server would
  // pick anyway — 'all' for a wallet, 'sales' for the collection feed.
  if (salesEventsScope() && salesEventsMode() !== salesEventsDefault()) p.set('events', salesEventsMode());
  if (page) p.set('page', String(page));
  return p.toString();
}

/** The sales feed for the scope on screen: both collections merged, or one of them. */
const salesApi = () => `/api/market/${allMode() ? 'all' : coll === 'land' ? 'land' : 'creatures'}/sales`;

async function loadSales(reset = true) {
  if (!reset && (!salesHasMore || salesLoading)) return;
  const page = reset ? 0 : salesPage + 1;
  if (reset) salesError = false; // keep any current rows on screen through a filter reload (no flash)
  const rid = ++salesReqId;
  const startColl = coll;
  const startAll = allMode();
  const api = salesApi();
  let added = null; // rows this page added, when it was a "load more" rather than a reset
  salesLoading = true;
  // Rows already on screen are the last true answer to a slightly different question —
  // dim them and swap when the new ones land. Rebuilding the grid here tore every card
  // down and replayed its entrance animation, and the collapse in page height dragged the
  // scroll position with it: picking one trait read as the whole page reloading.
  if (reset) { if (salesItems && salesItems.length) setFeedBusy(true); else patchSalesGrid(); }
  else patchSalesLoadMore();
  patchFilters();
  try {
    const qs = salesQuery(page);
    const res = await fetch(`${api}${qs ? '?' + qs : ''}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('http ' + res.status);
    const data = await res.json();
    if (rid !== salesReqId || coll !== startColl || allMode() !== startAll) return; // superseded by a newer request / view
    applyHealthEnvelope(data, startColl);
    if (data.ethUsd != null) setEthUsd(data.ethUsd);
    if (data.fxRates) setFxRates(data.fxRates);
    const items = data.items || [];
    if (!reset) added = items; // appended below rather than re-rendering the cards on screen
    salesItems = reset ? items : (salesItems || []).concat(items);
    salesPage = data.page ?? page;
    salesHasMore = !!data.hasMore;
    salesTotal = data.total ?? null;
    if (data.facets) salesFacets = data.facets;
    // Page 0 only, like the facets and the series — they all describe the whole matched set.
    if (data.counts) salesCounts = data.counts;
    if (reset && !data.counts) salesCounts = null;
    if (data.counts) salesMovesUnavailable = !!data.movesUnavailable;
    // Only page 0 carries the chart; a "load more" response must not blank it.
    // A new matched set is a new timeline: whatever period was on screen no longer means
    // anything, and the chart's axis resets to the new range below.
    if (reset) { salesSeries = data.series || null; salesSplit = data.split || null; clearSalesWindow(); }
  } catch (err) {
    if (rid !== salesReqId) return;
    console.error('Sales history load failed:', err);
    if (reset) { salesItems = salesItems || []; salesError = true; }
  } finally {
    if (rid === salesReqId) {
      salesLoading = false;
      setFeedBusy(false);
      if (!added || !appendTiles('#trade-sales-grid', '#trade-sales-loadmore', added,
        (s, i) => saleCardHtml(s, i), salesLoadMoreHtml, 'trade-sale-card')) patchSalesGrid();
      if (reset) { patchSalesChart(); patchSalesEvents(); }
      patchFilters();
    }
  }
}

// Dim the results (grid + chart) while a filter reload is in flight, without touching a
// single node inside them. Shared by Browse and Sales — both had the same flash.
function setFeedBusy(busy) {
  const r = root();
  if (!r) return;
  for (const sel of ['#trade-grid', '#trade-sales-grid', '#trade-chart-slot']) {
    r.querySelector(sel)?.classList.toggle('is-busy', busy);
  }
}
function maybeLoadSales() {
  if (salesItems === null && !salesLoading) loadSales(true);
}

// Toolbar above the sold list: search + a time-ordered sort + the mobile Filters toggle.
// No "On sale / All" scope — every row here is a completed sale.
function salesToolbarHtml() {
  const sorts = [['recent', 'sortRecent'], ['oldest', 'sortOldest'], ['price-desc', 'sortPriceDesc'], ['price-asc', 'sortPriceAsc']];
  return `
  <div class="trade-toolbar">
    <label class="trade-flt-search">
      <svg class="trade-flt-sico" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="2"/><path d="M16.5 16.5L21 21" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      <input id="flt-q" type="search" autocomplete="off" enterkeyhint="search" placeholder="${esc(t('trade.filter.search'))}" value="${esc(flt.q)}" aria-label="${esc(t('trade.filter.search'))}" />
    </label>
    <select id="sales-sort" class="seg-select trade-flt-sort" aria-label="${esc(t('trade.sales.sortAria'))}">
      ${sorts.map(([v, k]) => `<option value="${v}" ${salesSort === v ? 'selected' : ''}>${esc(t('trade.filter.' + k))}</option>`).join('')}
    </select>
    <button type="button" class="apply-btn-ghost trade-flt-toggle" data-act="flt-drawer" aria-expanded="${fltOpenMobile}" aria-controls="trade-side">
      ${esc(t('trade.filter.toggle'))}${fltCount() ? `<span class="trade-flt-badge">${fltCount()}</span>` : ''}
    </button>
  </div>
  <div class="trade-flt-active" id="flt-active">${activeChipsHtml()}</div>`;
}

/* --- A wallet's history, not a price list ------------------------------------------------
   The search box has always taken an address (the server matches it against the buyer and
   the seller rather than the name), but half of what an address has done was never a sale.
   Showing only the trades reads as a complete answer and isn't one: a Creature that was
   gifted in 2022 and sold in 2026 looks like it appeared out of nowhere.

   So a wallet query gets this: one strip naming the address, and a toggle between all of
   it, the trades alone, and the moves alone. The counts are the server's, measured over the
   SAME filters — so they answer the query on screen rather than the whole wallet.

   What the toggle must never touch is the chart. A transfer has no price, so it is not a
   comparable and cannot be averaged; the figures above the plot stay over the sales however
   many transfers are in the list below. */
function salesEventsHtml() {
  const scope = salesEventsScope();
  if (!scope) return '';
  const isWallet = scope === 'wallet';
  if (!isWallet && salesMovesUnavailable) return '';
  const c = salesCounts;
  const n = k => (c && c[k] != null ? c[k] : null);
  // Same three buttons, named for what the third one actually holds: every priceless move of
  // one wallet, or — collection-wide — the mints alone.
  const movesKey = isWallet ? 'trade.sales.events.transfers' : 'trade.sales.events.mints';
  const tabs = [
    ['all', 'trade.sales.events.all', (n('sales') != null && n('transfers') != null) ? n('sales') + n('transfers') : null],
    ['sales', 'trade.sales.events.sales', n('sales')],
    ['transfers', movesKey, n('transfers')],
  ];
  const who = isWallet
    ? `<span class="trade-wallet-eyebrow">${ico('wallet', 13)}${esc(t('trade.sales.events.eyebrow'))}</span>
       <code class="trade-wallet-addr" title="${esc(flt.q)}">${esc(shortWallet(flt.q))}</code>`
    : `<span class="trade-wallet-eyebrow">${ico('sparkle', 13)}${esc(t('trade.sales.events.eyebrowLand'))}</span>
       <span class="trade-wallet-note">${esc(t('trade.sales.events.mintsNote'))}</span>`;
  const mode = salesEventsMode();
  return `<div class="trade-wallet-strip">
    <div class="trade-wallet-who">${who}</div>
    <div class="trade-wallet-segs" role="group" aria-label="${esc(t(isWallet ? 'trade.sales.events.aria' : 'trade.sales.events.ariaLand'))}">
      ${tabs.map(([v, k, num]) => `<button type="button" class="trade-wallet-seg" data-act="sales-events" data-v="${v}"
        aria-pressed="${mode === v}">${esc(t(k))}${num != null ? `<span class="trade-wallet-seg-n">${esc(num.toLocaleString())}</span>` : ''}</button>`).join('')}
    </div>
  </div>`;
}

function patchSalesEvents() {
  const el = root()?.querySelector('#trade-sales-events');
  if (el) el.innerHTML = salesEventsHtml();
}

// "142 recent sales" / "18 sales match" — response-time state, dimmed mid-fetch.
function salesCountHtml() {
  if (salesTotal == null) return '';
  const key = salesEventsMode() !== 'sales' && salesEventsScope() ? 'trade.sales.countMoves'
            : fltActive() ? 'trade.sales.countFiltered' : 'trade.sales.count';
  return `<span class="trade-flt-count ${salesLoading ? 'is-stale' : ''}" role="status">${esc(t(key).replace('{n}', salesTotal.toLocaleString()))}</span>`;
}

// --- Sales price chart -------------------------------------------------------------------
// The list answers "what sold"; the chart answers "for how much, and which way is it going"
// — which is the question a filter like `Eyes: Glowing Torn Socket` is really asking. It
// plots the WHOLE matched set (the server sends it with page 0), not the 24 cards below it,
// so narrowing to one trait draws every sale that trait has ever had.
//
// Chart.js is already on the page for the Market tab's price history, so this borrows it.
// If it failed to load, the stats row above the canvas still tells the whole story.

const CHART_MINT = '#51FFA5';
const CHART_LAV  = '#8561FF';
const CHART_BANANA = '#FFF95F';
const CHART_FONT = "'Museo Sans Rounded', sans-serif";
const chartNarrow = () => window.matchMedia('(max-width: 640px)').matches;
const chartStill  = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// One sale's price in the display currency. ETH is native; USD is what the sale was worth
// on its own day (the server valued it, using the archive's own rate for pre-migration
// trades); every other fiat scales today's USD→X — the same proxy fmtSaleFiat uses.
function chartValue(eth, usd) {
  if (currency === 'eth') return eth ?? null;
  if (usd == null) return null;
  if (currency === 'usd') return usd;
  const rate = fxRates[currency];
  return rate == null ? null : usd * rate;
}
function fmtChartMoney(v) {
  if (v == null) return '—';
  if (currency === 'eth') return fmtEth(v);
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency.toUpperCase(),
      maximumFractionDigits: Math.abs(v) < 100 ? 2 : 0 }).format(v);
  } catch { return `${Math.round(v).toLocaleString()} ${currency.toUpperCase()}`; }
}
// Axis labels are read in a column, so they stay short: "0.12 Ξ", "$1,200".
function fmtChartAxis(v) {
  return currency === 'eth'
    ? `${Number(v).toLocaleString(undefined, { maximumFractionDigits: 4 })} Ξ`
    : fmtChartMoney(v);
}
// A date label sized to the window on screen: five years of history wants months, three
// weeks wants days.
function fmtChartTick(ms, spanDays) {
  try {
    const d = new Date(ms);
    // "Sep 20" for a year reads as the 20th of September — spell the year out.
    return spanDays > 400
      ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short' })
      : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch { return ''; }
}
/* Quick jumps down the timeline. The anchor is the LAST SALE, not today: filter to a trait
   that stopped trading in 2023 and "7 days" counted from today would draw an empty chart,
   where "the last 7 days this thing sold in" always has something in it. `d` is 0 for the
   whole run, which is also the way back out of a zoom. */
const CHART_RANGES = [
  { d: 7,    k: 'trade.chart.range7d' },
  { d: 30,   k: 'trade.chart.range1m' },
  { d: 183,  k: 'trade.chart.range6m' },
  { d: 365,  k: 'trade.chart.range1y' },
  { d: 1095, k: 'trade.chart.range3y' },
  { d: 0,    k: 'trade.chart.rangeAll' },
];

// Where a preset puts the x axis: back from the last sale, with a sliver of room past it so
// the newest dot isn't cut in half by the frame. The breathing room is a slice of the WINDOW,
// never of the whole run — two per cent of five years is five weeks, which turned a seven-day
// button into a six-week chart. The left edge is a cut through the data, so it takes none.
function chartRangeBounds(days) {
  const ser = salesSeries;
  if (!ser) return null;
  const full = chartXBounds(ser);
  if (!days) return full;
  const span = days * 86400000;
  return { min: Math.max(full.min, ser.to - span), max: Math.min(full.max, ser.to + span * .02) };
}

// Only the periods shorter than the data itself. Offering "3 years" on a trait with four
// months of sales gives six buttons that all draw the same picture.
function chartRangeOffers() {
  const ser = salesSeries;
  if (!ser) return [];
  const span = ser.to - ser.from;
  return CHART_RANGES.filter(r => !r.d || r.d * 86400000 < span);
}

// Which button the view on screen answers to: a preset's days when the axis sits exactly
// where that button puts it, 0 for the whole run, -1 for a window dragged by hand.
function activeChartRange() {
  const x = salesChart?.scales?.x;
  if (!x || !salesSeries) return -1;
  for (const r of chartRangeOffers()) {
    const b = chartRangeBounds(r.d);
    if (b && Math.abs(x.min - b.min) <= 1 && Math.abs(x.max - b.max) <= 1) return r.d;
  }
  return -1;
}

function chartRangeHtml() {
  const offers = chartRangeOffers();
  if (!offers.length) return '';
  const active = activeChartRange();
  return `<div class="trade-chart-ranges" id="trade-chart-ranges" role="group"
    aria-label="${esc(t('trade.chart.rangeAria'))}">${offers.map(r =>
    `<button type="button" class="trade-chart-range" data-act="chart-range" data-d="${r.d}"
      aria-pressed="${r.d === active}">${esc(t(r.k))}</button>`).join('')}</div>`;
}

/* A range button is a camera move, and the whole point of animating one is that the viewer
   can follow it: every dot travels from where it was to where it belongs, so you watch the
   plot open out of the period you asked for rather than being handed a different picture.

   That only works while the POINT SET holds still. Chart.js tweens between two sets by
   pairing them off by index, and dot 1 of a six-month window has nothing to do with dot 1
   of five years — traced frame by frame, four hundred dots streamed off the left edge and
   the arriving ones flew back in from further out still. Motion that means nothing.

   So the order is: settle the data first (instantly, under the camera where it stands — the
   window's sales land as a tight cluster inside the region we are about to open up), then
   move the camera once, with both axes and everything final. The button answers on the
   press, so the wait for the figures reads as the chart taking a breath, not as a stall. */
const CHART_CAMERA_WAIT_MS = 320;
let chartCamera = null;   // where the camera is going, once the data it needs has landed
let chartCameraTimer = null;

function applyChartRange(days) {
  if (!salesChart || !salesSeries) return;
  const b = chartRangeBounds(days);
  if (!b) return;
  chartCamera = b;
  syncChartRange(days); // the press answers now; the chart follows in a beat
  clearTimeout(chartCameraTimer);
  // If the figures are slow, move anyway. A pressed button wired to a chart that hasn't
  // budged is worse than a camera move that gets its detail a moment late.
  chartCameraTimer = setTimeout(flyChartCamera, CHART_CAMERA_WAIT_MS);
  const win = days ? {
    // Clipped to the sales themselves, the same as a dragged window: the axis carries empty
    // margin at both ends and the period line must not claim sales that aren't there.
    from: Math.max(Math.round(b.min), salesSeries.from),
    to: Math.min(Math.round(b.max), salesSeries.to),
  } : null;
  // `now` skips the wheel debounce: a button press is one deliberate answer, not a notch in
  // a stream of them. A false return means the data on screen already suits the window, so
  // there is nothing to wait for.
  if (!setSalesWindow(win, { now: true })) flyChartCamera();
}

/* Fly the timeline to the period, by walking the AXIS there a frame at a time rather than
   handing Chart.js two sets of bounds and letting it tween the dots between them.

   The difference is register. Chart.js applies new bounds at once and then slides the dots
   towards them, so for the length of the animation the labels underneath say one thing and
   the dots say another — a sale sitting over the wrong month until the motion stops. Moving
   the bounds themselves means every frame is a true chart of an intermediate window: labels,
   gridlines, trend line and dots all agree the whole way, and what the viewer watches is the
   frame opening out, which is what actually happened.

   The price axis is set once, up front, with the point set — one change at the moment the
   picture changes, rather than a second lurch under the first. */
const CHART_FLY_MS = 460;
let chartFlyRaf = 0;

function flyChartCamera() {
  clearTimeout(chartCameraTimer);
  const b = chartCamera;
  chartCamera = null;
  cancelAnimationFrame(chartFlyRaf);
  if (!b || !salesChart || !salesSeries) return;
  applyChartYAxis(); // no-op after a redraw; matters when the camera moves on its own
  const from = { min: salesChart.scales.x.min, max: salesChart.scales.x.max };
  // Re-read the options object every time rather than holding a reference to it. Chart.js
  // rebuilds its resolved options on each update, so a reference taken before the first
  // frame spends the rest of the flight writing to an object nothing reads any more.
  const setX = (min, max) => {
    Object.assign(salesChart.options.scales.x, { min, max });
    salesChart.update('none'); // the axis IS the animation; nothing else may tween under it
  };
  const settle = () => { setX(b.min, b.max); syncChartRange(); };
  // Nothing to travel, or a reader who has asked not to be moved.
  if (chartStill() || Math.abs(b.min - from.min) < 1) { settle(); return; }
  const t0 = performance.now();
  const step = () => {
    const k = Math.min(1, (performance.now() - t0) / CHART_FLY_MS);
    if (k >= 1) { settle(); return; }
    const e = 1 - Math.pow(1 - k, 3); // ease out: quick to leave, gentle to arrive
    setX(from.min + (b.min - from.min) * e, from.max + (b.max - from.max) * e);
    chartFlyRaf = requestAnimationFrame(step);
  };
  chartFlyRaf = requestAnimationFrame(step);
}

// The x axis ends where the sales do. Left to pick its own round numbers, Chart.js drew a
// 2020–2027 axis for a 2021–2026 collection and spent a quarter of the width on years that
// never had a sale in them.
function chartXBounds(ser) {
  const pad = Math.max((ser.to - ser.from) * .02, 86400000);
  return { min: ser.from - pad, max: ser.to + pad };
}

/* How far out the reader is allowed to drag and zoom: the whole run, always.
 *
 * This used to say `'original'`, which asks chartjs-plugin-zoom for the bounds it cached the
 * FIRST time anyone zoomed or panned. A range button moves the axis by writing
 * options.scales.x directly, which the plugin never sees — so on a chart where the reader
 * pressed "1 month" before touching the wheel, the first wheel notch cached that month as
 * the original and pinned them inside it. Nothing could zoom out and nothing could drag.
 *
 * Stating the numbers ourselves takes the plugin's capture timing out of it entirely. They
 * come from salesSeries (the whole matched set), never from the window on screen, and are
 * rewritten whenever a filter changes what "the whole run" means.
 */
function chartZoomLimits(ser = salesSeries) {
  if (!ser) return {};
  const full = chartXBounds(ser);
  return { x: { min: full.min, max: full.max } };
}

// Creature prices run from a hundredth of an ETH to five ETH. On a linear axis that puts
// almost every dot on the floor, so a wide spread defaults to a log axis — the toggle in
// the chart head pins it either way.
function salesScaleMode() {
  if (salesScale !== 'auto') return salesScale;
  // Judged on what's drawn, not on the whole run: five years of Creature prices span four
  // orders of magnitude and need the log axis, one month of them spans seven times and is
  // unreadable on it. The toggle still pins whichever the member prefers.
  // Two collections on one canvas is the case that needs it most: a parcel and a Creature
  // are both priced in ETH and sit two orders of magnitude apart, so on a linear axis the
  // whole Creature cloud lies flat along the bottom.
  const sp = drawnSplit();
  if (sp?.creatures?.points?.length && sp?.land?.points?.length) return 'log';
  const st = salesWindowStats || salesSeries?.stats;
  return st && st.loEth > 0 && st.hiEth / st.loEth > 50 ? 'log' : 'linear';
}

/* Where the price axis starts and stops, when it's linear.
   Left to itself, Chart.js hunts for round tick values and drags the floor down to reach
   one: six months of Creature sales running $113 to $782 got an axis from ZERO, spending
   a third of the height on prices nothing has ever sold at and flattening the part anyone
   came to read. Prices are not quantities; the axis owes them no zero.
   The log axis needs none of this — decades are already round and already tight. */
function chartYBounds() {
  if (salesScaleMode() === 'log') return {};
  const st = chartStats();
  const lo = chartValue(st?.loEth, st?.loUsd);
  const hi = chartValue(st?.hiEth, st?.hiUsd);
  if (lo == null || hi == null || !(hi > 0)) return {};
  const pad = Math.max((hi - lo) * .08, hi * .02);
  // The floor gets whichever breathing room is TIGHTER: a slice of the range, or a quarter
  // of the cheapest sale. On a wide spread the range's slice is bigger than the floor itself
  // ($90 to $4,365 asks for $342 of room under a $90 sale) and the axis lands back on zero,
  // which is the whole thing this function exists to prevent.
  return { min: Math.max(lo - pad, lo * .75, 0), max: hi + pad };
}

// "Weekly average" — names the trend line after the bucket the server chose.
function chartAvgLabel(ser = drawnSeries()) {
  const keys = { day: 'trade.chart.avgDay', week: 'trade.chart.avgWeek', month: 'trade.chart.avgMonth' };
  return t(keys[ser?.bucket] || 'trade.chart.avgDay');
}

/* What actually gets drawn: the window's own dots and trend line once the server has sent
   them, the whole run otherwise. Kept apart from `salesSeries`, which stays the whole run
   for good — it is what the axis bounds, the range buttons and "All time" are measured
   against, and a zoom that redefined those could never be undone. */
function drawnSeries() { return salesZoom || salesSeries; }
/** The per-collection cut of whatever is drawn, or null outside the merged view. */
function drawnSplit() { return (salesZoom ? salesZoomSplit : salesSplit) || null; }

/* What the chart is showing, in words. LAND is the other market: it settles on Ethereum
   through OpenSea, it never saw Immutable X, and what changes hands is a plot rather than
   a Creature — so it can't borrow the Creature market's sentence. */
function chartLeadKey() {
  if (allMode()) return fltActive() ? 'trade.chart.leadAllFiltered' : 'trade.chart.leadAll';
  const land = coll === 'land';
  if (fltActive()) return land ? 'trade.chart.leadLandFiltered' : 'trade.chart.leadFiltered';
  return land ? 'trade.chart.leadLand' : 'trade.chart.lead';
}

// The figures for what's on screen: the zoomed window when there is one, the whole run
// otherwise. A failed window lookup falls back rather than showing nothing.
function chartStats() { return salesWindowStats || salesSeries?.stats || null; }

function chartStatsHtml() {
  const st = chartStats();
  if (!st) return '';
  const cell = (k, v, cls = '') => `<div class="trade-chart-stat ${cls}">
    <span class="trade-chart-stat-k">${esc(t(k))}</span>
    <span class="trade-chart-stat-v">${esc(v)}</span></div>`;
  return cell('trade.chart.statSales', st.n.toLocaleString())
    + cell('trade.chart.statAvg', fmtChartMoney(chartValue(st.avgEth, st.avgUsd)), 'is-key')
    + cell('trade.chart.statMedian', fmtChartMoney(chartValue(st.medEth, st.medUsd)))
    + cell('trade.chart.statLow', fmtChartMoney(chartValue(st.loEth, st.loUsd)))
    + cell('trade.chart.statHigh', fmtChartMoney(chartValue(st.hiEth, st.hiUsd)))
    + cell('trade.chart.statVolume', fmtChartMoney(chartValue(st.volEth, st.volUsd)));
}

// What the chart is and isn't showing, said plainly: the window it covers, and — when the
// scatter had to be thinned — that it was.
function chartNoteHtml() {
  const ser = drawnSeries();
  if (!ser) return '';
  // The span, unless the line above the chart is already giving it for this period.
  const notes = salesWindow ? []
    : [esc(`${fmtSaleDate(new Date(ser.from).toISOString())} – ${fmtSaleDate(new Date(ser.to).toISOString())}`)];
  if (ser.sampled) notes.push(esc(t('trade.chart.sampled')
    .replace('{n}', ser.shown.toLocaleString()).replace('{total}', ser.stats.n.toLocaleString())));
  else if (ser.detail) notes.push(esc(t(allMode() ? 'trade.chart.clickHintAll'
    : coll === 'land' ? 'trade.chart.clickHintLand' : 'trade.chart.clickHint')));
  // With transfers in the list below, the gap between "42 events" and a chart of 4 dots is
  // the kind of thing a reader assumes is a bug. Say why instead of letting them wonder.
  if (salesEventsMode() === 'all' && salesCounts?.transfers) {
    notes.push(esc(t(salesEventsScope() === 'wallet' ? 'trade.sales.chartSalesOnly' : 'trade.sales.chartSalesOnlyLand')));
  }
  return notes.join(' · ');
}

// One switch with a fixed label, on or off. Labelling it with the CURRENT mode instead read
// backwards the moment it was off: an unpressed pill saying "Linear scale" looks like linear
// is the thing that's been turned off.
function clearSalesWindow() {
  clearTimeout(salesWindowTimer);
  salesWindowReq++; // any answer still in flight is for a period nobody is looking at now
  salesWindow = null; salesWindowStats = null; salesWindowBusy = false; salesZoom = null; salesZoomSplit = null;
  // A move toward a period nobody is asking for any more.
  clearTimeout(chartCameraTimer); cancelAnimationFrame(chartFlyRaf); chartCamera = null;
}

/**
 * Exact stats for a period, straight from the points already in the browser — but ONLY when
 * the scatter is the whole matched set. Past a few hundred sales the server sends an even
 * sample, and a sample can answer "what did these go for" but not "how many" or "how much":
 * a summed sample would report a thirty-fifth of the real volume. Those go to the server.
 */
function localWindowStats(win) {
  const ser = salesSeries;
  if (!ser || ser.sampled) return null;
  const pts = ser.points.filter(p => p.t >= win.from && p.t <= win.to);
  const eth = pts.map(p => p.e).filter(v => v != null).sort((a, b) => a - b);
  const usd = pts.map(p => p.u).filter(v => v != null).sort((a, b) => a - b);
  const sum = a => a.reduce((acc, v) => acc + v, 0);
  const mid = a => (!a.length ? null : a.length % 2 ? a[a.length >> 1] : (a[(a.length >> 1) - 1] + a[a.length >> 1]) / 2);
  return {
    n: pts.length,
    loEth: eth[0] ?? null, hiEth: eth[eth.length - 1] ?? null,
    avgEth: eth.length ? sum(eth) / eth.length : null, medEth: mid(eth),
    volEth: eth.length ? sum(eth) : null,
    loUsd: usd[0] ?? null, hiUsd: usd[usd.length - 1] ?? null,
    avgUsd: usd.length ? sum(usd) / usd.length : null, medUsd: mid(usd),
    volUsd: usd.length ? sum(usd) : null,
  };
}

// Same filters, same view on the server, sliced by time — so the numbers can't drift from
// the cards below or from what the chart is drawing.
async function fetchWindowStats(win, rid) {
  const api = salesApi();
  const qs = new URLSearchParams(salesQuery(0));
  qs.set('from', String(win.from));
  qs.set('to', String(win.to));
  try {
    const res = await fetch(`${api}?${qs}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('http ' + res.status);
    const data = await res.json();
    if (rid !== salesWindowReq) return;
    salesWindowStats = data.stats || { n: 0 };
    salesZoom = data.series || null;
    salesZoomSplit = data.split || null;
  } catch (err) {
    if (rid !== salesWindowReq) return;
    console.error('Sales window stats failed:', err);
    // The rail says so by going back to the full-range figures, and the scatter keeps the
    // thin sample it had rather than emptying out.
    salesWindowStats = null; salesZoom = null; salesZoomSplit = null;
  } finally {
    if (rid === salesWindowReq) { salesWindowBusy = false; patchChartStats(); patchChartDrawn(); }
  }
}

/** @returns true when the drawing is going to change, so a caller can wait for it. */
function setSalesWindow(win, opts = {}) {
  const same = win && salesWindow && win.from === salesWindow.from && win.to === salesWindow.to;
  if (same || (!win && !salesWindow)) return false;
  clearTimeout(salesWindowTimer);
  const rid = ++salesWindowReq;
  salesWindow = win;
  if (!win) {
    salesWindowStats = null; salesWindowBusy = false; salesZoom = null; salesZoomSplit = null;
    patchChartStats(); patchChartDrawn(); return true;
  }
  // Every point is already here, so the scatter in the window is the real thing and needs
  // no help. Only a sampled set has to ask, which is the same set localWindowStats declines.
  const local = localWindowStats(win);
  // The dots are already right, but the price axis isn't: it's still scaled to the whole
  // run. patchChartDrawn re-fits it, and finds no new points to swap, so nothing moves.
  if (local) {
    salesWindowStats = local; salesWindowBusy = false;
    patchChartStats(); patchChartDrawn(); return true;
  }
  // Held back a beat: a wheel zoom fires this every notch, and each one would otherwise be
  // a request for a window the member has already scrolled past.
  salesWindowBusy = true;
  patchChartStats();
  salesWindowTimer = setTimeout(() => fetchWindowStats(win, rid), opts.now ? 0 : 260);
  return true;
}

// The chart moved. Work out whether that's a period or just the whole range again.
function onChartViewChanged(opts = {}) {
  syncChartRange();
  const x = salesChart?.scales?.x;
  const full = salesSeries ? chartXBounds(salesSeries) : null;
  if (!x || !full) return;
  const whole = Math.abs(x.min - full.min) <= 1 && Math.abs(x.max - full.max) <= 1;
  // Clipped to the sales themselves: the axis carries empty margin at both ends, and a
  // period line reading "up to 12 October" when the last sale was 5 September is a lie
  // about the data, however harmless it is to the arithmetic.
  setSalesWindow(whole ? null : {
    from: Math.max(Math.round(x.min), salesSeries.from),
    to: Math.min(Math.round(x.max), salesSeries.to),
  }, opts);
}

// Says which period the figures above it describe. Absent when they describe everything —
// the note under the chart already gives the full span. No way out of the zoom here: the
// All time button sits directly underneath it.
function chartWindowHtml() {
  if (!salesWindow || !salesWindowStats) return '';
  const label = t('trade.chart.window')
    .replace('{from}', fmtSaleDate(new Date(salesWindow.from).toISOString()))
    .replace('{to}', fmtSaleDate(new Date(salesWindow.to).toISOString()));
  return `<p class="trade-chart-window" role="status">${esc(label)}</p>`;
}

/* Redraw for a period that has just arrived (or just been left). Deliberately NOT
   patchSalesChart: that rebuilds the range buttons, and pulling the focus ring out from
   under the button the member just pressed is its own small betrayal. */
function patchChartDrawn() {
  const nt = root()?.querySelector('#trade-chart-note');
  if (nt) nt.innerHTML = chartNoteHtml();
  renderSalesChart();
  flyChartCamera(); // everything is final now, so the one move that was waiting can go
}

function patchChartStats() {
  const card = root()?.querySelector('#trade-chart-slot .trade-chart-card');
  if (!card) return;
  const st = card.querySelector('#trade-chart-stats');
  if (st) { st.innerHTML = chartStatsHtml(); st.classList.toggle('is-stale', salesWindowBusy); }
  const wi = card.querySelector('#trade-chart-window');
  if (wi) wi.innerHTML = chartWindowHtml();
}

function chartScaleToggleHtml() {
  const on = salesScaleMode() === 'log';
  return `<button type="button" class="trade-chart-toggle" data-act="chart-scale" aria-pressed="${on}"
    title="${esc(t('trade.chart.scaleWhy'))}">${esc(t('trade.chart.scaleLog'))}</button>`;
}

// The whole card, built from scratch. patchSalesChart() only reaches for this when the card
// isn't on screen yet — an update to a chart that's already drawn animates its data instead
// of replacing the canvas underneath it.
function salesChartHtml() {
  const ser = salesSeries;
  if (!ser || !ser.points.length) return '';
  const st = ser.stats;
  // The canvas says nothing to a screen reader, so the same finding goes in words.
  const summary = t('trade.chart.a11y')
    .replace('{n}', st.n.toLocaleString())
    .replace('{from}', fmtSaleDate(new Date(ser.from).toISOString()))
    .replace('{to}', fmtSaleDate(new Date(ser.to).toISOString()))
    .replace('{avg}', fmtChartMoney(chartValue(st.avgEth, st.avgUsd)))
    .replace('{lo}', fmtChartMoney(chartValue(st.loEth, st.loUsd)))
    .replace('{hi}', fmtChartMoney(chartValue(st.hiEth, st.hiUsd)));
  return `<div class="trade-chart-card">
    <div class="trade-chart-head">
      <div class="trade-chart-titles">
        <span class="trade-chart-eyebrow">${ico('chart', 13)}${esc(t('trade.chart.eyebrow'))}</span>
        <p class="trade-chart-lead">${esc(t(chartLeadKey()))}</p>
      </div>
      <div class="trade-chart-actions">${chartScaleToggleHtml()}</div>
    </div>
    <div class="trade-chart-stats" id="trade-chart-stats">${chartStatsHtml()}</div>
    <div id="trade-chart-window">${chartWindowHtml()}</div>
    ${chartRangeHtml()}
    <div class="trade-chart-box">
      <canvas id="trade-sales-canvas" role="img" aria-label="${esc(summary)}"></canvas>
    </div>
    <p class="trade-chart-note" id="trade-chart-note">${chartNoteHtml()}</p>
  </div>`;
}

// Datasets for the current series + display currency: the dots (one per sale) and the trend
// line through the server's buckets.
// Which colour each collection's cloud wears in the merged chart. Creatures keep the mint
// they have always had; LAND takes lavender, leaving banana to the withdrawal bars — which
// are LAND's too, and would be unreadable drawn in the same colour as LAND's dots.
const CHART_COLL_COLOR = { creatures: CHART_MINT, land: CHART_LAV };
const CHART_COLL_FILL = { creatures: 'rgba(81,255,165,.55)', land: 'rgba(133,97,255,.55)' };

/** The dots and the trend line for one series. `c` names its collection, or null for "the lot". */
function seriesDatasets(ser, c, order) {
  if (!ser) return [];
  const dots = ser.points
    .map(p => ({ x: p.t, y: chartValue(p.e, p.u), id: p.id || null, label: p.n || null, coll: c }))
    .filter(p => p.y != null && p.y > 0);
  const line = ser.buckets
    // `mid` is where that bucket's sales actually are; `t` is only where its window opens.
    .map(b => ({ x: b.mid ?? b.t, y: chartValue(b.avgEth, b.avgUsd) }))
    .filter(p => p.y != null && p.y > 0);
  if (!dots.length && !line.length) return [];
  const color = c ? CHART_COLL_COLOR[c] : CHART_MINT;
  const fill = c ? CHART_COLL_FILL[c] : 'rgba(81,255,165,.55)';
  const name = c ? t(COLLECTIONS[c].labelKey) : null;
  const avg = chartAvgLabel(ser);
  return [
    {
      $kind: 'sales', $coll: c,
      type: 'scatter', label: name || t('trade.chart.legendSales'), data: dots,
      backgroundColor: fill, borderColor: color, borderWidth: 1,
      pointRadius: dots.length > 250 ? 2 : 3.4, pointHoverRadius: 6, order,
      // Named, not inferred. Chart.js hands an unnamed dataset the first y-axis scale it
      // finds, so declaring the withdrawals axis took the price dots with it and drew them
      // against a count scale, far off the top of the canvas.
      yAxisID: 'y',
    },
    {
      $kind: 'avg', $coll: c,
      // A line in the legend, not another dot: with a pair of datasets per collection the
      // legend otherwise shows four identical circles in two colours.
      pointStyle: 'line',
      type: 'line', label: name ? `${name} · ${avg}` : avg, data: line, showLine: true,
      // With one collection on screen the trend line keeps its lavender: there is nothing
      // for it to be confused with. With both, each line belongs to its own cloud.
      borderColor: c ? color : CHART_LAV, backgroundColor: c ? color : CHART_LAV, borderWidth: 2.4,
      pointRadius: 0, pointHoverRadius: 4, tension: .32, spanGaps: true, order: order + 1,
      yAxisID: 'y',
    },
  ];
}

// Datasets for the current series + display currency: the dots (one per sale) and the trend
// line through the server's buckets — one pair per collection in the merged view.
function chartDatasets() {
  const ser = drawnSeries();
  const split = drawnSplit();
  const price = split
    ? scopeColls().flatMap((c, i) => seriesDatasets(split[c], c, 1 + i * 2))
    : seriesDatasets(ser, null, 1);
  // Withdrawals have no price, so they are counted per bucket and drawn low against their
  // own hidden axis rather than faked onto the price scale. Empty in Sales mode, which is
  // what keeps the default view a plain price chart.
  const moves = (ser.moveBuckets || []).map(b => ({ x: b.t, y: b.n }));
  return [
    ...price,
    // ONLY when there is something to draw. An empty bar dataset left in a scatter chart
    // makes Chart.js drop the scatter entirely — the price dots stopped painting altogether
    // in Sales mode (measured on the canvas: 7,801 mint pixels down to 118). So the bar
    // dataset comes and goes, and every caller must cope with the length changing.
    ...(moves.length ? [{
      $kind: 'moves', $coll: 'land',
      type: 'bar', label: t('trade.chart.legendWithdrawals'), data: moves,
      backgroundColor: 'rgba(255,249,95,.30)', borderColor: CHART_BANANA, borderWidth: 1,
      borderRadius: 2, yAxisID: 'yMoves', order: 9,
      barPercentage: 1, categoryPercentage: 1, grouped: false,
    }] : []),
  ];
}

/* The withdrawal bars get their own axis, hidden, so counts never borrow the price scale's
   meaning. Its top is three times the tallest bucket, which pins the bars to the bottom
   third: they are context for the prices, not a second chart competing with them. */
function chartMoveAxisMax(datasets) {
  const data = (datasets || []).find(d => d.$kind === 'moves')?.data || [];
  let hi = 0;
  for (const d of data) if (d.y > hi) hi = d.y;
  return hi > 0 ? hi * 3 : 1;
}

// The price axis for whatever is drawn now. Split out because a camera move has to set it
// in the SAME update as the timeline — applied on its own it becomes a second, separate
// lurch a moment after the first.
function applyChartYAxis() {
  const y = salesChart?.options?.scales?.y;
  if (!y) return;
  y.type = salesScaleMode() === 'log' ? 'logarithmic' : 'linear';
  // Cleared before they're rewritten: a linear window's bounds mean nothing on a log axis,
  // and left behind they would pin it to the last period the member looked at.
  y.min = y.max = undefined;
  Object.assign(y, chartYBounds());
}

function destroySalesChart() {
  cancelAnimationFrame(chartFlyRaf); // a camera still in flight toward a chart being torn down
  if (salesChart) { try { salesChart.destroy(); } catch { /* already torn down */ } salesChart = null; }
}

// Build the chart, or — when one is already drawn on a canvas that's still in the document —
// feed it the new numbers so Chart.js tweens between them. Swapping the canvas on every
// filter change is the chart's own version of the flash this view is trying to avoid.
function renderSalesChart() {
  const cv = root()?.querySelector('#trade-sales-canvas');
  if (!cv || typeof Chart === 'undefined' || !drawnSeries()?.points?.length) { destroySalesChart(); return; }
  const datasets = chartDatasets();
  if (salesChart && salesChart.canvas === cv) {
    // Redrawing for a new currency or a flipped y axis must leave the timeline alone —
    // resetting the x bounds every time would throw away the period the member zoomed to.
    const newSeries = salesChart.$hccSeries !== salesSeries;   // a filter changed the data
    const newDrawn  = salesChart.$hccDrawn !== drawnSeries();  // a zoom swapped the detail
    // The list changes shape on its own: the withdrawal bars come and go, and the merged
    // view carries a pair of datasets per collection where a single one carries one. Patch in
    // place only while the kinds still line up one for one; otherwise hand over the whole list.
    const live = salesChart.data.datasets;
    const alignable = live.length === datasets.length
      && datasets.every((d, i) => live[i].$kind === d.$kind && live[i].$coll === d.$coll);
    if (!alignable) {
      salesChart.data.datasets = datasets;
    } else {
      for (let i = 0; i < datasets.length; i++) {
        live[i].data = datasets[i].data;
        live[i].label = datasets[i].label;
        if (datasets[i].pointRadius !== undefined) live[i].pointRadius = datasets[i].pointRadius;
      }
    }
    // Rescaled with the bars themselves: left on the last set's top, one big burst would
    // flatten every other bucket to nothing.
    if (salesChart.options.scales.yMoves) salesChart.options.scales.yMoves.max = chartMoveAxisMax(datasets);
    // The price axis belongs with the points, not with the camera: both describe WHICH sales
    // are on screen, so they change together in one frame. Held back for the camera instead,
    // the full run's dots landed for a moment on the last window's price scale.
    applyChartYAxis();
    if (newSeries) {
      // New data means a new full range, so the window resets to it. Writing the bounds IS
      // the reset — resetZoom() would put back the range the plugin cached at build time,
      // which is a window from before the filter and may not contain a single sale.
      // A new matched set is a new "whole run", so the zoom ceiling moves with it. (The line
      // that used to sit here cleared salesChart.$zoom._originalScaleLimits — a property the
      // plugin has not had since v2, where the state is held in a WeakMap. It never ran.)
      const zoomOpts = salesChart.options.plugins?.zoom;
      if (zoomOpts) zoomOpts.limits = chartZoomLimits(salesSeries);
      Object.assign(salesChart.options.scales.x, chartXBounds(salesSeries));
      salesChart.$hccSeries = salesSeries;
    }
    salesChart.$hccDrawn = drawnSeries();
    // A zoom hands over a different set of points for the same picture, and Chart.js tweens
    // between sets by pairing them off by index — so dot 1 of the window would set out from
    // wherever dot 1 of the whole run happened to be, which is nowhere near it. The dots
    // simply appear where they belong; the camera does the moving. A filter change keeps
    // its animation: there the chart really is becoming a different chart.
    salesChart.update(newDrawn && !newSeries ? 'none' : undefined);
    syncChartRange(); // the axis only settles on its new bounds once the update has run
    return;
  }
  destroySalesChart();
  salesChart = new Chart(cv, {
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: chartStill() ? false : { duration: 450 },
      interaction: { mode: 'nearest', intersect: true },
      // A dot is a Creature that sold — open it. Only while the server still labels each
      // point (below a few hundred matches); past that the ids aren't sent.
      onClick(_evt, els) {
        const hit = els?.find(e => this.data.datasets[e.datasetIndex]?.$kind === 'sales');
        const pt = hit ? this.data.datasets[hit.datasetIndex].data[hit.index] : null;
        // The dot carries its own collection in the merged chart, so the modal opens against
        // the right chain rather than against whichever collection was last active.
        if (pt?.id) openDeepLink(String(pt.id), { coll: pt.coll });
      },
      onHover(evt, els) {
        const over = els?.some(e => this.data.datasets[e.datasetIndex]?.$kind === 'sales'
          && this.data.datasets[e.datasetIndex].data[e.index]?.id);
        const cv2 = evt.native?.target;
        if (cv2?.style) cv2.style.cursor = over ? 'pointer' : 'default';
      },
      plugins: {
        legend: {
          position: 'bottom',
          labels: { font: { family: CHART_FONT, size: 11, weight: '700' }, color: '#CCCADC',
            padding: 16, usePointStyle: true, pointStyleWidth: 12, boxHeight: 7,
            // Sales mode carries an empty withdrawals dataset; without this the legend would
            // still name it and invite a click that does nothing.
            filter: (item, data) => (data.datasets[item.datasetIndex]?.data?.length ?? 0) > 0 },
        },
        tooltip: {
          callbacks: {
            title: items => {
              const x = items[0]?.parsed?.x;
              return x == null ? '' : fmtSaleDate(new Date(x).toISOString());
            },
            label: ctx => {
              // A bar is "how many parcels came out of the game in this period" — a count,
              // and putting a currency on it would be a lie about what the number is.
              if (ctx.dataset?.$kind === 'moves') {
                return `  ${t('trade.chart.tipWithdrawals').replace('{n}', Number(ctx.parsed.y).toLocaleString())}`;
              }
              const money = fmtChartMoney(ctx.parsed.y);
              if (ctx.dataset?.$kind === 'avg') return `  ${ctx.dataset.label}: ${money}`;
              const name = ctx.raw?.label;
              return name ? `  ${name}: ${money}` : `  ${money}`;
            },
          },
        },
        // Same gestures as the Market tab's chart: scroll or pinch to zoom the timeline,
        // drag to pan. Inert unless chartjs-plugin-zoom loaded, so it degrades cleanly.
        zoom: {
          pan: { enabled: true, mode: 'x', onPanComplete: onChartViewChanged },
          zoom: { wheel: { enabled: true, speed: .08 }, pinch: { enabled: true }, mode: 'x', onZoomComplete: onChartViewChanged },
          limits: chartZoomLimits(salesSeries),
        },
      },
      scales: {
        x: {
          type: 'linear', ...chartXBounds(salesSeries),
          grid: { display: false }, border: { display: false },
          ticks: {
            font: { family: CHART_FONT, size: chartNarrow() ? 10.5 : 10, weight: '700' },
            color: '#7D7C88', maxTicksLimit: chartNarrow() ? 4 : 7, maxRotation: 0, autoSkip: true,
            // The span comes off the axis, not the series: zoomed into a week, the labels
            // have to say which days those are instead of repeating one month four times.
            callback(v) { return fmtChartTick(v, Math.max(1, (this.max - this.min) / 86400000)); },
          },
        },
        y: {
          type: salesScaleMode() === 'log' ? 'logarithmic' : 'linear',
          ...chartYBounds(),
          grid: { color: 'rgba(255,255,255,.08)' }, border: { display: false },
          ticks: {
            font: { family: CHART_FONT, size: 10, weight: '700' }, color: '#7D7C88',
            maxTicksLimit: 6, callback: fmtChartAxis,
            // Label the round prices, not the ends of the axis. Pinning the axis to the
            // sales in view leaves its edges on whatever the padding worked out to, and
            // "US$ 59,20" at the foot of the scale is a number, not a price.
            includeBounds: false,
          },
        },
        // Declared AFTER y so the default y-axis lookup still lands on the price scale.
        yMoves: {
          type: 'linear', position: 'right', display: false,
          min: 0, max: chartMoveAxisMax(datasets),
        },
      },
    },
  });
  salesChart.$hccSeries = salesSeries;
  salesChart.$hccDrawn = drawnSeries();
  syncChartRange();
}

// Which range button reads as pressed — taken off the axis itself rather than tracked as a
// flag, so a button, a wheel and a drag all land in the same place. The plugin can't answer
// this for us: its zoom level compares against the axis the chart was BUILT with, so a
// filter that shortens the timeline reads as a zoom nobody performed. Only the pressed
// states move here; which buttons are on offer changes with the data, in patchSalesChart.
function syncChartRange(pending = null) {
  const bar = root()?.querySelector('#trade-chart-ranges');
  if (!bar) return;
  // `pending` is a press whose camera move hasn't started yet. Reading the axis then would
  // light the button the member is leaving, which makes the press look like it missed.
  const active = pending != null ? pending : activeChartRange();
  for (const btn of bar.querySelectorAll('[data-act="chart-range"]'))
    btn.setAttribute('aria-pressed', String(Number(btn.dataset.d) === active));
}
// Repaint the card for new data (or a new currency/scale). Patches the numbers in place when
// the card is already up, rebuilds it when it isn't.
function patchSalesChart() {
  if (tradeTab !== 'sales') return;
  const slot = root()?.querySelector('#trade-chart-slot');
  if (!slot) return;
  const live = slot.querySelector('.trade-chart-card');
  const want = !!(salesSeries && salesSeries.points.length);
  if (want && live) {
    patchChartStats();
    const nt = live.querySelector('#trade-chart-note');  if (nt) nt.innerHTML = chartNoteHtml();
    const sc = live.querySelector('[data-act="chart-scale"]'); if (sc) sc.outerHTML = chartScaleToggleHtml();
    // A new filter is a new span, so a different set of periods is worth offering.
    const rg = live.querySelector('#trade-chart-ranges'); if (rg) rg.outerHTML = chartRangeHtml();
    const ld = live.querySelector('.trade-chart-lead');
    if (ld) ld.textContent = t(chartLeadKey());
  } else {
    destroySalesChart();
    slot.innerHTML = salesChartHtml();
  }
  renderSalesChart();
}

function salesHtml() {
  return `<section class="trade-browse has-side">
    ${filterSideHtml()}
    <div class="trade-main">
      <div class="trade-results-head">
        <h3 class="trade-browse-h">${esc(t('trade.sales.h'))} ${tipHtml(allMode() ? 'trade.sales.subAll'
          : coll === 'land' ? 'trade.sales.subLand' : 'trade.sales.sub')}</h3>
        <div class="trade-browse-actions">
          <select class="seg-select trade-currency" id="trade-currency" aria-label="${esc(t('trade.currency.aria'))}">
            ${CURRENCIES.map(c => `<option value="${c}" ${currency === c ? 'selected' : ''}>${c.toUpperCase()}</option>`).join('')}
          </select>
          <button class="apply-btn-ghost trade-refresh" data-act="sales-refresh" type="button">${esc(t('trade.refresh'))}</button>
        </div>
      </div>
      ${salesToolbarHtml()}
      <div id="trade-sales-events">${salesEventsHtml()}</div>
      <div id="trade-chart-slot">${salesChartHtml()}</div>
      <div class="trade-sales" id="trade-sales-grid">${salesGridInnerHtml()}</div>
      <div class="trade-loadmore" id="trade-sales-loadmore">${salesLoadMoreHtml()}</div>
    </div>
  </section>`;
}

// "Jun 12, 2026" for the sale date, in the user's locale.
function fmtSaleDate(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  try { return new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); }
  catch { return ''; }
}

// The asset's type line: "Creature" / "LAND", with the plot tier or rarity tier when known.
function saleTypeLabel(s) {
  if (rowColl(s) === 'land') {
    const tier = s.traits && (s.traits.Tier || s.traits.tier);
    // In the merged feed the badge beside this already says LAND, so the label keeps only
    // what the badge can't tell you: which kind of plot it was.
    if (allMode()) return tier || '';
    return tier ? `${t('trade.sales.typeLand')} · ${tier}` : t('trade.sales.typeLand');
  }
  return allMode() ? '' : t('trade.sales.typeCreature');
}

// Up to three notable traits as chips (rarity/tier are shown separately as the badge), so a
// comparable's defining features read at a glance without opening anything.
function saleTraitChips(s) {
  const traits = s.traits || {};
  const chips = Object.entries(traits)
    .filter(([k, v]) => !/rarity/i.test(k) && k !== 'Tier' && v && !/^none$/i.test(v))
    .slice(0, 3)
    .map(([, v]) => `<span class="trade-sale-trait">${esc(v)}</span>`);
  return chips.length ? `<div class="trade-sale-traits">${chips.join('')}</div>` : '';
}

// Pre-migration sales come from immutascan's StarkEx archive, where the trade — and the
// Creature's whole Immutable X life — is still browsable. There's no zkEVM transaction to
// point at, so the link goes there instead, and the chip says why.
function saleEraLinkHtml(s) {
  if (s.era !== 'imx') return '';
  const url = `https://immutascan.io/address/${IMX_STARKEX_CREATURE}/${encodeURIComponent(s.tokenId)}?tab=0`;
  return `<a href="${esc(url)}" target="_blank" rel="noopener" class="trade-sale-link">${esc(t('trade.sales.imxTrade'))} ${ico('external', 12)}</a>`;
}

function saleCardHtml(s, i = 0, swap = false) {
  const c = rowColl(s);
  const pet = c === 'land' ? petUrl(s) : null;
  const src = pet || s.image;
  const fallback = pet && s.image ? ` data-fallback="${esc(s.image)}"` : '';
  const img = src
    ? `<img class="trade-sale-img ${pet ? 'is-pet' : ''}" src="${esc(src)}"${fallback} alt="" loading="lazy" />`
    : `<div class="trade-sale-img trade-tile-noimg" aria-hidden="true">${ico(c === 'land' ? 'map' : 'paw', 40)}</div>`;
  const fiat = fmtSaleFiat(s.priceUsd);
  const when = esc(fmtSaleDate(s.at));
  const listed = s.listedNow != null;
  // Open the asset inside OUR marketplace (buy modal if it's currently listed, detail +
  // make-offer if not). knownListed skips the "brand-new listing, syncing…" hunt when unlisted.
  const openAttrs = `data-act="sale-open" data-token="${esc(s.tokenId)}" data-listed="${listed ? '1' : '0'}" data-coll="${esc(c)}"`;
  // A sale has a seller and a buyer; a move has a sender and a receiver, and a mint has
  // only a receiver. Same row, named for what actually happened.
  const isMove = s.event && s.event !== 'sale';
  const party = (k, addr) => (addr
    ? `<span class="trade-sale-party"><span class="trade-sale-party-k">${esc(t(k))}</span><code>${esc(shortWallet(addr))}</code></span>` : '');
  const wallets = isMove
    ? [party('trade.sales.from', s.from), party('trade.sales.to', s.to)]
    : [party('trade.sales.seller', s.seller), party('trade.sales.buyer', s.buyer)];
  const txLink = s.tx
    ? `<a href="${esc(txExplorerUrl(s.tx, c))}" target="_blank" rel="noopener" class="trade-sale-link">${esc(t('trade.sales.tx'))} ${ico('external', 12)}</a>`
    : saleEraLinkHtml(s);
  const assetLink = `<a href="${esc(tokenExplorerUrl(s.tokenId, c))}" target="_blank" rel="noopener" class="trade-sale-link">${esc(t('trade.sales.asset'))} ${ico('external', 12)}</a>`;
  const viewBtn = `<button type="button" class="trade-sale-link is-view" ${openAttrs}>${esc(t('trade.sales.view'))}</button>`;
  // Status: currently for sale (with its live all-in price) or not listed. Doubles as the
  // rank/rarity tag row so nothing collides in the little thumbnail corner.
  const status = listed
    ? `<span class="trade-sale-status is-listed">${esc(t('trade.sales.forSale'))} · ${esc(fmtEth(s.listedNow))}</span>`
    : `<span class="trade-sale-status is-unlisted">${esc(t('trade.sales.notListed'))}</span>`;
  // Cards that REPLACE cards fade rather than making an entrance: the staggered reveal is
  // for arriving at the list, and replaying it on every filter tweak read as a page reload.
  const anim = swap ? '' : ` style="animation-delay:${Math.min(i * 35, 350)}ms"`;
  const era = s.era === 'imx'
    ? `<span class="trade-sale-era" title="${esc(t('trade.sales.imxWhy'))}">${esc(t('trade.sales.imxChip'))}</span>` : '';
  // What kind of event this row is, said once and plainly. A sale says it with its price,
  // so only the priceless ones need the word.
  const moveChip = isMove
    ? `<span class="trade-sale-move is-${s.event === 'mint' ? 'mint' : 'transfer'}">${ico(s.event === 'mint' ? 'sparkle' : 'send', 12)}${esc(t(moveLabelKey(s)))}</span>` : '';
  return `
    <article class="trade-sale-card ${isMove ? 'is-move' : ''} ${swap ? 'is-swap' : ''}"${anim}>
      <button type="button" class="trade-sale-media" ${openAttrs} aria-label="${esc(t('trade.sales.view'))}">${img}</button>
      <div class="trade-sale-body">
        <div class="trade-sale-top">
          <button type="button" class="trade-sale-name" ${openAttrs}>${esc(s.name)}</button>
          <span class="trade-sale-type">${esc(saleTypeLabel(s))}</span>
        </div>
        <div class="trade-sale-tags">${collBadgeHtml(c)}${moveChip}${rarityChip(s.rarity)}${rankChip(s.rank)}${status}${era}</div>
        ${saleTraitChips(s)}
        <div class="trade-sale-meta">
          ${wallets.join('')}
          ${when ? `<span class="trade-sale-when">${when}</span>` : ''}
        </div>
        <div class="trade-sale-links">${viewBtn}${assetLink}${txLink}</div>
      </div>
      ${isMove
        ? `<div class="trade-sale-price is-move">
            <span class="trade-sale-noprice">${esc(t('trade.sales.noPrice'))}</span>
            <span class="trade-sale-noprice-sub">${esc(t(moveSubKey(s)))}</span>
          </div>`
        : `<div class="trade-sale-price">
            <span class="trade-sale-eth ${s.currency === 'usdc' ? 'is-usdc' : s.currency === 'imx' ? 'is-imx' : ''}">${esc(s.currency ? fmtListingAmt({ currency: s.currency, totalAmt: s.priceAmt, totalEth: s.priceEth }) : fmtEth(s.priceEth))}</span>
            ${fiat ? `<span class="trade-sale-usd">${esc(fiat)}</span>` : ''}
          </div>`}
    </article>`;
}

function salesGridInnerHtml(swap = false) {
  if (salesLoading && !(salesItems && salesItems.length)) {
    return skRegion(t('trade.sales.loading'), [0, 1, 2, 3, 4].map(n => `
      <div class="trade-sale-card is-sk" style="animation-delay:${n * 60}ms">
        ${sk('72px', 72, { i: n, shape: 'tile' })}
        <span class="trade-sale-body">${sk(`${44 - (n % 3) * 6}%`, 14, { i: n })}${sk('min(260px, 80%)', 20, { i: n + 1, shape: 'pill' })}${sk('34%', 11, { i: n + 2 })}</span>
        <span class="sk-end">${sk('88px', 17, { i: n })}${sk('56px', 11, { i: n + 1 })}</span>
      </div>`).join(''), 'sk-sales');
  }
  if (salesError && !(salesItems && salesItems.length)) {
    return `<div class="trade-grid-state"><p>${esc(t('trade.sales.error'))}</p>
      <button class="apply-btn-ghost" data-act="sales-retry" type="button">${esc(t('trade.browse.retry'))}</button></div>`;
  }
  if (!salesItems || !salesItems.length) {
    if (salesEventsMode() === 'transfers' && salesEventsScope()) {
      const isWallet = salesEventsScope() === 'wallet';
      return `<div class="trade-grid-state"><div class="trade-grid-state-ico" aria-hidden="true">${ico(isWallet ? 'send' : 'sparkle', 40)}</div><p>${esc(t(isWallet ? 'trade.sales.noneMoves' : 'trade.sales.noneMints'))}</p>
        <button class="apply-btn-ghost" data-act="sales-events" data-v="all" type="button">${esc(t('trade.sales.events.all'))}</button></div>`;
    }
    if (fltActive()) {
      return `<div class="trade-grid-state"><div class="trade-grid-state-ico" aria-hidden="true">${ico('search', 40)}</div><p>${esc(t('trade.sales.noneFiltered'))}</p>
        <button class="apply-btn-ghost" data-act="flt-clear" type="button">${esc(t('trade.filter.clear'))}</button></div>`;
    }
    return `<div class="trade-grid-state"><div class="trade-grid-state-ico" aria-hidden="true">${ico('receipt', 40)}</div><p>${esc(t('trade.sales.none'))}</p></div>`;
  }
  return salesItems.map((s, i) => saleCardHtml(s, i, swap)).join('');
}

function salesLoadMoreHtml() {
  if (!(salesItems && salesItems.length) || !salesHasMore) return '';
  return `<button class="apply-btn-ghost" data-act="sales-loadmore" type="button" ${salesLoading ? 'disabled' : ''}>${esc(salesLoading ? t('trade.browse.loadingMore') : t('trade.browse.loadMore'))}</button>`;
}

function patchSalesGrid() {
  if (tradeTab !== 'sales') return;
  const g = root()?.querySelector('#trade-sales-grid');
  if (!g) return;
  // Were there cards here a moment ago? Then this is a swap, not an arrival — and that's
  // true of a currency switch as much as a filter change.
  const swap = !!g.querySelector('.trade-sale-card');
  g.classList.remove('is-busy');
  g.innerHTML = salesGridInnerHtml(swap);
  patchSalesLoadMore();
}

function patchSalesLoadMore() {
  const lm = root()?.querySelector('#trade-sales-loadmore');
  if (lm) lm.innerHTML = salesLoadMoreHtml();
}

// --- Seller hub (my listings + sell + transfer) ---

// --- Optimistic ownership: a just-bought item, before the indexer knows -------------------
// The Sell/Transfer pickers are fed by the external indexers (OpenSea for LAND, Immutable
// for Creatures), whose OWNER index can lag a mined buy by minutes — well past the
// refreshAfterTx retry window. History showed the buy while Sell/Transfer stayed empty.
// So on buy success we remember what was bought and merge it into `owned` until the
// indexer reports it (or a TTL expires). Scoped per wallet + collection.
let pendingOwned = [];
const PENDING_OWNED_TTL_MS = 10 * 60 * 1000;
function notePendingOwned(it) {
  pendingOwned = pendingOwned.filter(p => !(p.coll === coll && String(p.tokenId) === String(it.tokenId)));
  pendingOwned.push({
    coll, account, at: Date.now(),
    item: { tokenId: String(it.tokenId), name: it.name || `#${it.tokenId}`, image: it.image || null,
            coords: it.coords || null, traits: it.traits || {}, rank: it.rank ?? null,
            slimeName: it.slimeName || null },
  });
}
function dropPendingOwned(tokenId) {
  pendingOwned = pendingOwned.filter(p => String(p.item.tokenId) !== String(tokenId));
}
function mergePendingOwned(items) {
  const now = Date.now();
  const have = new Set(items.map(i => String(i.tokenId)));
  // Expired, indexed (server now reports it), or foreign entries don't merge; indexed ones
  // are dropped for good — the optimistic copy has served its purpose.
  pendingOwned = pendingOwned.filter(p => now - p.at < PENDING_OWNED_TTL_MS
    && !(p.coll === coll && p.account === account && have.has(String(p.item.tokenId))));
  const extra = pendingOwned.filter(p => p.coll === coll && p.account === account).map(p => p.item);
  return extra.length ? [...extra, ...items] : items;
}

// A just-edited price, before the orderbook reports it. Same lag as pendingOwned above,
// and without this the confirmation and the new price under it blink back to the old figure
// the moment the first refresh lands. One entry: an edit is a single deliberate act.
let pendingListing = null;
const PENDING_LISTING_TTL_MS = 2 * 60 * 1000;
function notePendingListing(row, replaced) {
  pendingListing = { coll, account, at: Date.now(), row, replaced: replaced || null };
}
function dropPendingListing(listingId) {
  if (pendingListing && pendingListing.row.listingId === listingId) pendingListing = null;
}
function mergePendingListing(items) {
  const p = pendingListing;
  if (!p) return items;
  const indexed = items.some(i => i.listingId === p.row.listingId);
  if (indexed || Date.now() - p.at > PENDING_LISTING_TTL_MS) { pendingListing = null; return items; }
  if (p.coll !== coll || p.account !== account) return items;
  // The order this one replaced can still sit in the feed for a few seconds. Drop that row,
  // or the strip shows the old price beside the new one as though both were live. `replaced`
  // is null after a free LAND cut, where the old listing genuinely IS still live.
  return [p.row, ...items.filter(i => i.listingId !== p.replaced)];
}

async function loadSellerData() {
  if (!account || sellerLoading) return;
  if (coll === 'creatures' && !onZk()) return; // creature data needs the wallet usable on zkEVM
  sellerLoading = true;
  try {
    if (coll === 'land') {
      // LAND: owned + the wallet's own active listings, both from OpenSea (chain-independent).
      const [o, m] = await Promise.all([
        fetch(`/api/market/land/owned/${account}`).then(r => r.ok ? r.json() : { items: [] }),
        fetch(`/api/market/land/mine/${account}`).then(r => r.ok ? r.json() : { items: [] }),
      ]);
      owned = mergePendingOwned(o.items || []);
      mine = mergePendingListing(m.items || []);
    } else {
      const [o, m] = await Promise.all([
        fetch(`/api/market/creatures/owned/${account}`).then(r => r.ok ? r.json() : { items: [] }),
        fetch(`/api/market/creatures/mine/${account}`).then(r => r.ok ? r.json() : { items: [] }),
      ]);
      owned = mergePendingOwned(o.items || []);
      mine = mergePendingListing(m.items || []);
      if (m.feeBps != null) setFeeBps(m.feeBps);
    }
  } catch (err) {
    console.error('Seller data failed:', err);
    owned = owned || []; mine = mine || [];
  } finally {
    sellerLoading = false;
    patchSellView();
    patchTransferView();
    refreshBalance();
  }
}

// After ANY on-chain action (buy / sell / transfer / cancel / accept), the user's holdings,
// listings and balance change — but the external indexers (OpenSea for LAND, Immutable for
// Creatures) take a few seconds to reflect a just-mined tx. So refresh now, then again twice
// over the next ~15s, so a freshly bought/sold/transferred item shows up on its own — no
// manual reconnect needed. loadSellerData() also refreshes the wallet bar (its `finally`).
let txRefreshTimers = [];
function refreshAfterTx() {
  const tick = () => { if (!account) return; loadSellerData(); loadListings(true); };
  tick();                                       // immediate (optimistic; may pre-date indexing)
  // Staggered retries — OpenSea NFT re-indexing after a buy/transfer is usually a few
  // seconds but can run 20s+; these catch it without the user reconnecting. The manual
  // Refresh button on the Sell/Transfer toolbar is the fallback for the rare slower case.
  txRefreshTimers.forEach(clearTimeout);
  txRefreshTimers = [5000, 12000, 25000].map(ms => setTimeout(tick, ms));
}

function sellStatusHtml() {
  if (!sellState) return '';
  const STEP_KEY = {
    prepare: 'trade.sell.preparing',
    approve: 'trade.sell.approve',
    approveWait: 'trade.sell.approveWait',
    sign: 'trade.sell.sign',
    create: 'trade.sell.create',
  };
  if (sellState.phase === 'done') {
    // A cross-listing where one book refused still listed the parcel, so this stays a
    // success — with the shortfall named, because "listed" and "listed in both places" are
    // different facts and the seller is the one who has to know which they got.
    const partial = sellState.partial?.length
      ? `<span class="trade-status-sub">${esc(t(`trade.sell.done.missed.${sellState.partial[0]}`))}</span>` : '';
    return `<div class="trade-status is-ok"><span aria-hidden="true">${ico('check', 17)}</span><span>${esc(t(skey('trade.sell.done')))}${partial}</span></div>`;
  }
  if (sellState.phase === 'error') {
    return `<div class="trade-status is-error"><span aria-hidden="true">${ico('alert', 17)}</span><span>${esc(sellState.msg)}${errDetailHtml(sellState)}</span></div>`;
  }
  if (sellState.phase === 'gas') return gasHelpHtml();
  return `<div class="trade-status is-info"><span class="trade-mini-spin" aria-hidden="true"></span><span>${esc(t(skey(STEP_KEY[sellState.phase])))}</span></div>`;
}

// One token can carry several active listings at once. OpenSea allows it, and a free LAND
// price cut (see handleEditPrice) deliberately leaves the old one behind. Buyers are only
// ever shown a token's cheapest listing, so that one is what the seller is really working
// with; the dearer ones are already invisible and expire on their own. Group by token:
// cheapest on the card, the rest folded underneath so they're never a surprise.
const listingAmt = l => (l.priceAmt != null ? l.priceAmt : l.priceEth);
function cheaperListing(a, b) {
  if (!a) return b;
  if (!b) return a;
  // Same currency: the smaller amount wins. Across currencies (a token listed in both ETH
  // and USDC, which is rare) prefer ETH, so this picks the same row the browse feed's own
  // dedupe picks and the seller sees the price buyers see.
  if (a.currency === b.currency) return listingAmt(b) < listingAmt(a) ? b : a;
  return a.currency === 'eth' ? a : b;
}
function listingGroups() {
  const groups = new Map();
  for (const l of (mine || [])) {
    // Grouped by parcel AND by book. A cross-listed parcel is two live orders, not one order
    // with a stale twin: each has its own price, its own proceeds and its own withdrawal, so
    // folding one under "older listings" would leave the seller unable to cancel it.
    const key = coll === 'land' ? `${l.tokenId}|${l.source || 'opensea'}` : String(l.tokenId);
    const g = groups.get(key);
    if (!g) { groups.set(key, { live: l, older: [] }); continue; }
    const live = cheaperListing(g.live, l);
    g.older.push(live === g.live ? l : g.live);
    g.live = live;
  }
  return [...groups.values()];
}

function myListingsHtml() {
  if (!mine || !mine.length) return '';
  return `
    <div class="trade-mine" id="trade-mine">
      <h4 class="trade-form-h">${esc(t('trade.mine.h'))}</h4>
      <div class="trade-mine-row">
        ${listingGroups().map(mineCardHtml).join('')}
      </div>
    </div>`;
}

// What actually reaches the seller's wallet. The card's headline is the buyer's all-in price
// (the number on the grid, on every tile and on other marketplaces), so the seller needs the
// other half said out loud or the two readings of their own listing look like a mistake.
// A live order's own `netAmt` wins; LAND rows carry none, so their 6% comes off the ask here.
const listingNet = l => l.netAmt ?? (coll === 'land' ? sellerAmt(listingAmt(l), landFeePctFor(l.source)) : listingAmt(l));
function mineNetHtml(l) {
  const net = listingNet(l);
  const gross = l.totalAmt ?? l.totalEth ?? listingAmt(l);
  // Nothing to explain when the two agree (and never print a "you receive" that repeats the
  // headline — that reads as a bug, not as reassurance).
  if (!(net > 0) || !(gross > 0) || Math.abs(gross - net) < 1e-9) return '';
  const amt = l.currency ? fmtListingAmt({ currency: l.currency, totalAmt: net }) : fmtEth(net);
  return `<span class="trade-mine-net">${esc(t('trade.mine.net').replace('{x}', amt))}</span>`;
}

// Which book an order sits in, worn on the order. LAND only, and only once there is a
// choice to make — with no house book every listing is an OpenSea listing and a chip saying
// so on all of them is noise. It matters to a buyer because it changes the price (no 1%
// here) and to a seller because it changes their proceeds and how they withdraw it.
function sourceChipHtml(l) {
  if (coll !== 'land' || !landBookOn || !l?.source) return '';
  const here = l.source === 'book';
  return `<span class="trade-book-chip ${here ? 'is-here' : ''}" title="${esc(t(here ? 'trade.src.book.tip' : 'trade.src.opensea.tip'))}">${esc(t(here ? 'trade.src.book' : 'trade.src.opensea'))}</span>`;
}

function mineCardHtml({ live: l, older }) {
  const editing = editSel === l.listingId;
  return `
    <div class="trade-mine-item ${editing ? 'is-editing' : ''}">
      <div class="trade-mine-card">
        <button type="button" class="trade-mine-art" data-act="asset-open" data-token="${esc(l.tokenId)}" data-coll="${esc(coll)}"
          aria-label="${esc(t('trade.dash.openAria').replace('{name}', l.name || ''))}">${coll === 'land' && petUrl(l)
          ? `<img src="${esc(petUrl(l))}" ${l.image ? `data-fallback="${esc(l.image)}"` : ''} alt="" loading="lazy" />`
          : (l.image ? `<img src="${esc(l.image)}" alt="" loading="lazy" />` : `<span class="trade-tile-noimg" aria-hidden="true">${ico('paw', 28)}</span>`)}</button>
        <div class="trade-mine-info">
          <span class="trade-mine-title"><button type="button" class="trade-mine-name asset-link" data-act="asset-open" data-token="${esc(l.tokenId)}" data-coll="${esc(coll)}">${esc(l.name)}</button>${sourceChipHtml(l)}</span>
          <span class="trade-mine-price">${esc(l.currency ? fmtListingLine(l) : fmtEthFiat(l.totalEth ?? l.priceEth))}</span>
          ${mineNetHtml(l)}
        </div>
        <div class="trade-mine-acts">
          <button class="trade-mine-edit ${editing ? 'is-on' : ''}" data-act="edit-listing" data-listing="${esc(l.listingId)}"
            type="button" aria-expanded="${editing}" ${cancelBusy ? 'disabled' : ''}>${esc(t('trade.mine.edit'))}</button>
          <button class="trade-mine-cancel" data-act="cancel-listing" data-listing="${esc(l.listingId)}" type="button"
            ${cancelBusy ? 'disabled' : ''}>${esc(cancelBusy === l.listingId ? t('trade.mine.cancelling') : t('trade.mine.cancel'))}</button>
        </div>
      </div>
      ${l.cancelKind === 'soft' ? `<p class="trade-mine-soft">${esc(t('trade.mine.softCancel'))}</p>` : ''}
      ${editing ? mineEditHtml(l) : ''}
      ${older.map(mineOlderHtml).join('')}
    </div>`;
}

// A dearer listing a free price cut left standing. Buyers don't see it, but it is still
// signed and still live, so say so plainly and offer the paid way to kill it early.
function mineOlderHtml(o) {
  const price = o.currency ? fmtListingAmt(o) : fmtEth(o.priceEth);
  return `
    <p class="trade-mine-older">
      <span>${esc(t('trade.mine.older').replace('{price}', price))}</span>
      <button class="trade-mine-older-x" data-act="cancel-listing" data-listing="${esc(o.listingId)}" type="button"
        ${cancelBusy ? 'disabled' : ''}>${esc(cancelBusy === o.listingId ? t('trade.mine.cancelling') : t('trade.mine.olderCancel'))}</button>
    </p>`;
}

// The editor itself: one box in the listing's own currency, and a line that says what the
// change will cost BEFORE the wallet opens. A price is only ever a signed order, so an
// edit replaces one — handleEditPrice explains which of those replacements cost anything.
function mineEditHtml(l) {
  const busy = editState && EDIT_BUSY_PHASES.has(editState.phase);
  const cur = l.currency === 'usdc' ? 'usdc' : 'eth';
  return `
    <form class="trade-mine-form" id="trade-mine-edit" data-writes novalidate>
      <label class="trade-field"><span>${esc(t('trade.mine.edit.h'))}</span>
        <div class="trade-price-row">
          <input id="trade-mine-price" type="text" inputmode="decimal" autocomplete="off"
            value="${esc(editPrice)}" aria-label="${esc(t('trade.mine.edit.h'))}" />
          <span class="trade-price-unit trade-cur-fixed">${esc(CUR_SYM[cur])}</span>
        </div>
        <span class="trade-price-conv" id="trade-mine-conv">${esc(cur === 'usdc' ? '' : unitConvHtml(editPrice, 'eth'))}</span></label>
      <div class="trade-sell-net" id="trade-mine-split">${mineEditSplitHtml(l)}</div>
      ${coll === 'land' ? landSellDurationHtml('trade-mine-duration') : ''}
      <p class="trade-mine-note" id="trade-mine-note">${mineEditNoteHtml(l)}</p>
      <div class="trade-mine-form-btns">
        <button class="trade-send trade-mine-save" type="submit" ${busy ? 'disabled' : ''}>
          ${esc(t(busy ? 'trade.mine.edit.saving' : 'trade.mine.edit.save'))}</button>
        <button class="trade-mine-close" type="button" data-act="edit-close">${esc(t('trade.mine.edit.close'))}</button>
      </div>
      <div id="trade-mine-status" role="status" aria-live="polite">${mineEditStatusHtml()}</div>
    </form>`;
}

// LAND only: is the new price low enough to need no cancel? The cost line and the action
// must never disagree about this — one saying "free" while the other charges for gas is the
// exact surprise this whole feature exists to remove.
function landCutOnly(l, pay) {
  const now = listingAmt(l);
  return coll === 'land' && pay.ok && now != null && pay.amount < now && (l.currency || 'eth') === pay.currency;
}

// Is this edit free? On Creatures, always. On LAND it depends on the order: one OpenSea's
// SignedZone stands behind cancels for nothing in either direction (`freeCancel`, set from
// the order's own zone in lib/land-market.js), and any other order is free only downwards,
// where no cancel is needed at all.
function editIsFree(l, pay) {
  if (coll !== 'land') return true;
  return !!l.freeCancel || landCutOnly(l, pay);
}

// What the other side of the trade sees for the price being typed, live in the editor. Same
// two directions as the Sell form's hint (see sellSplitHtml): a Creature seller is quoted what
// a buyer will pay, a LAND seller what they'll keep. The editor's box is always in the
// listing's own currency, so the typed amount needs no unit conversion here.
function mineEditSplitHtml(l) {
  const pay = editPricePayload(editPrice, l.currency);
  if (!pay.ok || !(pay.amount > 0)) return '';
  // An edit replaces the order in the book it already lives in, so the rate is the listing's,
  // not the sell form's.
  const pct = landFeePctFor(l.source);
  const body = coll === 'land'
    ? t('trade.sell.netNote').replace('{net}', `<b>${esc(fmtEth(sellerAmt(pay.amount, pct)))}</b>`).replace('{fee}', feePctStr(pct))
    : t('trade.sell.payerNote')
        .replace('{x}', `<b>${esc(fmtListingAmt({ currency: pay.currency, totalAmt: payerAmt(pay.amount) }))}</b>`)
        .replace('{pct}', feePctStr());
  return `<span class="trade-sell-net-hint">${body}</span>`;
}

// What this edit costs, in advance. Creatures: nothing, ever. LAND: a cut is free, and a
// rise pays for the cancel it needs, quoted at the live gas price rather than left as a
// shrug — that charge arriving unannounced in MetaMask is what started this.
function mineEditNoteHtml(l) {
  if (coll !== 'land') return `<span class="trade-mine-note-free">${esc(t('trade.mine.edit.free'))}</span>`;
  const pay = editPricePayload(editPrice, l.currency);
  const now = listingAmt(l);
  // No new price yet (the box opens on the current one): state the rule rather than quote a
  // cost. Warning about gas for a change that isn't one is how a just-finished price cut
  // ended up wearing a cost warning.
  if (!pay.ok || now == null || Math.abs(pay.amount - now) < 1e-9) {
    return `<span class="trade-mine-note-${l.freeCancel ? 'free' : 'hint'}">${esc(t(l.freeCancel ? 'trade.mine.edit.free' : 'trade.mine.edit.hint.land'))}</span>`;
  }
  if (l.freeCancel) {
    return `<span class="trade-mine-note-free">${esc(t('trade.mine.edit.free'))}</span>`;
  }
  if (landCutOnly(l, pay)) {
    return `<span class="trade-mine-note-free">${esc(t('trade.mine.edit.free.land'))}</span>`;
  }
  const cost = cancelGasWei == null ? '' : fmtFiat(Number(L1_CANCEL_GAS * cancelGasWei) / 1e18);
  return `<span class="trade-mine-note-gas">${esc(cost
    ? t('trade.mine.edit.gas.landCost').replace('{cost}', cost)
    : t('trade.mine.edit.gas.land'))}</span>`;
}

function mineEditStatusHtml() {
  if (!editState) return '';
  if (editState.phase === 'error') {
    return `<div class="trade-status is-error"><span aria-hidden="true">${ico('alert', 17)}</span><span>${esc(editState.msg)}</span></div>`;
  }
  if (editState.phase === 'done') {
    return `<div class="trade-status is-ok"><span aria-hidden="true">${ico('check', 17)}</span><span>${esc(t('trade.mine.edit.done'))}</span></div>`;
  }
  const KEY = { cancel: 'trade.mine.edit.step.cancel', list: 'trade.mine.edit.step.list' };
  return `<div class="trade-status is-info"><span class="trade-mini-spin" aria-hidden="true"></span><span>${esc(t(KEY[editState.phase] || 'trade.mine.edit.step.list'))}</span></div>`;
}

// Repaint just the listings strip: opening an editor must not rebuild the sell form and
// throw away a price already typed there. outerHTML, so the strip disappears with its
// last listing; when there's no strip yet the whole view has to come back anyway.
function patchMineStrip() {
  if (tradeTab !== 'sell') return;
  const el = root()?.querySelector('#trade-mine');
  if (el) el.outerHTML = myListingsHtml();
  else patchSellView();
  applyTradingPause();
}
// The cost line, the fiat equivalence and the status, without touching the input the
// seller is typing into.
function patchMineNote() {
  const l = (mine || []).find(x => x.listingId === editSel);
  if (!l) return;
  const note = root()?.querySelector('#trade-mine-note');
  if (note) note.innerHTML = mineEditNoteHtml(l);
  const conv = root()?.querySelector('#trade-mine-conv');
  if (conv) conv.textContent = l.currency === 'usdc' ? '' : unitConvHtml(editPrice, 'eth');
  const split = root()?.querySelector('#trade-mine-split');
  if (split) split.innerHTML = mineEditSplitHtml(l);
  const st = root()?.querySelector('#trade-mine-status');
  if (st) st.innerHTML = mineEditStatusHtml();
}
function setEdit(phase, extra) {
  editState = { phase, ...extra };
  const st = root()?.querySelector('#trade-mine-status');
  if (st) st.innerHTML = mineEditStatusHtml();
  const btn = root()?.querySelector('#trade-mine-edit .trade-mine-save');
  if (btn) {
    const busy = EDIT_BUSY_PHASES.has(phase);
    btn.disabled = busy;
    btn.textContent = t(busy ? 'trade.mine.edit.saving' : 'trade.mine.edit.save');
  }
}

// The activity timeline (both collections, with filters) moved to js/market/activity.js.

/* --- The dashboard --------------------------------------------------------------------
   A holder asked for this on Discord: "any way we could get an in-game message when we get
   a new offer on our listings? Or even a dashboard on the website would be nice — to see
   recent offers on our listings." Until now a standing bid was only visible by opening each
   Creature one at a time, so offers sat unanswered for days.

   So: one page for everything about your own wallet. Offers waiting on your Creatures first,
   because that is money someone is holding out to you; then what you have listed, then the
   bids you have out, then the history timeline this view grew out of.

   Every offer names its bidder when that member has switched on a public profile — the same
   consent, and the same name, that /profile/{slug} already shows — so you can go and talk to
   them before you sell. */

// Which offers this wallet has already looked at, so the tab can say how many are new.
// Per wallet, in this browser only: nothing about who saw what belongs on our side, and the
// answer is only ever used to draw a number.
const SEEN_OFFERS_KEY = w => `hcc.trade.seenOffers.${String(w || '').toLowerCase()}`;
const SEEN_OFFERS_MAX = 300; // a standing book is a few hundred; trimmed oldest-first

function readSeenOffers(wallet) {
  try { return new Set(JSON.parse(localStorage.getItem(SEEN_OFFERS_KEY(wallet)) || '[]')); }
  catch { return new Set(); } // private windows and blocked storage both land here
}
function writeSeenOffers(wallet, set) {
  try { localStorage.setItem(SEEN_OFFERS_KEY(wallet), JSON.stringify([...set].slice(-SEEN_OFFERS_MAX))); }
  catch { /* the badge is a convenience — never let storage break the view */ }
}

/** Offers on your Creatures you haven't seen yet. 0 when there is nothing to say. */
function unseenOfferCount() {
  if (!account || !recvOffers?.length || recvMeta?.partial) return 0;
  const seen = readSeenOffers(account);
  return recvOffers.filter(o => !seen.has(o.offerId)).length;
}

/** Was this offer new when this page loaded? Drives the "New" chip for the whole visit. */
function isNewOffer(offerId) { return recvNewIds.has(offerId); }

/** Called when the dashboard is on screen: everything shown has now been seen. */
function markOffersSeen() {
  if (!account || !recvOffers?.length) return;
  const seen = readSeenOffers(account);
  const before = seen.size;
  for (const o of recvOffers) seen.add(o.offerId);
  if (seen.size !== before) { writeSeenOffers(account, seen); paintOfferBadges(); }
}

// The badge lives in two places: the marketplace's own tab strip, and the site nav, so an
// offer is visible from anywhere on the site rather than only once you've gone looking.
function paintOfferBadges() {
  const n = unseenOfferCount();
  const label = t('trade.dash.badge.aria').replace('{n}', String(n));
  const navLink = document.getElementById('tab-trade');
  const targets = [root()?.querySelector('[data-act="trade-tab"][data-tab="dashboard"]'),
    navLink, navLink?.closest('.nav-group')?.querySelector('.nav-trigger')];
  for (const el of targets) {
    if (!el) continue;
    let dot = el.querySelector('.trade-dash-badge');
    if (!n) { dot?.remove(); continue; }
    if (!dot) {
      dot = document.createElement('span');
      dot.className = 'trade-dash-badge';
      el.appendChild(dot);
    }
    dot.textContent = n > 9 ? '9+' : String(n);
    dot.title = label;
    dot.setAttribute('aria-label', label);
  }
}

// Load the offers standing on this wallet's Creatures. Creatures-only: LAND has no per-token
// bids on OpenSea, only one collection-wide offer, which the LAND view already shows.
// A partial book earns one more go. The server sweeps the whole bid book behind a short
// shared cache, and the read that comes back incomplete is nearly always the one that
// arrived while that sweep was still running, alongside everything else the marketplace
// asks for on open. By the time this retry lands the sweep has finished and the answer is
// whole — which matters because a partial book is a page that can't state a number.
const RECV_RETRY_MS = 2500;

async function loadOffersReceived(retryOnPartial = true) {
  if (!account || recvLoading) return;
  recvLoading = true;
  const reqAccount = account;
  patchDashboardView();
  try {
    const res = await fetch(`/api/market/creatures/offers/received/${reqAccount}`, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (reqAccount !== account) return; // wallet switched mid-flight
    if (!res.ok || data.offers == null) throw new Error(`offers/received HTTP ${res.status}`);
    const seen = readSeenOffers(reqAccount);
    recvNewIds = new Set(data.offers.filter(o => !seen.has(o.offerId)).map(o => o.offerId));
    recvOffers = data.offers;
    recvMeta = { collectionOffer: data.collectionOffer || null, ownedCount: data.ownedCount || 0,
      listedCount: data.listedCount || 0, truncated: !!data.truncated, partial: !!data.partial };
    recvError = false;
    if (data.partial && retryOnPartial) {
      setTimeout(() => {
        if (account === reqAccount && recvMeta?.partial && !recvLoading) loadOffersReceived(false);
      }, RECV_RETRY_MS);
    }
  } catch (err) {
    console.error('Offers received failed:', err);
    // null, never []: an empty list from a failed read reads as "nobody wants your Creatures".
    if (reqAccount === account) { recvOffers = null; recvMeta = null; recvError = true; }
  } finally {
    if (reqAccount === account) recvLoading = false;
    patchDashboardView();
    paintOfferBadges();
  }
}

const BADGE_LOAD_DELAY_MS = 2500; // after the page's own loads have settled
let badgeLoadTimer = null;

function queueOfferBadgeLoad() {
  if (badgeLoadTimer || !account || coll !== 'creatures') return;
  if (recvOffers !== null || recvError || recvLoading) return;
  badgeLoadTimer = setTimeout(() => {
    badgeLoadTimer = null;
    // Re-check: the tab may have been opened (which loads it properly) or the wallet
    // changed while we waited.
    if (account && coll === 'creatures' && recvOffers === null && !recvError && !recvLoading) loadOffersReceived();
  }, BADGE_LOAD_DELAY_MS);
}

function maybeLoadDashboard() {
  if (!account) return;
  maybeLoadPortfolio();
  if (recvOffers === null && !recvError && !recvLoading) loadOffersReceived();
  maybeLoadActivity();
  if (mine === null && !sellerLoading && onZk()) loadSellerData();
}

// "in 3 days" / "in 5 hours" / "under an hour" — how long a bid has left to run. A bid is a
// signed promise with an end date on it, and a seller deciding whether to take one is
// entitled to know they have an afternoon rather than a week.
function fmtOfferExpiry(iso) {
  if (!iso) return '';
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return t('trade.dash.expiring');
  const days = Math.floor(ms / 86400000);
  if (days >= 1) return t('trade.dash.expires').replace('{x}', t(days === 1 ? 'trade.dash.day' : 'trade.dash.days').replace('{n}', String(days)));
  const hours = Math.floor(ms / 3600000);
  if (hours >= 1) return t('trade.dash.expires').replace('{x}', t(hours === 1 ? 'trade.dash.hour' : 'trade.dash.hours').replace('{n}', String(hours)));
  return t('trade.dash.expiring');
}

// Who made this offer. A member with a public profile is named and linked, so you can see
// what they hold and reach them in Highrise under that same name. Everyone else stays the
// address they signed with — no profile, no name, and nothing new published about anyone.
//
// The unverified case is spelled out rather than hidden: that profile has a Highrise link to
// this wallet but never signed for it, which is exactly the shape a rental (or an
// impersonation) takes, and a seller about to negotiate should know which one they have.
function bidderHtml(o) {
  const b = o.bidder;
  if (!b) {
    return `<span class="trade-dash-who is-anon" title="${esc(t('trade.dash.who.anonTip'))}">
      <span class="trade-dash-avatar is-blank" aria-hidden="true">${ico('wallet', 13)}</span>
      <code>${esc(shortWallet(o.from))}</code></span>`;
  }
  const av = b.avatar
    ? `<img class="trade-dash-avatar" src="${esc(b.avatar)}" alt="" loading="lazy" width="22" height="22" />`
    : `<span class="trade-dash-avatar is-blank" aria-hidden="true">${ico('user', 13)}</span>`;
  const flag = b.verified ? '' :
    `<span class="trade-dash-unver" title="${esc(t('trade.dash.who.unverifiedTip'))}" aria-label="${esc(t('trade.dash.who.unverifiedTip'))}">${ico('alert', 12)}</span>`;
  return `<a class="trade-dash-who" href="/profile/${esc(b.slug)}" data-act="dash-profile" data-slug="${esc(b.slug)}"
    title="${esc(t('trade.dash.who.tip').replace('{name}', b.name))}">${av}<span class="trade-dash-name">${esc(b.name)}</span>${flag}</a>`;
}

// One offer waiting on a Creature you hold: what it's for, what you'd clear, who made it,
// and the button that takes it.
function receivedCardHtml(o, i = 0, isNew = false) {
  const art = o.image
    ? `<img src="${esc(o.image)}" alt="" loading="lazy" />`
    : `<div class="trade-tile-noimg" aria-hidden="true">${ico('paw', 26)}</div>`;
  // Against your own ask, when you have one out. A bid over the asking price is the row
  // that most deserves to be noticed, so it gets said plainly instead of left to arithmetic.
  let vs = '';
  if (o.listedEth != null && o.priceEth != null && o.listedEth > 0) {
    const pct = Math.round(((o.priceEth - o.listedEth) / o.listedEth) * 100);
    const over = pct >= 0;
    vs = `<span class="trade-dash-vs ${over ? 'is-over' : 'is-under'}">${esc(
      t(over ? 'trade.dash.vs.over' : 'trade.dash.vs.under').replace('{n}', String(Math.abs(pct))))}</span>`;
  }
  const expiry = fmtOfferExpiry(o.expiresAt);
  const delay = Math.min(i * 45, 450);
  return `
    <li class="trade-dash-card ${isNew ? 'is-new' : ''}" style="animation-delay:${delay}ms">
      <button class="trade-dash-art" type="button" data-act="asset-open" data-token="${esc(o.tokenId)}" data-coll="creatures"
        aria-label="${esc(t('trade.dash.openAria').replace('{name}', o.name || ''))}">${art}</button>
      <div class="trade-dash-body">
        <div class="trade-dash-top">
          <button type="button" class="trade-dash-item asset-link" data-act="asset-open" data-token="${esc(o.tokenId)}" data-coll="creatures">${esc(o.name)}</button>
          ${isNew ? `<span class="trade-dash-newchip">${esc(t('trade.dash.new'))}</span>` : ''}
        </div>
        <span class="trade-dash-price ${o.currency === 'usdc' ? 'is-usdc' : ''}">${esc(fmtOfferLine(o))}</span>
        <span class="trade-dash-net">${esc(t('trade.offers.net').replace('{x}', fmtOfferNetLine(o)))}</span>
        ${vs}
        <div class="trade-dash-meta">
          <span class="trade-dash-fromlbl">${esc(t('trade.offers.from'))}</span>${bidderHtml(o)}
          ${expiry ? `<span class="trade-dash-exp">${esc(expiry)}</span>` : ''}
          ${o.listedAmt == null ? `<span class="trade-dash-unlisted">${esc(t('trade.dash.notListed'))}</span>` : ''}
        </div>
      </div>
      <button class="trade-offer-accept trade-dash-accept" type="button" data-act="accept-offer"
        data-offer="${esc(o.offerId)}" data-token="${esc(o.tokenId)}" ${acceptBusyId ? 'disabled' : ''}
        >${esc(acceptBusyId === o.offerId ? t('trade.accept.busy') : t('trade.offers.accept'))}</button>
    </li>`;
}

// A headline number with its label. Values are small integers read straight from the book,
// so they are stated rather than animated up — a count-up on "2 offers" is noise.
const STAT_WAIT = Symbol('waiting');
function dashStatHtml(value, labelKey, accent = '', i = 0) {
  return `<div class="trade-dash-stat" ${accent ? `style="--accent:${accent}"` : ''}>
    <span class="trade-dash-statn">${value === STAT_WAIT ? sk('48px', 26, { i, cls: 'trade-dash-sk' }) : esc(String(value))}</span>
    <span class="trade-dash-statl">${esc(t(labelKey))}</span>
  </div>`;
}

function dashStatsHtml() {
  // The count when we read the whole book; "22+" when we read most of it; an em dash when we
  // read none. The offers are held in two currencies and each is fetched separately, so a
  // gap usually costs a slice rather than everything — and "22+" over a list of 22 is both
  // true and useful, where a bare dash above a full list just looks broken. What must never
  // appear is a plain 0 standing in for "we couldn't look".
  const partial = !!recvMeta?.partial;
  // Still reading: shapes, not numbers. The held and listed counts ride on the same answer,
  // and they used to read 0 until it came, and 0 when it failed: a confident wrong number.
  const waiting = recvOffers === null && !recvError;
  const counted = k => (recvMeta ? (recvMeta[k] ?? 0) : waiting ? STAT_WAIT : '—');
  const n = recvOffers === null ? (waiting ? STAT_WAIT : '—')
    : partial ? (recvOffers.length ? `${recvOffers.length}+` : '—')
    : recvOffers.length;
  // The best offer is a superlative, so it needs the whole book to be true. Held back
  // whenever part of it is missing, however many rows we did read.
  const best = partial ? null : recvOffers?.[0];
  return `<div class="trade-dash-stats">
    ${dashStatHtml(n, 'trade.dash.stat.offers', 'var(--hr-primary)', 0)}
    ${dashStatHtml(counted('ownedCount'), 'trade.dash.stat.held', '', 1)}
    ${dashStatHtml(counted('listedCount'), 'trade.dash.stat.listed', 'var(--hr-secondary)', 2)}
    ${best ? `<div class="trade-dash-stat is-wide" style="--accent:var(--hr-accent)">
      <span class="trade-dash-statn is-amt ${best.currency === 'usdc' ? 'is-usdc' : ''}">${esc(fmtOfferLine(best))}</span>
      <span class="trade-dash-statl">${esc(t('trade.dash.stat.best'))}</span>
    </div>` : ''}
  </div>`;
}

// The offers block. Loading, a failed read and a genuinely empty book must all look
// different: the middle one is the whole reason recvError exists.
function dashOffersHtml() {
  if (recvOffers === null) {
    return recvError
      ? `<p class="trade-dash-err">${esc(t('trade.health.offersUnknown'))}</p>`
      : skRegion(t('trade.offers.loading'), `<ul class="trade-dash-list">${[0, 1].map(n => `
          <li class="trade-dash-card is-sk" style="animation-delay:${n * 80}ms">
            ${sk('56px', 56, { i: n, shape: 'tile' })}
            <span class="trade-dash-body">${sk('38%', 13, { i: n })}${sk('26%', 16, { i: n + 1 })}${sk('40%', 11, { i: n + 2 })}</span>
            ${sk('96px', 38, { i: n, shape: 'pill' })}
          </li>`).join('')}</ul>`, 'dash-sk');
  }
  const anyOffer = recvMeta?.collectionOffer;
  // The standing collection bid is an offer on every Creature you own, so it belongs here —
  // but it is not tied to one of them, and taking it means choosing which to sell. That
  // choice lives on the Sell tab, so this row points there rather than growing a picker.
  const collRow = anyOffer ? `
    <li class="trade-dash-card is-collection">
      <span class="trade-dash-art is-any" aria-hidden="true">${ico('layers', 22)}</span>
      <div class="trade-dash-body">
        <div class="trade-dash-top"><span class="trade-dash-item">${esc(t('trade.dash.anyCreature'))}</span></div>
        <span class="trade-dash-price ${anyOffer.currency === 'usdc' ? 'is-usdc' : ''}">${esc(fmtOfferLine(anyOffer))}</span>
        <span class="trade-dash-net">${esc(t('trade.offers.net').replace('{x}', fmtOfferNetLine(anyOffer)))}</span>
        <div class="trade-dash-meta">
          <span class="trade-dash-fromlbl">${esc(t('trade.offers.from'))}</span>${bidderHtml(anyOffer)}
        </div>
      </div>
      <button class="apply-btn-ghost trade-dash-accept" type="button" data-act="dash-sell">${esc(t('trade.dash.pickOne'))}</button>
    </li>` : '';

  if (!recvOffers.length) {
    const head = collRow ? `<ul class="trade-dash-list">${collRow}</ul>` : '';
    // Empty because nobody has bid, or empty because we could not see the whole book? Those
    // are different answers and only one of them is "no offers".
    if (recvMeta?.partial) {
      return `${head}<div class="trade-dash-empty">
        <span class="trade-dash-emptyico" aria-hidden="true">${ico('alert', 30)}</span>
        <p>${esc(t('trade.dash.partial'))}</p>
        <button class="apply-btn-ghost" type="button" data-act="dash-refresh">${esc(t('trade.refresh'))}</button>
      </div>`;
    }
    return `${head}
      <div class="trade-dash-empty">
        <span class="trade-dash-emptyico" aria-hidden="true">${ico('tag', 30)}</span>
        <p>${esc(t('trade.dash.none'))}</p>
        <p class="trade-dash-emptysub">${esc(t('trade.dash.noneSub'))}</p>
        <button class="apply-btn-ghost" type="button" data-act="dash-sell">${esc(t('trade.dash.goSell'))}</button>
      </div>`;
  }
  return `
    <ul class="trade-dash-list">
      ${collRow}
      ${recvOffers.map((o, i) => receivedCardHtml(o, i + (collRow ? 1 : 0), isNewOffer(o.offerId))).join('')}
    </ul>
    ${recvMeta?.truncated ? `<p class="trade-dash-note">${esc(t('trade.dash.truncated'))}</p>` : ''}
    ${recvMeta?.partial ? `<p class="trade-dash-note">${esc(t('trade.dash.partial'))} <button type="button" class="trade-flt-clearall" data-act="dash-refresh">${esc(t('trade.refresh'))}</button></p>` : ''}`;
}

// The bids you have out on other people's Creatures — moved here from the chip row buried
// under the Buy tab's offer strip, which is not where anyone thinks to look for them.
function dashMyOffersHtml() {
  if (!myOffers?.length) return '';
  return `
    <section class="trade-dash-sec">
      <h4 class="trade-dash-h">${esc(t('trade.dash.mine.h'))}</h4>
      <ul class="trade-dash-mine">
        ${myOffers.map(o => `
          <li class="trade-dash-mineitem ${o.funded === false ? 'is-unfunded' : ''}">
            ${o.funded === false ? `<span class="trade-myoffer-warn" title="${esc(t('trade.coll.unfunded'))}" aria-label="${esc(t('trade.coll.unfunded'))}">${ico('alert', 13)}</span>` : ''}
            ${o.collection
              ? `<span class="trade-dash-mineon">${esc(t('trade.coll.chipAny'))}</span>`
              : `<button type="button" class="trade-dash-mineon asset-link" data-act="asset-open" data-token="${esc(o.tokenId)}" data-coll="creatures"
                  aria-label="${esc(t('trade.dash.openAria').replace('{name}', `#${o.tokenId}`))}">#…${esc(String(o.tokenId).slice(-4))}</button>`}
            <span class="trade-dash-price ${o.currency === 'usdc' ? 'is-usdc' : ''}">${esc(fmtOfferLine(o))}</span>
            <button class="trade-dash-cancel" data-act="cancel-offer" data-offer="${esc(o.offerId)}" type="button"
              ${acceptBusyId ? 'disabled' : ''}>${esc(t('trade.coll.cancel'))}</button>
          </li>`).join('')}
      </ul>
    </section>`;
}

function dashboardViewHtml() {
  // Read-only by address, so the wallet need only be connected. The offers block is
  // Creatures-only (zkEVM bids); LAND has no per-token book to read.
  if (!eth() || !account) return walletGateHtml();
  const busy = recvLoading || activityBusy() || portfolioBusy();
  const head = `
    <div class="trade-dash-head">
      <div>
        <h3 class="trade-dash-title">${esc(t('trade.dash.h'))}</h3>
        <p class="trade-dash-lead">${esc(t('trade.dash.lead'))}</p>
      </div>
      <button class="apply-btn-ghost trade-refresh dash-refresh${busy ? ' is-busy' : ''}" data-act="dash-refresh" type="button"
        ${busy ? 'disabled aria-busy="true"' : ''}><span class="trade-mini-spin" aria-hidden="true"></span><span>${esc(t('trade.refresh'))}</span></button>
    </div>`;
  return `
    <div class="trade-dash">
      ${safeSection(portfolioHtml)}
      ${head}
      ${dashStatsHtml()}
      ${acceptStatusHtml()}
      <section class="trade-dash-sec is-lead">
        <h4 class="trade-dash-h">${esc(t('trade.dash.offers.h'))} ${tipHtml('trade.dash.offers.tip')}</h4>
        ${dashOffersHtml()}
      </section>
      ${myListingsHtml()}
      ${dashMyOffersHtml()}
      ${safeSection(activityHtml)}
    </div>`;
}

/** The Refresh button only: the blocks that read on their own say when they start and stop. */
function patchDashRefresh() {
  const b = root()?.querySelector('.dash-refresh');
  if (!b) return;
  const busy = recvLoading || activityBusy() || portfolioBusy();
  b.disabled = busy;
  b.classList.toggle('is-busy', busy);
  if (busy) b.setAttribute('aria-busy', 'true'); else b.removeAttribute('aria-busy');
}

function patchDashboardView() {
  const view = root()?.querySelector('#trade-view');
  if (!view || tradeTab !== 'dashboard') return;
  // The value block outlives this rewrite when what it shows has not changed (see
  // holdPortfolio): otherwise every offer or history read landing would redraw its chart.
  const keptPf = holdPortfolio();
  const keptAct = holdActivity();
  view.innerHTML = dashboardViewHtml();
  mountPortfolio(keptPf);
  mountActivity(keptAct);
  applyTradingPause();
  // Seen AFTER the paint, so the "New" chips in this render are the ones you just looked at.
  requestAnimationFrame(() => markOffersSeen());
}

// Select-all / clear bar above a multi-select picker. "Select all" acts on the CURRENTLY
// FILTERED set (a trait filter narrows what "all" means); flips to "Deselect all" once the
// whole filtered set is picked. Shows a live count.
function pickBarHtml(set) {
  const ids = invFilteredItems().map(o => String(o.tokenId));
  const allOn = ids.length > 0 && ids.every(id => set.has(id));
  const n = set.size;
  return `<div class="trade-pick-bar">
    <button type="button" class="trade-pick-all" data-act="mass-all" ${ids.length ? '' : 'disabled'}>${esc(t(allOn ? 'trade.mass.deselectAll' : 'trade.mass.selectAll'))}</button>
    ${n ? `<span class="trade-pick-count" role="status">${esc(t('trade.mass.selected').replace('{n}', String(n)))}</span>
    <button type="button" class="trade-pick-clear" data-act="mass-clear">${esc(t('trade.mass.clear'))}</button>` : ''}
  </div>`;
}

// One multi-select tile: a checkbox overlay + is-sel highlight, membership from `set`.
function pickTileHtml(o, act, set) {
  const on = set.has(String(o.tokenId));
  const pet = petNameOf(o);
  const art = coll === 'land' && petUrl(o)
    ? `<img src="${esc(petUrl(o))}" ${o.image ? `data-fallback="${esc(o.image)}"` : ''} alt="" loading="lazy" />`
    : (o.image ? `<img src="${esc(o.image)}" alt="" loading="lazy" />` : `<div class="trade-tile-noimg" aria-hidden="true">${ico('paw', 28)}</div>`);
  return `
    <button class="trade-pick-tile ${on ? 'is-sel' : ''}" type="button"
      role="option" aria-selected="${on}"
      data-act="${act}" data-token="${esc(o.tokenId)}" title="${esc(pet ? `${pet} · ${o.name}` : o.name)}">
      <span class="trade-pick-check" aria-hidden="true">${ico('check', 13)}</span>
      ${art}
      ${pet
        ? `<span class="trade-pick-pet">${esc(pet)}</span><span class="trade-pick-at">${esc(shortNameOf(o))}</span>`
        : `<span>${esc(shortNameOf(o))}</span>`}
    </button>`;
}

/* The picker while the wallet's holdings are read: its own grid of tiles, sweeping as a wave
   from the top left, so the picks land exactly where the shapes were. */
function pickerLoadingHtml() {
  const tiles = Array.from({ length: 35 }, (_, k) => {
    const i = Math.floor(k / 7) + (k % 7);
    return `<span class="trade-pick-tile sk-pick-tile" style="animation-delay:${Math.min(k * 25, 400)}ms">${sk('100%', 'auto', { i, shape: 'sq' })}${sk('62%', 10, { i, cls: 'sk-pick-name' })}</span>`;
  }).join('');
  return skRegion(t(skey('trade.sell.loadingOwned')),
    `<div class="trade-pick-bar">${sk('96px', 30, { shape: 'pill' })}</div><div class="trade-pick sk-pick">${tiles}</div>`, 'sk-picker');
}

function sellPickerHtml() {
  if (owned === null) return pickerLoadingHtml();
  if (!invBase().length) return `<p class="trade-form-p">${esc(t(skey('trade.sell.none')))}</p>`;
  const sellable = invFilteredItems();
  if (!sellable.length) return `<p class="trade-form-p">${esc(t('trade.filter.invNone'))} <button type="button" class="trade-flt-clearall" data-act="inv-clear">${esc(t('trade.filter.clear'))}</button></p>`;
  return `${pickBarHtml(sellSet)}
    <div class="trade-pick" role="listbox" aria-multiselectable="true" aria-label="${esc(t(skey('trade.sell.pickAria')))}">
      ${sellable.map(o => pickTileHtml(o, 'sell-pick', sellSet)).join('')}
    </div>`;
}

// Collection scope: Creatures (zkEVM) ⟷ LAND (Ethereum). Sits above the action tabs.
function collSwitcherHtml() {
  // "All" is offered only where it can be honoured. On a tab that signs something it isn't
  // there to click, and the chip that lights up is the collection being acted on.
  const ids = [...(ALL_SCOPE_TABS.has(tradeTab) ? ['all'] : []), ...Object.keys(COLLECTIONS)];
  const active = allMode() ? 'all' : coll;
  return `<div class="seg trade-coll-switch ${allMode() ? 'is-all' : ''}" role="tablist" aria-label="${esc(t('trade.coll.aria'))}">
    ${ids.map(id => {
      const label = id === 'all' ? t('trade.coll.all') : t(COLLECTIONS[id].labelKey);
      // Only the merged view carries a beta mark now. The marketplace itself is out of beta,
      // so the note under every Buy button has gone; this one is still earning its place.
      const beta = id === 'all' ? `<span class="trade-beta-chip is-mini">${esc(t('trade.coll.allBeta'))}</span>` : '';
      return `
      <button type="button" role="tab" class="seg-btn ${active === id ? 'is-active' : ''}"
        aria-selected="${active === id}" data-act="coll" data-coll="${id}"
        ${id === 'all' ? `title="${esc(t('trade.coll.allBetaTitle'))}"` : ''}>${collIco(id)} ${esc(label)}${beta}</button>`;
    }).join('')}
  </div>`;
}

/* Buying, selling and transferring each need one chain, so a signing view can't hold both
   collections at once. The switcher above has already dropped its All chip by the time this
   renders — this says WHY, quietly, for as long as the answer is useful. Not a banner and
   not an alert: nothing has gone wrong, and the way back is the chip it points at. */
function collScopeNoteHtml() {
  if (!browseAll || ALL_SCOPE_TABS.has(tradeTab)) return '';
  return `<p class="trade-coll-note">${ico('layers', 13)}<span>${
    esc(t('trade.coll.allNarrowed').replace('{coll}', t(COLLECTIONS[coll].labelKey)))}</span></p>`;
}

function maybeLoadSeller() {
  if (account && owned === null && !sellerLoading && (coll === 'land' || onZk())) loadSellerData();
}

// Segmented Buy / Sell / Transfer control (reuses the Market panel's .seg pattern).
function tradeTabsHtml() {
  // Both collections have a dashboard: the history timeline inside it comes from Immutable's
  // activities + orders APIs for Creatures, and OpenSea's account events feed for LAND.
  const TABS = [['buy', 'trade.tab.buy'], ['sell', 'trade.tab.sell'], ['transfer', 'trade.tab.transfer'],
    ['sales', 'trade.tab.sales'], ['dashboard', 'trade.tab.dashboard']];
  return `<div class="seg trade-tabs" role="tablist" aria-label="${esc(t('trade.tabs.aria'))}">
    ${TABS.map(([id, key]) => `
      <button type="button" role="tab" class="seg-btn ${tradeTab === id ? 'is-active' : ''}"
        aria-selected="${tradeTab === id}" data-act="trade-tab" data-tab="${id}">${esc(t(key))}</button>`).join('')}
    <button type="button" class="trade-safety-pill" data-act="safety-guide" title="${esc(t('trade.safety.pill.title'))}">
      ${SHIELD_SVG}<span>${esc(t('trade.safety.pill'))}</span></button>
  </div>`;
}

// Wallet gate for the Sell / Transfer tabs (Buy browsing needs no wallet).
function walletGateHtml() {
  if (!eth()) {
    const nw = noWalletParts(' style="margin-top:16px"');
    return `<div class="apply-state-box">
      <div class="apply-state-ico is-brand" aria-hidden="true"><img src="${METAMASK_IMG}" alt="" width="46" height="46"></div>
      <p>${esc(nw.msg)}</p>
      ${nw.act}
      ${nw.how ? `<p class="trade-gate-how">${nw.how}</p>` : ''}
    </div>`;
  }
  if (!account) {
    return `<div class="apply-state-box">
      <div class="apply-state-ico" aria-hidden="true">${ico('lock', 44)}</div>
      <p>${esc(t('trade.bar.connectPrompt'))}</p>
      <button class="trade-mm-btn is-sm" data-act="connect" type="button" ${busy ? 'disabled' : ''} style="margin-top:16px">
        <img class="trade-mm-logo" src="${METAMASK_IMG}" alt="" /><span>${esc(busy ? t('trade.connecting') : t('trade.connect.btn'))}</span></button>
    </div>`;
  }
  return `<div class="apply-state-box">
    <div class="apply-state-ico" aria-hidden="true">${ico('swap', 44)}</div>
    <h3>${esc(t(coll === 'land' ? 'trade.net.wrongEth.h' : 'trade.net.wrong.h'))}</h3>
    <p>${esc(t(coll === 'land' ? 'trade.net.wrongEth.p' : 'trade.net.wrong.p'))}</p>
    <button class="apply-btn-ghost" data-act="switch" type="button">${esc(t('trade.net.switch'))}</button>
  </div>`;
}

// LAND reuses the Creature sell views; copy that must read differently has a `.land`
// variant in the locale file. Falls back to the base (Creature) copy when none exists.
function skey(base, c = coll) {
  if (c !== 'land') return base;
  const k = `${base}.land`;
  return t(k) === k ? base : k;
}

// --- Public holder profile (opt-in showcase) ---
// The profile lives INSIDE the marketplace: a compact pill at the right end of the
// action-tab row opens the 'profile' view (manage card + live preview) in the content
// area, and other members' profiles render the same way (search banner, /profile/{slug}
// deep links). Identity comes from the Discord session (/api/me), NOT from the connected
// MetaMask account — the pill works even before MetaMask connects.
let meState = null;      // /api/me payload, or null until fetched
let meLoading = false;
let hpBusy = false;      // enable/disable POST in flight
let hpError = false;
let hpLinkBusy = false;  // wallet link/unlink POST in flight
let hpLinkError = null;  // i18n key for the last wallet-link failure, or null
let hpWalletsOpen = false; // manage-strip wallet drawer expanded?

async function fetchMeForProfile() {
  if (meLoading || meState !== null) return;
  meLoading = true;
  try {
    const res = await fetch('/api/me', { headers: { Accept: 'application/json' } });
    meState = res.ok ? await res.json() : { authenticated: false };
  } catch {
    meState = { authenticated: false };
  } finally {
    meLoading = false;
    patchProfileCard();
    // If the session resolved while the setup view was open and a profile already
    // exists, upgrade in place to the live preview (same view, now with a slug).
    if (tradeTab === 'profile' && !profileViewSlug && meState?.holderProfile?.enabled) {
      openProfileView(meState.holderProfile.slug, { replace: true });
    }
  }
}

async function setHolderProfile(enable) {
  if (hpBusy) return;
  hpBusy = true; hpError = false;
  patchProfileCard();
  try {
    const res = await fetch(`/api/profile/${enable ? 'enable' : 'disable'}`, { method: 'POST', headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('http ' + res.status);
    const data = await res.json();
    if (meState) {
      // Seed the wallet list with the Highrise anchor (the server just added it) so the
      // manage-wallets UI is populated immediately without a second round-trip.
      const anchor = (meState.eligibility?.ethWallet || '').toLowerCase();
      meState.holderProfile = data.enabled
        ? { enabled: true, slug: data.slug, wallets: anchor ? [{ wallet: anchor, highriseLinked: true, verified: false }] : [] }
        : { enabled: false };
    }
    // Keep the open profile view in step: enabling loads the fresh live preview,
    // disabling drops back to the setup card (the public URL is gone either way).
    if (tradeTab === 'profile') {
      if (data.enabled) openProfileView(data.slug, { replace: true });
      else openProfileView(null, { replace: true });
    }
  } catch (err) {
    console.error('Holder profile toggle failed:', err);
    hpError = true;
  } finally {
    hpBusy = false;
    patchProfileCard();
  }
}

// Prove control of the currently-connected MetaMask wallet and add it to the profile:
// fetch a server nonce → personal_sign it → POST the signature. The server recovers the
// signer and links THAT address, so we never trust a claimed address.
async function linkConnectedWallet() {
  if (hpLinkBusy) return;
  if (!eth() || !account) { hpLinkError = 'trade.profile.linkNeedsWallet'; return patchProfileCard(); }
  hpLinkBusy = true; hpLinkError = null;
  patchProfileCard();
  try {
    const nres = await fetch('/api/profile/wallets/nonce', { method: 'POST', headers: { Accept: 'application/json' } });
    if (!nres.ok) throw new Error('nonce ' + nres.status);
    const { message } = await nres.json();
    const signature = await eth().request({ method: 'personal_sign', params: [message, account] });
    const lres = await fetch('/api/profile/wallets/link', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ signature }),
    });
    const data = await lres.json().catch(() => ({}));
    if (!lres.ok) {
      hpLinkError = data.error === 'wallet_taken' ? 'trade.profile.linkTaken'
        : data.error === 'too_many' ? 'trade.profile.linkTooMany'
        : 'trade.profile.linkFailed';
    } else if (meState?.holderProfile) {
      meState.holderProfile.wallets = data.wallets || meState.holderProfile.wallets;
      refreshProfilePreview();
    }
  } catch (err) {
    // 4001 = user rejected the signature in MetaMask — not an error to shout about.
    hpLinkError = err?.code === 4001 ? null : 'trade.profile.linkFailed';
    if (err?.code !== 4001) console.error('Wallet link failed:', err);
  } finally {
    hpLinkBusy = false;
    patchProfileCard();
  }
}

// The manage card and the live preview below it show the same wallet list — after a
// link/verify/unlink the showcase must reflect the change too, not a cached copy.
function refreshProfilePreview() {
  if (tradeTab === 'profile' && profileViewSlug) loadProfile(profileViewSlug, { force: true });
}

async function unlinkProfileWallet(wallet) {
  if (hpLinkBusy) return;
  hpLinkBusy = true; hpLinkError = null;
  patchProfileCard();
  try {
    const res = await fetch('/api/profile/wallets/unlink', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ wallet }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && meState?.holderProfile) {
      meState.holderProfile.wallets = data.wallets || [];
      refreshProfilePreview();
    } else if (!res.ok) hpLinkError = 'trade.profile.linkFailed';
  } catch (err) {
    console.error('Wallet unlink failed:', err);
    hpLinkError = 'trade.profile.linkFailed';
  } finally {
    hpLinkBusy = false;
    patchProfileCard();
  }
}

const PERSON_SVG = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" aria-hidden="true"><circle cx="12" cy="8" r="4" stroke="currentColor" stroke-width="2"/><path d="M4 20c1.4-3.6 4.4-5.5 8-5.5s6.6 1.9 8 5.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;

// The compact pill at the right end of the action-tab row — the persistent entry
// point to your own profile. One word of state (My profile) + the live dot; the full
// controls live in the in-view manage card. `is-live` tints it mint when public.
function profileNavPillHtml() {
  const enabled = !!meState?.holderProfile?.enabled;
  const own = tradeTab === 'profile' && isOwnProfileView();
  return `<button type="button" id="trade-hp-nav" class="trade-hp-pill ${enabled ? 'is-live' : ''} ${own ? 'is-active' : ''}"
    data-act="hp-open" aria-pressed="${own}" title="${esc(t('trade.profile.sub'))}">
    ${enabled ? '<span class="trade-hp-dot" aria-hidden="true"></span>' : PERSON_SVG}
    <span class="trade-hp-pill-txt">${esc(t('trade.profile.nav'))}</span>
  </button>`;
}

// Is the open profile view the signed-in member's own (their slug, or the pre-enable
// setup state)? Drives the manage card + the nav pill's pressed state.
function isOwnProfileView() {
  if (!profileViewSlug) return true;
  const mine = meState?.holderProfile?.slug;
  return !!mine && mine === profileViewSlug;
}

// The profile content area: the manage card (own profile only) above the public
// showcase (js/profile.js renders into #profile-app). Someone else's profile is the
// showcase alone — same layout a visitor of the shared link gets.
function profileViewHtml() {
  const own = isOwnProfileView();
  return `
    <div id="trade-hp-manage" class="trade-hp-card" ${own ? '' : 'hidden'}>${own ? profileManageInnerHtml() : ''}</div>
    <div id="profile-app" aria-live="polite" ${profileViewSlug ? '' : 'hidden'}></div>`;
}

// Manage-card contents. Pre-enable states pitch the feature (icon + why + one CTA on
// a single row); once live it collapses to a slim strip — LIVE chip, the public link,
// Copy, a wallet-drawer toggle, Turn off — so your own showcase starts right below.
function profileManageInnerHtml() {
  const head = `<div class="trade-hp-pop-head">
    <span class="trade-hp-pop-ico" aria-hidden="true">${PERSON_SVG}</span>
    <div>
      <h4 class="trade-hp-h">${esc(t('trade.profile.h'))}</h4>
      <p class="trade-hp-sub">${esc(t('trade.profile.sub'))}</p>
    </div>
  </div>`;
  const err = hpError ? `<p class="trade-hp-err">${esc(t('trade.profile.error'))}</p>` : '';
  // Discord disconnect (full logout, returns to /trade signed-out) — mirrors the plain-link
  // logout used on Apply/Polls. Shown wherever a Discord session exists.
  const disc = `<a class="trade-hp-disc" href="/api/auth/logout?return=%2Ftrade">${esc(t('trade.profile.disconnect'))}</a>`;
  const pitchRow = (cta, showDisc = false) =>
    `<div class="trade-hp-pitchrow">${head}<div class="trade-hp-pitch-cta">${cta}${showDisc ? disc : ''}</div></div>${err}`;

  if (meState === null) {
    return pitchRow(`<p class="trade-hp-hint">${esc(t('trade.profile.loading'))}</p>`);
  }
  if (!meState.authenticated) {
    return pitchRow(`
      <a class="apply-discord-btn is-sm trade-hp-signin" href="/api/auth/discord/login?return=/trade">
        <span class="apply-discord-logo">${DISCORD_SVG}</span>
        <span class="apply-discord-label">${esc(t('trade.profile.signin'))}</span>
      </a>`);
  }
  if (!meState.eligibility?.linked) {
    return pitchRow(`<p class="trade-hp-hint">${esc(t('trade.profile.noWallet'))}</p>`, true);
  }
  const hp = meState.holderProfile || { enabled: false };
  if (!hp.enabled) {
    return pitchRow(`
      <button type="button" class="trade-send trade-hp-btn" data-act="hp-enable" ${hpBusy ? 'disabled' : ''}>
        ${esc(t(hpBusy ? 'trade.profile.working' : 'trade.profile.enable'))}</button>`, true);
  }
  const url = `/profile/${hp.slug}`;
  const nWallets = (hp.wallets || []).length || 1;
  return `
    <div class="trade-hp-strip">
      <span class="trade-hp-live"><span class="trade-hp-dot" aria-hidden="true"></span>${esc(t('trade.profile.live'))}</span>
      <a class="trade-hp-link" href="${esc(url)}">${esc(url)}</a>
      <button type="button" class="trade-send is-sm trade-hp-btn" data-act="copy" data-copy="${esc(location.origin + langHref(url))}">${esc(t('trade.profile.copy'))}</button>
      <button type="button" class="trade-hp-wtoggle ${hpWalletsOpen ? 'is-open' : ''}" data-act="hp-wallets" aria-expanded="${hpWalletsOpen}">
        ${esc(t('trade.profile.walletsBtn').replace('{n}', String(nWallets)))}
        <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
      <span class="trade-hp-strip-sep" aria-hidden="true"></span>
      <button type="button" class="apply-logout trade-hp-btn trade-hp-off" data-act="hp-disable" ${hpBusy ? 'disabled' : ''}>
        ${esc(t(hpBusy ? 'trade.profile.working' : 'trade.profile.disable'))}</button>
      ${disc}
    </div>
    ${err}
    ${hpWalletsOpen ? `<div class="trade-hp-wdrawer">${walletManagerHtml(hp)}</div>` : ''}`;
}

// The showcase-wallet list inside the popover. Each wallet shows its trust tier: the
// Highrise anchor is "Highrise-linked" until signed, "Verified" once signed (and can then
// carry a Verify prompt); standalone signed wallets are removable. Signing the anchor is
// now offered (it upgrades to Verified and persists the proof).
function walletManagerHtml(hp) {
  const wallets = hp.wallets || [];
  const connected = (account || '').toLowerCase();
  const rows = wallets.map(w => {
    const label = w.highriseLinked ? t('trade.profile.walletHighrise') : t('trade.profile.walletLinked');
    const badge = w.verified
      ? `<span class="trade-hp-wtag is-verified">${esc(t('trade.profile.tagVerified'))}</span>`
      : `<span class="trade-hp-wtag is-linked">${esc(t('trade.profile.tagLinked'))}</span>`;
    // A Verify button appears for an unverified wallet when it's the one currently connected.
    const canVerifyHere = !w.verified && connected && connected === w.wallet && eth();
    const action = w.verified && w.highriseLinked
      ? `<span class="trade-hp-wlock" title="${esc(t('trade.profile.walletLockedTip'))}" aria-label="${esc(t('trade.profile.walletLockedTip'))}">${ico('lock', 13)}</span>`
      : canVerifyHere
        ? `<button type="button" class="trade-hp-wverify" data-act="hp-link" ${hpLinkBusy ? 'disabled' : ''}>${esc(hpLinkBusy ? t('trade.profile.linkWorking') : t('trade.profile.verifyBtn'))}</button>`
        : w.highriseLinked
          ? `<span class="trade-hp-wlock" title="${esc(t('trade.profile.walletLockedTip'))}" aria-label="${esc(t('trade.profile.walletLockedTip'))}">${ico('lock', 13)}</span>`
          : `<button type="button" class="trade-hp-wx" data-act="hp-unlink" data-wallet="${esc(w.wallet)}" ${hpLinkBusy ? 'disabled' : ''} aria-label="${esc(t('trade.profile.walletRemove'))}">×</button>`;
    return `<li class="trade-hp-wrow">
      <span class="trade-hp-wsrc ${w.highriseLinked ? 'is-anchor' : ''}">${esc(label)}</span>
      ${badge}
      <code class="trade-hp-waddr">${esc(shortWallet(w.wallet))}</code>
      ${action}
    </li>`;
  }).join('');

  // Offer to verify/add the currently-connected MetaMask wallet when it isn't already listed
  // as verified. (If it's the unverified anchor, its own row shows the Verify button above.)
  const listed = connected && wallets.find(w => w.wallet === connected);
  let addRow = '';
  if (!eth() || !connected) {
    addRow = `<p class="trade-hp-whint">${esc(t('trade.profile.linkConnectHint'))}</p>`;
  } else if (listed && listed.verified) {
    addRow = `<p class="trade-hp-whint">${esc(t('trade.profile.linkAlready'))}</p>`;
  } else if (!listed) {
    addRow = `<button type="button" class="apply-btn-ghost is-sm trade-hp-btn trade-hp-linkbtn" data-act="hp-link" ${hpLinkBusy ? 'disabled' : ''}>
      ${esc(hpLinkBusy ? t('trade.profile.linkWorking') : t('trade.profile.linkBtn').replace('{addr}', shortWallet(connected)))}</button>`;
  } // else: the connected wallet is the unverified anchor — its row already offers Verify.

  return `<div class="trade-hp-wallets">
    <h5 class="trade-hp-wtitle">${esc(t('trade.profile.walletsTitle'))}</h5>
    <ul class="trade-hp-wlist">${rows}</ul>
    ${hpLinkError ? `<p class="trade-hp-err">${esc(t(hpLinkError))}</p>` : ''}
    ${addRow}
  </div>`;
}

// Repaint the nav pill + manage card in place (survives enable/disable, wallet
// link/unlink, and the /api/me fetch resolving) without re-rendering the whole panel.
function patchProfileCard() {
  const nav = root()?.querySelector('#trade-hp-nav');
  if (nav) nav.outerHTML = profileNavPillHtml();
  if (tradeTab !== 'profile') return;
  const card = root()?.querySelector('#trade-hp-manage');
  if (!card) return;
  const own = isOwnProfileView();
  card.hidden = !own;
  card.innerHTML = own ? profileManageInnerHtml() : '';
}

// Open the in-marketplace profile view. slug=null shows the signed-in member's own
// setup/manage state; a slug shows that member's public showcase (plus the manage card
// when it's your own). Keeps /profile/{slug} shareable: opening a profile pushes its
// canonical URL, so copy/share and refresh land on the same view.
export function openProfileView(slug, opts = {}) {
  setTradeTab('profile');
  profileViewSlug = (slug || '').toLowerCase() || null;
  hpLinkError = null;
  hpWalletsOpen = false;
  setFltSheet(false);
  openFacet = null;
  if (opts.updateUrl !== false) {
    const url = profileViewSlug ? `/profile/${profileViewSlug}` : '/trade';
    if (appPath() !== url) history[opts.replace ? 'replaceState' : 'pushState'](null, '', url);
  }
  // A shared /profile link (or an in-page profile jump) should land ON the profile —
  // the marketplace sits below the page hero, so ask the next render to scroll there.
  hpScrollPending = true;
  if (loadedOnce && root()) render();
}
// One-shot: render() consumes it (deep links render via loadMarketplace, not the
// openProfileView call above, so the flag has to survive until whichever comes first).
let hpScrollPending = false;

// Open a specific token's marketplace view (its buy/offer modal), switching the active
// collection if needed. Called from a profile tile's "view in market" — it leaves the
// profile view, lands on /trade?coll=…&token=… (shareable), and deep-links the modal.
export function openTokenInMarket(collKind, tokenId, opts = {}) {
  if (!loadedOnce) return;
  const tk = String(tokenId || '').trim();
  if (!/^\d{1,80}$/.test(tk)) return;
  // A profile tile is one asset in one collection, so this leaves the merged scope rather
  // than opening a Creature detail over a grid that is showing both.
  const switching = COLLECTIONS[collKind] && (collKind !== coll || browseAll);
  if (switching) {
    setBrowseAll(false);
    setColl(collKind);
    try { localStorage.setItem('hcc-trade-coll', coll); } catch { /* fine */ }
    tokenOffers = null;
    resetBrowseForView();
    resetSellerState();
    autoSwitchNetwork();
  }
  // From the profile view, the token detail opens as an OVERLAY — the profile stays put
  // behind it (URL included), so closing the modal lands you exactly where you were.
  // The modal is rendered on every tab, so no tab/view change is needed.
  if (tradeTab === 'profile') {
    if (switching) {
      loadListings(true);
      if (coll === 'creatures') loadCollOffers(); else if (coll === 'land') loadLandCollOffers();
    }
    openDeepLink(tk, { knownListed: opts.listed });
    return;
  }
  setTradeTab('buy');
  profileViewSlug = null;
  hpWalletsOpen = false;
  setFltSheet(false);
  openFacet = null;
  // A token we already know is UNLISTED isn't on the On-sale grid — showing that grid
  // behind its modal reads as "it dumped me into all the listed ones". Flip the backdrop
  // to the whole-collection scope so the item sits in context.
  if (opts.listed === false) flt.scope = 'all';
  history.pushState(null, '', `/trade?coll=${coll}&token=${encodeURIComponent(tk)}`);
  if (root()) render();
  loadListings(true);
  if (coll === 'creatures') loadCollOffers(); else if (coll === 'land') loadLandCollOffers();
  openDeepLink(tk, { knownListed: opts.listed });
}

// Leave the profile view (route change back to /trade, or the main nav Trade tab).
// URL is the caller's business — this only restores the browse content.
export function closeProfileView() {
  if (!loadedOnce || tradeTab !== 'profile') return;
  setTradeTab('buy');
  profileViewSlug = null;
  if (root()) render();
}

// --- The two money views (/trade/add-funds, /trade/cash-out) ---------------------------
// They follow the holder-profile precedent: a full view inside the marketplace panel that
// owns a real URL, reached from the wallet bar rather than from the five-tab control. The
// tab value IS the URL slug, so there is no name-to-path table anywhere to drift.

// Where the member was in the grid when they stepped away to move money. As a modal the
// browse grid stayed rendered underneath and "I was shopping, I topped up, I came back"
// was seamless; a view re-renders Browse from scratch, so the scroll has to be carried.
let fundsReturnY = null;

// The club's name as the shell declares it — document.title can't stand in, because on a
// stamped load it is already this view's own title. Same trick the codex pages use.
const SITE_TITLE = document.querySelector('meta[property="og:site_name"]')?.content
  || 'Highrise Creature Club';

// What each view calls itself. These are the strings the server stamps into the shell's
// <title> for the same paths, so a link opened cold and a tab reached by clicking read the
// same — which is the point of giving them addresses at all.
const TRADE_VIEW_TITLE = {
  buy:        () => t('nav.marketplace'),  // Buy answers at bare /trade, which is the market
  sell:       () => `${t('nav.marketplace')}: ${t('trade.tab.sell')}`,
  transfer:   () => `${t('nav.marketplace')}: ${t('trade.tab.transfer')}`,
  sales:      () => `${t('nav.marketplace')}: ${t('trade.tab.sales')}`,
  dashboard:  () => `${t('nav.marketplace')}: ${t('trade.tab.dashboard')}`,
  'add-funds': () => t('trade.topup.view.h'),
  'cash-out':  () => t('trade.cashout.view.h'),
};

// Name the browser tab after the view. Someone with three of these open should be able to
// tell Sell from Sales history without clicking through to find out. The fallback is the
// club's own name, read from the shell: document.title can't stand in for it, because on a
// stamped load it is already this view's title.
function syncTradeTitle(tab = tradeTab) {
  const label = TRADE_VIEW_TITLE[tab]?.();
  document.title = label ? `${label} · ${SITE_TITLE}` : SITE_TITLE;
}
/** Left the marketplace for another part of the site — give the shell its own name back. */
export function restoreTradeTitle() { document.title = SITE_TITLE; }

/** Tear down whichever money view is up, without navigating. Returns false if it declined. */
function leaveFundsState() {
  if (tradeTab === 'cash-out') return leaveCashOut();
  if (tradeTab === 'add-funds') return leaveAddFunds();
  return true;
}

/** Is a wallet signature outstanding in either flow? Then nothing may tear their state down. */
const fundsSigning = () => cashOutSigning() || addFundsSigning();

/**
 * Hand off to Guides › Marketplace › Cash out, landing on the element with `id`. Pure
 * navigation: pushState plus a synthetic popstate reuses app.js's own router (route() is
 * synchronous), so this needs no import and no reload.
 *
 * The scroll is done by hand (scrollTo, not scrollIntoView) because Chromium ignores
 * scroll-margin when the scrollIntoView target is a <details> element, which parks the
 * row's title under the sticky nav. The panel can also finish its layout AFTER the scroll
 * (the demo media replaces its placeholder late), so once things settle an instant
 * re-scroll corrects any drift.
 */
function gotoCashoutGuide(id) {
  if (onFundsView()) leaveFundsState();
  history.pushState(null, '', '/guides/marketplace/cashout');
  window.dispatchEvent(new PopStateEvent('popstate'));
  const scrollToEl = (el, behavior) => {
    const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
    window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - margin, behavior });
  };
  const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const first = document.getElementById(id);
  if (first) scrollToEl(first, smooth ? 'smooth' : 'instant');
  setTimeout(() => {
    const el = document.getElementById(id);
    if (!el) return;
    const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
    if (Math.abs(el.getBoundingClientRect().top - margin) > 24) scrollToEl(el, 'instant');
  }, 950);
}

/**
 * Open one of the money views. `opts.step` lets an entry point that has already stated its
 * intent skip the chooser. `opts.updateUrl === false` is for the router, which owns the
 * address bar itself and must not be fought over it.
 */
/**
 * Open one of the marketplace's tabs, and put its address in the bar. Shared by the tab
 * strip, by an in-page link to /trade/sales, and by the router on a cold load or a Back —
 * the router passes updateUrl:false because it is already standing on that URL.
 *
 * Leaving a money view or a profile is part of opening a tab, not a separate step: both own
 * addresses of their own that must not survive the move.
 */
export function openTradeTab(tab, opts = {}) {
  if (!TRADE_TAB_PATHS.has(tab)) return;
  const already = tradeTab === tab;
  if (tradeTab === 'profile') profileViewSlug = null;
  if (onFundsView() && !leaveFundsState()) return; // mid-signature — the move waits
  setTradeTab(tab);
  setFltSheet(false);
  openFacet = null; // browse + inventory share the popover state; don't carry it across
  syncTradeTitle(tab);
  // pushState, not replace: moving between tabs is navigation, and Back should walk it.
  if (opts.updateUrl !== false) {
    const url = tradeUrl(tab);
    if (appPath() + location.search !== url) history.pushState(null, '', url);
  } else {
    // The router is standing on this address, so it isn't ours to push — but it may not be
    // finished either: a ?token= deep link opens its modal from inside loadMarketplace,
    // which writes the URL before route() has said which view it belongs to. Reconciling
    // here (replaceState) keeps /trade/sales?token=… from collapsing to /trade?token=….
    syncTradeUrl();
  }
  if (!loadedOnce || !root()) return; // the panel paints itself on boot with this tab already set
  if (!already || opts.force) render();
  if (tab === 'sell' || tab === 'transfer') maybeLoadSeller();
  if (tab === 'dashboard') maybeLoadDashboard();
}

export function openFundsView(which, opts = {}) {
  if (!FUNDS_VIEWS.has(which)) return;
  // A money screen is the sort of thing people open in a second tab and come back to. With
  // every tab reading "Marketplace" they cannot find it again.
  syncTradeTitle(which);
  if (!onFundsView()) fundsReturnY = Math.round(window.scrollY || 0);
  setTradeTab(which);
  setFltSheet(false); openFacet = null; // no filter sheet hanging over a money screen
  if (which === 'cash-out') enterCashOut({ step: opts.step || 'intent' });
  else enterAddFunds({ step: opts.step || 'intent' });
  if (opts.updateUrl !== false && appPath() !== `/trade/${which}`) {
    history[opts.replace ? 'replaceState' : 'pushState'](null, '', `/trade/${which}`);
  }
  if (loadedOnce && root()) { render(); root().querySelector('.trade-command')?.scrollIntoView({ block: 'start' }); }
}

/**
 * Leave a money view for the market. Refuses while the wallet still has a prompt up: the
 * run functions re-check their own state after every await, so tearing it down mid-signature
 * would abandon a member who is still approving, with money moving and nothing tracking it.
 */
export function closeFundsView({ updateUrl = true } = {}) {
  if (!onFundsView()) return;
  if (!leaveFundsState()) return; // a signature is outstanding — stay put
  setTradeTab('buy');
  syncTradeTitle('buy');
  if (updateUrl && appPath().startsWith('/trade/')) history.pushState(null, '', tradeUrl('buy'));
  if (root()) render();
  if (fundsReturnY != null) {
    const y = fundsReturnY; fundsReturnY = null;
    requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'auto' }));
  }
}

/**
 * Called by app.js when the Marketplace nav tab is re-selected, and on a popstate back to
 * /trade. The URL is the caller's business there, so this only drops the view.
 */
/**
 * The Marketplace nav tab was clicked while a sub-view was up. That click means the front
 * door, so whatever was on screen — a money view, a profile, Sales history — gives way to
 * Buy. selectTab owns the URL for a nav click, so this one doesn't write it.
 */
export function exitTradeSubView() {
  if (!loadedOnce) return;
  if (onFundsView()) return; // exitFundsView already handled it (or declined, mid-signature)
  if (tradeTab === 'buy') return;
  openTradeTab('buy', { updateUrl: false });
}

export function exitFundsView() {
  if (!loadedOnce || !onFundsView()) return;
  if (!leaveFundsState()) return;
  setTradeTab('buy');
  syncTradeTitle('buy');
  if (root()) render();
}

// profile.js is rendered inside this panel but can't import us (module cycle), so its
// in-view navigation — the "true owner" link on the rental warning, the browse CTA on
// a 404 — arrives as custom events. Wired once.
let hpEventsWired = false;
function wireProfileEvents() {
  if (hpEventsWired) return; hpEventsWired = true;
  window.addEventListener('hcc:open-profile', e => {
    if (loadedOnce && e.detail?.slug) openProfileView(e.detail.slug);
  });
  window.addEventListener('hcc:browse-trade', () => {
    if (!loadedOnce) return;
    if (appPath().startsWith('/profile')) history.pushState(null, '', '/trade');
    setTradeTab('buy');
    profileViewSlug = null;
    render();
  });
  window.addEventListener('hcc:open-token', e => {
    if (e.detail?.tokenId) openTokenInMarket(e.detail.coll, e.detail.tokenId, { listed: e.detail.listed });
  });
}

function sellViewHtml() {
  if (!account || !onRightChain()) return walletGateHtml();
  const sellBusy = sellState && SELL_BUSY_PHASES.has(sellState.phase);
  const isLand = coll === 'land';
  normSellUnit();
  invFacets = computeInvFacets();
  // Workbench split: picker browses wide on the left, the action card (price + list)
  // stays put on the right. The price/duration inputs must stay inside the form
  // (handleSell reads them). LAND lists on OpenSea's Seaport (native ETH).
  const wb = `
    <div class="trade-workbench">
      <div class="trade-wb-main">
        <h4 class="trade-form-h">${esc(t(skey('trade.sell.h')))} ${tipHtml(skey('trade.sell.p'))}</h4>
        <div id="trade-pick-wrap">${sellPickerHtml()}</div>
      </div>
      <div class="trade-wb-side" id="trade-sell-side">${sellSideHtml()}</div>
    </div>`;
  // Same left filter sidebar + toolbar as Buy, once there's an inventory worth filtering.
  return invHasFilters()
    ? `<section class="trade-browse has-side">${invFilterSideHtml()}<div class="trade-main">${myListingsHtml()}${invToolbarHtml()}${wb}</div></section>`
    : `${myListingsHtml()}${wb}`;
}

// The Sell action column adapts to the selection: 0-or-1 Creatures keeps the familiar
// single-listing form (price + List for sale + instant-sell into an offer); 2+ switches to
// the mass-list panel (per-item prices + apply-to-all + a batch List button). One shared
// container so a pick just re-renders this side, never the picker (its scroll survives).
/**
 * Ask for a price guide, for one asset or for a whole picker's worth in a single call. The
 * server prices a hundred in a few milliseconds, so there is no reason to trickle them out
 * one request at a time.
 */
async function loadPriceGuide(tokenIds) {
  // Capped HERE, not only in the query below: every id in `want` is marked answered when the
  // reply lands, so one past the cap would be remembered as "nothing to say" without ever
  // having been asked about, and its panel would stay blank for the session.
  const want = [...new Set(tokenIds.map(String))]
    .filter(id => id && (!guideCache.has(id) || guideCache.get(id) === 'cold'))
    .slice(0, 100);
  if (!want.length) return;
  // A pick after the model was cold deserves a fresh ladder, not the exhausted one.
  if (want.some(id => guideCache.get(id) === 'cold')) guideTries = 0;
  for (const id of want) guideCache.set(id, 'busy');
  const rid = ++guideReq;
  const api = `/api/market/${coll === 'land' ? 'land' : 'creatures'}/price-guide`;
  const qs = want.slice(0, 100).map(id => `token=${encodeURIComponent(id)}`).join('&');
  try {
    const res = await fetch(`${api}?${qs}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('http ' + res.status);
    const data = await res.json();
    if (rid !== guideReq && coll !== guideCollAt(rid)) return;
    /* Only Browse and Sales set the ETH/USD rate, so someone who opens /trade/sell straight
       from a link has no rate and the workings below the estimates lose their dollars. This
       reply carries the same rate from the same place, so take it when nothing else has. */
    if (ethUsd == null && data.ethUsd != null) setEthUsd(data.ethUsd);
    /* "Not ready" is not "nothing to say", and the difference was invisible: a null cached
       here leaves an EMPTY guide box, which is display:none, and nothing ever asks again — so
       one unlucky moment (a deploy, a rate-limited upstream) silently cost the seller the
       whole panel for the rest of their session. Keep the spinner and try again instead. */
    if (data.indexing || data.unavailable) {
      for (const id of want) guideCache.delete(id);
      if (guideTries < GUIDE_MAX_TRIES) {
        guideTries++;
        clearTimeout(guideRetryTimer);
        guideRetryTimer = setTimeout(() => loadPriceGuide(want), GUIDE_RETRY_MS);
      } else {
        // Out of tries: say so plainly instead of vanishing. An empty panel is invisible, and
        // a seller cannot tell "nothing about this one moves the price" from "this is broken".
        for (const id of want) guideCache.set(id, 'cold');
      }
      patchPriceGuide();
      return;
    }
    guideTries = 0;
    for (const id of want) guideCache.set(id, data.guides?.[id] || null);
  } catch (err) {
    console.error('Price guide failed:', err);
    for (const id of want) guideCache.delete(id); // let a later pick try again
  }
  patchPriceGuide();
}
// The cache belongs to one collection; switching wipes it rather than pricing LAND off
// Creature comparables.
let guideColl = null;
function guideCollAt() { return guideColl; }
function resetPriceGuide() {
  guideCache = new Map(); guideReq++; guideColl = coll;
  guideTries = 0; clearTimeout(guideRetryTimer);
}

const guideNum = v => (v == null ? null : v < 0.01 ? v.toFixed(5) : v < 1 ? v.toFixed(4) : v.toFixed(3));

/** One suggestion tile: what it's for, the number, and a button that types it for you. */
function guideTileHtml(kind, eth, usd, cls) {
  const isUsdc = sellCurrency === 'usdc';
  if (isUsdc ? usd == null : !(eth > 0)) return '';
  // A USDC listing IS priced in dollars, so that's the headline. An ETH listing leads with
  // ETH and carries the reader's own currency underneath — blank when they read in ETH.
  const main = isUsdc
    ? (guideFiat(usd, true) || `$${Math.round(usd).toLocaleString()}`)
    : `${guideNum(eth)} ETH`;
  const fiat = isUsdc ? '' : guideFiat(usd);
  const sub = fiat ? `<span class="trade-guide-sub">${esc(fiat)}</span>` : '';
  const fill = isUsdc ? String(Math.round(usd * 100) / 100) : String(eth);
  return `<div class="trade-guide-tile ${cls}">
    <span class="trade-guide-k">${esc(t(`trade.guide.${kind}`))}</span>
    <span class="trade-guide-v">${esc(main)}</span>
    ${sub}
    <button type="button" class="trade-guide-use" data-act="guide-use" data-v="${esc(fill)}">${esc(t('trade.guide.use'))}</button>
  </div>`;
}

/** "3 days ago", "5 months ago" — a date means less here than a distance. */
function guideAgo(ts) {
  if (!ts) return '';
  const d = Math.max(0, Math.round((Date.now() - ts) / 86400000));
  if (d <= 1) return t('trade.guide.agoToday');
  if (d < 31) return t('trade.guide.agoDays').replace('{n}', d);
  if (d < 365) return t('trade.guide.agoMonths').replace('{n}', Math.round(d / 30));
  return t('trade.guide.agoYears').replace('{n}', (d / 365).toFixed(d < 730 ? 1 : 0));
}

/* --- The workings, in the seller's own money ---
   Every figure here is an ETH amount, because that is what a listing settles in. But a
   seller pricing in dollars cannot check a claim stated only in ETH, so each amount carries
   the currency they are actually thinking in: whatever they are typing prices in, else
   whatever they read the rest of the marketplace in, else dollars when the listing itself
   settles in dollars. Nothing at all when they asked for ETH and only ETH. */
function guideRefUnit() {
  if (sellCurrency === 'usdc') return 'usd';    // this listing IS priced in dollars
  if (sellUnit !== 'eth') return sellUnit;      // they are typing their price in this one
  return currency === 'eth' ? null : currency;  // else the marketplace-wide display currency
}

/**
 * One amount in the seller's own money. Takes DOLLARS, the one currency every figure here
 * can be stated in: the estimates carry today's rate from the server, and a past sale
 * carries the rate that applied the day it settled. `exact` drops the "about" sign, for a
 * dollar-settled listing price, which is not a conversion of anything.
 */
function guideFiat(usd, exact = false) {
  const unit = guideRefUnit();
  if (!unit || !(usd > 0)) return '';
  const fx = unit === 'usd' ? 1 : fxRates[unit];
  if (fx == null) return '';
  const val = usd * fx;
  const dp = val < 100 ? 2 : 0;  // cheap plots and trait floors live in the cents
  let money;
  try {
    money = new Intl.NumberFormat(undefined, { style: 'currency', currency: unit.toUpperCase(), maximumFractionDigits: dp }).format(val);
  } catch {
    money = `${val.toLocaleString(undefined, { maximumFractionDigits: dp })} ${unit.toUpperCase()}`;
  }
  return exact ? money : `≈ ${money}`;
}
const guideUsdNow = eth => (ethUsd != null && eth > 0 ? eth * ethUsd : null);

const guideMoney = eth => `${guideNum(eth)} ETH`;
/**
 * An ETH figure with the seller's own money beside it. Pass `usd` for an amount that is a
 * historical fact rather than a restatement: a past sale's dollars are the ones it was
 * really paid in, not what that ETH would fetch this morning.
 */
function guideMoneyHtml(eth, usd) {
  const main = esc(guideMoney(eth));
  const fx = guideFiat(usd === undefined ? guideUsdNow(eth) : usd);
  return fx ? `${main} <span class="trade-guide-fx">(${esc(fx)})</span>` : main;
}

/* Fills a line of copy whose slots carry markup of their own. Escaping the template first is
   safe (a placeholder holds no HTML), so every slot can bring its own currency span without
   the sentence around it having to be trusted. */
function guideFill(key, slots) {
  let out = esc(t(key));
  for (const [k, v] of Object.entries(slots)) out = out.split(`{${k}}`).join(v);
  return out;
}

/** Which sales this estimate rests on, said as a count of the RIGHT sales, not the feed. */
function guideBasisLine(c, b) {
  // A one-of-one has no set to be read from, and the line says that instead of counting
  // the Legendary sales its floor was borrowed from.
  if (b?.unique) {
    return t('trade.guide.basisUnique')
      .replace('{exists}', b.unique.exists.toLocaleString()).replace('{n}', b.unique.sold.toLocaleString());
  }
  // A set that sells often is read from its newest sales, and the line says so: "From 40
  // sales" would claim that was every sale there has been.
  const r = c.recent ? 'Recent' : '';
  if (c.kind === 'trait') {
    return t(`trade.guide.basisTrait${r}`).replace('{n}', c.n.toLocaleString()).replace('{trait}', c.label);
  }
  if (c.kind === 'tier') {
    return t(`trade.guide.basisTier${r}`).replace('{n}', c.n.toLocaleString()).replace('{tier}', c.label);
  }
  return t(`trade.guide.basisMarket${r}`).replace('{n}', c.n.toLocaleString());
}

/* The workings. Three short rows a seller can check against their own sense of the market:
   what comparable assets actually fetched, how often one changes hands, and what is sitting
   unsold right now. Someone who can see the evidence can decide how much to trust the number,
   which is the whole point of showing it. */
function guideEvidenceHtml(c, b) {
  const rows = [];
  /* This asset's own last sale comes first: it is what a seller looks for before anything
     else. A plain fact like the set's last sale below, so it wears the dollars of its day. */
  if (b?.own?.ts) {
    rows.push([t('trade.guide.evOwn'), guideFill('trade.guide.evLastV', {
      price: guideMoneyHtml(b.own.eth, b.own.usd ?? null), ago: esc(guideAgo(b.own.ts)),
    })]);
  }
  // A one-of-one: what the others went for, each a fact with its own date.
  if (b?.unique) {
    rows.push([t('trade.guide.evUnique'), b.unique.sales.length
      ? b.unique.sales.map(s => guideFill('trade.guide.evUniqueV', {
          name: esc(s.label || ''), price: guideMoneyHtml(s.eth, s.usd ?? null), ago: esc(guideAgo(s.ts)),
        })).join('<br>')
      : esc(t('trade.guide.evUniqueNone'))]);
    // Every row after this describes the tier the floor was borrowed from, and says so:
    // "last one sold" straight under the one-of-ones would read as one of them.
    if (c.label) rows.push([null, guideFill('trade.guide.evTierHead', { tier: esc(c.label) })]);
  }
  if (c.low != null && c.high != null) {
    rows.push([t('trade.guide.evSold'), guideFill('trade.guide.evSoldV', {
      low: guideMoneyHtml(c.low), typical: guideMoneyHtml(c.typical), high: guideMoneyHtml(c.high),
    })]);
  }
  if (c.lastTs) {
    // The one figure here that is not restated at today's market, so it wears the dollars it
    // was actually paid in. No rate for that day, no dollars: better silent than invented.
    rows.push([t('trade.guide.evLast'), guideFill('trade.guide.evLastV', {
      price: guideMoneyHtml(c.lastEth, c.lastUsd ?? null), ago: esc(guideAgo(c.lastTs)),
    })]);
  }
  if (c.sold12m != null) {
    let v = guideFill('trade.guide.evPace', { n: esc(c.sold12m.toLocaleString()) });
    if (c.exists) v += ' ' + guideFill('trade.guide.evPaceOf', { exists: esc(c.exists.toLocaleString()) });
    /* Only claim a pace when something actually sold in the year the row is about. The figure
       is measured over the trait's whole span, so beside "0 sold in the last year" it
       promised a sale every three weeks in a trait that has not traded since. */
    if (c.everyDays && c.sold12m) {
      v += ', ' + (c.everyDays === 1 ? esc(t('trade.guide.evPaceDay'))
        : guideFill('trade.guide.evPaceEvery', { days: esc(c.everyDays.toLocaleString()) }));
    }
    rows.push([t('trade.guide.evPaceK'), v + '.']);
  }
  rows.push([t('trade.guide.evShelf'), c.listed
    ? guideFill('trade.guide.evShelfV', {
        n: esc(c.listed.toLocaleString()),
        price: c.shelfFloor ? guideMoneyHtml(c.shelfFloor) : '?',
        days: esc(c.listedOldestDays ?? 0),
      })
    : esc(t('trade.guide.evShelfNone'))]);
  return rows.map(([k, v]) => k == null ? `<div class="trade-guide-ev-head">${v}</div>` : `<div class="trade-guide-ev">
    <span class="trade-guide-ev-k">${esc(k)}</span>
    <span class="trade-guide-ev-v">${v}</span></div>`).join('');
}

// The server's three confidence words. Checked before one becomes part of a class name or
// a copy key, so an unknown value shows nothing.
const GUIDE_CONF = new Set(['high', 'medium', 'low']);

/** How the three numbers were arrived at, in a sentence. */
function guideWhyHtml(b) {
  const bits = [];
  const c = b.comparables;
  if (b.from.kind === 'trait') {
    bits.push(guideFill('trade.guide.whyTrait', { trait: esc(b.from.label), x: esc(b.mult) }));
  } else if (b.from.kind === 'tier') {
    bits.push(guideFill('trade.guide.whyTier', { tier: esc(b.from.label), x: esc(b.mult) }));
  } else {
    bits.push(esc(t('trade.guide.whyMarket')));
    // The market has moved lately and the estimate went with it. Said as that, in percent,
    // never as a multiple of a tier that nearly every asset is in.
    const pct = b.drift > 0 ? Math.round(Math.abs(b.drift - 1) * 100) : 0;
    if (pct >= 1) bits.push(guideFill(b.drift < 1 ? 'trade.guide.whyDriftDown' : 'trade.guide.whyDriftUp', { pct: esc(pct) }));
  }
  if (b.liquidity.state === 'slow') {
    bits.push(guideFill('trade.guide.whySlow', {
      listed: esc(b.liquidity.listed),
      days: esc(b.liquidity.oldestDays ?? b.liquidity.ageDays ?? 0),
    }));
  } else if (b.liquidity.state === 'scarce') {
    bits.push(guideFill('trade.guide.whyScarce', { sold: esc(b.liquidity.sold12m) }));
  }
  if (b.floored) bits.push(esc(t('trade.guide.whyFloor')));
  if (b.unique) {
    // One number, and whose number it is: the tier's, offered as the least to ask.
    bits.push(guideFill('trade.guide.whyUnique', { tier: esc(b.tier || '') }));
  } else {
    if (b.rivalFloor) {
      bits.push(guideFill(b.rivalKind === 'trait' ? 'trade.guide.whyShelfTrait' : 'trade.guide.whyShelf',
        { price: guideMoneyHtml(b.rivalFloor) }));
    }
    if (b.patientShelf) bits.push(guideFill('trade.guide.whyPatientShelf', { price: guideMoneyHtml(b.patientShelf) }));
    if (c.n < 10) bits.push(guideFill('trade.guide.whyThin', { n: esc(c.n) }));
  }
  // Last, the one-word verdict from the head of the panel, with its reason.
  if (GUIDE_CONF.has(b.confidence)) bits.push(esc(t(`trade.guide.confWhy.${b.confidence}`)));
  return bits.join(' ');
}

function priceGuideHtml() {
  if (sellSel == null) return '';
  const g = guideCache.get(String(sellSel));
  if (g === 'busy' || g === undefined) {
    // The panel's own shape: its heading, then the three prices it is working out.
    return `<div class="trade-guide is-loading" id="trade-guide" role="status" aria-busy="true">
      <div class="trade-guide-head"><span class="trade-guide-eyebrow">${ico('chart', 12)}${esc(t('trade.guide.h'))}</span></div>
      <p class="sk-caption"><span class="sk-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>${esc(t('trade.guide.loading'))}</span></p>
      <div class="trade-guide-tiles" aria-hidden="true">${['is-quick', 'is-fair', 'is-patient'].map((c, n) => `
        <div class="trade-guide-tile ${c} is-sk">${sk('70%', 9, { i: n })}${sk('84%', 17, { i: n + 1 })}${sk('50%', 10, { i: n + 2 })}${sk('40px', 22, { i: n + 2, shape: 'pill' })}</div>`).join('')}</div>
    </div>`;
  }
  if (g === 'cold') return `<div class="trade-guide is-cold" id="trade-guide">${esc(t('trade.guide.cold'))}</div>`;
  if (!g) return `<div class="trade-guide" id="trade-guide"></div>`;
  const b = g.basis, c = b.comparables;
  // The banana border follows the confidence word, so the two can never disagree. A reply
  // from before the word existed falls back to the old count.
  const conf = GUIDE_CONF.has(b.confidence) ? b.confidence : null;
  const thin = (conf ? conf === 'low' : c.n < 10) ? ' is-thin' : '';
  const confChip = conf
    ? `<span class="trade-guide-conf is-${conf}">${esc(t(`trade.guide.conf.${conf}`))}</span>` : '';
  // A one-of-one gets one tile: the least to ask, and no quick or patient price beside it.
  const tiles = b.unique
    ? guideTileHtml('floor', g.fair, g.usd.fair, 'is-fair')
    : guideTileHtml('quick', g.quick, g.usd.quick, 'is-quick')
      + guideTileHtml('fair', g.fair, g.usd.fair, 'is-fair')
      + guideTileHtml('patient', g.patient, g.usd.patient, 'is-patient');
  return `<div class="trade-guide${thin}" id="trade-guide">
    <div class="trade-guide-head">
      <span class="trade-guide-eyebrow">${ico('chart', 12)}${esc(t('trade.guide.h'))}</span>
      <span class="trade-beta-chip is-mini">${esc(t('trade.guide.beta'))}</span>
      ${confChip}
    </div>
    <p class="trade-guide-note">${esc(guideBasisLine(c, b))}</p>
    <div class="trade-guide-tiles${b.unique ? ' is-one' : ''}">${tiles}</div>
    <details class="trade-guide-more">
      <summary>${esc(t('trade.guide.more'))}</summary>
      <div class="trade-guide-evs">${guideEvidenceHtml(c, b)}</div>
      <p class="trade-guide-why">${guideWhyHtml(b)}</p>
      <p class="trade-guide-method">${guideFill(b.unit === 'usd' ? 'trade.guide.method' : 'trade.guide.methodEth', {
        anchor: guideMoneyHtml(b.anchor),
        n: esc(b.anchorSales.toLocaleString()),
        days: esc(b.anchorDays),
      })} ${esc(t('trade.guide.vsSales'))}</p>
    </details>
    <p class="trade-guide-caveat">${esc(t(coll === 'land' ? 'trade.guide.caveatLand' : 'trade.guide.caveat'))}</p>
  </div>`;
}

function patchPriceGuide() {
  const el = root()?.querySelector('#trade-guide');
  if (!el) return;
  // Someone who opened the workings and then switched currency wants to read the same rows
  // in the new one, not hunt for the toggle again.
  const wasOpen = !!el.querySelector('.trade-guide-more[open]');
  el.outerHTML = priceGuideHtml();
  if (wasOpen) root()?.querySelector('#trade-guide .trade-guide-more')?.setAttribute('open', '');
}

// Every asset on the Sell picker, so one request covers whatever gets picked next.
function pickerTokenIds() {
  return [...(root()?.querySelectorAll('#trade-pick-wrap .trade-pick-tile') || [])]
    .map(el => el.dataset.token).filter(Boolean).slice(0, 100);
}

function sellSideHtml() {
  if (sellSet.size >= 2) return sellMassHtml();
  // After a batch finishes and every item cleared, keep the "Listed X of N" summary visible
  // above the (now empty) single panel until the next pick — otherwise the result flashes away.
  const banner = (massState && massState.kind === 'sell' && massState.phase === 'done')
    ? `<div class="trade-mass-summary" id="trade-mass-status">${massStatusHtml()}</div>` : '';
  return banner + sellSingleHtml();
}

// Segmented "settle in ETH ⟷ USDC" picker. USDC is dollar-pegged, so sellers who want to dodge
// the swings price directly in dollars. Creatures settle it on Immutable's orderbook in zkEVM
// USDC; LAND only gets the choice while our own book is up, because OpenSea's Ethereum book
// refuses every dollar token. See sellCurrencies().
function sellCurrencyPickerHtml() {
  const curs = sellCurrencies();
  if (curs.length < 2) return ''; // a one-option picker is a dead control, not a choice
  return `<div class="trade-field"><span>${esc(t('trade.sell.currency'))} ${tipHtml('trade.sell.currency.tip')}</span>
    <div class="seg trade-cur-seg" role="tablist" aria-label="${esc(t('trade.sell.currency'))}">
      ${curs.map(c => `<button type="button" role="tab" class="seg-btn ${sellCurrency === c ? 'is-active' : ''}"
        aria-selected="${sellCurrency === c}" data-act="sell-cur" data-cur="${c}">${esc(CUR_SYM[c])}</button>`).join('')}
    </div></div>`;
}

function sellSingleHtml() {
  const isLand = coll === 'land';
  const sellBusy = sellState && SELL_BUSY_PHASES.has(sellState.phase);
  const price = sellSel != null ? (sellPrices.get(String(sellSel)) || '') : '';
  const isUsdc = sellCurrency === 'usdc';
  // USDC is entered directly in dollars (no ETH/fiat unit conversion); ETH keeps the unit picker.
  return `
    <div id="trade-sell-selected">${sellSelectedHtml()}</div>
    <form class="trade-form" id="trade-sell-form" data-writes novalidate>
      ${sellCurrencyPickerHtml()}
      <label class="trade-field"><span>${esc(t('trade.sell.price'))}</span>
        <div class="trade-price-row">
          <input id="trade-sell-price" type="text" inputmode="decimal" value="${esc(price)}" placeholder="${esc(isUsdc ? '250' : (sellUnit === 'eth' ? t('trade.sell.price.ph') : t('trade.sell.price.phFiat')))}" autocomplete="off" />
          ${isUsdc
            ? `<span class="trade-price-unit trade-cur-fixed">USDC</span>`
            : `<select id="trade-sell-unit" class="seg-select trade-price-unit" aria-label="${esc(t('trade.sell.unitAria'))}" ${sellFiatReady() ? '' : 'disabled'}>${sellUnitOptions()}</select>`}
        </div>
        <span class="trade-price-conv" id="trade-price-conv">${esc(isUsdc ? '' : sellConvHtml(price))}</span></label>
      <div class="trade-sell-net" id="trade-sell-net">${sellSplitHtml(price)}</div>
      ${priceGuideHtml()}
      ${isLand ? sellDestPickerHtml() : ''}
      ${isLand ? landSellDurationHtml() : ''}
      <button class="trade-send" id="trade-sell-submit" type="submit" ${sellBusy || !sellSel ? 'disabled' : ''}>
        ${esc(t('trade.sell.btn'))} <span class="cta-arrow" aria-hidden="true">→</span></button>
      <div id="trade-sell-status" role="status" aria-live="polite">${sellStatusHtml()}</div>
    </form>
    <div id="trade-sell-instant">${isLand ? landInstantSellHtml() : instantSellHtml()}</div>`;
}

function patchSellSide() {
  const side = root()?.querySelector('#trade-sell-side');
  if (side) side.innerHTML = sellSideHtml();
  patchSellTiles();
  applyTradingPause();
}
// Toggle the picker tiles' selected state in place (never rebuilds the picker → scroll survives).
function patchSellTiles() {
  root()?.querySelectorAll('#trade-pick-wrap .trade-pick-tile').forEach(btn => {
    const on = sellSet.has(String(btn.dataset.token));
    btn.classList.toggle('is-sel', on);
    btn.setAttribute('aria-selected', String(on));
  });
  const bar = root()?.querySelector('#trade-pick-wrap .trade-pick-bar');
  if (bar) bar.outerHTML = pickBarHtml(sellSet);
}

// Sum of the picked items' typed prices, in the SELECTED currency's native units (ETH or
// dollars) — skips blanks/invalid. Drives the running "total" readout + the submit enable.
function massSellTotal() {
  let sum = 0;
  for (const it of pickedItems(sellSet)) {
    const pay = sellPricePayload(sellPrices.get(String(it.tokenId)) || '');
    if (pay.ok) sum += Number(pay.price); // pay.price is a STRING — coerce or it concatenates
  }
  return sum;
}
// The mass "total" line, currency-aware, and it names the same two numbers the single Sell
// form does. LAND: the typed total is what buyers pay and the seller keeps 6% less. Creatures:
// the typed total is what the seller keeps and buyers pay ~7% more, so the buyers' figure
// leads (matching the grid) with the seller's take beside it.
function massTotalLineHtml(total) {
  if (!(total > 0)) return '';
  const money = v => (sellCurrency === 'usdc' && coll !== 'land'
    ? `${v.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDC`
    : fmtEthFiat(v));
  if (coll === 'land') return t('trade.mass.sell.netTotal').replace('{x}', `<b>${esc(money(sellerAmt(total)))}</b>`);
  return t('trade.mass.sell.totalSplit')
    .replace('{x}', `<b>${esc(money(payerAmt(total)))}</b>`)
    .replace('{net}', `<b>${esc(money(total))}</b>`);
}

// Mass-list panel (2+ Creatures/parcels picked): a per-item price row for each, an
// apply-to-all quick-fill, a running total, and one batch List button. Prices persist in
// `sellPrices` so re-renders never wipe them.
function sellMassHtml() {
  const isLand = coll === 'land';
  const items = pickedItems(sellSet);
  const busy = massState && massState.phase === 'run';
  const isUsdc = sellCurrency === 'usdc';
  // Per-row unit label: dollars when listing in USDC, else the ETH/fiat display unit.
  const unit = isUsdc ? 'USDC' : sellUnit.toUpperCase();
  const rowPh = isUsdc ? '250' : (sellUnit === 'eth' ? '0.15' : '250');
  const total = massSellTotal();
  const totalLine = massTotalLineHtml(total);
  const rows = items.map(it => {
    const k = String(it.tokenId);
    const petName = petNameOf(it);
    const num = esc(petName || shortNameOf(it)); // name already carries "#1234"
    const pet = coll === 'land' ? petUrl(it) : null;
    const src = pet || it.image;
    const fb = pet && it.image ? ` data-fallback="${esc(it.image)}"` : '';
    const art = src ? `<img class="${pet ? 'is-pet' : ''}" src="${esc(src)}"${fb} alt="" loading="lazy" />`
      : `<div class="trade-tile-noimg" aria-hidden="true">${ico(isLand ? 'map' : 'paw', 40)}</div>`;
    return `<div class="trade-mass-row">
      <div class="trade-mass-thumb">${art}</div>
      <span class="trade-mass-num" title="${esc(it.name)}">${num}${petName ? `<small>${esc(shortNameOf(it))}</small>` : ''}</span>
      <div class="trade-mass-price">
        <input type="text" inputmode="decimal" class="trade-mass-price-in" data-token="${esc(k)}"
          value="${esc(sellPrices.get(k) || '')}" placeholder="${esc(rowPh)}" aria-label="${esc(t('trade.sell.price'))} ${num}" />
        <span class="trade-mass-unit ${isUsdc ? 'is-usdc' : ''}">${esc(unit)}</span>
      </div>
      <button type="button" class="trade-mass-rm" data-act="sell-pick" data-token="${esc(k)}" aria-label="${esc(t('trade.mass.remove'))}" title="${esc(t('trade.mass.remove'))}">×</button>
    </div>`;
  }).join('');
  return `
    <div class="trade-mass">
      <div class="trade-mass-head">
        <h4 class="trade-form-h">${esc(t(skey('trade.mass.sell.h')).replace('{n}', String(items.length)))}</h4>
        <button type="button" class="trade-flt-clearall" data-act="mass-clear">${esc(t('trade.mass.clear'))}</button>
      </div>
      ${sellCurrencyPickerHtml()}
      <div class="trade-mass-applyall">
        <input id="trade-mass-all-price" type="text" inputmode="decimal" placeholder="${esc(t('trade.mass.applyPh'))}" autocomplete="off" aria-label="${esc(t('trade.mass.applyAll'))}" />
        ${isUsdc
          ? `<span class="trade-price-unit trade-cur-fixed">USDC</span>`
          : `<select id="trade-sell-unit" class="seg-select trade-price-unit" aria-label="${esc(t('trade.sell.unitAria'))}" ${sellFiatReady() ? '' : 'disabled'}>${sellUnitOptions()}</select>`}
        <button type="button" class="apply-btn-ghost" data-act="mass-apply-all">${esc(t('trade.mass.apply'))}</button>
      </div>
      ${isLand ? `<div class="trade-mass-dur">${sellDestPickerHtml(items.length)}${landSellDurationHtml()}</div>` : ''}
      <form class="trade-form" id="trade-mass-sell-form" data-writes novalidate>
        <div class="trade-mass-rows">${rows}</div>
        ${totalLine ? `<div class="trade-mass-total">${totalLine}</div>` : ''}
        <button class="trade-send" id="trade-mass-submit" type="submit" ${busy || total <= 0 ? 'disabled' : ''}>
          ${esc(t('trade.mass.sell.btn').replace('{n}', String(items.length)))} <span class="cta-arrow" aria-hidden="true">→</span></button>
        <div id="trade-mass-status" role="status" aria-live="polite">${massStatusHtml()}</div>
      </form>
    </div>`;
}

// Batch-run progress/summary, shared by mass-list and mass-transfer. Fields:
// { kind:'sell'|'transfer', total, i (1-based item in flight), ok, failed:[], phase, msg }.
function massStatusHtml() {
  const m = massState;
  if (!m) return '';
  if (m.phase === 'run') {
    const step = t(`trade.mass.${m.kind}.progress`).replace('{i}', String(m.i)).replace('{n}', String(m.total));
    return `<div class="trade-status is-info"><span class="trade-mini-spin" aria-hidden="true"></span><span>${esc(step)}${m.failed.length ? ` · ${esc(t('trade.mass.failedSoFar').replace('{f}', String(m.failed.length)))}` : ''}</span></div>`;
  }
  if (m.phase === 'error') {
    return `<div class="trade-status is-error"><span aria-hidden="true">${ico('alert', 17)}</span><span>${esc(m.msg)}${errDetailHtml(m)}</span></div>`;
  }
  if (m.phase === 'done') {
    const okMsg = t(`trade.mass.${m.kind}.done`).replace('{ok}', String(m.ok)).replace('{n}', String(m.total));
    const failMsg = m.failed.length ? ` ${t('trade.mass.doneFailed').replace('{f}', String(m.failed.length))}` : '';
    return `<div class="trade-status ${m.failed.length ? 'is-warn' : 'is-ok'}"><span aria-hidden="true">${m.failed.length ? ico('alert', 17) : ico('check', 17)}</span><span>${esc(okMsg)}${esc(failMsg)}${m.failed.length ? errDetailHtml(m) : ''}</span></div>`;
  }
  return '';
}
function patchMassStatus() {
  const el = root()?.querySelector('#trade-mass-status');
  if (el) el.innerHTML = massStatusHtml();
  const btn = root()?.querySelector('#trade-mass-submit');
  const total = massSellTotal();
  if (btn) btn.disabled = !!(massState && massState.phase === 'run') || total <= 0 || tradingPaused();
}

// LAND listing length (Seaport startTime→endTime). A short expiry means abandoned test
// listings self-clear; the seller can still cancel early on-chain via "My listings".
// Where the listing goes. Three real choices, and the difference between them is money, so
// each option says what it costs rather than naming a venue and leaving the seller to guess.
// Hidden when there is nothing to choose: no house book, or a USDC price (which only the
// house book settles, so the answer is already decided).
//
// `count` is how many parcels this applies to — the single Sell form passes nothing, the
// mass lister passes its batch size. It changes the note, because the thing a seller most
// needs to know before starting is how many times the wallet is going to ask them, and
// "two signatures" for a batch of twelve would be off by twenty-two.
function sellDestPickerHtml(count = 1) {
  if (coll !== 'land' || !landBookOn || sellCurrency === 'usdc') return '';
  const opts = [
    ['both', 'trade.sell.dest.both'],
    ['book', 'trade.sell.dest.book'],
    ['opensea', 'trade.sell.dest.opensea'],
  ];
  const many = count > 1;
  const note = t(`trade.sell.dest.${sellDest}.note${many ? '.many' : ''}`)
    .replace('{n}', String(count))
    .replace('{sigs}', String(count * (sellDest === 'both' ? 2 : 1)));
  return `<div class="trade-field trade-dest-field"><span>${esc(t(many ? 'trade.sell.dest.many' : 'trade.sell.dest'))} ${tipHtml('trade.sell.dest.tip')}</span>
    <div class="seg trade-dest-seg" role="tablist" aria-label="${esc(t('trade.sell.dest'))}">
      ${opts.map(([v, k]) => `<button type="button" role="tab" class="seg-btn ${sellDest === v ? 'is-active' : ''}"
        aria-selected="${sellDest === v}" data-act="sell-dest" data-dest="${v}">${esc(t(k))}</button>`).join('')}
    </div>
    <span class="trade-dest-note">${esc(note)}</span></div>`;
}

function landSellDurationHtml(id = 'trade-sell-duration') {
  return `<label class="trade-field"><span>${esc(t('trade.sell.duration'))}</span>
    <select id="${esc(id)}">
      ${[1, 3, 7, 14, 30].map(d => `<option value="${d}" ${d === 7 ? 'selected' : ''}>${esc(t('trade.sell.days').replace('{n}', String(d)))}</option>`).join('')}
    </select></label>`;
}

// The typed price as a plain number in the LISTING's own currency. USDC is typed straight in
// dollars; an ETH listing may be typed in a fiat unit and has to be converted first — the
// first version of the LAND hint skipped that and printed the raw "290" from a BRL box as
// "272.6 ETH".
function sellSplitAmount(raw) {
  if (coll !== 'land' && sellCurrency === 'usdc') return { amount: String(raw ?? '').trim().replace(',', '.'), currency: 'usdc' };
  return { amount: sellEthFromInput(raw), currency: 'eth' };
}

// The live line under a price box, saying what the OTHER side of the trade sees.
//
// The two collections put their fees on opposite sides of the price, so this says opposite
// things. On LAND the seller types what a buyer pays and OpenSea's 1% + the 5% royalty come
// out of it, so quote what they'll keep. On Creatures the seller types what they KEEP and the
// 5% royalty + Immutable's 2% ride on top, so quote what a buyer will pay: that is the figure
// the browse grid shows, and a seller who has never seen it reads their own listing as
// mispriced. Both are estimates from a rate; the exact split is in the order the wallet shows
// on sign. fmtEth/fmtListingAmt supply the unit — don't add a second one.
function sellSplitHtml(raw) {
  const { amount, currency: curKey } = sellSplitAmount(raw);
  const p = parseFloat(String(amount).replace(',', '.'));
  const isLand = coll === 'land';
  if (!(p > 0)) {
    const key = !isLand ? 'trade.sell.feeNote.creature'
      : effectiveSellDest() === 'book' ? 'trade.sell.feeNote.book'
      : 'trade.sell.feeNote';
    return `<span class="trade-sell-net-hint">${esc(t(key).replace('{pct}', feePctStr()))}</span>`;
  }
  const body = isLand
    ? t('trade.sell.netNote').replace('{net}', `<b>${esc(fmtEth(sellerAmt(p)))}</b>`).replace('{fee}', feePctStr())
    : t('trade.sell.payerNote')
        .replace('{x}', `<b>${esc(fmtListingAmt({ currency: curKey, totalAmt: payerAmt(p) }))}</b>`)
        .replace('{pct}', feePctStr());
  return `<span class="trade-sell-net-hint">${body}</span>`;
}

// Picker of transferable Creatures (owned minus actively listed — transferring a
// listed Creature would leave a phantom listing behind).
function transferPickerHtml() {
  if (owned === null) return pickerLoadingHtml();
  const base = invBase();
  const hiddenNote = owned.length > base.length
    ? `<p class="trade-form-p">${esc(t(skey('trade.transfer.listedNote')))}</p>` : '';
  if (!base.length) return `<p class="trade-form-p">${esc(t(skey('trade.transfer.none')))}</p>${hiddenNote}`;
  const transferable = invFilteredItems();
  if (!transferable.length) return `<p class="trade-form-p">${esc(t('trade.filter.invNone'))} <button type="button" class="trade-flt-clearall" data-act="inv-clear">${esc(t('trade.filter.clear'))}</button></p>${hiddenNote}`;
  return `${pickBarHtml(transferSet)}
    <div class="trade-pick" role="listbox" aria-multiselectable="true" aria-label="${esc(t(skey('trade.transfer.pick')))}">
      ${transferable.map(o => pickTileHtml(o, 'transfer-pick', transferSet)).join('')}
    </div>${hiddenNote}`;
}

// Live recipient assessment rendering. Hard blocks (bad checksum / protocol contract)
// kill the Send button; a never-used address demands an explicit confirmation.
function transferCheckHtml() {
  const c = transferCheck;
  if (!c) return '';
  if (c === 'loading') return `<div class="trade-check-row is-info"><span class="trade-mini-spin" aria-hidden="true"></span><span>${esc(t(skey('trade.check.checking')))}</span></div>`;
  if (!c.valid) {
    const KEY = { checksum: 'trade.check.checksumBad', protocol: 'trade.check.protocol', format: 'trade.err.badAddr' };
    return `<div class="trade-check-row is-err"><span aria-hidden="true">${ico('block', 15)}</span><span>${esc(t(skey(KEY[c.reason] || 'trade.err.badAddr')))}</span></div>`;
  }
  // Best case: it's another of the user's own connected accounts — proven by the
  // wallet itself, no warning needed at all.
  if (c.connectedOwn) {
    return `<div class="trade-check-row is-ok"><span aria-hidden="true">${ico('check', 15)}</span><span>${esc(t('trade.check.ownAccount'))}</span></div>`;
  }
  const rows = [];
  if (c.checksum === 'ok') rows.push(`<div class="trade-check-row is-ok"><span aria-hidden="true">${ico('check', 15)}</span><span>${esc(t('trade.check.checksumOk'))}</span></div>`);
  if (c.active) {
    rows.push(`<div class="trade-check-row is-ok"><span aria-hidden="true">${ico('check', 15)}</span><span>${esc(t(skey('trade.check.active')))}</span></div>`);
    if (c.creatures > 0) rows.push(`<div class="trade-check-row is-ok"><span aria-hidden="true">${ico('check', 15)}</span><span>${esc(t(skey('trade.check.holds')).replace('{n}', String(c.creatures)))}</span></div>`);
    if (c.contract) rows.push(`<div class="trade-check-row is-warn"><span aria-hidden="true">${ico('alert', 15)}</span><span>${esc(t('trade.check.contract'))}</span></div>`);
  } else {
    // Calm info tone, not an alarm — a fresh wallet is normal; the diligence is the
    // ten-second visual match. The hard "why" lives behind the ⓘ for the curious.
    rows.push(`<div class="trade-check-row is-info"><span aria-hidden="true">${ico('search', 15)}</span><span>${esc(t(skey(c.activityKnown ? 'trade.check.fresh' : 'trade.check.unknown')))} ${tipHtml('trade.check.fresh.tip')}</span></div>`);
    // Spaced-out copy of the typed address so the visual match is actually
    // humanly doable against what the recipient's wallet shows.
    const chunked = c.addr ? `${c.addr.slice(0, 2)} ${c.addr.slice(2).match(/.{1,4}/g).join(' ')}` : '';
    if (chunked) {
      rows.push(`<div class="trade-check-compare"><span>${esc(t('trade.check.compare'))}</span><code>${esc(chunked)}</code></div>`);
    }
    rows.push(`
      <label class="trade-ack">
        <input type="checkbox" id="trade-transfer-ack" ${transferAck ? 'checked' : ''} />
        <span>${esc(t('trade.check.freshAck'))}</span>
      </label>`);
  }
  return rows.join('');
}

// Send only when: a Creature is picked, the address passed every hard check, and any
// soft warning has been explicitly acknowledged.
function transferSendAllowed() {
  const c = transferCheck;
  const running = massState && massState.kind === 'transfer' && massState.phase === 'run';
  const recipientOk = !running && c && c !== 'loading' && c.valid && (c.active || transferAck);
  if (xferMode === 'coin') {
    const busy = xferSendState && (xferSendState.phase === 'send' || xferSendState.phase === 'wait');
    return !!recipientOk && !busy && xferNetAck && xferAmountWei() != null;
  }
  return transferSet.size >= 1 && !!recipientOk;
}

// The typed amount in the selected coin's base units, or null when it's unparseable, zero,
// or more than the wallet can actually send.
function xferAmountWei() {
  const coin = xferCoinDef();
  const units = parseUnits(xferAmount, coin.dec);
  if (units == null) return null;
  const max = xferMaxWei();
  if (max != null && units > max) return null;
  return units;
}
// The most this wallet can send of the selected coin. The native coin has to keep back its
// own fee; an ERC-20 pays that fee in the native coin, so its whole balance is sendable.
function xferMaxWei() {
  const coin = xferCoinDef();
  const bal = xferBals[coin.key];
  if (bal == null) return null;
  if (!coin.native) return bal;
  const max = bal - nativeReserveWei();
  return max > 0n ? max : 0n;
}

function transferViewHtml() {
  if (!account || !onRightChain()) return walletGateHtml();
  invFacets = computeInvFacets();
  // The balances belong to one wallet on one chain; a switch of either invalidates them.
  if (xferMode === 'coin' && xferBalsFor !== `${account}|${coll}`) refreshXferBalances();

  // Same workbench split as Sell, in BOTH modes. Money mode used to drop the picker and the
  // whole filter rail with it, which read as the page breaking rather than as a mode change:
  // only the action column should swap. Recipient input, check rows, send button and status
  // must all stay inside the form — handleTransferSubmit queries them through it.
  const wb = `
    <div class="trade-workbench">
      <div class="trade-wb-main">
        <div id="trade-xfer-head">${transferHeadHtml()}</div>
        <div id="trade-pick-wrap">${transferPickerHtml()}</div>
      </div>
      <div class="trade-wb-side" id="trade-transfer-side">${transferSideHtml()}</div>
    </div>`;
  // Same left filter sidebar + toolbar as Buy, once there's an inventory worth filtering.
  return invHasFilters()
    ? `<section class="trade-browse has-side">${invFilterSideHtml()}<div class="trade-main">${invToolbarHtml()}${wb}</div></section>`
    : wb;
}

// The heading above the picker. It's all that changes in the main column between modes, so
// it sits in its own slot and a mode switch repaints only this — the grid keeps its scroll
// position and the filter rail never flickers.
function transferHeadHtml() {
  if (xferMode !== 'coin') {
    return `<h4 class="trade-form-h">${esc(t(skey('trade.transfer.h')))} ${tipHtml(skey('trade.transfer.p'))}</h4>
      <span class="trade-field-label">${esc(t(skey('trade.transfer.pick')))}</span>`;
  }
  return `<h4 class="trade-form-h">${esc(t(skey('trade.xfer.imx.h')))} ${tipHtml(skey('trade.xfer.imx.p'))}</h4>
    <div class="trade-imx-explain${coll === 'land' ? ' is-l1' : ''}">
      <span class="trade-imx-explain-ic" aria-hidden="true">${ico('fuel', 17)}</span>
      <div>
        <b>${esc(t(skey('trade.xfer.imx.what.h')))}</b>
        <p>${esc(t(skey('trade.xfer.imx.what.p')))}</p>
      </div>
    </div>
    <span class="trade-field-label">${esc(t(skey('trade.xfer.inv.label')))} ${tipHtml(skey('trade.xfer.inv.tip'))}</span>`;
}
function patchTransferHead() {
  const el = root()?.querySelector('#trade-xfer-head');
  if (el) el.innerHTML = transferHeadHtml();
}

// Creatures | Money on zkEVM, LAND | Money on Ethereum. Both collections carry both modes;
// only the left label and the coins behind it change.
function xferModeSegHtml() {
  const opt = (v, label) => `
    <button type="button" role="tab" class="seg-btn ${xferMode === v ? 'is-active' : ''}"
      aria-selected="${xferMode === v}" data-act="xfer-mode" data-mode="${v}">${esc(t(label))}</button>`;
  return `<div class="trade-seg trade-xfer-seg" role="tablist" aria-label="${esc(t('trade.xfer.mode.aria'))}">
    ${opt('items', skey('trade.xfer.mode.items'))}${opt('coin', 'trade.xfer.mode.coin')}
  </div>`;
}

// The amount card that stands in for the picked-items strip when sending money.
function transferCoinCardHtml() {
  const st = xferSendState;
  if (st && st.phase === 'done') {
    // Offer the way back to the amount box — otherwise a second send means toggling modes.
    return `<div class="trade-imx-card is-done">
      <span class="trade-imx-ic" aria-hidden="true">${ico('check', 13)}</span>
      <div><b>${esc(t('trade.xfer.imx.sent.h').replace('{x}', fmtCoinUnits(st.amount, xferCoins()[st.sym?.toLowerCase()] || xferCoinDef())))}</b>
      <span>${esc(t(skey('trade.xfer.imx.sent.p')))}</span></div>
      <button class="apply-btn-ghost trade-imx-again" data-act="imx-again" type="button">${esc(t('trade.xfer.imx.again'))}</button>
    </div>`;
  }
  const l1 = coll === 'land';
  const coin = xferCoinDef();
  const max = xferMaxWei();
  const bal = xferBals[coin.key];
  const balTxt = bal == null
    ? `<span class="trade-mini-spin" aria-hidden="true"></span> ${esc(t('trade.cashout.move.balLoading'))}`
    : esc(t('trade.xfer.imx.bal').replace('{x}', fmtCoinUnits(bal, coin)));
  const typed = String(xferAmount ?? '').trim();
  // Balance on each chip, so picking a coin is an informed choice rather than a guess.
  const coins = xferCoins();
  const sel = xferCoinKey();
  const chips = xferCoinOrder().map(k => {
    const c = coins[k];
    const b = xferBals[k];
    const on = sel === k;
    return `<button type="button" class="trade-coin-chip${on ? ' is-on' : ''}" data-act="xfer-coin" data-coin="${k}"
      role="tab" aria-selected="${on}">
      <span class="trade-coin-sym">${esc(c.sym)}</span>
      <span class="trade-coin-bal">${b == null ? '…' : esc(fmtCoinUnits(b, c).replace(' ' + c.sym, ''))}</span>
    </button>`;
  }).join('');
  // WETH is the one coin here nobody meant to hold: it arrives from a LAND sale or an
  // accepted offer, and most exchanges won't credit a WETH deposit. Unwrapping is 1:1 and
  // costs only gas, so offer it right where they're about to send the wrong token.
  const wethBal = l1 ? xferBals.weth : null;
  const unwrap = l1 && coin.key === 'weth' && wethBal != null && wethBal > 0n
    ? `<div class="trade-coin-unwrap">
        <p>${esc(t('trade.xfer.coin.weth.note'))}</p>
        <button type="button" class="apply-btn-ghost" data-act="unwrap-weth">${esc(t('trade.xfer.coin.weth.btn'))}</button>
        ${unwrapStatusHtml()}
      </div>`
    : '';
  return `<div class="trade-imx-card${l1 ? ' is-l1' : ''}">
    <div class="trade-coin-net">
      <img src="${l1 ? '/img/brands/eth.png' : '/img/brands/immutable.png'}" alt="" width="18" height="18" />
      <span>${esc(t(skey('trade.xfer.coin.network')))}</span>
    </div>
    <div class="trade-coin-chips" role="tablist" aria-label="${esc(t('trade.xfer.coin.aria'))}">${chips}</div>
    ${unwrap}
    <label class="trade-cashout-amtlbl" for="trade-imx-amt">${esc(t('trade.xfer.imx.amount'))}</label>
    <div class="trade-cashout-amtrow">
      <input id="trade-imx-amt" class="trade-cashout-amt" type="text" inputmode="decimal" autocomplete="off"
        spellcheck="false" value="${esc(typed)}" placeholder="0.0" />
      <span class="trade-cashout-unit" aria-hidden="true">${esc(coin.sym)}</span>
      <button class="trade-cashout-max" data-act="imx-max" type="button" ${max && max > 0n ? '' : 'disabled'}>${esc(t('trade.cashout.move.max'))}</button>
    </div>
    <p class="trade-cashout-balline">${balTxt}</p>
    <div id="trade-imx-warn">${coinAmountWarnHtml()}</div>
    <p class="trade-funds-foot">${esc(t(skey(coin.native ? 'trade.xfer.imx.reserve' : 'trade.xfer.coin.gasNote')))}</p>
  </div>`;
}

// An amount over the sendable max is the one error worth naming inline; everything else
// just leaves the Send button off. Lives in its own slot so a keystroke can repaint the
// warning without rebuilding the input (which would drop focus and the caret).
function coinAmountWarnHtml() {
  const coin = xferCoinDef();
  const max = xferMaxWei();
  const typed = String(xferAmount ?? '').trim();
  // The native coin pays for its own send, so a wallet at or under the reserve has a Max of
  // zero and no amount it can type. Without this the member gets a dead Send button and no
  // reason for it — every OTHER coin says why, so this one does too. The way out differs by
  // chain: on zkEVM the gas panel can bridge (or gift) IMX, on Ethereum the answer is more
  // ETH, which means the card on-ramp that already delivers straight to mainnet.
  if (coin.native && max != null && max === 0n && xferBals[coin.key] != null) {
    return `<div class="trade-status is-error">
      <span aria-hidden="true">${ico('fuel', 17)}</span>
      <span>${esc(t(skey('trade.xfer.imx.err.noGas')))}</span>
      ${coll === 'land'
        ? `<button type="button" class="trade-flt-clearall" data-act="onramp" data-chain="ethereum" data-token="ETH" data-fiat="25">${esc(t('trade.xfer.imx.err.noGas.btn.land'))}</button>`
        : `<button type="button" class="trade-flt-clearall" data-act="xfer-gas">${esc(t('trade.xfer.imx.err.noGas.btn'))}</button>`}
    </div>`;
  }
  if (!typed || max == null || !/^[\d.,]+$/.test(typed) || xferAmountWei() != null) return '';
  return `<div class="trade-status is-error"><span aria-hidden="true">${ico('alert', 17)}</span><span>${esc(t('trade.xfer.imx.err.over').replace('{x}', fmtCoinUnits(max, coin)))}</span></div>`;
}

// Keystroke-level repaint: the warning slot and the Send button only.
function patchCoinAmountUi() {
  const r = root();
  const warn = r?.querySelector('#trade-imx-warn');
  if (warn) warn.innerHTML = coinAmountWarnHtml();
  const btn = r?.querySelector('#trade-transfer-form #trade-send');
  if (btn) btn.disabled = !transferSendAllowed();
}

// The Transfer action column: a strip of the picked Creatures (any number), one shared
// recipient + safety check, and a count-aware Send button. One item behaves exactly like
// the old single transfer; 2+ runs the batch (one confirmation each). Recipient stays put.
function transferSideHtml() {
  // Normally the input value is preserved by patchTransferSide rather than re-seeded here.
  // The exception is a view restored after Discord sign-in: nobody has typed it yet, so
  // every render has to carry it until they do — a full render() (the seller inventory
  // finishing, say) rebuilds this column and would otherwise blank it. The input handler
  // drops pendingRecipient the moment they type, so this can't fight a real edit.
  const to = pendingRecipient || '';
  if (pendingRecipient && !transferCheck) queueTransferCheck(pendingRecipient);
  const n = transferSet.size;
  const money = xferMode === 'coin';
  const label = money
    ? t('trade.xfer.imx.btn')
    : n >= 2 ? t('trade.mass.transfer.btn').replace('{n}', String(n)) : t(skey('trade.transfer.btn'));
  const statusInner = money
    ? coinSendStatusHtml()
    : (massState && massState.kind === 'transfer' ? massStatusHtml() : '');
  return `
    ${xferModeSegHtml()}
    <div id="trade-transfer-selected">${money ? transferCoinCardHtml() : transferSelectedHtml()}</div>
    <form class="trade-form" id="trade-transfer-form" novalidate>
      <label class="trade-field"><span>${esc(t(skey('trade.field.recipient')))}</span>
        <input id="trade-to" type="text" value="${esc(to)}" placeholder="0x…" autocomplete="off" spellcheck="false" /></label>
      <div id="trade-to-check" aria-live="polite">${transferCheckHtml()}</div>
      ${money ? xferNetAckHtml() : ''}
      <button class="trade-send" id="trade-send" type="submit" ${transferSendAllowed() ? '' : 'disabled'}>${esc(label)} <span class="cta-arrow" aria-hidden="true">→</span></button>
      <div class="trade-status" id="trade-status" role="status" aria-live="polite">${statusInner}</div>
    </form>`;
}

// The network confirmation. Deliberately not a passive notice: sending bridged zkEVM ETH or
// USDC to an exchange deposit address that only watches Ethereum mainnet is the one mistake
// here that costs real money and cannot be undone, so it takes a tick, every time.
function xferNetAckHtml() {
  const coin = xferCoinDef();
  // WETH gets its own line: it's the one token here an exchange will usually reject outright,
  // whatever network it arrives on.
  const body = coin.key === 'weth' ? 'trade.xfer.coin.ack.p.weth' : skey('trade.xfer.coin.ack.p');
  return `<label class="trade-net-ack${coll === 'land' ? ' is-l1' : ''}${xferNetAck ? ' is-on' : ''}">
    <input type="checkbox" data-act="xfer-net-ack" ${xferNetAck ? 'checked' : ''} />
    <span>
      <b>${esc(t(skey('trade.xfer.coin.ack.h')).replace('{c}', coin.sym))}</b>
      ${esc(t(body).replace('{c}', coin.sym))}
    </span>
  </label>`;
}

// Status line for a money send. Mirrors the NFT transfer's states so the column reads the
// same whichever mode you're in. A hash we already have goes out as a link on every state
// that isn't finished: a send left in the mempool is exactly when someone needs to look.
function coinSendStatusHtml() {
  const st = xferSendState;
  if (!st) return '';
  const link = st.hash
    ? ` <a href="${esc(txExplorerUrl(st.hash))}" target="_blank" rel="noopener">${esc(t('trade.status.view'))} ${ico('external', 12)}</a>`
    : '';
  if (st.phase === 'error') return `<div class="trade-status is-error"><span aria-hidden="true">${ico('alert', 17)}</span><span>${esc(st.msg)}${link}${errDetailHtml(st)}</span></div>`;
  if (st.phase === 'done') return `<div class="trade-status is-ok"><span aria-hidden="true">${ico('check', 17)}</span><span>${esc(t(skey('trade.xfer.imx.sent.p')))}${link}</span></div>`;
  const key = st.phase === 'send' ? 'trade.xfer.imx.confirm' : skey('trade.xfer.imx.sending');
  return `<div class="trade-status is-info"><span class="trade-mini-spin" aria-hidden="true"></span><span>${esc(t(key))}${link}</span></div>`;
}

// Strip of picked-to-transfer items (thumb + number + remove ×), or a prompt when empty —
// the mirror of the Sell selection card, so it's always clear WHAT is about to be sent.
function transferSelectedHtml() {
  const items = pickedItems(transferSet);
  if (!items.length) {
    return `<div class="trade-sell-selected is-empty">
      <span class="trade-sell-sel-ph" aria-hidden="true">${ico('box', 20)}</span>
      <p>${esc(t(skey('trade.transfer.selectPrompt')))}</p>
    </div>`;
  }
  const chips = items.map(it => {
    const pet = coll === 'land' ? petUrl(it) : null;
    const src = pet || it.image;
    const fb = pet && it.image ? ` data-fallback="${esc(it.image)}"` : '';
    const art = src ? `<img class="${pet ? 'is-pet' : ''}" src="${esc(src)}"${fb} alt="" loading="lazy" />`
      : `<div class="trade-tile-noimg" aria-hidden="true">${ico(coll === 'land' ? 'map' : 'paw', 40)}</div>`;
    const petName = petNameOf(it);
    const num = esc(petName || shortNameOf(it));
    return `<div class="trade-xfer-chip" title="${esc(petName ? `${petName} · ${it.name}` : it.name)}">
      <div class="trade-xfer-thumb">${art}</div>
      <span class="trade-xfer-num">${num}</span>
      <button type="button" class="trade-xfer-rm" data-act="transfer-pick" data-token="${esc(it.tokenId)}" aria-label="${esc(t('trade.mass.remove'))}" title="${esc(t('trade.mass.remove'))}">×</button>
    </div>`;
  }).join('');
  return `<div class="trade-xfer-selected">
    <div class="trade-xfer-head"><span class="trade-sell-sel-label">${esc(t('trade.mass.transfer.sending').replace('{n}', String(items.length)))}</span>
      <button type="button" class="trade-flt-clearall" data-act="mass-clear">${esc(t('trade.mass.clear'))}</button></div>
    <div class="trade-xfer-chips">${chips}</div>
  </div>`;
}

// Re-render the transfer side (selection strip + recipient form) without rebuilding the
// picker — preserve the typed recipient + its live check across a pick.
function patchTransferSide() {
  const side = root()?.querySelector('#trade-transfer-side');
  if (!side) return;
  const to = side.querySelector('#trade-to')?.value || '';
  side.innerHTML = transferSideHtml();
  const input = side.querySelector('#trade-to');
  if (input && to) input.value = to;
  root()?.querySelectorAll('#trade-pick-wrap .trade-pick-tile').forEach(btn => {
    const on = transferSet.has(String(btn.dataset.token));
    btn.classList.toggle('is-sel', on);
    btn.setAttribute('aria-selected', String(on));
  });
  const bar = root()?.querySelector('#trade-pick-wrap .trade-pick-bar');
  if (bar) bar.outerHTML = pickBarHtml(transferSet);
}

function patchTransferView() {
  const view = root()?.querySelector('#trade-view');
  if (!view || tradeTab !== 'transfer') return;
  const to = view.querySelector('#trade-to')?.value;
  view.innerHTML = transferViewHtml();
  const input = view.querySelector('#trade-to');
  if (input && to) input.value = to;
}
function patchTransferCheck() {
  const el = root()?.querySelector('#trade-to-check');
  if (el) el.innerHTML = transferCheckHtml();
  const btn = root()?.querySelector('#trade-transfer-form #trade-send');
  if (btn) btn.disabled = !transferSendAllowed();
}

// Debounced server-side recipient assessment as the user types/pastes.
function queueTransferCheck(raw) {
  clearTimeout(transferCheckTimer);
  transferAck = false;
  xferNetAck = false; // new destination, new network confirmation
  const addr = (raw || '').trim();
  if (!addr) { transferCheck = null; patchTransferCheck(); return; }
  transferCheck = 'loading'; patchTransferCheck();
  transferCheckTimer = setTimeout(async () => {
    // Instant local rejections — no round-trip needed.
    const lower = addr.toLowerCase();
    if (!IS_ADDR.test(lower)) { transferCheck = { addr, valid: false, reason: 'format' }; patchTransferCheck(); return; }
    if (lower === account)    { transferCheck = { addr, valid: false, reason: 'format' }; patchTransferCheck(); return; }
    if (lower === ZERO)       { transferCheck = { addr, valid: false, reason: 'protocol' }; patchTransferCheck(); return; }
    // The strongest possible proof: the recipient is another account the user has
    // connected in their own wallet — key-holdership confirmed by MetaMask itself.
    try {
      const accs = (await eth().request({ method: 'eth_accounts' })) || [];
      if (accs.map(a => String(a).toLowerCase()).includes(lower)) {
        transferCheck = { addr, valid: true, connectedOwn: true, active: true, checksum: 'none', contract: false, creatures: null };
        patchTransferCheck();
        return;
      }
    } catch { /* fall through to the on-chain assessment */ }
    try {
      const res = await fetch('/api/market/creatures/transfer/check', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ to: addr, chain: coll === 'land' ? 'ethereum' : 'zkevm' }),
      });
      const c = res.ok ? await res.json() : { valid: true, active: false, activityKnown: false, checksum: 'none', contract: false, creatures: null };
      const cur = root()?.querySelector('#trade-to')?.value?.trim();
      if (cur === addr) { transferCheck = { addr, ...c }; patchTransferCheck(); }
    } catch {
      const cur = root()?.querySelector('#trade-to')?.value?.trim();
      if (cur === addr) { transferCheck = { addr, valid: true, active: false, activityKnown: false, checksum: 'none', contract: false, creatures: null }; patchTransferCheck(); }
    }
  }, 500);
}

function viewHtml() {
  if (tradeTab === 'sell')     return `<section class="trade-actions" id="trade-view">${sellViewHtml()}</section>`;
  if (tradeTab === 'transfer') return `<section class="trade-actions" id="trade-view">${transferViewHtml()}</section>`;
  if (tradeTab === 'dashboard') return `<section class="trade-actions" id="trade-view">${dashboardViewHtml()}</section>`;
  if (tradeTab === 'sales') return `<div id="trade-view">${salesHtml()}</div>`;
  if (tradeTab === 'profile') return `<section class="trade-profile-view" id="trade-view">${profileViewHtml()}</section>`;
  // The two money views. A wallet is the whole point of them, so an unconnected visitor gets
  // the same gate Sell and Transfer use rather than a form that cannot do anything.
  if (onFundsView()) {
    const body = account
      ? (tradeTab === 'cash-out' ? cashOutViewHtml() : addFundsViewHtml())
      : walletProbing && eth()
        ? `<div class="apply-state-box"><div class="apply-spinner"></div><p>${esc(t('trade.money.checking'))}</p></div>`
        : walletGateHtml();
    return `<section class="trade-actions" id="trade-view">${body}</section>`;
  }
  return `<div id="trade-view">${browseHtml()}</div>`;
}

// --- Multi-select selection (Sell + Transfer share one model) ---
// The picker toggles set membership (Token-Trove-style multi-select); the single derived
// selection powers the unchanged 1-item flows, the set powers the mass panels.
function selSet() { return tradeTab === 'transfer' ? transferSet : sellSet; }
function syncSellSel() { sellSel = sellSet.size === 1 ? [...sellSet][0] : null; }
function syncTransferSel() { transferSel = transferSet.size === 1 ? [...transferSet][0] : null; }
function toggleSellPick(token) {
  if (massState && massState.phase !== 'run') massState = null; // starting fresh clears an old summary
  const k = String(token);
  if (sellSet.has(k)) { sellSet.delete(k); sellPrices.delete(k); } else sellSet.add(k);
  syncSellSel();
}
function toggleTransferPick(token) {
  if (massState && massState.phase !== 'run') massState = null;
  const k = String(token);
  if (transferSet.has(k)) transferSet.delete(k); else transferSet.add(k);
  syncTransferSel();
}
// Select-all / clear over the CURRENTLY FILTERED pickable set (so a trait filter narrows
// what "all" means — pick every Cutesy-mouth Creature, then list them). Toggles: if the
// whole filtered set is already picked, clear it instead.
function massToggleAll() {
  const set = selSet();
  const ids = invFilteredItems().map(o => String(o.tokenId));
  const allOn = ids.length > 0 && ids.every(id => set.has(id));
  if (allOn) ids.forEach(id => set.delete(id));
  else ids.forEach(id => set.add(id));
  tradeTab === 'transfer' ? syncTransferSel() : syncSellSel();
}
function clearSelection() {
  const set = selSet();
  set.clear();
  if (tradeTab !== 'transfer') sellPrices.clear();
  tradeTab === 'transfer' ? syncTransferSel() : syncSellSel();
}
// Picked owned items (excludes anything already listed, same base as the picker), for the
// mass panels. A filter change never drops an already-picked item — membership is the truth.
function pickedItems(set) {
  return invBase().filter(o => set.has(String(o.tokenId)));
}

// The Creature (or parcel) currently picked to list, from the loaded owned set.
function sellSelectedItem() {
  if (sellSel == null || !Array.isArray(owned)) return null;
  return owned.find(o => String(o.tokenId) === String(sellSel)) || null;
}

// A confirmation card pinned at the TOP of the "List for sale" column: the picked
// Creature's thumbnail + number, so it's always unmistakable which one you're listing
// (picking a tile no longer scrolls the picker away — see patchSellSide). Empty
// state prompts the pick so the card is never a blank box.
function sellSelectedHtml() {
  const it = sellSelectedItem();
  if (!it) {
    return `<div class="trade-sell-selected is-empty">
      <span class="trade-sell-sel-ph" aria-hidden="true">${ico('target', 20)}</span>
      <p>${esc(t(skey('trade.sell.selectPrompt')))}</p>
    </div>`;
  }
  const pet = coll === 'land' ? petUrl(it) : null;
  const src = pet || it.image;
  const fallback = pet && it.image ? ` data-fallback="${esc(it.image)}"` : '';
  const img = src
    ? `<img class="${pet ? 'is-pet' : ''}" src="${esc(src)}"${fallback} alt="" loading="lazy" />`
    : `<div class="trade-tile-noimg" aria-hidden="true">${ico(coll === 'land' ? 'map' : 'paw', 40)}</div>`;
  const rarity = it.rarity || (it.traits && (it.traits.Rarity || it.traits.rarity)) || null;
  return `<div class="trade-sell-selected">
    <div class="trade-sell-sel-media">${img}</div>
    <div class="trade-sell-sel-info">
      <span class="trade-sell-sel-label">${esc(t(skey('trade.sell.selected')))}</span>
      <span class="trade-sell-sel-name">${esc(petNameOf(it) || it.name)}</span>
      ${petNameOf(it) ? `<span class="trade-sell-sel-sub">${esc(it.name)}</span>` : ''}
      <div class="trade-sell-sel-tags">${rarityChip(rarity)}${rankChip(it.rank)}</div>
    </div>
    <button type="button" class="trade-sell-sel-clear" data-act="sell-pick" data-token="${esc(it.tokenId)}"
      aria-label="${esc(t('trade.sell.deselect'))}" title="${esc(t('trade.sell.deselect'))}">×</button>
  </div>`;
}

// Patch only the instant-sell block (single mode) — used when a picked token's offers
// arrive async, so a price the user is mid-typing in the same column is never wiped.
function patchSellInstant() {
  if (tradeTab !== 'sell') return;
  const el = root()?.querySelector('#trade-sell-instant');
  if (el) el.innerHTML = coll === 'land' ? landInstantSellHtml() : instantSellHtml();
  applyTradingPause();
}

// Re-render the active Sell view in place, preserving the typed price — a picker
// click or a cancelled listing must never wipe what the user entered.
function patchSellView() {
  const view = root()?.querySelector('#trade-view');
  if (!view || tradeTab !== 'sell') return;
  const price = view.querySelector('#trade-sell-price')?.value;
  view.innerHTML = sellViewHtml();
  const input = view.querySelector('#trade-sell-price');
  if (input && price) {
    input.value = price;
    const convEl = view.querySelector('#trade-price-conv');
    if (convEl) convEl.textContent = sellConvHtml(price);
    const net = view.querySelector('#trade-sell-net');
    if (net) net.innerHTML = sellSplitHtml(price);
  }
  applyTradingPause();
}
function patchSellStatus() {
  const st = root()?.querySelector('#trade-sell-status');
  if (st) st.innerHTML = sellStatusHtml();
  const btn = root()?.querySelector('#trade-sell-submit');
  if (btn) btn.disabled = !!(sellState && SELL_BUSY_PHASES.has(sellState.phase)) || !sellSel || tradingPaused();
}
function setSell(phase, extra) {
  sellState = { phase, ...extra }; patchSellStatus();
  // A listing going live is a peak too: the status line gets the burst.
  if (phase === 'done' && mo) requestAnimationFrame(() => mo.celebrate(root()?.querySelector('.trade-status.is-ok'), { count: 22 }));
}

// Sign a server-built EIP-712 payload with the connected wallet.
function signTypedData(typedData) {
  return eth().request({ method: 'eth_signTypedData_v4', params: [account, JSON.stringify(typedData)] });
}

function sellServerError(code) {
  const KEY = {
    insufficient: 'trade.err.notOwner', bad_price: 'trade.err.badPrice',
    bad_token: 'trade.err.badId', rate_limited: 'trade.err.rate',
    not_owner: 'trade.err.notOwner', not_found: 'trade.err.notOwner',
    // The order moved under us: filled, expired or already withdrawn.
    not_active: 'trade.err.gone',
    disabled: 'trade.err.sellDisabled', blocked_account: 'trade.err.osBlocked',
    currency_unsupported: 'trade.err.curUnsupported',
    blocked_stolen: 'trade.err.blockedStolen',
  };
  // Fall back to the SELL wording, not the buy one: a failed listing telling the seller
  // "buying isn't available" sent people hunting the wrong problem. skey() picks the LAND
  // variant where there is one.
  return t(skey(KEY[code] || 'trade.err.sellUnavailable'));
}

// Resolve the typed price into the {currency, price} the sell endpoints expect. USDC is
// entered directly in dollars; ETH runs through the ETH/fiat unit conversion.
function sellPricePayload(raw) {
  if (sellCurrency === 'usdc') {
    const s = String(raw || '').trim().replace(',', '.');
    if (!/^\d{1,9}(\.\d{1,6})?$/.test(s) || !(parseFloat(s) > 0)) return { ok: false, msg: t('trade.err.badPrice') };
    return { ok: true, currency: 'usdc', price: s };
  }
  const conv = sellPriceToEth(raw);
  return conv.ok ? { ok: true, currency: 'eth', price: conv.eth } : conv;
}

async function handleSell(form) {
  if (sellState && SELL_BUSY_PHASES.has(sellState.phase)) return;
  if (coll === 'land') return handleSellLand(form);
  if (!sellSel) return setSell('error', { msg: t('trade.err.noSel') });
  const pay = sellPricePayload(form.querySelector('#trade-sell-price').value);
  if (!pay.ok) return setSell('error', { msg: pay.msg });

  try {
    setSell('prepare');
    const res = await fetch('/api/market/creatures/sell/prepare', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ makerAddress: account, tokenId: sellSel, currency: pay.currency, price: pay.price }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return setSell('error', { msg: sellServerError(data.error) });

    let signature = null;
    for (const action of (data.actions || [])) {
      if (action.type === 'TRANSACTION') { // one-time collection approval
        // The only on-chain step in an otherwise gasless listing — so check for IMX gas
        // right here, not before prepare (a re-list with the approval already in place is
        // gasless and must never be blocked). No gas → guided top-up instead of MetaMask's
        // phantom "not enough IMX".
        const imxBal = await readNative(account);
        if (imxBal != null && imxBal < GAS_MIN_WEI) { setSell('gas'); showGasHelp('sell', retryForm('#trade-sell-form', handleSell)); return; }
        setSell('approve');
        const hash = await eth().request({
          method: 'eth_sendTransaction',
          params: [{ from: account, to: action.to, data: action.data, value: action.value && action.value !== '0x0' ? action.value : undefined }],
        });
        setSell('approveWait', { hash });
        const receipt = await waitForReceipt(hash);
        if (!receipt || receipt.status !== '0x1') return setSell('error', { msg: t('trade.err.txFailed') });
      } else if (action.type === 'SIGNABLE') {
        setSell('sign');
        signature = await signTypedData(action.typedData);
      }
    }
    if (!signature) return setSell('error', { msg: t(skey('trade.err.sellUnavailable')) });

    setSell('create');
    const createRes = await fetch('/api/market/creatures/sell/create', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ orderComponents: data.orderComponents, orderHash: data.orderHash, signature }),
    });
    const created = await createRes.json().catch(() => ({}));
    if (!createRes.ok) return setSell('error', { msg: sellServerError(created.error) });

    setSell('done');
    if (sellSel != null) { sellSet.delete(String(sellSel)); sellPrices.delete(String(sellSel)); syncSellSel(); }
    form.reset();
    refreshAfterTx();      // "my listings" + picker + browse; retries as the orderbook indexes
  } catch (err) {
    console.error('Sell failed:', err);
    setSell('error', failState(err, 'sell', sellState?.phase, sellSel));
  }
}

// LAND listing: build + sign a Seaport order on Ethereum mainnet, then relay it to
// OpenSea. The server constructs the order (so fees/recipients can't be tampered with);
// the wallet signs the EIP-712 order and, the first time only, a one-off conduit approval.
/**
 * Walk a LAND sell/prepare answer: send the conduit approval if one came back, then sign
 * every order in it. Returns the array the create route takes, or the string 'txfailed' if
 * the approval transaction didn't confirm. Shared by the single sell and the mass lister so
 * cross-listing behaves identically in both.
 *
 * Each signature is paired with the order it covers. The wallet shows one prompt per order,
 * which is honest: they are two separate offers to sell the same parcel, and the seller is
 * agreeing to both.
 */
async function signLandOrders(data, onPhase, onHash) {
  const byHash = new Map((data.orders || []).map(o => [o.orderHash, o]));
  const signed = [];
  for (const action of (data.actions || [])) {
    if (action.type === 'TRANSACTION') { // one-time setApprovalForAll to OpenSea's conduit
      onPhase('approve');
      const hash = await eth().request({
        method: 'eth_sendTransaction',
        params: [{ from: account, to: action.to, data: action.data, value: action.value && action.value !== '0x0' ? action.value : undefined }],
      });
      onHash?.(hash);
      const receipt = await waitForReceipt(hash);
      if (!receipt || receipt.status !== '0x1') return 'txfailed';
    } else if (action.type === 'SIGNABLE') {
      onPhase('sign');
      const signature = await signTypedData(action.typedData);
      // Fall back to the flat fields for a server that predates the house book and sends
      // one order with no `orders` array.
      const order = byHash.get(action.orderHash) || { target: action.target || 'opensea', orderParameters: data.orderParameters, counter: data.counter };
      signed.push({ target: order.target, orderParameters: order.orderParameters, counter: order.counter, signature });
    }
  }
  return signed;
}

async function handleSellLand(form) {
  const durationDays = Number(form.querySelector('#trade-sell-duration')?.value) || 7;
  if (!sellSel) return setSell('error', { msg: t(skey('trade.err.noSel')) });
  const pay = sellPricePayload(form.querySelector('#trade-sell-price').value);
  if (!pay.ok) return setSell('error', { msg: pay.msg });

  try {
    setSell('prepare');
    await switchToChain('0x1'); // sign + approve happen on mainnet (no-op if already there)
    const res = await fetch('/api/market/land/sell/prepare', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ makerAddress: account, tokenId: sellSel, currency: pay.currency, price: pay.price, durationDays, destination: effectiveSellDest() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return setSell('error', { msg: sellServerError(data.error) });

    // Cross-listing means TWO orders — one per book — so there are two signatures to collect,
    // each tied to the order it belongs to. The single-listing case is the same loop with one
    // pass through it. The conduit approval, if any, is signed once and covers both.
    const signed = await signLandOrders(data, phase => setSell(phase === 'approve' ? 'approve' : 'sign'),
      hash => setSell('approveWait', { hash }));
    if (signed === 'txfailed') return setSell('error', { msg: t('trade.err.txFailed') });
    if (!signed.length) return setSell('error', { msg: t(skey('trade.err.sellUnavailable')) });

    setSell('create');
    const createRes = await fetch('/api/market/land/sell/create', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ orders: signed }),
    });
    const created = await createRes.json().catch(() => ({}));
    if (!createRes.ok) return setSell('error', { msg: sellServerError(created.error) });

    // One of two orders failing is a real outcome, not a failure: the parcel IS listed, just
    // in one book rather than both. Say which, instead of a green tick that hides it.
    const missed = (created.results || []).filter(r => !r.ok);
    setSell('done', missed.length ? { partial: missed.map(r => r.target) } : undefined);
    if (sellSel != null) { sellSet.delete(String(sellSel)); sellPrices.delete(String(sellSel)); syncSellSel(); }
    form.reset();
    // "my listings" + picker + browse, with retries — OpenSea takes a few seconds to index
    // the order and the server re-warms its listings cache ~10s out, so the ~14s retry tick
    // captures the freshly-listed parcel on the On-sale browse.
    refreshAfterTx();
  } catch (err) {
    console.error('LAND sell failed:', err);
    setSell('error', failState(err, 'sell', sellState?.phase, sellSel));
  }
}

// --- Mass listing / mass transfer (Token-Trove-style batch ops) -------------------------
// Both are inherently sequential: each ERC-721 listing is its own gasless signature and each
// transfer its own on-chain tx, so we run one after another with live progress. Partial
// success is first-class — a rejection or a single failure never loses the rest.
const isUserReject = err => err?.code === 4001 || /user (rejected|denied)/i.test(err?.message || '');

// List ONE token — the per-item core the mass loop drives. On Creatures the first item may
// carry the one-time collection approval (needs IMX gas); every later item is just a
// signature. Currency ('eth'|'usdc') + native price flow to the same endpoints the single
// sell uses. Throws on failure (with `.friendly`), `.gas` on IMX shortfall, or 4001 on reject.
async function listOne(tokenId, currency, price, durationDays, destination) {
  const isLand = coll === 'land';
  if (isLand) await switchToChain('0x1');
  const res = await fetch(isLand ? '/api/market/land/sell/prepare' : '/api/market/creatures/sell/prepare', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(isLand
      ? { makerAddress: account, tokenId, currency, price, durationDays, destination: destination || effectiveSellDest() }
      : { makerAddress: account, tokenId, currency, price }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(sellServerError(data.error)), { friendly: sellServerError(data.error) });
  let signature = null;
  let landOrders = null;
  if (isLand) {
    // Cross-listing makes this two signatures for one parcel, so the mass lister uses the
    // same walker the single sell does rather than keeping its own copy of the rules.
    landOrders = await signLandOrders(data, () => {});
    if (landOrders === 'txfailed') throw new Error(t('trade.err.txFailed'));
    if (!landOrders.length) throw new Error(t(skey('trade.err.sellUnavailable')));
  } else {
    for (const action of (data.actions || [])) {
      if (action.type === 'TRANSACTION') { // one-time collection approval
        const imxBal = await readNative(account); if (imxBal != null && imxBal < GAS_MIN_WEI) throw Object.assign(new Error('gas'), { gas: true });
        const hash = await eth().request({ method: 'eth_sendTransaction', params: [{ from: account, to: action.to, data: action.data, value: action.value && action.value !== '0x0' ? action.value : undefined }] });
        const receipt = await waitForReceipt(hash);
        if (!receipt || receipt.status !== '0x1') throw new Error(t('trade.err.txFailed'));
      } else if (action.type === 'SIGNABLE') {
        signature = await signTypedData(action.typedData);
      }
    }
    if (!signature) throw new Error(t(skey('trade.err.sellUnavailable')));
  }
  const createRes = await fetch(isLand ? '/api/market/land/sell/create' : '/api/market/creatures/sell/create', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(isLand ? { orders: landOrders } : { orderComponents: data.orderComponents, orderHash: data.orderHash, signature }),
  });
  const created = await createRes.json().catch(() => ({}));
  if (!createRes.ok) throw Object.assign(new Error(sellServerError(created.error)), { friendly: sellServerError(created.error) });
  return created.listingId || created.orderHash || null; // the new order, for callers that track it
}

async function handleMassSell() {
  if (massState && massState.phase === 'run') return;
  const items = pickedItems(sellSet);
  // Every picked item needs a valid price (in the chosen currency) before we open the wallet.
  const jobs = [];
  for (const it of items) {
    const pay = sellPricePayload(sellPrices.get(String(it.tokenId)) || '');
    if (!pay.ok) { massState = { kind: 'sell', total: items.length, i: 0, ok: 0, failed: [], phase: 'error', msg: t('trade.mass.sell.needPrices') }; patchMassStatus(); return; }
    jobs.push({ tokenId: String(it.tokenId), currency: pay.currency, price: pay.price });
  }
  const durationDays = Number(root()?.querySelector('#trade-sell-duration')?.value) || 7;
  massState = { kind: 'sell', total: jobs.length, i: 0, ok: 0, failed: [], phase: 'run' };
  patchMassStatus();
  for (const job of jobs) {
    massState.i++; patchMassStatus();
    try {
      await listOne(job.tokenId, job.currency, job.price, durationDays);
      sellSet.delete(job.tokenId); sellPrices.delete(job.tokenId);
      massState.ok++; patchMassStatus();
    } catch (err) {
      if (isUserReject(err)) break; // stop the run; keep the rest picked so they can resume
      if (err?.gas) { massState = null; showGasHelp('sell', handleMassSell); patchSellSide(); return; }
      console.error('Mass list failed for', job.tokenId, err);
      massState.failed.push(job.tokenId); patchMassStatus();
    }
  }
  massState.phase = 'done'; patchMassStatus();
  syncSellSel();
  refreshAfterTx();
  patchSellSide(); // reflect the shrunken selection; the summary survives (massState persists)
}

// --- Cancelling an order (shared by the Cancel buttons and the price editor) ------------
// Creatures cancel for nothing: the seller signs Immutable's cancellation payload and no
// transaction is ever sent. Throws with `.friendly`; returns the orderbook's own verdict,
// which can report an order as failed without failing the request.
async function cancelCreatureOrders(orderIds, errFor = sellServerError) {
  const prepRes = await fetch('/api/market/creatures/cancel/prepare', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ orderIds, accountAddress: account }),
  });
  const prep = await prepRes.json().catch(() => ({}));
  if (!prepRes.ok) throw Object.assign(new Error('prepare'), { friendly: errFor(prep.error) });

  const signature = await signTypedData(prep.typedData);

  const subRes = await fetch('/api/market/creatures/cancel', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ orderIds, accountAddress: account, signature }),
  });
  const sub = await subRes.json().catch(() => ({}));
  if (!subRes.ok) throw Object.assign(new Error('submit'), { friendly: errFor(sub.error) });
  return sub;             // { cancelled, pending, failed }
}

// Withdrawing a LAND order has two routes and the ORDER picks which, not us. Behind
// OpenSea's SignedZone (every LAND offer, and any listing that ever carries it) a signature
// is binding, so the cancellation is free. Otherwise it takes an on-chain Seaport cancel and
// its mainnet gas — the only thing that truly kills an open order, since an off-chain hide
// would de-index it while the signature stayed fillable straight on Seaport.
//
// If the free route is refused for a signature reason, fall back to the paid one rather than
// leave a member unable to withdraw. That is announced first: gas arriving unannounced is
// the whole complaint this work came from. Works for a listing or an offer, same mechanism.
// Throws `.friendly`.
async function cancelLandOrder(orderHash, errFor = sellServerError, mode) {
  const prep = await prepareLandCancel(orderHash, errFor, mode);

  // 'offchain' is OpenSea's binding cancellation; 'soft' is ours, which de-indexes the order
  // here without revoking the signature (see lib/land-book.js — the seller is told as much
  // before they choose). Both are a signature and no gas, and the submit route routes itself
  // on the order hash, so the two share this path.
  if ((prep.mode === 'offchain' || prep.mode === 'soft') && prep.typedData) {
    const signature = await signTypedData(prep.typedData);
    const subRes = await fetch('/api/market/land/cancel', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ orderHash, accountAddress: account, signature, protocolAddress: prep.protocolAddress }),
    });
    if (subRes.ok) return;
    const sub = await subRes.json().catch(() => ({}));
    // Anything but a rejected signature is a real answer: the order is already gone, or
    // OpenSea is down. Only "they wouldn't take this signature" is worth paying to get past.
    if (sub.error !== 'bad_signature' && sub.error !== 'onchain_only') {
      throw Object.assign(new Error('submit'), { friendly: errFor(sub.error) });
    }
    // Paint it now, not on the next repaint that happens to come along: patchSellView
    // doesn't draw the flash banner, so without this render the member would meet the gas
    // in MetaMask with no warning — the exact thing this feature exists to stop.
    setPendingFlash(t('trade.err.cancelPaid'));
    render();
    return cancelLandOrder(orderHash, errFor, 'onchain');
  }

  await switchToChain('0x1');
  for (const tx of (prep.transactions || [])) {
    const hash = await eth().request({
      method: 'eth_sendTransaction',
      params: [{ from: account, to: tx.to, data: tx.data, value: tx.value && tx.value !== '0x0' ? tx.value : undefined }],
    });
    const receipt = await waitForReceipt(hash);
    if (!receipt || receipt.status !== '0x1') throw Object.assign(new Error('tx'), { friendly: t('trade.err.txFailed') });
  }
}

async function prepareLandCancel(orderHash, errFor, mode) {
  const res = await fetch('/api/market/land/cancel/prepare', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ orderHash, accountAddress: account, ...(mode ? { mode } : {}) }),
  });
  const prep = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error('prepare'), { friendly: errFor(prep.error) });
  return prep;
}

async function handleCancelListing(listingId) {
  if (cancelBusy) return;
  if (coll === 'land') return handleCancelLandListing(listingId);
  cancelBusy = listingId; patchSellView();
  try {
    await cancelCreatureOrders([listingId]);
    dropPendingListing(listingId);
    mine = (mine || []).filter(l => l.listingId !== listingId);
    if (editSel === listingId) { editSel = null; editPrice = ''; editState = null; }
    refreshAfterTx();      // listing gone + token sellable again — refresh + retry as the orderbook indexes
  } catch (err) {
    console.error('Cancel failed:', err);
    setPendingFlash(err.friendly || friendlyError(err));
  } finally {
    cancelBusy = null;
    if (pendingFlash) render(); else patchSellView();
  }
}

// --- Changing a live listing's price ----------------------------------------------------
// A price IS the signed order, so there is no such thing as editing one in place: an edit
// replaces the order, and the only question is what the replacement costs.
//   • Creatures: the old order dies with a signature, so an edit is always free. Two
//     wallet prompts, no gas, and the seller never has to hunt the Creature down again.
//   • LAND: killing an order costs mainnet gas. But a CHEAPER order needs no killing —
//     buyers are only ever shown a token's lowest listing (listListings dedupes to it), so
//     the dearer one is already invisible and expires on its own. A price cut therefore
//     costs nothing, and only a rise pays for the cancel it genuinely needs.
const editDuration = () => Number(root()?.querySelector('#trade-mine-duration')?.value) || 7;

// Resolve the typed price into what the sell endpoints expect, in the LISTING's own
// currency — not the sell form's picker. USDC is dollars; ETH is entered as ETH here (the
// row is too tight for the unit selector), so it needs no rate to be valid.
function editPricePayload(raw, currency) {
  if (currency === 'usdc') {
    const s = String(raw || '').trim().replace(',', '.');
    if (!/^\d{1,9}(\.\d{1,6})?$/.test(s) || !(parseFloat(s) > 0)) return { ok: false, msg: t('trade.err.badPrice') };
    return { ok: true, currency: 'usdc', price: s, amount: parseFloat(s) };
  }
  const conv = unitPriceToEth(raw, 'eth');
  return conv.ok ? { ok: true, currency: 'eth', price: conv.eth, amount: parseFloat(conv.eth) } : conv;
}

function openPriceEditor(listingId) {
  if (editSel === listingId) return closePriceEditor();  // the button toggles
  const l = (mine || []).find(x => x.listingId === listingId);
  if (!l) return patchSellView();                        // it sold or expired under us
  editSel = listingId;
  editState = null;
  editPrice = String(listingAmt(l) ?? '');
  patchMineStrip();
  refreshCancelGas();
  const input = root()?.querySelector('#trade-mine-price');
  if (input) { input.focus(); input.select(); }
}
function closePriceEditor() {
  editSel = null; editPrice = ''; editState = null;
  patchMineStrip();
}
// What a LAND cancel costs at the current base fee, for the editor's cost line. Read once
// per opening; the seller hub only shows on the collection's own chain, so this is always
// Ethereum's gas price when it matters.
let cancelGasAt = 0;
function refreshCancelGas() {
  if (coll !== 'land' || !account || !eth()) return;
  if (Date.now() - cancelGasAt < 60000) return;  // "right now" only has to be a minute fresh
  cancelGasAt = Date.now();
  readGasPrice().then(wei => {
    if (wei == null || coll !== 'land' || !editSel) return;
    cancelGasWei = wei;
    patchMineNote();
  });
}

// The just-listed row, before any indexer has seen it: the old row with the new id and the
// new money on it. fmtListingLine reads totalAmt/priceUsd/totalEth, so all three are set.
//
// `totalAmt` is the BUYER's price and has to be projected from the fee rate here, because the
// order this row stands in for hasn't come back from the orderbook yet. Leaving it equal to
// the ask made the card understate by 7% for the few seconds before the real row landed, and
// then jump — the one moment a seller is most likely to be watching their own price.
function priceEdited(l, listingId, pay) {
  const isEth = pay.currency === 'eth';
  const total = payerAmt(pay.amount);
  return {
    ...l,
    listingId,
    currency: pay.currency,
    priceAmt: pay.amount, totalAmt: total,
    // `...l` carries the row's own `source` through, so the optimistic net is quoted at the
    // rate of the book the replacement order actually went into.
    netAmt: sellerAmt(pay.amount, landFeePctFor(l.source)),
    priceEth: isEth ? pay.amount : null,
    totalEth: isEth ? total : null,
    priceUsd: isEth ? (ethUsd != null ? total * ethUsd : null) : total,
  };
}

async function handleEditPrice() {
  if (editState && EDIT_BUSY_PHASES.has(editState.phase)) return;
  const l = (mine || []).find(x => x.listingId === editSel);
  if (!l) return closePriceEditor();
  const pay = editPricePayload(editPrice, l.currency);
  if (!pay.ok) return setEdit('error', { msg: pay.msg });
  const now = listingAmt(l);
  if (now != null && Math.abs(pay.amount - now) < 1e-9) return setEdit('error', { msg: t('trade.mine.edit.same') });

  // A cut on LAND skips the cancel entirely (see the note above this function), on the same
  // test the cost line showed the seller. But when the cancel is free there is nothing to
  // dodge: cancel properly and leave no second order behind.
  const skipCancel = landCutOnly(l, pay) && !l.freeCancel;
  let cancelled = false;
  try {
    if (!skipCancel) {
      setEdit('cancel');
      if (coll === 'land') await cancelLandOrder(l.listingId);
      else {
        // The orderbook can refuse ONE order without failing the request, and reports it
        // either as a bare id or as a {order, reason} row. Miss that and we would list a
        // second, cheaper order while the old one is still fillable.
        const res = await cancelCreatureOrders([l.listingId]);
        const failed = (res.failed || []).map(f => String(f?.order ?? f?.order_id ?? f?.id ?? f).toLowerCase());
        if (failed.includes(String(l.listingId).toLowerCase())) return setEdit('error', { msg: t('trade.mine.edit.err.cancel') });
      }
      cancelled = true;
      mine = (mine || []).filter(x => x.listingId !== l.listingId);
    }
    setEdit('list');
    // Re-list into the book this order already lives in, never into whatever the Sell form
    // happens to be pointed at. Otherwise editing an OpenSea listing while the form said
    // "Here only" would leave the OpenSea order live and add a second one beside it.
    const newId = await listOne(String(l.tokenId), pay.currency, pay.price, editDuration(),
      coll === 'land' ? (l.source === 'book' ? 'book' : 'opensea') : undefined);
    // Show the new price straight away and hold it there through the refreshes below: the
    // orderbook takes a few seconds to report it, and the editor (with its confirmation)
    // lives on the row. Only a cancel replaces a row; a free LAND cut leaves the old
    // listing genuinely live, so it stays in the strip as the older row it now is.
    const row = priceEdited(l, newId || l.listingId, pay);
    notePendingListing(row, cancelled ? l.listingId : null);
    mine = mergePendingListing((mine || []).filter(x => x.listingId !== row.listingId));
    editSel = row.listingId;
    editPrice = pay.price;  // the box now shows the price that is actually live
    setEdit('done');
    patchMineStrip();
    refreshAfterTx();       // the real row, the browse grid and the picker, with retries
  } catch (err) {
    console.error('Edit price failed:', err);
    // The old listing is gone and the new one never got signed: the item is off the market
    // right now, which the seller has to be told outright rather than left to discover.
    // Said in the banner, not in the editor — the editor is about to close with the row it
    // was pointed at, and this is the one message that must not go with it.
    if (cancelled) {
      editSel = null; editPrice = ''; editState = null;
      setPendingFlash(t('trade.mine.edit.err.unlisted'));
      render();
      refreshAfterTx();
      return;
    }
    setEdit('error', { msg: err.gas ? t('trade.err.gas') : (err.friendly || friendlyError(err)) });
  }
}

// Cancel a LAND listing on-chain. Costs a little mainnet gas, and says so in the editor
// before the wallet opens (mineEditNoteHtml).
async function handleCancelLandListing(orderHash) {
  cancelBusy = orderHash; patchSellView();
  try {
    await cancelLandOrder(orderHash);
    dropPendingListing(orderHash);
    mine = (mine || []).filter(l => l.listingId !== orderHash);
    if (editSel === orderHash) { editSel = null; editPrice = ''; editState = null; }
    refreshAfterTx(); // listing gone + parcel sellable again — refresh + retry as OpenSea de-indexes
  } catch (err) {
    console.error('LAND cancel failed:', err);
    setPendingFlash(err.friendly || friendlyError(err));
  } finally {
    cancelBusy = null;
    if (pendingFlash) render(); else patchSellView();
  }
}

// Cancel one of your own LAND offers — same on-chain Seaport cancel as a listing (the
// prepare endpoint resolves offer hashes too). Settles on mainnet; costs gas.
async function handleCancelLandOffer(orderHash) {
  if (cancelBusy) return;
  cancelBusy = orderHash; patchLandOfferStrip();
  try {
    const CK = { not_found: 'trade.err.offerGone', not_active: 'trade.err.offerGone', rate_limited: 'trade.err.rate' };
    await cancelLandOrder(orderHash, code => t(CK[code] || 'trade.err.generic'));
    landMyOffers = (landMyOffers || []).filter(o => o.offerId !== orderHash);
    loadLandCollOffers();
  } catch (err) {
    console.error('LAND offer cancel failed:', err);
    setPendingFlash(err.friendly || friendlyError(err));
  } finally {
    cancelBusy = null;
    if (pendingFlash) render(); else patchLandOfferStrip();
  }
}

// Write batch-transfer progress into the transfer form's status slot (without touching the
// recipient input), and keep the Send button disabled while a run is in flight.
function patchTransferStatus() {
  const el = root()?.querySelector('#trade-transfer-form #trade-status');
  if (el) el.innerHTML = massStatusHtml();
  const btn = root()?.querySelector('#trade-send');
  if (btn) btn.disabled = !transferSendAllowed();
}

// Transfer the picked Creatures/parcels to ONE recipient. Unifies single + mass: one item
// behaves exactly like the old single transfer (one confirmation), 2+ runs sequentially with
// progress. Each is its own on-chain tx; a rejection or failure keeps the rest picked.
// Switch the Transfer tab between sending items and sending money. Reads the balances on
// entering money mode; the recipient box and its check survive the switch untouched.
async function setXferMode(mode) {
  const next = mode === 'coin' ? 'coin' : 'items';
  if (next === xferMode) return;
  xferMode = next;
  xferSendState = null;
  xferNetAck = false;
  if (next === 'coin') { xferBals = {}; xferBalsFor = null; }
  patchTransferHead();
  patchTransferSide();
  if (next === 'coin') refreshXferBalances();
}

// Picking from the inventory while the money card is up is an unambiguous "send this one
// instead" — flip the column rather than leaving the pick with nowhere to land.
function pickLeavesCoinMode() {
  if (xferMode !== 'coin' || !transferSet.size) return false;
  setXferMode('items');
  return true;
}

// Every coin on the active chain at once, so the chips can show what's actually there. The
// reads go through the connected wallet, which answers for whichever chain it is currently
// on — so this only runs once the wallet has actually landed on the collection's chain, and
// the result is stamped with the wallet + collection it belongs to. Ethereum also gets a gas
// price, because there the fee reserve is real money rather than a rounding hair.
async function refreshXferBalances() {
  if (!account || !onRightChain() || xferBalsBusy) return;
  const owner = `${account}|${coll}`;
  const coins = xferCoins();
  const order = xferCoinOrder();
  xferBalsBusy = true;
  try {
    const [vals, gas] = await Promise.all([
      Promise.all(order.map(k => (coins[k].native ? readNative(account) : readErc20(coins[k].token, account)))),
      coll === 'land' ? readGasPrice() : Promise.resolve(null),
    ]);
    // The wallet or the collection moved under us while those were in flight — these
    // figures now describe somewhere else, and showing them would be worse than a spinner.
    if (xferMode !== 'coin' || `${account}|${coll}` !== owner) return;
    const next = {};
    order.forEach((k, i) => { next[k] = vals[i]; });
    xferBals = next;
    xferBalsFor = owner;
    if (coll === 'land') xferGasWei = gas;
    patchTransferSide();
  } finally {
    xferBalsBusy = false;
    // A sweep that landed on the wrong wallet/collection left the chips still empty, and
    // nothing else is guaranteed to ask again. Chase the current one now.
    if (xferMode === 'coin' && xferBalsFor !== `${account}|${coll}`) refreshXferBalances();
  }
}

// Switch which coin is being sent. The typed amount is cleared: "5" means something very
// different in USDC than in ETH, and silently reinterpreting it is how people overpay.
function setXferCoin(k) {
  if (!xferCoins()[k] || k === xferCoinKey()) return;
  xferCoin = k;
  xferAmount = '';
  xferSendState = null;
  xferNetAck = false; // a different coin is a different risk — confirm it again
  patchTransferSide();
}

function coinMaxClick() {
  const max = xferMaxWei();
  if (max == null || max <= 0n) return;
  xferAmount = formatUnits(max, xferCoinDef().dec);
  const input = root()?.querySelector('#trade-imx-amt');
  if (input) input.value = xferAmount;
  patchCoinAmountUi();
}

// Send money to another wallet. Non-custodial and contract-free: the user's own wallet signs
// a plain value transfer (or a bare ERC-20 transfer), exactly like sending from MetaMask
// directly. The recipient goes through the SAME safety check as an NFT transfer, because the
// mistake is the same one and just as irreversible. The chain follows the collection.
async function handleCoinSend(form) {
  if (xferSendState && (xferSendState.phase === 'send' || xferSendState.phase === 'wait')) return;
  const set = (phase, extra) => { xferSendState = { phase, ...extra }; patchTransferSide(); };
  const to = (form.querySelector('#trade-to')?.value || '').trim().toLowerCase();
  const coin = xferCoinDef();
  const wei = xferAmountWei();
  // The button is disabled unless these hold, but state can race a click.
  if (!IS_ADDR.test(to)) return set('error', { msg: t('trade.err.badAddr') });
  if (to === account)    return set('error', { msg: t('trade.err.self') });
  if (to === ZERO)       return set('error', { msg: t('trade.err.zero') });
  if (wei == null)       return set('error', { msg: t('trade.xfer.imx.err.amount') });
  if (!transferSendAllowed() || transferCheck?.addr?.toLowerCase() !== to) return set('error', { msg: t('trade.err.badAddr') });

  if (!xferNetAck) return set('error', { msg: t(skey('trade.xfer.coin.err.ack')) });

  set('send', {});
  try {
    await switchToChain(C().chainHex); // Creatures settle on zkEVM, LAND on Ethereum
    // An ERC-20 send burns the chain's NATIVE coin for gas — IMX on zkEVM, ETH on Ethereum.
    // Catch an empty tank here rather than letting MetaMask fail it cryptically. On zkEVM
    // the gas panel can bridge or gift the IMX; on Ethereum there's nothing to gift, so say
    // what's missing and leave the card on-ramp on the card above.
    if (!coin.native) {
      const gas = await readNative(account);
      if (gas != null && gas < erc20GasFloorWei()) {
        if (coll === 'land') return set('error', { msg: t('trade.xfer.coin.err.gas.land') });
        xferSendState = null;
        showGasHelp('transfer', retryForm('#trade-transfer-form', handleCoinSend));
        return;
      }
    }
    const params = coin.native
      ? { from: account, to, value: '0x' + wei.toString(16) }
      : { from: account, to: coin.token, data: SEL_ERC20_TRANSFER + word(to) + word(wei) };
    const hash = await eth().request({ method: 'eth_sendTransaction', params: [params] });
    set('wait', { hash });
    // Ethereum blocks are twelve seconds and a thin fee can sit for longer than we'll wait,
    // so separate the three real outcomes: confirmed, reverted, and still in the mempool.
    // Calling a pending send "sent" is how someone ends up sending it a second time.
    const receipt = await waitForReceipt(hash);
    if (!receipt) return set('error', { msg: t('trade.xfer.imx.err.pending'), hash });
    if (receipt.status !== '0x1') return set('error', { msg: t('trade.xfer.imx.err.failed'), hash });
    set('done', { hash, amount: wei, sym: coin.sym });
    xferAmount = '';
    xferNetAck = false;
    refreshXferBalances();
    refreshBalance();
  } catch (err) {
    if (isUserReject(err)) { xferSendState = null; patchTransferSide(); return; }
    console.error('Coin send failed:', err);
    set('error', failState(err, 'coin_send', xferSendState?.phase));
  }
}

async function handleMassTransfer(form) {
  if (massState && massState.kind === 'transfer' && massState.phase === 'run') return;
  const to = (form.querySelector('#trade-to').value || '').trim().toLowerCase();
  const setError = (msg, detail = null) => { massState = { kind: 'transfer', total: 0, i: 0, ok: 0, failed: [], phase: 'error', msg, detail }; patchTransferStatus(); };
  // Belt and braces — the button is disabled unless these hold, but state can race.
  if (!transferSet.size)  return setError(t(skey('trade.err.noTransferSel')));
  if (!IS_ADDR.test(to))  return setError(t('trade.err.badAddr'));
  if (to === account)     return setError(t('trade.err.self'));
  if (to === ZERO)        return setError(t('trade.err.zero'));
  if (!transferSendAllowed() || transferCheck?.addr?.toLowerCase() !== to) return setError(t('trade.err.badAddr'));

  const items = pickedItems(transferSet).map(o => String(o.tokenId));
  massState = { kind: 'transfer', total: items.length, i: 0, ok: 0, failed: [], phase: 'run' };
  patchTransferStatus();
  try {
    await switchToChain(C().chainHex); // ownerOf + transfer both read/write via the wallet
  } catch (err) { const f = failState(err, 'transfer', 'switch'); setError(f.msg, f.detail); return; }
  // On zkEVM a transfer burns native IMX for gas — one guided top-up up front beats N cryptic
  // MetaMask "not enough IMX" popups mid-batch. (LAND settles on mainnet ETH — separate path.)
  if (coll === 'creatures') {
    const imxBal = await readNative(account);
    if (imxBal != null && imxBal < GAS_MIN_WEI) { massState = null; showGasHelp('transfer', retryForm('#trade-transfer-form', handleMassTransfer)); return; }
  }
  for (const tokenId of items) {
    massState.i++; patchTransferStatus();
    try {
      const owner = await ownerOf(C().contract, tokenId);
      if (owner !== account) { massState.failed.push(tokenId); patchTransferStatus(); continue; }
      const hash = await sendTransfer(C().contract, tokenId, to);
      await waitForReceipt(hash);
      transferSet.delete(tokenId);
      dropPendingOwned(tokenId);
      massState.ok++; patchTransferStatus();
    } catch (err) {
      if (isUserReject(err)) break; // stop; keep the rest picked so they can resume
      console.error('Mass transfer failed for', tokenId, err);
      const f = failState(err, 'transfer', 'send', tokenId);
      if (f.detail) massState.detail = f.detail; // the summary shows the latest unexplained one
      massState.failed.push(tokenId); patchTransferStatus();
    }
  }
  massState.phase = 'done';
  syncTransferSel();
  refreshAfterTx();
  patchTransferSide(); // strip shrinks to what's left; the summary survives (massStatusHtml)
}

// Last-known wallet-bar balances per account+collection — re-renders seed from this
// instead of flashing '—' while the fresh async reads run.
const balCache = new Map(); // `${account}|${coll}` -> { count, eth, imx }
const allBalCache = new Map(); // account -> { cCount, cEth, imx, lCount, lEth } (merged view)

/**
 * Both chains at once, for the merged view's wallet bar.
 *
 * The wallet can only answer for the chain it is on, and the whole point of this bar is to
 * show the member what they have on BOTH — so the figures come from the server, which can
 * read either. The chain the wallet is actually on is then re-read from the wallet itself and
 * allowed to win: a top-up that has just landed shows up in MetaMask before a third-party node
 * has indexed it, and the number beside the buy button should never be the staler of the two.
 */
async function refreshAllBalances() {
  const reqAccount = account;
  if (!reqAccount) return;
  let data = null;
  try {
    const res = await fetch(`/api/market/all/balances/${reqAccount}`, { headers: { Accept: 'application/json' } });
    if (res.ok) data = await res.json();
  } catch (err) { console.error('Merged balances failed:', err); }
  if (reqAccount !== account) return;  // switched wallets mid-read
  const wei = v => (v == null ? null : fmtWeiEth(BigInt(v)));
  const next = {
    cCount: data?.creatures?.count != null ? String(data.creatures.count) : null,
    cEth: wei(data?.creatures?.ethWei),
    imx: wei(data?.creatures?.imxWei),
    lCount: data?.land?.count != null ? String(data.land.count) : null,
    lEth: wei(data?.land?.ethWei),
  };
  // The live side, straight from the wallet — authoritative, and it matches what MetaMask
  // shows. Only ever overwrites the server's figure for the chain we can actually read.
  try {
    if (onZk()) {
      const [n, zkEth, imx] = await Promise.all([readBalance(), readErc20(IMX_ETH_TOKEN, reqAccount), readNative(reqAccount)]);
      if (reqAccount !== account) return;
      if (n != null) next.cCount = String(n);
      if (zkEth != null) next.cEth = fmtWeiEth(zkEth);
      if (imx != null) next.imx = fmtWeiEth(imx);
    } else if (collForChainHex(chainId) === 'land') {
      const l1 = await readNative(reqAccount);
      if (reqAccount !== account) return;
      if (l1 != null) next.lEth = fmtWeiEth(l1);
    }
  } catch { /* the server's figures stand */ }
  if (reqAccount !== account) return;
  // Keep whatever we already had for anything this pass couldn't read: a figure that was true
  // a minute ago beats an em-dash that reads as "you have nothing".
  const prev = allBalCache.get(reqAccount) || {};
  const merged = {};
  for (const k of ['cCount', 'cEth', 'imx', 'lCount', 'lEth']) merged[k] = next[k] ?? prev[k] ?? null;
  allBalCache.set(reqAccount, merged);
  const put = (id, v) => { const el = root()?.querySelector(id); if (el && v != null) setFigure(el, v); };
  put('#trade-bal', merged.cCount);
  put('#trade-bal-eth', merged.cEth);
  put('#trade-bal-imx', merged.imx);
  put('#trade-bal-land', merged.lCount);
  put('#trade-bal-land-eth', merged.lEth);
}

// A wallet figure that changes rolls its changed digits (js/motion.js roll); a repaint that
// writes the same figure moves nothing.
function setFigure(el, text) {
  if (mo) mo.roll(el, String(text)); else el.textContent = text;
}

async function refreshBalance() {
  if (allMode()) return refreshAllBalances();
  const el = root()?.querySelector('#trade-bal');
  if (!el) return;
  const key = `${account}|${coll}`; // drop stale writes if the user moved on mid-read
  if (coll === 'land') {
    const count = Array.isArray(owned) ? String(owned.length) : '—';
    setFigure(el, count);
    let ethTxt = null;
    // On mainnet, read straight from the wallet (authoritative — matches MetaMask exactly).
    // Off mainnet, fall back to the server (it can read mainnet whatever chain the wallet
    // sits on). A third-party RPC can lag a recent top-up, so prefer the wallet when we can.
    if (onRightChain()) {
      ethTxt = fmtWeiEth(await readNative(account));
    } else {
      try {
        const ee = await fetch(`/api/market/creatures/eth-elsewhere/${account}`).then(r => r.ok ? r.json() : null);
        ethTxt = ee?.mainnetEthWei != null ? fmtWeiEth(BigInt(ee.mainnetEthWei)) : '—';
      } catch { /* leave em-dash */ }
    }
    if (key !== `${account}|${coll}`) return;
    const ethEl = root()?.querySelector('#trade-bal-eth');
    if (ethEl && ethTxt != null) setFigure(ethEl, ethTxt);
    balCache.set(key, { count, eth: ethTxt ?? balCache.get(key)?.eth });
    return;
  }
  const [bal, zkEth, imx] = await Promise.all([readBalance(), readErc20(IMX_ETH_TOKEN, account), readNative(account)]);
  if (key !== `${account}|${coll}`) return;
  const count = bal == null ? '—' : String(bal);
  const ethTxt = fmtWeiEth(zkEth);
  const imxTxt = fmtWeiEth(imx);
  setFigure(el, count);
  const ethEl = root()?.querySelector('#trade-bal-eth');
  if (ethEl) setFigure(ethEl, ethTxt);
  const imxEl = root()?.querySelector('#trade-bal-imx');
  if (imxEl) setFigure(imxEl, imxTxt);
  balCache.set(key, { count, eth: ethTxt, imx: imxTxt });
}

// --- Render + events ---


function render() {
  const el = root();
  if (!el) return;
  // The value block and the activity list don't depend on the collection in view, so a
  // collection switch on the dashboard must not redraw them: keep the live ones.
  const keptPf = tradeTab === 'dashboard' ? holdPortfolio() : null;
  const keptAct = tradeTab === 'dashboard' ? holdActivity() : null;
  // Command bar, two deliberate tiers so it never wraps awkwardly: the top row pairs the
  // collection switcher (left) with the wallet bar (right) — context + identity on opposite
  // ends — and the action tabs (+ safety pill) sit on their own row below, with the
  // holder-profile pill anchored at that row's far right (it opens the in-view profile).
  try {
    el.innerHTML = `${safeSection(flashBanner)}
      <div class="trade-command">
        <div class="trade-command-top">${safeSection(collSwitcherHtml)}${safeSection(walletBarHtml)}</div>
        ${safeSection(collScopeNoteHtml)}
        <div class="trade-command-nav">${safeSection(tradeTabsHtml)}${safeSection(profileNavPillHtml)}</div>
      </div>
      <div id="trade-mmwarn-slot">${safeSection(walletNoticeHtml)}</div>
      <div id="trade-degraded-slot">${safeSection(degradedBannerHtml)}</div>
      <div id="trade-bridgebar-slot">${safeSection(bridgeBannerHtml)}</div>
      ${safeSection(viewHtml, `<div class="trade-empty">${esc(t('trade.coll.loadErr'))}</div>`)}${safeSection(modalHtml)}${safeSection(safetyHtml)}<div id="trade-confirm-slot">${safeSection(confirmAcceptHtml)}</div>`;
  } catch (err) {
    // The assignment itself blew up. Paint a shell that still lets the user switch
    // collections, so one broken market never costs them the other.
    console.error('marketplace: render failed, painting shell:', err);
    el.innerHTML = `<div class="trade-command"><div class="trade-command-top">${safeSection(collSwitcherHtml)}</div></div>
      <div class="trade-empty">${esc(t('trade.coll.loadErr'))}</div>`;
  }
  // Only after the DOM is in place: leaving this before the assignment meant a throw left
  // the boot spinner up while already claiming the panel was ready.
  el.setAttribute('aria-busy', 'false');
  ensureDelegation();
  staggerTiles();
  bindModalSheet();
  if (account && (allMode() || coll === 'land' || onZk())) {
    refreshBalance();
    maybeLoadSeller();
    // `=== null` means "never loaded". The error flag stops a failed load from re-firing
    // on every repaint, which would hammer an already-struggling upstream.
    // `=== null` stays true for as long as the request is in the air, so the loading flag
    // has to be part of the test — without it every repaint during the wait started another.
    if (coll === 'creatures' && myOffers === null && !myOffersError && !myOffersLoading) loadMyOffers();
    else if (coll === 'land' && landMyOffers === null && !landMyOffersError && !landMyOffersLoading) loadLandMyOffers();
  }
  // The dashboard is read-only by address — load it even when the wallet isn't on the
  // right chain. The offers book is fetched whether or not the tab is open, because the
  // unread badge on the nav is the point: an offer should find you, not wait to be found.
  if (account && tradeTab === 'dashboard') { mountPortfolio(keptPf); mountActivity(keptAct); maybeLoadDashboard(); }
  else queueOfferBadgeLoad();
  paintOfferBadges();
  // Sales History is public — no wallet needed. Load it the first time the tab is shown.
  // The canvas above was just replaced wholesale, so any chart still bound to the old one
  // is holding a detached node and its resize listener — drop it and draw on the new one.
  destroySalesChart();
  if (tradeTab === 'sales') { maybeLoadSales(); renderSalesChart(); }
  // The holder-profile pill shows on every tab, so fetch the Discord session state once.
  wireProfileEvents();
  fetchMeForProfile();
  // The profile view's showcase renders itself into #profile-app (js/profile.js);
  // repeat renders with the same slug reuse its cached state. The command bar's
  // collection switcher is the ONLY switcher — the profile grid mirrors it via `coll`.
  if (tradeTab === 'profile' && profileViewSlug) loadProfile(profileViewSlug, { coll });
  if (hpScrollPending && tradeTab === 'profile') {
    hpScrollPending = false;
    el.querySelector('.trade-command')?.scrollIntoView({ block: 'start' });
  }
  applyTradingPause(); // last: every write CTA above is now in the DOM
}

// Copy a full value (owner wallet, token id) to the clipboard and flash "Copied!" on
// the button. Prefers the async Clipboard API; falls back to a throwaway textarea +
// execCommand for older/insecure contexts. No re-render — that would drop the flash.
let copyFlashTimer = null;
async function copyValue(btn) {
  const value = btn?.dataset?.copy;
  if (!value) return;
  let ok = false;
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(value); ok = true; }
  } catch { ok = false; }
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch { ok = false; }
  }
  if (!ok) return;
  document.querySelectorAll('.trade-copy.is-copied').forEach(b => b.classList.remove('is-copied'));
  btn.classList.add('is-copied');
  clearTimeout(copyFlashTimer);
  copyFlashTimer = setTimeout(() => btn.classList.remove('is-copied'), 1400);
}

// Actions that WRITE to a marketplace. Paused while that collection's upstream is down.
// An explicit list, never a CSS-class sweep: bridging, gas assist, the on-ramp, cash-out,
// top-up and plain transfers must all keep working during an outage, since they're exactly
// what an already-stuck user needs. Transfers don't touch the orderbook at all.
const WRITE_ACTS = new Set([
  'buy', 'cancel-listing', 'accept-offer', 'accept-confirm',
  'instant-sell', 'land-instant-sell', 'cancel-offer', 'cancel-land-offer',
  'edit-listing',
]);

function onClick(e) {
  const target = e.target.closest('[data-act]');
  if (!target) return;
  const act = target.dataset.act;
  // Cancelling gets its own line: "paused" must never read as "your listing was withdrawn".
  if (WRITE_ACTS.has(act) && tradingPaused()) {
    const isCancel = act.startsWith('cancel-');
    setPendingFlash(t(skey(isCancel ? 'trade.health.cancel' : 'trade.health.inline')));
    render();
    return;
  }
  // The two money views own their own data-act names. Looking them up here keeps this
  // switch from growing every time a feature moves out into its own module.
  const fundsAct = cashOutActs[act] || addFundsActs[act];
  if (fundsAct) return fundsAct(target);
  if (onPortfolioClick(act, target)) return;
  if (onActivityClick(act, target)) return;
  switch (act) {
    case 'health-retry':
      // Manual re-check from the banner. Reloads whichever books back this collection.
      if (coll === 'creatures') { loadCollOffers(); loadListings(true); }
      else { loadLandCollOffers(); loadListings(true); }
      return;
    case 'open':       return openModal(target.dataset.token, target.dataset.coll, target);
    case 'close':      return closeModal();
    case 'copy':       return copyValue(target);
    case 'buy':        return handleBuy(target.dataset.listing);
    case 'trade-tab': {
      if (tradeTab === target.dataset.tab) return;
      // The mint pill slides to the view you picked and the view arrives from that side.
      // Not out of a money screen: leaving one can stop to ask, and nothing may hang a
      // transition on a question.
      const want = target.dataset.tab;
      if (!mo || onFundsView()) return openTradeTab(want);
      const order = ['buy', 'sell', 'transfer', 'sales', 'dashboard'];
      const pill = () => root()?.querySelector('.trade-tabs .seg-btn.is-active');
      mo.morph(() => openTradeTab(want), {
        kind: 'sub',
        dir: order.indexOf(want) < order.indexOf(tradeTab) ? 'back' : 'forward',
        share: [[pill(), 'seg-pill']],
        to: () => [[pill(), 'seg-pill']],
      });
      return;
    }
    case 'coll': {
      const want = target.dataset.coll;
      const wantAll = want === 'all';
      // "All" is a read scope over both collections, not a third collection: it only exists
      // on the two views that read, and it leaves `coll` — the collection anything signed
      // acts on — exactly where it was.
      if (wantAll && !ALL_SCOPE_TABS.has(tradeTab)) return;
      if (want === (allMode() ? 'all' : coll)) return;
      if (!wantAll && !COLLECTIONS[want]) return;
      return switchCollection(want);
    }
    case 'sell-pick':
      toggleSellPick(target.dataset.token); // multi-select: toggle membership
      sellState = null;
      sellPickOffers = null;
      // The whole picker in one call: the server prices a hundred assets in a few
      // milliseconds, so fetching them one pick at a time would only add round trips.
      loadPriceGuide(sellSel != null ? [String(sellSel), ...pickerTokenIds()] : pickerTokenIds());
      // Instant-sell-into-offers is a single-item action, Creatures-only.
      if (sellSel != null && coll === 'creatures') fetchSellPickOffers(sellSel);
      // Targeted patch (NOT a full re-render) so the picker's scroll position survives —
      // the side panel shows the selection card (1) or the mass-list panel (2+).
      return patchSellSide();
    case 'transfer-pick':
      toggleTransferPick(target.dataset.token);
      if (!pickLeavesCoinMode()) patchTransferSide();
      return;
    case 'mass-all':
      massToggleAll();
      if (tradeTab !== 'transfer') return patchSellSide();
      if (!pickLeavesCoinMode()) patchTransferSide();
      return;
    case 'mass-clear':
      clearSelection();
      return tradeTab === 'transfer' ? patchTransferSide() : patchSellSide();
    case 'sell-cur': {
      const next = target.dataset.cur === 'usdc' ? 'usdc' : 'eth';
      if (sellCurrency === next || !sellCurrencies().includes(next)) return;
      sellCurrency = next;
      return patchSellSide(); // re-render the price row (unit picker vs fixed USDC)
    }
    case 'sell-dest': {
      const next = target.dataset.dest;
      if (sellDest === next) return;
      setSellDest(next);
      // The "you keep" line follows the choice (5% here, 6% on OpenSea), so re-render it too.
      return patchSellSide();
    }
    case 'offer-cur': {
      const next = target.dataset.cur === 'usdc' ? 'usdc' : 'eth';
      if (offerCurrency === next || !offerCurrencies().includes(next)) return;
      offerCurrency = next;
      // Re-render whichever offer surface is showing (modal token-offer, Creature strip, LAND strip).
      if (modalToken) patchModal();
      if (coll === 'land') patchLandOfferStrip(); else patchCollStrip();
      return;
    }
    case 'mass-apply-all': {
      const v = (root()?.querySelector('#trade-mass-all-price')?.value || '').trim();
      if (!v) return;
      pickedItems(sellSet).forEach(it => sellPrices.set(String(it.tokenId), v));
      return patchSellSide(); // rows re-read their value from sellPrices
    }
    case 'hp-open':        return openProfileView(meState?.holderProfile?.enabled ? meState.holderProfile.slug : null);
    case 'open-profile':   return openProfileView(target.dataset.slug);
    case 'holder-profile': // from the asset card — close the token modal, show the holder
      if (buyState && BUY_BUSY_PHASES.has(buyState.phase)) return; // never mid-purchase
      closeModal();
      return openProfileView(target.dataset.slug);
    case 'hp-wallets':     hpWalletsOpen = !hpWalletsOpen; hpLinkError = null; return patchProfileCard();
    case 'hp-enable':      return setHolderProfile(true);
    case 'hp-disable':     return setHolderProfile(false);
    case 'dash-profile':   return openProfileView(target.dataset.slug);
    case 'hp-link':        return linkConnectedWallet();
    case 'hp-unlink':      return unlinkProfileWallet(target.dataset.wallet);
    case 'cancel-listing': return handleCancelListing(target.dataset.listing);
    case 'edit-listing':   return openPriceEditor(target.dataset.listing);
    case 'edit-close':     return closePriceEditor();
    case 'dash-refresh': {
      if (recvLoading && activityBusy()) return;
      recvOffers = null; recvMeta = null; recvError = false;
      patchDashboardView();
      refreshPortfolio();
      refreshActivity();
      return loadOffersReceived();
    }
    // Any asset shown on a page: open it, in its own collection.
    case 'asset-open':     return openAsset(target.dataset.token, target.dataset.coll);
    // A collection bid is an offer on any one of yours, so taking it starts with picking which.
    case 'dash-sell':      return openTradeTab('sell');
    case 'accept-offer':   return askAccept(target.dataset.offer, target.dataset.token || undefined);
    case 'instant-sell':   return askAccept(target.dataset.offer, sellSel);
    case 'land-instant-sell': return askAcceptLand(target.dataset.offer, target.dataset.protocol, target.dataset.token);
    case 'accept-confirm': {
      const p = pendingAccept; pendingAccept = null; patchConfirmAccept();
      if (!p) return;
      if (p.kind === 'land') handleAcceptLandOffer(p.orderHash, p.protocolAddress, p.tokenId, p.netEth);
      else handleAcceptOffer(p.offerId, p.tokenId ?? undefined);
      return;
    }
    case 'accept-cancel':  pendingAccept = null; return patchConfirmAccept();
    case 'add-eth-token':  return addEthToken();
    case 'add-weth-token': return addWethToken();
    case 'unwrap-weth':    return handleUnwrapWeth();
    // --- The two money views ---------------------------------------------------------
    // Opening one is NAVIGATION now, not a flag flip: it pushes a URL, so the back button
    // works and the screen can be linked to. Everything inside them is the module's own.
    case 'cashout-open':
      // The sold card's button already says "Cash out to Ethereum", so following it with
      // "what next with your ETH?" is a dead beat — that entry point skips the chooser.
      return openFundsView('cash-out', { step: target.dataset.step || 'intent' });
    case 'topup-open':
      return openFundsView('add-funds', { step: target.dataset.step || 'intent' });
    case 'funds-exit':
      return closeFundsView();
    // The done card's "Where to sell it" button. Pure navigation into Guides ›
    // Marketplace › Cash out, landing on the comparison. pushState plus a synthetic
    // popstate reuses app.js's own router (route() is synchronous), so this needs no
    // import and no reload. Deliberately NOT in WRITE_ACTS: a member who is mid-cash-out
    // during an orderbook outage needs this more than anyone, not less.
    case 'cashout-howto': {
      // The done card also renders inside the buy modal's funds panel, so close that too.
      if (modalToken) closeModal();
      gotoCashoutGuide('gm-paid');
      return;
    }
    // Same hand-off for a USDT refund. The payout lands on Ethereum mainnet, so the in-site
    // mover (zkEVM ETH) has nothing to do — the guide's USDT row is the whole answer. Opens
    // the row so the reader doesn't land on a collapsed page. Not in WRITE_ACTS, same
    // reason as cashout-howto.
    case 'cashout-usdt': {
      if (modalToken) closeModal();
      const row = document.getElementById('gm-usdt');
      if (row) row.open = true;
      gotoCashoutGuide(row ? 'gm-usdt' : 'gm-paid');
      return;
    }
    case 'cancel-offer':   return handleCancelOffer(target.dataset.offer);
    case 'cancel-land-offer': return handleCancelLandOffer(target.dataset.offer);
    case 'bridge-now':     return handleBridgeNow();
    case 'gas-bridge-now': return handleGasBridgeNow();
    case 'gas-assist':     return handleGasAssist();
    case 'xfer-mode':      return setXferMode(target.dataset.mode);
    case 'xfer-coin':      return setXferCoin(target.dataset.coin);
    // Sending IMX when you have none: same panel every other coin gets. The panel bridges and
    // gifts IMX, so it only means anything on zkEVM — LAND's warning offers the on-ramp instead.
    case 'xfer-gas':
      if (coll !== 'creatures') return;
      return showGasHelp('transfer', retryForm('#trade-transfer-form', handleCoinSend));
    case 'imx-max':        return coinMaxClick();
    case 'xfer-net-ack':
      xferNetAck = !xferNetAck;
      return patchTransferSide();
    case 'imx-again':      xferSendState = null; xferAmount = ''; return patchTransferSide();
    case 'onramp':         return openOnramp(target.dataset.chain, target.dataset.token, Number(target.dataset.fiat) || 0);
    case 'bridge-dismiss': return dismissBridge();
    case 'mmwarn-dismiss':
      try { localStorage.setItem('hcc-mmwarn-' + mmBuggyVersion, '1'); } catch { /* fine */ }
      return patchWalletNotice();
    case 'safety-ack':
      if (safetyRemainingMs() > 0) return; // button is disabled; belt and braces
      try { localStorage.setItem(SAFETY_ACK, '1'); } catch { /* fine */ }
      safetyOpen = false;
      render();
      return connect();
    case 'safety-close':
      safetyOpen = false;
      return render();
    case 'safety-guide': return openSafetyGuide();
    case 'connect':    return connect();
    case 'switch-account': return switchAccount();
    case 'disconnect': setAccount(null); resetSellerState(); return render();
    case 'switch':     return switchNetwork(target);
    case 'loadmore':   return loadListings(false);
    case 'retry':      return loadListings(true);
    case 'refresh':    loadListings(true); if (coll === 'creatures') loadCollOffers({ force: true }); else if (coll === 'land') loadLandCollOffers({ force: true }); return;
    case 'sales-loadmore': return loadSales(false);
    case 'sales-retry':    salesItems = null; salesError = false; return loadSales(true);
    case 'sales-refresh':  salesItems = null; salesError = false; return loadSales(true);
    case 'sales-events': {
      const v = target.dataset.v;
      if (!v || v === salesEventsMode()) return;
      salesEvents = v;
      // Answer on the press: the pressed state moves now, the rows follow. Waiting for the
      // round trip to redraw the toggle reads as the button not having registered.
      patchSalesEvents();
      return loadSales(true);
    }
    case 'sale-open':      return openDeepLink(target.dataset.token, { knownListed: target.dataset.listed === '1', coll: target.dataset.coll });
    case 'seller-refresh': loadSellerData(); loadListings(true); return; // manual wallet refresh (Sell/Transfer)
    case 'flt-scope':
      if (flt.scope === target.dataset.scope) return;
      flt.scope = target.dataset.scope === 'all' ? 'all' : 'listed';
      return applyFilters();
    case 'flt-val':
      toggleTrait(target.dataset.type, target.dataset.val);
      return applyFilters();
    case 'flt-open':
      openFacet = openFacet === target.dataset.type ? null : target.dataset.type;
      return patchFilters();
    case 'flt-clear':
      salesEvents = null; salesCounts = null;
      resetFilters();
      syncFilterInputs();
      return applyFilters();
    case 'flt-rm': {
      const { kind, type, val } = target.dataset;
      if (kind === 'q') { flt.q = ''; salesEvents = null; salesCounts = null; }
      else if (kind === 'min') flt.min = '';
      else if (kind === 'max') flt.max = '';
      else if (kind === 't') toggleTrait(type, val);
      syncFilterInputs();
      return applyFilters();
    }
    case 'flt-tq-clear': {
      traitQ = '';
      const tq = root()?.querySelector('#flt-tq');
      if (tq) { tq.value = ''; tq.focus(); }
      syncTraitSearchClear();
      const tr = root()?.querySelector('#flt-traits');
      if (tr) tr.innerHTML = traitDropsHtml();
      return;
    }
    case 'chart-scale':
      // Cycle the pin: whichever mode is showing, the tap asks for the other one.
      salesScale = salesScaleMode() === 'log' ? 'linear' : 'log';
      return patchSalesChart();
    case 'guide-use': {
      const v = target.dataset.v;
      if (v == null || sellSel == null) return;
      // The suggestion is in the listing currency's own unit, so put the field in that unit
      // rather than converting a round number into pounds and back into something odd.
      if (sellCurrency !== 'usdc' && sellUnit !== 'eth') sellUnit = 'eth';
      sellPrices.set(String(sellSel), v);
      patchSellSide();
      const inp = root()?.querySelector('#trade-sell-price');
      if (inp) { inp.value = v; inp.focus(); }
      return;
    }
    case 'chart-range':
      return applyChartRange(Number(target.dataset.d) || 0);
    case 'flt-drawer':
      return setFltSheet(!fltOpenMobile);
    // --- Inventory filter (Sell/Transfer pickers) ---
    case 'inv-val':
      invToggleTrait(target.dataset.type, target.dataset.val);
      return patchInvFilter();
    case 'inv-open':
      openFacet = openFacet === target.dataset.type ? null : target.dataset.type;
      return patchInvFilter();
    case 'inv-clear': {
      resetInvFilter();
      openFacet = null;
      const q = root()?.querySelector('#inv-q'); if (q) q.value = '';
      return patchInvFilter();
    }
    case 'inv-rm': {
      const { kind, type, val } = target.dataset;
      if (kind === 'q') { invFlt.q = ''; const q = root()?.querySelector('#inv-q'); if (q) q.value = ''; }
      else if (kind === 't') invToggleTrait(type, val);
      return patchInvFilter();
    }
  }
}
function onSubmit(e) {
  // A disabled submit button still leaves Enter-in-a-text-field as a way through, so the
  // pause is enforced here too. Keyed off the same data-writes marker the sweep uses, and
  // it deliberately excludes the transfer form: moving your own items is not a market write.
  if (e.target?.hasAttribute?.('data-writes') && tradingPaused()) {
    e.preventDefault();
    setPendingFlash(t(skey('trade.health.inline')));
    render();
    return;
  }
  if (e.target?.id === 'trade-transfer-form') { e.preventDefault(); (xferMode === 'coin' ? handleCoinSend : handleMassTransfer)(e.target); }
  if (e.target?.id === 'trade-sell-form')      { e.preventDefault(); handleSell(e.target); }
  if (e.target?.id === 'trade-mass-sell-form') { e.preventDefault(); handleMassSell(); }
  if (e.target?.id === 'trade-mine-edit')      { e.preventDefault(); handleEditPrice(); }
  if (e.target?.id === 'trade-offer-form') {
    e.preventDefault();
    handleMakeOffer(e.target.dataset.token, e.target.querySelector('#trade-offer-price')?.value, 'modal');
  }
  if (e.target?.id === 'trade-coll-offer-form') {
    e.preventDefault();
    handleMakeOffer(null, e.target.querySelector('#trade-coll-offer-price')?.value, 'browse');
  }
  if (e.target?.id === 'trade-land-offer-form') {
    e.preventDefault();
    handleMakeLandOffer(e.target.querySelector('#trade-land-offer-price')?.value);
  }
}
function onChange(e) {
  if (e.target?.id === 'trade-transfer-ack') {
    transferAck = e.target.checked;
    const btn = root()?.querySelector('#trade-transfer-form #trade-send');
    if (btn) btn.disabled = !transferSendAllowed();
    return;
  }
  if (e.target?.id === 'flt-sort') {
    flt.sort = e.target.value;
    return applyFilters();
  }
  if (e.target?.id === 'inv-sort') {
    invFlt.sort = e.target.value;
    return patchInvFilter();
  }
  if (e.target?.id === 'sales-sort') {
    salesSort = e.target.value;
    return loadSales(true);
  }
  if (e.target?.id === 'trade-sell-unit') {
    const newUnit = e.target.value;
    const input = root()?.querySelector('#trade-sell-price');
    if (input) {
      const n = parseFloat(String(input.value || '').trim().replace(',', '.'));
      if (Number.isFinite(n) && n > 0) {                 // carry the typed amount across units
        const eth = toEthAmount(n, sellUnit);
        const next = eth != null ? fromEthAmount(eth, newUnit) : null;
        if (next != null) input.value = String(Number(next.toFixed(newUnit === 'eth' ? 8 : 2)));
      }
      input.placeholder = newUnit === 'eth' ? t('trade.sell.price.ph') : t('trade.sell.price.phFiat');
    }
    sellUnit = newUnit;
    try { localStorage.setItem('hcc-trade-sellunit', sellUnit); } catch { /* private mode — fine */ }
    // Mass panel has no single #trade-sell-price — re-render so every row's unit label +
    // placeholder + the running total pick up the new unit (typed amounts stay as entered).
    if (sellSet.size >= 2) { patchSellSide(); return; }
    const convEl = root()?.querySelector('#trade-price-conv');
    if (convEl) convEl.textContent = sellConvHtml(input?.value || '');
    const net = root()?.querySelector('#trade-sell-net'); // LAND only
    if (net) net.innerHTML = sellSplitHtml(input?.value || '');
    patchPriceGuide(); // its workings quote money, in whichever unit they are typing in
    return;
  }
  // Make-offer unit selector (token offer in the modal, or the collection-bid strip). Same
  // amount-carry behaviour as the Sell unit, against the shared offerUnit.
  if (e.target?.id === 'trade-offer-unit' || e.target?.id === 'trade-coll-offer-unit') {
    const isColl = e.target.id === 'trade-coll-offer-unit';
    const input = root()?.querySelector(isColl ? '#trade-coll-offer-price' : '#trade-offer-price');
    const newUnit = e.target.value;
    if (input) {
      const n = parseFloat(String(input.value || '').trim().replace(',', '.'));
      if (Number.isFinite(n) && n > 0) {
        const eth = toEthAmount(n, offerUnit);
        const next = eth != null ? fromEthAmount(eth, newUnit) : null;
        if (next != null) input.value = String(Number(next.toFixed(newUnit === 'eth' ? 8 : 2)));
      }
      input.placeholder = newUnit === 'eth' ? t('trade.offers.make.ph') : t('trade.offers.make.phFiat');
    }
    offerUnit = newUnit;
    try { localStorage.setItem('hcc-trade-offerunit', offerUnit); } catch { /* private mode — fine */ }
    const convEl = root()?.querySelector(isColl ? '#trade-coll-offer-conv' : '#trade-offer-conv');
    if (convEl) convEl.textContent = offerConvHtml(input?.value || '');
    return;
  }
  if (e.target?.id !== 'trade-currency') return;
  setCurrency(e.target.value);
  try { localStorage.setItem('hcc-trade-cur', currency); } catch { /* private mode — fine */ }
  patchGrid();
  patchSalesGrid();  // re-render sale prices in the newly picked currency (no-op off the Sales tab)
  patchSalesChart(); // and the axis, stats and tooltips that quote them
  patchPriceGuide(); // and the price guide's estimates and workings (no-op off Sell)
  if (modalToken) patchModal();
}
function onInput(e) {
  if (onActivityInput(e)) return;   // the activity search (it repaints its rows, not the box)
  // Their own typing wins over a restored recipient from here on (see transferSideHtml).
  if (e.target?.id === 'trade-to') { pendingRecipient = null; return queueTransferCheck(e.target.value); }
  // The money views own their amount boxes; each returns true when the event was theirs.
  if (onCashoutInput(e.target) || onAddFundsInput(e.target)) return;
  if (e.target?.id === 'trade-imx-amt') {
    xferAmount = e.target.value;
    patchCoinAmountUi(); // never patchTransferSide here — it would rebuild this very input
    return;
  }
  if (e.target?.id === 'inv-q') {
    invFlt.q = e.target.value.trim();
    return patchInvFilter(); // patches facets/chips/picker, not the input — focus survives
  }
  if (e.target?.id === 'trade-sell-price') {
    if (sellSel != null) sellPrices.set(String(sellSel), e.target.value); // survive re-renders
    const convEl = root()?.querySelector('#trade-price-conv');
    if (convEl) convEl.textContent = sellCurrency === 'usdc' ? '' : sellConvHtml(e.target.value); // USDC = dollars, no conversion
    const net = root()?.querySelector('#trade-sell-net'); // LAND only — element absent for Creatures
    if (net) net.innerHTML = sellSplitHtml(e.target.value);
    return;
  }
  // The price editor on a live listing: keep the typed value in state (a background
  // refresh of the strip repaints this input) and refresh only the cost line beside it.
  if (e.target?.id === 'trade-mine-price') {
    editPrice = e.target.value;
    if (editState && !EDIT_BUSY_PHASES.has(editState.phase)) editState = null; // a new price drops the last result
    refreshCancelGas();  // no-op unless the quote has gone stale
    patchMineNote();
    return;
  }
  // Per-item price on a mass-list row: store it and refresh only the running total + button
  // (never the inputs — focus/caret survive typing).
  if (e.target?.classList?.contains('trade-mass-price-in')) {
    sellPrices.set(String(e.target.dataset.token), e.target.value);
    const totalEl = root()?.querySelector('#trade-sell-side .trade-mass-total');
    const total = massSellTotal();
    if (totalEl) totalEl.innerHTML = massTotalLineHtml(total);
    const btn = root()?.querySelector('#trade-mass-submit');
    if (btn) btn.disabled = !!(massState && massState.phase === 'run') || total <= 0 || tradingPaused();
    return;
  }
  if (e.target?.id === 'trade-offer-price' || e.target?.id === 'trade-coll-offer-price') {
    const convId = e.target.id === 'trade-coll-offer-price' ? '#trade-coll-offer-conv' : '#trade-offer-conv';
    const convEl = root()?.querySelector(convId);
    if (convEl) convEl.textContent = offerCurrency === 'usdc' ? '' : offerConvHtml(e.target.value); // USDC = dollars, no conversion
    return;
  }
  if (e.target?.id === 'flt-tq') {
    traitQ = e.target.value.trim();
    syncTraitSearchClear();
    // The results live inside #flt-traits, which is NOT this input — repaint just that and
    // the caret stays exactly where it was. No request either: the vocabulary is already here.
    const tr = root()?.querySelector('#flt-traits');
    if (tr) tr.innerHTML = traitDropsHtml();
    return;
  }
  if (e.target?.id === 'flt-q') {
    const v = e.target.value.trim();
    const nowWallet = isWalletQuery(v);
    // Entering a wallet address shows its FULL holdings (listed + unlisted), so switch to
    // the "All" scope. Apply at once when it's a complete address (the view flip should feel
    // instant); debounce ordinary name/number typing so every keystroke isn't a request.
    if (nowWallet && !isWalletQuery(flt.q) && flt.scope !== 'all') flt.scope = 'all';
    // A new address is a new history: the Sales tab's All/Sales/Transfers pick belonged to
    // the wallet before it, and carrying it over hides half of the next one without saying so.
    if (v !== flt.q) { salesEvents = null; salesCounts = null; }
    flt.q = v;
    return applyFilters(nowWallet ? 0 : 300);
  }
  if (e.target?.id === 'flt-min' || e.target?.id === 'flt-max') {
    const v = e.target.value.trim().replace(',', '.');
    if (v === '' || /^\d*\.?\d*$/.test(v)) flt[e.target.id === 'flt-min' ? 'min' : 'max'] = v;
    return applyFilters(400);
  }
}
/**
 * Change the collection in view. `want` is 'creatures', 'land' or 'all'. `moveWallet: false`
 * is for a switch the reader didn't ask for as such (opening an asset of the other
 * collection): the page follows the asset, the wallet stays on its network.
 */
function switchCollection(want, { moveWallet = true } = {}) {
  const wantAll = want === 'all';
  // Both money views mean something different per collection: Add funds brings ETH onto
  // Immutable zkEVM for Creatures but buys it on Ethereum for LAND, and Cash out moves
  // ETH for one while unwrapping WETH for the other. So re-enter the flow from its
  // chooser rather than leave the old collection's screen standing under the new
  // collection's name — a member half-way through a zkEVM quote must not find it
  // relabelled Ethereum.
  const reenterFunds = onFundsView() ? tradeTab : null;
  if (reenterFunds && !leaveFundsState()) return false; // mid-signature — the switch waits
  setBrowseAll(wantAll);
  if (!wantAll) setColl(want);
  else syncCollToChain(); // both chains are valid now — act on the one the wallet is on
  resetPriceGuide(); // LAND must never be priced off Creature comparables
  syncTradeUrl(); // ?coll=land belongs in the address: the LAND market is a linkable thing
  if (reenterFunds === 'cash-out') enterCashOut({ step: 'intent' });
  else if (reenterFunds === 'add-funds') enterAddFunds({ step: 'intent' });
  try { localStorage.setItem('hcc-trade-coll', urlColl()); } catch { /* fine */ }
  tokenOffers = null;
  // Clear the "we already tried and failed" latches so switching INTO a collection
  // always re-checks it. Without this, a market that recovered would still look dead
  // until a hard reload. The health envelopes stay: they're per collection and the
  // banner should reflect what we last knew about each.
  tokenOffersError = false;
  myOffersError = false;
  landMyOffersError = false;
  collOffersRetryAttempt = 0;
  resetBrowseForView(); // clears the grid/filters; scope defaults per the new view
  syncTradeUrl();
  resetSellerState();
  render();
  // The new collection settles on a different chain — move the wallet there now,
  // so the user doesn't land on a "wrong network" pill they have to tap themselves.
  // Not when the switch only came along with opening an asset to look at it: reading
  // needs no network, and a wallet prompt nobody asked for reads as a scam.
  if (moveWallet) autoSwitchNetwork();
  loadListings(true);
  if (tradeTab === 'sales') loadSales(true);
  if (coll === 'creatures') loadCollOffers(); else if (coll === 'land') loadLandCollOffers();
  maybeLoadSeller();
  return true;
}

/**
 * Open an asset from anywhere on a page, in its own collection: a row of your activity,
 * your most valuable pieces, a listing, an offer. One of the other collection moves the page
 * to that collection first, quietly, because the detail panel reads the collection in view.
 */
function openAsset(tokenId, c) {
  if (!tokenId) return;
  const target = COLLECTIONS[c] ? c : coll;
  if (!allMode() && target !== coll && switchCollection(target, { moveWallet: false }) === false) return;
  openDeepLink(String(tokenId), { coll: target });
}

function resetSellerState() {
  owned = null; mine = null; sellSel = null; sellState = null; cancelBusy = null;
  editSel = null; editPrice = ''; editState = null; cancelGasWei = null; cancelGasAt = 0; pendingListing = null; // per-wallet
  sellSet.clear(); transferSet.clear(); sellPrices.clear(); massState = null; // drop any selection/batch
  sellCurrency = 'eth'; // the only currency LAND can list in, and a clean default per collection
  offerCurrency = 'eth'; // ditto for offers, so a USDC pick on Creatures can't leak onto LAND
  // Offers received are keyed to the wallet that holds the Creatures, so a wallet switch
  // must drop them: showing the previous account's offers with THIS account's Accept button
  // is a trade nobody can make.
  recvOffers = null; recvMeta = null; recvError = false; recvNewIds = new Set();
  clearTimeout(badgeLoadTimer); badgeLoadTimer = null;
  myOffers = null; offerState = null; offerCtx = null; acceptState = null; acceptBusyId = null;
  landMyOffers = null; landOfferState = null; landAcceptState = null; landAcceptBusy = false; setUnwrapState(null);
  sellPickOffers = null;
  transferSel = null; transferCheck = null; transferAck = false;
  // Money mode survives, but nothing measured in it does: 'eth' means a bridged ERC-20 on
  // zkEVM and the native coin on Ethereum, so a balance carried across would be a figure
  // from the wrong chain sitting under the right ticker. Drop the lot and re-read.
  xferBals = {}; xferBalsFor = null; xferGasWei = null;
  xferAmount = ''; xferSendState = null; xferNetAck = false;
  if (!xferCoins()[xferCoin]) xferCoin = xferCoinOrder()[0];
  setGasState(null); // an in-flight bridge keeps its own banner; this is just the help panel
  resetInvFilter(); openFacet = null; // inventory traits differ per collection
  clearTimeout(transferCheckTimer);
}
function ensureDelegation() {
  const el = root();
  if (!el || el._hccDelegated) return;
  el._hccDelegated = true;
  el.addEventListener('click', onClick);
  el.addEventListener('submit', onSubmit);
  el.addEventListener('change', onChange);
  el.addEventListener('input', onInput);
  // Image fallbacks (error doesn't bubble — capture phase): LAND pet renders fall
  // back to the real plot image when the parcel has no pet or the render fails.
  el.addEventListener('error', e => {
    const img = e.target;
    if (img?.tagName !== 'IMG') return;
    if (img.dataset.fallback) {
      img.src = img.dataset.fallback;
      img.classList.remove('is-pet');
      delete img.dataset.fallback;
      return;
    }
    // Highrise avatar URLs are versioned and 404 after a restyle — fall back to the
    // holder's initial (no inline onerror: the page CSP forbids inline handlers).
    const av = img.closest('.trade-holder-avatar[data-initial]');
    if (av) av.textContent = av.dataset.initial || '?';
  }, true);
}

let escWired = false;
function wireEsc() {
  if (escWired) return; escWired = true;
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (pendingAccept) { pendingAccept = null; patchConfirmAccept(); return; }
    if (openFacet) { openFacet = null; repaintFacetUI(); return; }
    if (fltOpenMobile) { setFltSheet(false); return; }
    if (safetyOpen) { safetyOpen = false; render(); return; }
    if (modalToken) closeModal();
  });
  // Any click outside an open trait popover closes it (multi-select clicks inside
  // keep it open — picking three Eyes values shouldn't take three reopens).
  document.addEventListener('click', e => {
    if (openFacet && !e.target.closest('.trade-flt-dd')) { openFacet = null; repaintFacetUI(); }
  });
}

// Is a modal or an in-flight flow on screen? render() replaces the entire subtree, so
// running it while one of these is up tears the overlay down and builds a fresh one:
// entrance animations replay, inputs lose focus and their caret, and a panel the user is
// mid-way through looks like it re-opened by itself. When something is open we patch the
// affected surfaces instead of re-rendering the world.
function overlayOpen() {
  // The money views are pages, not overlays, but they belong here for the same reason: a
  // full render eats the amount input's caret mid-quote, and #trade-app carries aria-live,
  // so repainting the whole panel also re-announces it to a screen reader.
  return !!(modalToken || onFundsView() || safetyOpen
    || (bridgeJob && !BRIDGE_TERMINAL.has(bridgeJob.phase)));
}

// Repaint everything a chain change can affect, without touching the DOM around it.
function patchChainSurfaces() {
  patchWalletBar();
  patchBridgeBanner();
  if (modalToken) patchModal();
  patchTopup();   // each is a no-op unless its own view is the one on screen
  patchCashout();
  patchGas();
}

function wireProviderEvents() {
  const p = eth();
  if (!p || p._hccTradeWired) return;
  p._hccTradeWired = true;
  p.on?.('accountsChanged', accs => {
    const next = (accs[0] || '').toLowerCase() || null;
    // MetaMask re-fires this on unlock, on permission changes, and sometimes for no visible
    // reason at all — with the SAME account. Re-rendering on those is pure disruption.
    if (next === account) return;
    setAccount(next);
    // A different wallet invalidates every balance we're holding, and those panels are the
    // one place another account's figures could linger on screen. Drop them.
    resetAddFunds(); resetCashOut(); setGasState(null);
    resetSellerState();
    render(); // a real account change does invalidate the whole view
  });
  p.on?.('chainChanged', cid => {
    const c = String(cid || '').toLowerCase();
    if (c === String(chainId || '').toLowerCase()) return; // no actual change; ignore the echo
    setChainId(c);
    // In the merged view the wallet's chain IS the choice of collection: a member who moves
    // to Ethereum in MetaMask has said "LAND" as plainly as tapping a parcel would. Follow
    // it, so the next thing they sign settles where they are.
    if (browseAll) {
      const c2 = collForChainHex(c);
      if (c2 && c2 !== coll) { setColl(c2); resetPriceGuide(); tokenOffers = null; resetSellerState(); }
    }
    // The echo of a switch WE initiated: the initiating flow patches the affected bits
    // itself — skip the full re-render (and don't wipe the seller loads it just started).
    if (expectedChainHex === c) { setExpectedChainHex(null); patchWalletBar(); return; }
    setExpectedChainHex(null); // landed somewhere we didn't ask for — the expectation is stale
    resetSellerState();
    // Switched in MetaMask by hand, mid-flow. Reflect it, but don't demolish what's open:
    // a bridge is often *why* the chain changed, and rebuilding the panel underneath it is
    // how a confirmed transaction ends up looking like it never happened.
    if (overlayOpen()) { patchChainSurfaces(); return; }
    render();
  });
}

// --- Coming back from Discord ---------------------------------------------------------
// Signing in is a full page load out to Discord and back, so everything not in the URL is
// gone by the time they land: the tab they were on, what they'd picked, where they'd
// scrolled. The gas-assist card asks people to sign in mid-flow, which makes that loss
// very visible. So stash the view on the way out and put it back on the way in.
// sessionStorage: scoped to this tab, dies with it, read exactly once.
const TRADE_RETURN_KEY = 'hcc-trade-return';
// Views the Discord round trip may restore. The money views are in here deliberately: the
// gas-assist card that sends people to Discord mid-flow lives inside Add funds, so this is
// the round trip that matters most. 'profile' stays out — it carries its own URL and slug.
const TRADE_TABS = new Set(['buy', 'sell', 'transfer', 'sales', 'history', 'add-funds', 'cash-out']);
let pendingRecipient = null;
let pendingScrollY = null;

function stashTradeReturn() {
  try {
    sessionStorage.setItem(TRADE_RETURN_KEY, JSON.stringify({
      at: Date.now(),
      tab: tradeTab,
      coll,
      token: modalToken || null,
      picks: [...transferSet].slice(0, 200),
      xferMode,
      xferCoin,
      amount: xferAmount || '',
      to: root()?.querySelector('#trade-to')?.value || '',
      y: Math.round(window.scrollY || 0),
    }));
  } catch { /* private mode or full quota — sign-in still works, it just forgets */ }
}

// One-shot. Anything older than 15 minutes is a stale tab, not a sign-in round trip, and
// yanking someone back to a view they left an hour ago would be its own bug.
function takeTradeReturn() {
  try {
    const raw = sessionStorage.getItem(TRADE_RETURN_KEY);
    sessionStorage.removeItem(TRADE_RETURN_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    return (v && typeof v === 'object' && Date.now() - v.at < 15 * 60 * 1000) ? v : null;
  } catch { return null; }
}

// Capture phase, so it still runs if something else handles the click first.
function wireSignInReturn() {
  document.addEventListener('click', e => {
    const a = e.target?.closest?.('a[href*="/api/auth/discord/login"]');
    if (a && root()?.contains(a)) stashTradeReturn();
  }, true);
}

// Scroll needs the page at its full height, and on first paint the grid is still loading,
// so the browser clamps whatever we ask for. Aim twice: now, and again once the listings
// land. Returns the second shot, which no-ops if they've scrolled themselves by then.
function restoreTradeScroll() {
  if (pendingScrollY == null) return () => {};
  const y = pendingScrollY;
  let placed = null;
  const go = () => { window.scrollTo({ top: y, behavior: 'auto' }); placed = Math.round(window.scrollY); };
  requestAnimationFrame(go);
  return () => {
    if (pendingScrollY == null) return;
    pendingScrollY = null;
    if (placed != null && Math.abs(window.scrollY - placed) > 4) return; // they took over
    requestAnimationFrame(go);
  };
}

// What the shell offers its feature modules. Registered once, at module scope, so a feature
// can call it the moment it is imported — before loadMarketplace() has run, if a deep link
// gets there first.
//
// Everything here is bridge or gas machinery that both money views need. When those two are
// extracted into js/market/bridge.js and js/market/gas.js, each line below becomes a direct
// import in the feature and disappears from this list; nothing else has to change.
provide({
  render,
  fmtListingAmt,
  patchDashRefresh,
  setBridgeJob, trackBridge, runBridge, patchBridgeBanner,
  isCashout, isGasBridge, isOutBridge,
  bridgeCardHtml, bridgeStatusHtml, bridgeCoinHtml,
  showGasHelp, gasHelpHtml, patchGas,
  unwrapStatusHtml, openOnramp, skey, tipHtml,
  patchWalletBar, refreshBalance, closeModal, maybeLoadSeller,
  patchSellView, patchTransferView, patchTransferSide,
});

export async function loadMarketplace() {
  setLoadedOnce(true);
  try { const c = localStorage.getItem('hcc-trade-cur'); if (c && CURRENCIES.includes(c)) setCurrency(c); } catch { /* fine */ }
  try { const u = localStorage.getItem('hcc-trade-sellunit'); if (u && CURRENCIES.includes(u)) sellUnit = u; } catch { /* fine */ }
  try { const u = localStorage.getItem('hcc-trade-offerunit'); if (u && CURRENCIES.includes(u)) offerUnit = u; } catch { /* fine */ }
  // 'all' is remembered like a collection, but it sets the scope and leaves the acting
  // collection at its default — the wallet still has to be on one chain.
  try {
    const k = localStorage.getItem('hcc-trade-coll');
    if (k === 'all') setBrowseAll(true);
    else if (k && COLLECTIONS[k]) setColl(k);
  } catch { /* fine */ }
  flt.scope = browseDataset().defaultScope;
  // Deep link (/trade?coll=…&token=…): land straight on that token's detail modal.
  // The coll param wins over the saved preference for this visit, without persisting.
  let deepToken = null;
  try {
    const params = new URLSearchParams(location.search);
    const wantColl = params.get('coll');
    if (wantColl === 'all') setBrowseAll(true);
    else if (COLLECTIONS[wantColl]) { setBrowseAll(false); setColl(wantColl); }
    const tk = (params.get('token') || '').trim();
    if (/^\d{1,80}$/.test(tk)) deepToken = tk;
    // …&t=Type:Value (repeatable) opens Browse already filtered — how the Collections
    // trait showcase hands a trait over ("show me Creatures with these eyes"). Same wire
    // shape the server's browse query takes, so the two ends can't drift apart.
    for (const pair of params.getAll('t').slice(0, 40)) {
      // Same split the server does: a leading 'c:'/'l:' is the collection the facet belongs
      // to (merged view only) and is not part of the type name.
      const pm = /^([cl]):/.exec(pair);
      const rest = pm ? pair.slice(2) : pair;
      const i = rest.indexOf(':');
      if (i < 1) continue;
      const type = (pm ? `${pm[1]}:` : '') + rest.slice(0, i).slice(0, 60);
      const value = rest.slice(i + 1).slice(0, 120);
      if (!value) continue;
      // A bare type came from a single-collection link (the trait showcase). It can't match
      // anything in the merged grid, so honour the link and leave the merged scope.
      if (!pm) setBrowseAll(false);
      if (!flt.traits.has(type)) flt.traits.set(type, new Set());
      flt.traits.get(type).add(value);
    }
    // A trait with nothing listed still has Creatures to look at, so the link can ask for
    // the whole collection rather than dropping the visitor on an empty grid.
    if (params.get('scope') === 'all') flt.scope = 'all';
  } catch { /* malformed query — ignore */ }

  // Put them back where they were before the Discord round trip. Everything is validated
  // on the way in: it's our own data, but it survived a trip through storage.
  const back = takeTradeReturn();
  if (back) {
    if (COLLECTIONS[back.coll]) { setBrowseAll(false); setColl(back.coll); }
    if (TRADE_TABS.has(back.tab)) setTradeTab(back.tab);
    for (const id of (Array.isArray(back.picks) ? back.picks : []).slice(0, 200)) {
      if (/^\d{1,80}$/.test(String(id))) transferSet.add(String(id));
    }
    if (back.xferMode === 'coin') xferMode = 'coin';
    if (xferCoins()[back.xferCoin]) xferCoin = back.xferCoin; // validated against the restored collection
    if (typeof back.amount === 'string') xferAmount = back.amount.slice(0, 32);
    // An explicit ?token= in the URL is a deliberate deep link, so it wins.
    if (!deepToken && /^\d{1,80}$/.test(String(back.token || ''))) deepToken = String(back.token);
    if (IS_ADDR.test(String(back.to || '').trim().toLowerCase())) pendingRecipient = String(back.to).trim();
    if (Number.isFinite(back.y)) pendingScrollY = back.y;
  }

  wireEsc();
  wireTips();
  wireSignInReturn();
  wireProviderEvents();
  detectWalletBug();
  if (eth()) {
    try {
      const accs = await eth().request({ method: 'eth_accounts' });
      setAccount((accs[0] || '').toLowerCase() || null);
      if (account) setChainId(await eth().request({ method: 'eth_chainId' }));
    } catch { /* leave disconnected */ }
  }
  walletProbing = false;
  // A money view opened by the router rendered before this resolved. Now that the wallet
  // has answered, give it the balances it was waiting on.
  if (account && onFundsView()) {
    if (tradeTab === 'cash-out') enterCashOut({ step: 'intent' });
    else enterAddFunds({ step: 'intent' });
  }
  // Resume a bridge that was in flight when the page was last closed — the user can
  // navigate away or reload without ever losing sight of their money.
  const saved = loadSavedBridge();
  if (saved) {
    setBridgeJobRaw(saved);
    if (saved.phase === 'waiting' || saved.phase === 'slow') {
      bridgeJob.phase = 'waiting';
      trackBridge();
    }
  }
  render();
  const settleScroll = restoreTradeScroll();
  loadListings(true).finally(settleScroll);
  if (coll === 'creatures') loadCollOffers(); else if (coll === 'land') loadLandCollOffers();
  // Landing straight on Sell or Transfer (a restored view does that) needs the inventory,
  // which only the tab click used to trigger.
  if (tradeTab === 'sell' || tradeTab === 'transfer') maybeLoadSeller();
  if (tradeTab === 'dashboard') maybeLoadDashboard();
  if (deepToken) openDeepLink(deepToken);
}

// Re-render from in-memory state on language switch (no refetch).
export function rerenderMarketplace() {
  if (loadedOnce && root()) render();
}
