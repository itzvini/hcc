// Reading a wallet error: which kind it is, and, for the kind we have no plain sentence for,
// the code and a short message a member can screenshot and a moderator can act on.
//
// Pure on purpose: no DOM, no i18n, no network. chain.js turns the result into copy and a
// report; Node tests it as is (test/wallet-error.test.mjs).

/** The code wallet-guard.js gives a request the wallet never answered. */
export const WALLET_STALLED = 'WALLET_STALLED';

/**
 * The failures we can explain in plain words, or null for everything else. friendlyError
 * maps each kind to its own sentence; null is the generic "something went wrong" case.
 */
export function walletErrorKind(err) {
  const code = err?.code;
  const msg = String(err?.message || '').toLowerCase();
  if (code === 4001 || /user rejected|user denied|rejected the request/.test(msg)) return 'rejected';
  // 4100: MetaMask hasn't given this site the account, or the network, it was asked to use.
  // Newer builds grant a site accounts and networks one by one, so a site can read balances
  // and show the account as connected while every send is refused (a December 2026 ticket).
  if (code === 4100 || /has not been authori[sz]ed/.test(msg)) return 'unauthorized';
  // No answer at all (wallet-guard.js), or the wallet says the page's link to it is down.
  if (code === WALLET_STALLED || code === 4900) return 'stalled';
  if (code === -32002 || /already pending|already processing|request already/.test(msg)) return 'pending';
  if (/insufficient funds|insufficient balance|gas required|exceeds balance/.test(msg)) return 'gas';
  if (code === 4902 || /unrecognized chain|wrong network/.test(msg)) return 'network';
  return null;
}

// Wallet errors arrive wrapped. MetaMask hides the node's answer under `data` (and sometimes
// `data.originalError` or `data.cause`), ethers under `error` or `info.error`, a native Error
// under `cause`. The top message is often just "Internal JSON-RPC error." and the reason sits
// one or two levels down.
const NEST = ['data', 'originalError', 'cause', 'error', 'info'];
function layers(err) {
  const out = [];
  const seen = new Set();
  const walk = (e, depth) => {
    if (!e || typeof e !== 'object' || seen.has(e) || depth > 4) return;
    seen.add(e);
    out.push(e);
    for (const k of NEST) walk(e[k], depth + 1);
  };
  walk(err, 0);
  return out;
}

// A code worth showing: a JSON-RPC / EIP-1193 number, or a short word code (ethers uses
// strings like CALL_EXCEPTION). Anything longer is a payload, not a code.
function codeOf(e) {
  const c = e?.code;
  if (typeof c === 'number' && Number.isInteger(c)) return String(c);
  if (typeof c === 'string' && /^-?\d{1,6}$|^[A-Z][A-Z0-9_]{1,31}$/.test(c)) return c;
  return null;
}

// Messages that say nothing on their own. Dropped whenever a more specific one exists.
const VAGUE = /^(internal json-rpc error\.?|unknown error\.?|an unknown error occurred\.?|internal error\.?)$/i;

/**
 * Make an error message safe and short enough for one line of UI and one audit row.
 *
 * Long hex goes first: calldata, signatures and revert blobs are no use to a reader, and a
 * signature in a screenshot or a log is one we did not need to spread. A 32-byte hash (66
 * characters with 0x) survives, because a transaction hash is exactly what support wants.
 */
export function tidyMessage(s, max = 140) {
  let out = String(s ?? '')
    .replace(/0x[0-9a-fA-F]{65,}/g, '0x…')
    .replace(/\b[0-9a-fA-F]{65,}\b/g, '…')
    .replace(/\s+/g, ' ')
    .trim();
  if (out.length > max) out = out.slice(0, max - 1).trimEnd() + '…';
  return out;
}

/**
 * The wallet's own account of what failed: { code, innerCode, message }.
 *
 * `code` is the top-level code (MetaMask's -32603, say). `innerCode` is the first different
 * code further down, which is often the one that names the real problem (-32000 from the
 * node, 3 for a revert). `message` joins the distinct messages from outside in, drops the
 * vague ones, and is tidied. Any field can be null; an error with nothing usable gives
 * { code: null, innerCode: null, message: '' }.
 */
export function walletErrorDetail(err) {
  if (err == null) return { code: null, innerCode: null, message: '' };
  if (typeof err !== 'object') return { code: null, innerCode: null, message: tidyMessage(err) };

  const all = layers(err);
  const code = codeOf(err);
  const innerCode = all.slice(1).map(codeOf).find(c => c != null && c !== code) ?? null;

  const msgs = [];
  const add = raw => {
    const s = String(raw).replace(/\s+/g, ' ').trim();
    if (!s) return;
    // Skip one already said; replace one this says more fully.
    if (msgs.some(m => m.includes(s))) return;
    for (let i = msgs.length - 1; i >= 0; i--) if (s.includes(msgs[i])) msgs.splice(i, 1);
    msgs.push(s);
  };
  for (const e of all) {
    for (const k of ['shortMessage', 'reason', 'message']) {
      if (typeof e[k] !== 'string') continue;
      add(e[k]);
      // Some wallets paste the node's JSON answer into the message. Pull its message out so
      // the reason survives the length cap instead of a wall of braces.
      const inner = e[k].match(/"message"\s*:\s*"([^"]{1,300})"/);
      if (inner) add(inner[1]);
    }
  }
  const specific = msgs.filter(m => !VAGUE.test(m));
  let message = (specific.length ? specific : msgs).join(': ');
  // A plain JS error with no code (a TypeError, a failed fetch) reads better with its name.
  const name = typeof err.name === 'string' ? err.name : '';
  if (!code && name && name !== 'Error' && message && !message.startsWith(name)) message = `${name}: ${message}`;
  return { code, innerCode, message: tidyMessage(message) };
}

// No 0/O or 1/I: a member reads this code off a screen and types it into a ticket.
const REF_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** A short support ID that ties a member's screenshot to the audit row their browser sent. */
export function makeRef(len = 6) {
  const bytes = new Uint8Array(len);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += REF_ALPHABET[b % REF_ALPHABET.length];
  return out;
}
