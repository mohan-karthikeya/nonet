import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyMessage } from 'ethers';
import { DATA_BYTES, FRAME_BYTES, MAX_FRAMES, decodeFrame } from '../../lib/mesh/frame.ts';
import {
  MessageKind,
  createMessage,
  decodePayment,
  decodeReceipt,
  encodePayment,
  encodeReceipt,
  toFrames,
} from '../../lib/mesh/index.ts';
import { MAX_PAYLOAD_BYTES } from '../../lib/mesh/message.ts';
import { paymentHash } from '../../lib/payments/sign.ts';
import { NOW, samplePayment, seededRandom } from './helpers.ts';

test('a payment survives encoding and its signature still verifies', () => {
  const payment = samplePayment();
  const decoded = decodePayment(encodePayment(payment));
  assert.deepEqual(decoded, payment);
  assert.equal(verifyMessage(paymentHash(decoded), decoded.signature), payment.from);
});

test('payment amounts from 0 to the 256-bit maximum survive encoding', () => {
  for (const value of [0n, 1n, 255n, 256n, 10n ** 18n, 2n ** 256n - 1n]) {
    assert.equal(decodePayment(encodePayment({ ...samplePayment(), value })).value, value);
  }
});

test('invalid payment fields are rejected', () => {
  const payment = samplePayment();
  assert.throws(() => encodePayment({ ...payment, value: -1n }));
  assert.throws(() => encodePayment({ ...payment, value: 2n ** 256n }));
  assert.throws(() => encodePayment({ ...payment, to: '0x1234' }));
  assert.throws(() => encodePayment({ ...payment, validBefore: 2 ** 32 }));
});

test('payments with missing or extra bytes are rejected', () => {
  const bytes = encodePayment(samplePayment());
  assert.throws(() => decodePayment(bytes.slice(0, -1)));
  assert.throws(() => decodePayment(Uint8Array.from([...bytes, 0])));
});

test('receipts survive encoding', () => {
  const submitted = { paymentId: '0a1b2c3d', submitted: true, txHash: `0x${'ab'.repeat(32)}` };
  const failed = { paymentId: '0a1b2c3d', submitted: false };
  assert.deepEqual(decodeReceipt(encodeReceipt(submitted)), submitted);
  assert.deepEqual(decodeReceipt(encodeReceipt(failed)), failed);
  assert.throws(() => encodeReceipt({ paymentId: '0a1b2c3d', submitted: true }));
});

test('every frame fits in one advertisement', () => {
  const message = createMessage(MessageKind.Payment, encodePayment(samplePayment()), NOW + 60);
  for (const frame of toFrames(message, 4)) assert.ok(frame.length <= FRAME_BYTES);
});

test('the message ID depends on the content', () => {
  const a = createMessage(MessageKind.Payment, encodePayment(samplePayment(1)), NOW + 60);
  const again = createMessage(MessageKind.Payment, encodePayment(samplePayment(1)), NOW + 60);
  const b = createMessage(MessageKind.Payment, encodePayment(samplePayment(2)), NOW + 60);
  assert.equal(a.id, again.id);
  assert.notEqual(a.id, b.id);
});

test('the largest payload uses the maximum number of frames, and no more is allowed', () => {
  const message = createMessage(MessageKind.Payment, new Uint8Array(MAX_PAYLOAD_BYTES), NOW + 60);
  const frames = toFrames(message, 0);
  assert.equal(frames.length, MAX_FRAMES);
  assert.equal(decodeFrame(frames[MAX_FRAMES - 1])?.data.length, DATA_BYTES);
  assert.throws(() =>
    createMessage(MessageKind.Payment, new Uint8Array(MAX_PAYLOAD_BYTES + 1), NOW + 60)
  );
});

test('malformed frames are ignored', () => {
  const message = createMessage(MessageKind.Payment, encodePayment(samplePayment()), NOW + 60);
  const good = toFrames(message, 4)[0];
  const change = (index: number, value: number) => {
    const copy = good.slice();
    copy[index] = value;
    return copy;
  };
  assert.ok(decodeFrame(good));
  assert.equal(decodeFrame(new Uint8Array()), null);
  assert.equal(decodeFrame(good.slice(0, 8)), null, 'header only');
  assert.equal(decodeFrame(good.slice(0, -1)), null, 'short middle frame');
  assert.equal(decodeFrame(Uint8Array.from([...good, 0])), null, 'too long');
  assert.equal(decodeFrame(change(0, 0x21)), null, 'wrong version');
  assert.equal(decodeFrame(change(0, 0x1f)), null, 'unknown kind');
  assert.equal(decodeFrame(change(5, 200)), null, 'index past the end');
  assert.equal(decodeFrame(change(6, 0)), null, 'no frames');
  assert.equal(decodeFrame(change(7, 255)), null, 'too many hops');
});

test('random bytes never crash the frame decoder', () => {
  const random = seededRandom(7);
  for (let i = 0; i < 20_000; i++) {
    decodeFrame(Uint8Array.from({ length: Math.floor(random() * 32) }, () => random() * 256));
  }
});
