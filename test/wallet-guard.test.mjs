// node --test test/
//
// The guard that turns a silent wallet into an error. A tab left open across a MetaMask
// update has a dead link to the extension: requests never answer, and a sell used to spin
// on "Preparing your listing..." for good.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guardProvider } from '../js/market/core/wallet-guard.js';

const never = () => new Promise(() => {});

// A fake EIP-1193 provider: `answer(method)` returns what request() resolves to, or a
// promise that never settles. It records every method it was asked for.
function fakeProvider(answer) {
  const asked = [];
  return {
    asked,
    request: ({ method }) => { asked.push(method); return answer(method); },
    on: (ev, fn) => asked.push(`on:${ev}`),
  };
}

test('a read that never answers rejects as WALLET_STALLED', async () => {
  const p = fakeProvider(never);
  const g = guardProvider(p, { readMs: 20, pingMs: 20 });
  await assert.rejects(g.request({ method: 'eth_getBalance', params: ['0x0', 'latest'] }), { code: 'WALLET_STALLED' });
});

test('a send is never made when the wallet does not answer the ping', async () => {
  const p = fakeProvider(never);
  const g = guardProvider(p, { readMs: 20, pingMs: 20 });
  await assert.rejects(g.request({ method: 'eth_sendTransaction', params: [{}] }), { code: 'WALLET_STALLED' });
  assert.deepEqual(p.asked, ['eth_chainId']);
});

test('a disconnected wallet (4900) stops the send too', async () => {
  const p = fakeProvider(m => m === 'eth_chainId'
    ? Promise.reject(Object.assign(new Error('Disconnected'), { code: 4900 }))
    : Promise.resolve('0xhash'));
  const g = guardProvider(p, { readMs: 20, pingMs: 20 });
  await assert.rejects(g.request({ method: 'eth_sendTransaction', params: [{}] }), { code: 4900 });
  assert.deepEqual(p.asked, ['eth_chainId']);
});

test('a live wallet gets the send, with no time limit on the member', async () => {
  // The send answers well after pingMs and readMs: a member reading the confirmation.
  const p = fakeProvider(m => m === 'eth_chainId'
    ? Promise.resolve('0x343b')
    : new Promise(res => setTimeout(() => res('0xhash'), 60)));
  const g = guardProvider(p, { readMs: 20, pingMs: 20 });
  assert.equal(await g.request({ method: 'eth_sendTransaction', params: [{}] }), '0xhash');
  assert.deepEqual(p.asked, ['eth_chainId', 'eth_sendTransaction']);
});

test('the wallet\'s own errors pass through unchanged', async () => {
  const p = fakeProvider(m => m === 'eth_chainId'
    ? Promise.resolve('0x343b')
    : Promise.reject(Object.assign(new Error('The requested account and/or method has not been authorized by the user.'), { code: 4100 })));
  const g = guardProvider(p, { readMs: 20, pingMs: 20 });
  await assert.rejects(g.request({ method: 'eth_sendTransaction', params: [{}] }), { code: 4100 });
});

test('reads that answer in time come straight back; events still wire', async () => {
  const p = fakeProvider(m => Promise.resolve(m === 'eth_accounts' ? ['0xabc'] : '0x343b'));
  const g = guardProvider(p, { readMs: 50, pingMs: 50 });
  assert.deepEqual(await g.request({ method: 'eth_accounts' }), ['0xabc']);
  g.on('accountsChanged', () => {});
  assert.deepEqual(p.asked, ['eth_accounts', 'on:accountsChanged']);
});
