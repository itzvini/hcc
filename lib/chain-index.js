'use strict';

// Our own record of who owns every Creature, LAND parcel and estate, read from the chains'
// Transfer logs and kept current every couple of minutes.
//
// Why it exists: holder counts used to come from Blockscout's /holders lists. In December
// 2026 both Blockscout instances (Immutable's explorer and eth.blockscout.com) put their
// APIs behind a Cloudflare challenge, and the holders page went dark. Those lists exist only
// on Blockscout. Transfer logs come from any standard node, so losing a node only means
// asking the next one.
//
// How it works: each chain has a cursor, the last block whose logs are fully applied. A pass
// asks a node for its head, reads eth_getLogs from cursor+1 to a few blocks short of that
// head (so a reorg can't take back a block we have applied), applies the transfers in order,
// and saves the new owners together with the new cursor. The first pass, from the deploy
// block, is the long one: about 4,400 requests on zkEVM and 1,200 on mainnet. After that a
// pass is a request or two.
//
// Nodes cap how many blocks one eth_getLogs may span, each in its own words. A node's span
// starts at what it is known to allow and shrinks on its own when the node refuses.
//
// It checks itself. Once caught up, each collection's token count must equal the contract's
// totalSupply() at the cursor block, and a few random tokens' owners must match ownerOf().
// Callers only use a chain that passed (usable()), so a node that quietly dropped logs can't
// put wrong holders on the page or into a voter snapshot.

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
// EstateMinted(uint256 estateId, address owner, uint32[] parcels), nothing indexed.
const ESTATE_MINTED = '0x61e22a5856592b5587565bc3f94edb44458e1a8cf97705c0450802385188a753';
const ZERO = '0x0000000000000000000000000000000000000000';
const VERIFY_EVERY_MS = 10 * 60 * 1000;
const BUSY_BACKOFF_MS = 1500;
const BUSY_PAUSE_MS = 15000;      // after a node stays busy: fewer requests at once, and a pause
const MAX_BUSY_PER_PASS = 20;
const SEL_TOTAL_SUPPLY = '0x18160ddd';
const SEL_OWNER_OF = '0x6352211e';

const CREATURE = '0xcf44b1cbc959295bbbb49935b1b339cc0aa77cda';
const LAND = '0x8bf3a40ea2337e6e4f6e540680ea6390cb3b4e11';
const ESTATE = '0x8dcbcafacfdc935d084dc19983194509813da6bd';

// "name|url|span" entries, comma-separated, to replace a chain's node list from env.
function nodesFromEnv(value) {
  const out = [];
  for (const part of String(value || '').split(',')) {
    const [name, url, span] = part.trim().split('|');
    if (name && /^https?:\/\//.test(url || '') && Number(span) > 0) out.push({ name, url, span: Number(span) });
  }
  return out.length ? out : null;
}

// Spans measured 2026-12-20. publicnode serves only recent blocks without a paid token, and
// Alchemy's free plan caps a log read at 10 blocks, so both are kept for catching up the
// last few minutes, never for the first full read (`recentOnly`).
function defaultChains(env = process.env) {
  const alchemyKey = String(env.ALCHEMY_API_KEY || '').trim();
  return {
    zkevm: {
      confirmations: 30,         // a minute of 2-second blocks
      startBlock: 25785399,      // the Creature contract's deploy block
      concurrency: 4,            // halves on its own if Immutable starts answering 429
      contracts: { [CREATURE]: 'creature' },
      topics: [TRANSFER],
      nodes: nodesFromEnv(env.CHAIN_INDEX_ZK_NODES) || [
        { name: 'immutable', url: env.ZK_RPC_URL || 'https://rpc.immutable.com', span: 5000 },
      ],
    },
    mainnet: {
      confirmations: 12,         // two and a half minutes
      startBlock: 14663360,      // the LAND contract's deploy block (estates came later)
      concurrency: 2,            // mevblocker slows to a timeout under three 10,000-block reads
      contracts: { [LAND]: 'land', [ESTATE]: 'estate' },
      // No topic filter: asking for "Transfer or EstateMinted" made mevblocker take seconds
      // per read (and time out under load), while every event from two contracts comes back
      // fast everywhere. The handful of Approval logs it adds are skipped in apply().
      topics: null,
      nodes: nodesFromEnv(env.CHAIN_INDEX_ETH_NODES) || [
        { name: 'nownodes', url: 'https://public-eth.nownodes.io', span: 50000 },
        { name: 'mevblocker', url: 'https://rpc.mevblocker.io', span: 10000 },
        { name: 'flashbots', url: 'https://rpc.flashbots.net', span: 2000 },
        { name: 'publicnode', url: 'https://ethereum-rpc.publicnode.com', span: 50, recentOnly: true },
        // The URL carries the key: log node names, never URLs.
        ...(alchemyKey ? [{ name: 'alchemy', url: `https://eth-mainnet.g.alchemy.com/v2/${alchemyKey}`, span: 10, recentOnly: true }] : []),
      ],
    },
  };
}

const hex = n => '0x' + n.toString(16);
const padUint = v => BigInt(v).toString(16).padStart(64, '0');
const tagged = (message, kind) => Object.assign(new Error(message), { kind });

// What a node's refusal means. 'busy' waits and asks the same node again; 'range' shrinks the
// span; anything else moves on to the next node.
function classify(message, status) {
  if (status === 429 || /rate.?limit|too many requests/i.test(message)) return 'busy';
  if (/archive|pruned|personal token|api.?key|apikey|unauthori[sz]ed|forbidden/i.test(message)) return 'unable';
  if (/range|blocks|limit|exceed|more than|results|max/i.test(message)) return 'range';
  return 'error';
}

// The block limit a refusal names, if it names one: "exceeded maximum block range: 5000",
// "range 49999 exceeds limit of 10000", "limited to 0 - 50 blocks range". The smallest
// positive whole number in the message is the limit in every wording seen so far.
function spanFrom(message, current) {
  const nums = (String(message).match(/\b\d+\b/g) || []).map(Number).filter(n => n > 0 && n < current);
  return nums.length ? Math.min(...nums) : Math.max(1, Math.floor(current / 2));
}

function decodeEstateMinted(data) {
  const h = String(data || '').replace(/^0x/, '');
  const word = i => h.slice(i * 64, i * 64 + 64);
  if (h.length < 64 * 4) return null;
  const estateId = BigInt('0x' + word(0)).toString();
  const offset = Number(BigInt('0x' + word(2))) / 32;
  if (!Number.isInteger(offset) || offset < 3) return null;
  const len = Number(BigInt('0x' + word(offset)));
  if (!Number.isSafeInteger(len) || len > 100000 || h.length < (offset + 1 + len) * 64) return null;
  const parcels = Array.from({ length: len }, (_, k) => BigInt('0x' + word(offset + 1 + k)).toString());
  return { estateId, parcels };
}

// The timing options exist for tests; production uses the defaults.
function createChainIndex({
  db, chains = defaultChains(), intervalMs = 2 * 60 * 1000, fetchImpl = fetch, log = console, samples = 8,
  busyPauseMs = BUSY_PAUSE_MS, busyBackoffMs = BUSY_BACKOFF_MS, logsTimeoutMs = 45000,
} = {}) {
  const owners = new Map();        // collection -> Map(tokenId -> owner)
  const estateParcels = new Map(); // estateId -> { parcels, block }
  const state = {};
  for (const [name, cfg] of Object.entries(chains)) {
    state[name] = {
      cfg,
      // Spans and parallel requests shrink per process, never in the config.
      nodes: cfg.nodes.map(n => ({ ...n, minSpan: Math.max(1, Math.floor(n.span / 16)) })),
      concurrency: cfg.concurrency,
      cursor: cfg.startBlock - 1,
      head: null,
      syncedAt: null,      // when the cursor last reached the head (null: first read not done)
      verified: false,
      verifiedAt: 0,
      checks: {},          // collection -> { tokens, totalSupply }
      corrections: 0,
      lastError: null,
      running: null,
      lastSaveAt: 0,
      settled: null,       // resolves after the first pass since start()
    };
    for (const coll of Object.values(cfg.contracts)) owners.set(coll, new Map());
  }
  let timers = [];
  let loaded = null;

  async function call(node, method, params, timeoutMs = 30000) {
    for (let attempt = 0; ; attempt++) {
      let res, text;
      try {
        res = await fetchImpl(node.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        text = await res.text();
      } catch (err) {
        // A timeout on a wide log read usually means the range is too heavy, not that the
        // node is gone, so it gets its own kind: the caller narrows the range first.
        const timedOut = err.name === 'TimeoutError' || /timeout|timed out/i.test(err.message);
        throw tagged(`${node.name} ${method}: ${err.message}`, timedOut ? 'timeout' : 'transport');
      }
      let body = null;
      try { body = JSON.parse(text); } catch { /* an HTML challenge page, a proxy error */ }
      let err = null;
      if (body?.error) {
        const msg = String(body.error.message || JSON.stringify(body.error));
        err = tagged(`${node.name} ${method}: ${msg}`, classify(msg, res.status));
        err.rpcError = true;
      } else if (!res.ok || !body) {
        err = tagged(`${node.name} ${method}: HTTP ${res.status}${body ? '' : ', not JSON'}`, res.status === 429 ? 'busy' : 'transport');
      }
      if (!err) return body.result;
      // 1.5 s, 3 s, 6 s, 12 s: about 20 seconds of patience before the caller hears "busy".
      if (err.kind === 'busy' && attempt < 4) { await new Promise(r => setTimeout(r, busyBackoffMs * 2 ** attempt)); continue; }
      throw err;
    }
  }

  async function load() {
    if (!db?.loadChainIndex) return;
    const saved = await db.loadChainIndex();
    for (const r of saved.owners) owners.get(r.collection)?.set(r.tokenId, r.owner);
    for (const e of saved.estates) estateParcels.set(e.estateId, { parcels: e.parcels, block: e.block });
    for (const cur of saved.cursors) {
      const s = state[cur.chain];
      if (!s) continue;
      s.cursor = Math.max(s.cursor, cur.block);
      s.syncedAt = cur.syncedAt ? new Date(cur.syncedAt).getTime() : null;
    }
  }

  // Apply one batch of logs in chain order, save it, then update memory, so memory never
  // holds anything the database doesn't.
  async function apply(name, logs, toBlock, synced) {
    const s = state[name];
    const { contracts } = s.cfg;
    const pos = l => [parseInt(l.blockNumber, 16), parseInt(l.logIndex, 16)];
    const sorted = logs.filter(l => !l.removed).sort((a, b) => {
      const [ab, ai] = pos(a); const [bb, bi] = pos(b);
      return ab - bb || ai - bi;
    });
    const changed = new Map();
    const estates = new Map();
    for (const l of sorted) {
      const coll = contracts[String(l.address || '').toLowerCase()];
      if (!coll) continue;
      const block = parseInt(l.blockNumber, 16);
      const t0 = String(l.topics?.[0] || '').toLowerCase();
      if (t0 === TRANSFER && l.topics.length === 4) {
        const to = ('0x' + l.topics[2].slice(26)).toLowerCase();
        const tokenId = BigInt(l.topics[3]).toString();
        changed.set(`${coll}|${tokenId}`, { collection: coll, tokenId, owner: to, block });
      } else if (t0 === ESTATE_MINTED && coll === 'estate') {
        const e = decodeEstateMinted(l.data);
        if (e) estates.set(e.estateId, { ...e, block });
        else log.warn(`chain-index ${name}: unreadable EstateMinted at block ${block}`);
      }
    }
    const kept = [], burned = [];
    for (const r of changed.values()) (r.owner === ZERO ? burned : kept).push(r);
    const estateRows = [...estates.values()];
    const quiet = !kept.length && !burned.length && !estateRows.length && !synced;
    // A stretch of empty blocks needn't be saved batch by batch: replaying it after a restart
    // changes nothing. Save the cursor every few seconds instead.
    if (!quiet || Date.now() - s.lastSaveAt > 15000) {
      if (db?.saveChainIndex) await db.saveChainIndex({ chain: name, block: toBlock, synced, owners: kept, burned, estates: estateRows });
      s.lastSaveAt = Date.now();
    }
    for (const r of kept) owners.get(r.collection).set(r.tokenId, r.owner);
    for (const r of burned) owners.get(r.collection).delete(r.tokenId);
    for (const e of estateRows) estateParcels.set(e.estateId, { parcels: e.parcels, block: e.block });
    s.cursor = toBlock;
    if (synced) s.syncedAt = Date.now();
  }

  async function getLogs(name, node, from, to) {
    const { cfg } = state[name];
    return call(node, 'eth_getLogs', [{
      address: Object.keys(cfg.contracts),
      ...(cfg.topics ? { topics: cfg.topics } : {}),
      fromBlock: hex(from),
      toBlock: hex(to),
    }], logsTimeoutMs);
  }

  async function passOn(name, node) {
    const s = state[name];
    const head = parseInt(await call(node, 'eth_blockNumber', []), 16);
    if (!Number.isFinite(head) || head <= 0) throw tagged(`${node.name}: no head`, 'transport');
    s.head = head;
    const target = head - s.cfg.confirmations;
    if (node.recentOnly && target - s.cursor > node.span * 100) throw tagged(`${node.name}: too far behind for this node`, 'unable');
    const total = Math.max(1, target - s.cursor);
    let reported = 0;
    let busy = 0;
    while (s.cursor < target) {
      const ranges = [];
      let from = s.cursor + 1;
      for (let i = 0; i < s.concurrency && from <= target; i++) {
        const to = Math.min(target, from + node.span - 1);
        ranges.push([from, to]);
        from = to + 1;
      }
      let results;
      try {
        results = await Promise.all(ranges.map(([f, t]) => getLogs(name, node, f, t)));
      } catch (err) {
        if (err.kind === 'range' && node.span > 1) {
          const next = spanFrom(err.message, node.span);
          log.warn(`chain-index ${name}: ${node.name} refused a ${node.span}-block read, using ${next}`);
          node.span = next;
          continue;
        }
        // Too slow to answer: try narrower reads, down to a sixteenth of where it started,
        // before calling the node unusable.
        if (err.kind === 'timeout' && node.span > node.minSpan) {
          node.span = Math.max(node.minSpan, Math.floor(node.span / 2));
          log.warn(`chain-index ${name}: ${node.name} timed out, reading ${node.span} blocks at a time`);
          continue;
        }
        // Rate-limited even after backing off: fewer requests at once, a pause, and on.
        if (err.kind === 'busy' && ++busy <= MAX_BUSY_PER_PASS) {
          s.concurrency = Math.max(1, Math.floor(s.concurrency / 2));
          log.warn(`chain-index ${name}: ${node.name} is rate-limiting, ${s.concurrency} request(s) at a time`);
          await new Promise(r => setTimeout(r, busyPauseMs));
          continue;
        }
        throw err;
      }
      if (results.some(r => !Array.isArray(r))) throw tagged(`${node.name} eth_getLogs: not a list`, 'transport');
      const lastBlock = ranges[ranges.length - 1][1];
      await apply(name, results.flat(), lastBlock, lastBlock >= target);
      const pct = Math.floor(((lastBlock - (target - total)) / total) * 100);
      if (total > node.span * 20 && pct >= reported + 10) {
        reported = pct - (pct % 10);
        log.log(`chain-index ${name}: ${reported}% (block ${lastBlock} of ${target})`);
      }
    }
    if (!s.syncedAt) s.syncedAt = Date.now();
    // Checked on the first pass and then every ten minutes: it costs a few calls a collection.
    if (!s.verified || Date.now() - s.verifiedAt > VERIFY_EVERY_MS) await verify(name, node);
  }

  // totalSupply() at the cursor block must match our token count for every collection, and
  // a few random tokens must have the owner ownerOf() names. A token whose owner disagrees is
  // corrected from the chain and logged; a supply that disagrees blocks the chain from use.
  async function verify(name, node) {
    const s = state[name];
    const at = hex(s.cursor);
    let ok = true;
    for (const [contract, coll] of Object.entries(s.cfg.contracts)) {
      const map = owners.get(coll);
      let supply;
      try { supply = Number(BigInt(await call(node, 'eth_call', [{ to: contract, data: SEL_TOTAL_SUPPLY }, at]))); }
      catch (err) { log.warn(`chain-index ${name}: totalSupply check skipped for ${coll} (${err.message})`); return; }
      s.checks[coll] = { tokens: map.size, totalSupply: supply };
      if (supply !== map.size) {
        ok = false;
        log.error(`chain-index ${name}: ${coll} has ${map.size} tokens, contract says ${supply} at block ${s.cursor}`);
      }
      // Distinct random tokens: a partial shuffle of the first `samples` places.
      const ids = [...map.keys()];
      const n = Math.min(samples, ids.length);
      for (let i = 0; i < n; i++) {
        const j = i + Math.floor(Math.random() * (ids.length - i));
        [ids[i], ids[j]] = [ids[j], ids[i]];
        const id = ids[i];
        let raw;
        try { raw = await call(node, 'eth_call', [{ to: contract, data: SEL_OWNER_OF + padUint(id) }, at]); }
        catch { continue; } // a revert or a hiccup proves nothing either way
        const chainOwner = ('0x' + String(raw).slice(-40)).toLowerCase();
        if (!/^0x[0-9a-f]{40}$/.test(chainOwner) || chainOwner === map.get(id)) continue;
        log.warn(`chain-index ${name}: ${coll} #${id} owner corrected from the chain`);
        s.corrections++;
        const row = { collection: coll, tokenId: id, owner: chainOwner, block: s.cursor };
        if (db?.saveChainIndex) await db.saveChainIndex({ chain: name, block: s.cursor, synced: true, owners: [row], burned: [], estates: [] });
        map.set(id, chainOwner);
      }
    }
    if (!ok && s.verified) log.error(`chain-index ${name}: no longer matches the chain; callers fall back until it does`);
    s.verified = ok;
    s.verifiedAt = Date.now();
  }

  async function pass(name) {
    const s = state[name];
    if (s.running) return s.running;
    s.running = (async () => {
      let lastErr = null;
      for (const node of s.nodes) {
        try { await passOn(name, node); s.lastError = null; return; }
        catch (err) {
          lastErr = err;
          log.warn(`chain-index ${name}: ${err.message}; trying the next node`);
        }
      }
      s.lastError = lastErr ? lastErr.message : 'no nodes';
      log.error(`chain-index ${name}: every node failed this pass (${s.lastError})`);
    })().catch(err => {
      // A failed save lands here. The cursor didn't move, so the next pass redoes the batch.
      s.lastError = err.message;
      log.error(`chain-index ${name}: pass failed (${err.message})`);
    }).finally(() => { s.running = null; });
    return s.running;
  }

  function start() {
    if (loaded) return loaded;
    loaded = load().catch(err => log.error(`chain-index: load failed (${err.message})`));
    for (const name of Object.keys(state)) {
      state[name].settled = loaded.then(() => pass(name));
      const t = setInterval(() => { pass(name); }, intervalMs);
      t.unref?.();
      timers.push(t);
    }
    return loaded;
  }

  function stop() { for (const t of timers) clearInterval(t); timers = []; }

  // Resolves once the first pass since start() is done, or after `ms`, whichever is first.
  function settled(name, ms) {
    const p = state[name]?.settled;
    if (!p) return Promise.resolve();
    return Promise.race([p, new Promise(r => setTimeout(r, ms).unref?.())]);
  }

  const usable = name => !!(state[name]?.syncedAt && state[name].verified);

  function counts(collection) {
    const out = new Map();
    for (const owner of (owners.get(collection) || new Map()).values()) out.set(owner, (out.get(owner) || 0) + 1);
    return out;
  }

  // Live estates (an owner on record) with the parcel list they were minted with, oldest mint
  // first, so a parcel that moved from one estate to another ends up with the later one.
  function estates() {
    const live = owners.get('estate') || new Map();
    return [...live].map(([estateId, owner]) => ({ estateId, owner, ...(estateParcels.get(estateId) || { parcels: null, block: 0 }) }))
      .sort((a, b) => a.block - b.block);
  }

  function status() {
    const out = {};
    for (const [name, s] of Object.entries(state)) {
      out[name] = {
        cursor: s.cursor,
        head: s.head,
        behind: s.head != null ? Math.max(0, s.head - s.cursor) : null,
        syncedAt: s.syncedAt ? new Date(s.syncedAt).toISOString() : null,
        verified: s.verified,
        checks: s.checks,
        corrections: s.corrections,
        running: !!s.running,
        lastError: s.lastError,
      };
    }
    return out;
  }

  return {
    start, stop, pass, settled, usable, status, counts, estates,
    owners: collection => owners.get(collection) || new Map(),
  };
}

module.exports = { createChainIndex, defaultChains, decodeEstateMinted, classify, spanFrom, CONTRACTS: { CREATURE, LAND, ESTATE } };
