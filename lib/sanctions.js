'use strict';

// Sanctions screening for any address we're about to SEND value to.
//
// Reading the chain for anyone is fine. Paying someone is different: the gas faucet
// moves real value out of a company wallet to a member-controlled address, and doing
// that for an OFAC-designated address is a problem no matter how small the amount.
// So every grant is screened first.
//
// Two layers:
//   1. A local denylist (SANCTIONS_DENYLIST), for anything we're told to block by hand.
//   2. OFAC's own SDN list, downloaded from Treasury and held on this server.
//
// Why Treasury's file and nothing in between. Until December 2026 this asked the
// Chainalysis on-chain oracle. On 2026-12-09 we found it hadn't changed since 2026-03-18:
// of the 127 EVM addresses on OFAC's list that day it passed 45, and 36 of those OFAC
// listed after March. A stale oracle doesn't fail, it answers "not sanctioned", so
// failing closed never caught it. The 12 addresses it flagged that OFAC doesn't list were
// delisted leftovers (one is the Tornado Cash proxy), so it added nothing as a second
// check, and it was the one thing tying a member's click to a mainnet RPC node (see the
// 2026-09-09 outage in lib/gas-faucet.js). Paid screening APIs fix staleness by sending every
// member's wallet to a third party. We don't do that: we download the whole list, so
// nobody outside learns which addresses we ask about.
//
// What we take from the file: every 0x address in it. OFAC files EVM addresses under
// several coin tags (ETH, USDT, USDC, ARB, BSC and ETC on 2026-12-09) and adds new tags
// as it goes. An EVM address is the same key on every EVM chain, Immutable zkEVM
// included, so trusting a tag list would only be a way to miss one.
//
// FAIL CLOSED. With no list, or a list we haven't confirmed with Treasury in MAX_AGE, we
// refuse the grant rather than guess. An address on the list we hold is refused however
// old that list is. SANCTIONS_FAIL_OPEN=1 relaxes the rule for local dev only.
//
// A member's click never waits on Treasury: the list refreshes in the background and the
// screen is a lookup. The list is also saved to Postgres, so a deploy during a Treasury
// outage keeps the list it had. That is the redundancy here. A dozen failed downloads in a
// row (three days) have to pass before anyone is refused.

// Treasury's Sanctions List Service. It answers with a redirect to a signed S3 link.
const SDN_URL = 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML';

const HOUR = 60 * 60 * 1000;
const REFRESH_MS = 6 * HOUR;           // OFAC publishes on weekdays; four checks a day is plenty
const RETRY_MS = 15 * 60 * 1000;       // after a failed download
const MAX_AGE_MS = 72 * HOUR;          // past this, refuse: the list may be missing designations
const DOWNLOAD_TIMEOUT_MS = 3 * 60 * 1000;
const MAX_BYTES = 200 * 1024 * 1024;   // the file is ~30 MB; this only stops a runaway
// The file held 127 EVM addresses on 2026-12-09. Far fewer means the file changed shape,
// not that OFAC delisted most of its crypto targets overnight, so we keep the list we have
// and let a human look.
const MIN_ADDRESSES = 50;

const FAIL_OPEN = process.env.SANCTIONS_FAIL_OPEN === '1';

const DENYLIST = new Set(
  (process.env.SANCTIONS_DENYLIST || '')
    .split(',').map(a => a.trim().toLowerCase()).filter(a => /^0x[0-9a-f]{40}$/.test(a)),
);

// The lookahead stops a 64-character hash from passing as an address made of its first
// 40 characters.
const ADDRESS = /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g;

let held = null;     // { addresses: Set, published, checkedAt } — the list in force
let store = null;    // lib/db.js, set by start()
let timer = null;
let inflight = null;
let failing = false; // so a long outage writes one audit row, not one per retry

// Read Treasury's SDN file as it streams in and keep every EVM address in it. Streaming
// means the 30 MB file never sits in memory whole. `chunks` is any async iterable of
// bytes: a fetch body in production, a file split at awkward places in a test.
async function readSdn(chunks) {
  const decoder = new TextDecoder();
  const found = new Set();
  let head = '', carry = '', bytes = 0;

  const take = (text, final) => {
    ADDRESS.lastIndex = 0;
    for (let m; (m = ADDRESS.exec(text));) {
      // A match that runs to the end of the text may go on in the next chunk. Leave it
      // for the next pass, which sees what follows it.
      if (!final && m.index + m[0].length >= text.length) break;
      found.add(m[0].toLowerCase());
    }
  };

  for await (const chunk of chunks) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BYTES) throw new Error(`SDN file passed ${MAX_BYTES} bytes`);
    const fresh = decoder.decode(chunk, { stream: true });
    if (head.length < 4096) head += fresh.slice(0, 4096 - head.length);
    const text = carry + fresh;
    take(text, false);
    carry = text.slice(-64);
  }
  const last = carry + decoder.decode();
  take(last, true);

  // An error page or a cut-off download must never pass for a short list.
  if (!/<sdnList[\s>]/.test(head)) throw new Error('download is not an SDN list');
  if (!last.includes('</sdnList>')) throw new Error('SDN file was cut short');
  const published = (head.match(/<Publish_Date>([^<]{1,40})<\/Publish_Date>/) || [])[1] || null;
  return { addresses: found, published, bytes };
}

async function download() {
  const res = await fetch(SDN_URL, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Error(`Treasury answered HTTP ${res.status}`);
  const list = await readSdn(res.body);
  if (list.addresses.size < MIN_ADDRESSES) {
    throw new Error(`only ${list.addresses.size} addresses in the SDN file (expected ${MIN_ADDRESSES}+)`);
  }
  return list;
}

async function doRefresh() {
  let list;
  try {
    list = await download();
  } catch (err) {
    console.error('[sanctions] OFAC list download failed:', err.message);
    if (!failing && store) {
      store.recordEvent({
        event: 'sanctions.refresh_failed', ok: false,
        detail: { error: err.message, heldSince: held ? new Date(held.checkedAt).toISOString() : null },
      });
    }
    failing = true;
    return false;
  }
  if (failing) console.log('[sanctions] OFAC list download working again.');
  failing = false;

  const checkedAt = Date.now();
  const before = held ? held.addresses : new Set();
  const added = [...list.addresses].filter(a => !before.has(a));
  const removed = [...before].filter(a => !list.addresses.has(a));
  held = { addresses: list.addresses, published: list.published, checkedAt };

  // The audit trail records which list was in force when, so any grant can be checked
  // against the list we actually screened it with.
  if (added.length || removed.length) {
    console.log(`[sanctions] OFAC list now ${list.addresses.size} addresses (published ${list.published}): +${added.length} -${removed.length}`);
    store?.recordEvent({
      event: 'sanctions.list_updated',
      detail: { published: list.published, count: list.addresses.size, added, removed },
    });
  }
  try {
    await store?.saveSanctionsList({ addresses: [...list.addresses], published: list.published, checkedAt });
  } catch (err) {
    // Still in force in memory; only a restart would lose it.
    console.error('[sanctions] could not save the OFAC list:', err.message);
  }
  return true;
}

// One download at a time, however many callers ask. Never rejects: it runs from a timer,
// and an unhandled rejection there would take the whole server down.
function refresh() {
  if (!inflight) {
    inflight = doRefresh()
      .catch(err => { console.error('[sanctions] refresh failed:', err.message); return false; })
      .finally(() => { inflight = null; });
  }
  return inflight;
}

function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(async () => schedule((await refresh()) ? REFRESH_MS : RETRY_MS), ms);
  timer.unref?.();
}

function status() {
  if (!held) return { count: 0, published: null, checkedAt: null, fresh: false };
  return {
    count: held.addresses.size,
    published: held.published,
    checkedAt: held.checkedAt,
    fresh: Date.now() - held.checkedAt <= MAX_AGE_MS,
  };
}

// Load the saved list, then keep it current. Downloads straight away unless the saved
// list was checked within the last refresh period, so a deploy doesn't re-fetch 30 MB.
// Resolves with status() once the list in force is settled.
async function start(db) {
  if (store) return status();
  store = db;
  try {
    const saved = await store.getSanctionsList();
    if (saved && saved.addresses.length >= MIN_ADDRESSES) {
      held = { addresses: new Set(saved.addresses), published: saved.published, checkedAt: saved.checkedAt };
    }
  } catch (err) {
    console.error('[sanctions] could not read the saved OFAC list:', err.message);
  }
  const age = held ? Date.now() - held.checkedAt : Infinity;
  if (age < REFRESH_MS) schedule(REFRESH_MS - age);
  else schedule((await refresh()) ? REFRESH_MS : RETRY_MS);
  return status();
}

// Screen one address. Returns { ok, sanctioned, source }:
//   ok:false        → we could not get an answer; the caller must NOT pay.
//   sanctioned:true → designated; refuse and log.
// Never throws.
async function screen(address) {
  const addr = String(address || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(addr)) return { ok: false, sanctioned: false, source: 'bad_address' };
  if (DENYLIST.has(addr)) return { ok: true, sanctioned: true, source: 'denylist' };
  if (held?.addresses.has(addr)) return { ok: true, sanctioned: true, source: 'ofac_sdn' };

  // Fail closed: no list, or one too old to trust, means no payment (unless a dev
  // explicitly opted out).
  const why = !held ? 'list_missing' : Date.now() - held.checkedAt > MAX_AGE_MS ? 'list_stale' : null;
  if (why) {
    console.error(`[sanctions] screen refused (${why})`);
    return { ok: FAIL_OPEN, sanctioned: false, source: why };
  }
  return { ok: true, sanctioned: false, source: 'ofac_sdn' };
}

module.exports = { screen, start, status, refresh, readSdn, MAX_AGE_MS };
