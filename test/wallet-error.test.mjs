// node --test test/
//
// The parser behind the "Details" line on a generic wallet error. It has to pull the real
// reason out of however a wallet wraps it, and must never pass on a signature or calldata.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { walletErrorKind, walletErrorDetail, tidyMessage, makeRef } from '../js/market/core/wallet-error.js';

test('known failures keep their own kind (and so get no details line)', () => {
  assert.equal(walletErrorKind({ code: 4001, message: 'MetaMask Tx Signature: User denied transaction signature.' }), 'rejected');
  assert.equal(walletErrorKind({ code: -32002, message: 'Request already pending.' }), 'pending');
  assert.equal(walletErrorKind({ code: -32000, message: 'insufficient funds for gas * price + value' }), 'gas');
  assert.equal(walletErrorKind({ code: 4902, message: 'Unrecognized chain ID' }), 'network');
  assert.equal(walletErrorKind({ code: -32603, message: 'Internal JSON-RPC error.' }), null);
  assert.equal(walletErrorKind(undefined), null);
});

test('a site MetaMask has not authorized reads as unauthorized, not generic', () => {
  // The exact error from the December 2026 ticket's console.
  assert.equal(walletErrorKind({ code: 4100, message: 'The requested account and/or method has not been authorized by the user.' }), 'unauthorized');
  assert.equal(walletErrorKind({ message: 'The requested method has not been authorised by the user.' }), 'unauthorized');
});

test('a wallet that never answers, or says it is disconnected, reads as stalled', () => {
  assert.equal(walletErrorKind({ code: 'WALLET_STALLED', message: 'The wallet stopped answering this page.' }), 'stalled');
  assert.equal(walletErrorKind({ code: 4900, message: 'Disconnected' }), 'stalled');
});

test('MetaMask -32603: the reason under data wins over the vague top message', () => {
  const d = walletErrorDetail({
    code: -32603, message: 'Internal JSON-RPC error.',
    data: { code: -32000, message: 'execution reverted: ERC721: caller is not token owner' },
  });
  assert.equal(d.code, '-32603');
  assert.equal(d.innerCode, '-32000');
  assert.equal(d.message, 'execution reverted: ERC721: caller is not token owner');
});

test('a reason nested under data.originalError is found, revert data is not shown', () => {
  const d = walletErrorDetail({
    code: -32603, message: 'Internal JSON-RPC error.',
    data: { originalError: { code: 3, message: 'execution reverted', data: '0x08c379a0' + 'ab'.repeat(100) } },
  });
  assert.equal(d.innerCode, '3');
  assert.equal(d.message, 'execution reverted');
});

test('a node answer pasted into the message as JSON still yields its reason', () => {
  const d = walletErrorDetail({ code: -32603, message: 'Internal JSON-RPC error.\n{\n  "code": -32000,\n  "message": "nonce too low"\n}' });
  assert.match(d.message, /nonce too low/);
});

test('signatures and calldata are cut; a transaction hash survives', () => {
  const sig = '0x' + 'a1'.repeat(65);   // 65-byte signature, 132 hex chars
  const hash = '0x' + 'b2'.repeat(32);  // 32-byte tx hash, 64 hex chars
  const out = tidyMessage(`signed ${sig} for tx ${hash}`, 400);
  assert.ok(!out.includes('a1a1a1a1'), out);
  assert.ok(out.includes(hash), out);
  assert.ok(!tidyMessage('raw ' + 'c3'.repeat(40), 400).includes('c3c3c3c3'));
});

test('long messages are capped for one line of UI', () => {
  const d = walletErrorDetail({ code: -32603, message: 'x '.repeat(400) });
  assert.ok(d.message.length <= 140, String(d.message.length));
  assert.ok(d.message.endsWith('…'));
});

test('a plain JS error with no code is named', () => {
  const d = walletErrorDetail(new TypeError("Cannot read properties of undefined (reading 'to')"));
  assert.equal(d.code, null);
  assert.match(d.message, /^TypeError: Cannot read properties/);
});

test('ethers-style string codes pass, junk codes do not', () => {
  assert.equal(walletErrorDetail({ code: 'CALL_EXCEPTION', message: 'missing revert data' }).code, 'CALL_EXCEPTION');
  assert.equal(walletErrorDetail({ code: 'x'.repeat(80), message: 'm' }).code, null);
});

test('odd inputs never throw', () => {
  assert.deepEqual(walletErrorDetail(null), { code: null, innerCode: null, message: '' });
  assert.equal(walletErrorDetail('boom').message, 'boom');
  const loop = { code: -32603, message: 'Internal JSON-RPC error.' };
  loop.data = loop; // a wallet that wraps an error in itself must not hang us
  assert.equal(walletErrorDetail(loop).message, 'Internal JSON-RPC error.');
});

test('support IDs are 6 characters a member can read off a screen', () => {
  for (let i = 0; i < 500; i++) {
    const ref = makeRef();
    // The same pattern server.js accepts on POST /api/market/client-error.
    assert.match(ref, /^[2-9A-HJ-NP-Z]{6}$/);
  }
});
