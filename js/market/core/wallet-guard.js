// A wallet that has stopped answering must fail, not hang.
//
// When MetaMask updates or reloads, a tab that was already open keeps its old link to the
// extension, and that link is dead: every request sent down it waits forever. The page
// can't tell a dead link from a slow one, so a sell sat on "Preparing your listing..." with
// no popup and no error (a December 2026 ticket). This wraps the provider so a silent wallet
// ends in a clear error the member can act on: reload the page.
//
// No DOM and no i18n, so Node tests it with a fake provider (test/wallet-guard.test.mjs).

import { WALLET_STALLED } from './wallet-error.js';

// Methods the wallet answers by itself, with no window for the member. A healthy wallet
// answers the local ones at once and the ones that go to the node within a few seconds, so
// a long silence means the link is gone. Anything not listed may open a MetaMask window,
// where a member can take as long as they like, so it gets no timeout of its own.
const READS = new Set([
  'eth_chainId', 'eth_accounts', 'net_version', 'web3_clientVersion', 'wallet_getPermissions',
  'eth_blockNumber', 'eth_getBalance', 'eth_call', 'eth_gasPrice', 'eth_estimateGas',
  'eth_getTransactionReceipt', 'eth_getTransactionCount', 'eth_getCode', 'eth_feeHistory',
  'eth_maxPriorityFeePerGas', 'eth_getBlockByNumber', 'eth_getLogs',
]);

export function stalledError() {
  return Object.assign(new Error('The wallet stopped answering this page.'), { code: WALLET_STALLED });
}

function within(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(stalledError()), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Wrap an EIP-1193 provider so no request can hang forever.
 *
 * A read that doesn't answer within `readMs` rejects with a WALLET_STALLED error. Before
 * any request that may open a MetaMask window, the wallet is asked for its chain id: if that
 * gets no answer within `pingMs`, or the wallet says it is disconnected (4900), the request
 * is never sent and the caller gets the same error. A wallet that answers the ping gets the
 * real request with no time limit, so a member reading a confirmation is never cut off.
 *
 * Returns only what the marketplace uses: request, on, removeListener.
 */
export function guardProvider(p, { readMs = 15000, pingMs = 8000 } = {}) {
  async function request(args) {
    if (READS.has(args?.method)) return within(p.request(args), readMs);
    try {
      await within(p.request({ method: 'eth_chainId' }), pingMs);
    } catch (err) {
      if (err?.code === WALLET_STALLED || err?.code === 4900) throw err;
      // Any other answer still proves the link is alive; let the real request decide.
    }
    return p.request(args);
  }
  return {
    request,
    on: (...a) => p.on?.(...a),
    removeListener: (...a) => p.removeListener?.(...a),
  };
}
