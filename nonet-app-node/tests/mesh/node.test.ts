import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MeshNode, MessageKind, decodePayment, encodePayment } from '../../lib/mesh/index.ts';
import type { MeshMessage } from '../../lib/mesh/index.ts';
import { decodeFrame } from '../../lib/mesh/frame.ts';
import { MAX_LIFETIME, MAX_PARTIALS, PARTIAL_TIMEOUT } from '../../lib/mesh/node.ts';
import { NOW, samplePayment, seededRandom } from './helpers.ts';

const EXPIRY = NOW + 600;

/** Creates a node broadcasting one payment and collects a full set of its frames. */
function sender(seed = 1, hops?: number) {
  const node = new MeshNode();
  const message = node.send(
    MessageKind.Payment, encodePayment(samplePayment(seed)), EXPIRY, NOW, hops
  );
  const total = decodeFrame(node.nextFrame(NOW)!)!.total;
  const frames = Array.from({ length: total }, () => node.nextFrame(NOW)!);
  return { node, message, frames };
}

function receiveAll(node: MeshNode, frames: Uint8Array[], now = NOW): MeshMessage[] {
  return frames.map((f) => node.receive(f, now)).filter((m) => m !== null);
}

/** Phones in a line: each one only hears its direct neighbours. */
function runLine(nodes: MeshNode[], rounds: number, loss: number, seed: number) {
  const random = seededRandom(seed);
  const received: MeshMessage[][] = nodes.map(() => []);
  for (let round = 0; round < rounds; round++) {
    nodes.forEach((node, i) => {
      const frame = node.nextFrame(NOW);
      if (!frame) return;
      for (const j of [i - 1, i + 1]) {
        if (!nodes[j] || random() < loss) continue;
        const message = nodes[j].receive(frame, NOW);
        if (message) received[j].push(message);
      }
    });
  }
  return received;
}

test('frames arriving in any order rebuild the payment', () => {
  const { message, frames } = sender();
  const got = receiveAll(new MeshNode(), frames.toReversed());
  assert.equal(got.length, 1);
  assert.equal(got[0].id, message.id);
  assert.deepEqual(decodePayment(got[0].payload), samplePayment());
});

test('a message is delivered only once', () => {
  const { frames } = sender();
  assert.equal(receiveAll(new MeshNode(), [...frames, ...frames, ...frames]).length, 1);
});

test('a phone ignores echoes of its own message', () => {
  const { node, frames } = sender();
  assert.equal(receiveAll(node, frames).length, 0);
});

test('frames from two payments can be mixed together', () => {
  const a = sender(1);
  const b = sender(2);
  const mixed = a.frames.flatMap((frame, i) => [frame, b.frames[i]]);
  const ids = receiveAll(new MeshNode(), mixed).map((m) => m.id);
  assert.deepEqual(ids.sort(), [a.message.id, b.message.id].sort());
});

test('a damaged message is rejected, then recovers from clean frames', () => {
  const { message, frames } = sender();
  const damaged = frames.map((f) => f.slice());
  damaged[3][12] ^= 0x01;
  const node = new MeshNode();
  assert.equal(receiveAll(node, damaged).length, 0);
  assert.deepEqual(receiveAll(node, frames).map((m) => m.id), [message.id]);
});

test('a payment crosses four phones even when half the frames are lost', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const nodes = [sender().node, new MeshNode(), new MeshNode(), new MeshNode()];
    const received = runLine(nodes, 400, 0.5, seed);
    assert.deepEqual(received.map((r) => r.length), [0, 1, 1, 1], `seed ${seed}`);
  }
});

test('the hop limit stops a message from spreading further', () => {
  const nodes = [sender(1, 2).node, ...Array.from({ length: 5 }, () => new MeshNode())];
  const received = runLine(nodes, 300, 0, 1);
  // Two relays are allowed, so the third phone is the last to hear it.
  assert.deepEqual(received.map((r) => r.length), [0, 1, 1, 1, 0, 0]);
});

test('hearing a shorter route later raises the hop allowance', () => {
  const far = sender(1, 0).frames;
  const near = sender(1, 3).frames;
  const node = new MeshNode();
  receiveAll(node, far);
  assert.equal(node.nextFrame(NOW), null, 'no hops left, so it is not relayed');
  receiveAll(node, near);
  assert.equal(decodeFrame(node.nextFrame(NOW)!)!.hopsLeft, 2);
});

test('expired messages are neither delivered nor relayed', () => {
  const { node, frames } = sender();
  assert.equal(receiveAll(new MeshNode(), frames, EXPIRY).length, 0);
  assert.equal(node.nextFrame(EXPIRY), null);
});

test('unreasonable expiry times are rejected', () => {
  const node = new MeshNode();
  const payload = encodePayment(samplePayment());
  assert.throws(() => node.send(MessageKind.Payment, payload, NOW, NOW));
  assert.throws(() => node.send(MessageKind.Payment, payload, NOW + MAX_LIFETIME + 1, NOW));
});

test('half-received messages are dropped after a timeout', () => {
  const { message, frames } = sender();
  const node = new MeshNode();
  node.receive(frames[0], NOW);
  assert.deepEqual(node.progress(message.id), { received: 1, total: frames.length });
  node.receive(new Uint8Array(), NOW + PARTIAL_TIMEOUT + 1);
  assert.equal(node.progress(message.id), null);
});

test('a flood of incomplete messages cannot fill memory', () => {
  const node = new MeshNode();
  const ids: string[] = [];
  for (let seed = 1; seed <= MAX_PARTIALS + 20; seed++) {
    const { message, frames } = sender(seed);
    ids.push(message.id);
    node.receive(frames[0], NOW + seed / 100);
  }
  assert.equal(ids.filter((id) => node.progress(id)).length, MAX_PARTIALS);
});

test('stop ends broadcasting without delivering the message again', () => {
  const { frames, message } = sender();
  const node = new MeshNode();
  receiveAll(node, frames);
  node.stop(message.id);
  assert.equal(node.nextFrame(NOW), null);
  assert.equal(receiveAll(node, frames).length, 0);
  assert.equal(node.nextFrame(NOW), null);
});

test('the activity list shows arriving and stored messages', () => {
  const { message, frames } = sender();
  const node = new MeshNode();
  const activity = { id: message.id, kind: MessageKind.Payment, total: frames.length };
  node.receive(frames[0], NOW);
  assert.deepEqual(node.list(), [{ ...activity, received: 1, broadcasting: false }]);
  receiveAll(node, frames);
  assert.deepEqual(node.list(), [{ ...activity, received: frames.length, broadcasting: true }]);
});

test('several messages take turns', () => {
  const node = new MeshNode();
  for (const seed of [1, 2, 3]) {
    node.send(MessageKind.Payment, encodePayment(samplePayment(seed)), EXPIRY, NOW);
  }
  const ids = [1, 2, 3].map(() => decodeFrame(node.nextFrame(NOW)!)!.id);
  assert.equal(new Set(ids).size, 3);
});
