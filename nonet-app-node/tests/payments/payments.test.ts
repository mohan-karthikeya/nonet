import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Interface, Wallet } from 'ethers';
import { MeshNode, MessageKind, encodePayment, encodeReceipt } from '../../lib/mesh/index.ts';
import type { Payment } from '../../lib/mesh/index.ts';
import { containsPayment } from '../../lib/payments/flow.ts';
import { PaymentService } from '../../lib/payments/service.ts';
import type { Chain, SubmitResult } from '../../lib/payments/service.ts';
import { createPayment, isSignedBySender } from '../../lib/payments/sign.ts';
import { NOW, samplePayment } from '../mesh/helpers.ts';

const { contractAddress, chainId } = samplePayment();
const REAL_HASH = `0x${'aa'.repeat(32)}`;
const FAKE_HASH = `0x${'bb'.repeat(32)}`;
const OTHER_TX = `0x${'cc'.repeat(32)}`;

/** One blockchain shared by every phone in a test. */
class FakeBlockchain {
  mined = new Map<string, string>();
  submissions = 0;
  next: SubmitResult | null = null;

  phone(funded: { value: boolean }): Chain {
    return {
      chainId,
      contractAddress,
      get canSubmit() {
        return funded.value;
      },
      refresh: async () => {},
      submit: async (payment: Payment) => {
        this.submissions++;
        if (this.next) return this.next;
        if ([...this.mined.values()].includes(payment.nonce)) return { result: 'already-used' };
        this.mined.set(REAL_HASH, payment.nonce);
        return { result: 'mined', txHash: REAL_HASH };
      },
      check: async (payment, txHash) => {
        if (txHash === OTHER_TX) return 'mismatch';
        if (!this.mined.has(txHash)) return 'not-found';
        return this.mined.get(txHash) === payment.nonce ? 'confirmed' : 'mismatch';
      },
    };
  }
}

function setup() {
  const blockchain = new FakeBlockchain();
  const clock = { now: NOW };
  const phone = (canSubmit = false) => {
    const node = new MeshNode();
    const funded = { value: canSubmit };
    const service = new PaymentService(node, blockchain.phone(funded), () => clock.now);
    return { node, service, funded };
  };
  return { blockchain, clock, phone };
}
type Phone = ReturnType<ReturnType<typeof setup>['phone']>;

/** Lets phones in a line exchange frames for a while. */
async function exchange(phones: Pick<Phone, 'node' | 'service'>[], now = NOW, rounds = 200) {
  for (let round = 0; round < rounds; round++) {
    for (const [i, phone] of phones.entries()) {
      const frame = phone.node.nextFrame(now);
      if (!frame) continue;
      for (const neighbour of [phones[i - 1], phones[i + 1]]) {
        const message = neighbour?.node.receive(frame, now);
        if (message) await neighbour.service.handleMessage(message);
      }
    }
  }
}

/** Delivers a receipt that a hostile phone made up. */
async function forgeReceipt(target: Phone, paymentId: string, txHash?: string) {
  const attacker = new MeshNode();
  const payload = encodeReceipt({ paymentId, submitted: txHash !== undefined, txHash });
  const message = attacker.send(MessageKind.Receipt, payload, NOW + 600, NOW);
  await target.service.handleMessage(message);
}

test('a created payment is correctly signed, and changing it breaks the signature', async () => {
  const wallet = new Wallet(`0x${'11'.repeat(32)}`);
  const to = samplePayment().to;
  const payment = await createPayment(wallet, { to, amount: '0.5', contractAddress, chainId }, NOW);
  assert.equal(payment.value, 5n * 10n ** 17n);
  assert.ok(isSignedBySender(payment));
  assert.ok(!isSignedBySender({ ...payment, value: payment.value * 2n }));
  assert.ok(!isSignedBySender({ ...payment, to: wallet.address }));
  const lowercase = { to: to.toLowerCase(), amount: '1', contractAddress, chainId };
  assert.equal((await createPayment(wallet, lowercase, NOW)).to, to);
  await assert.rejects(createPayment(wallet, { to, amount: '0', contractAddress, chainId }, NOW));
  await assert.rejects(createPayment(wallet, { to, amount: 'abc', contractAddress, chainId }, NOW));
});

test('offline sender, relay, gateway: confirmed only after the sender goes online', async () => {
  const { blockchain, phone } = setup();
  const [sender, relay, gateway] = [phone(), phone(), phone(true)];
  await gateway.service.setOnline(true);
  const id = sender.service.pay(samplePayment());

  await exchange([sender, relay, gateway]);
  assert.equal(blockchain.mined.size, 1);
  assert.equal(sender.service.get(id)?.status, 'reported');
  assert.equal(sender.service.get(id)?.txHash, undefined, 'an unverified hash is not shown');

  await sender.service.setOnline(true);
  assert.equal(sender.service.get(id)?.status, 'confirmed');
  assert.equal(sender.service.get(id)?.txHash, REAL_HASH);
});

test('a fake receipt with an invented hash is never confirmed, and the real one still works', async () => {
  const { phone } = setup();
  const [sender, gateway] = [phone(), phone(true)];
  await sender.service.setOnline(true);
  await gateway.service.setOnline(true);
  const id = sender.service.pay(samplePayment());

  await forgeReceipt(sender, id, FAKE_HASH);
  assert.equal(sender.service.get(id)?.status, 'reported');
  await exchange([sender, gateway]);
  assert.equal(sender.service.get(id)?.status, 'confirmed');
  assert.equal(sender.service.get(id)?.txHash, REAL_HASH);
});

test("a fake receipt pointing at someone else's transaction is discarded", async () => {
  const { phone } = setup();
  const sender = phone();
  await sender.service.setOnline(true);
  const id = sender.service.pay(samplePayment());
  await forgeReceipt(sender, id, OTHER_TX);
  assert.equal(sender.service.get(id)?.status, 'sending');
  assert.ok(sender.node.nextFrame(NOW), 'still broadcasting');
});

test('a reported refusal is a warning, not a final answer', async () => {
  const { phone } = setup();
  const [sender, gateway] = [phone(), phone(true)];
  await sender.service.setOnline(true);
  await gateway.service.setOnline(true);
  const id = sender.service.pay(samplePayment());
  await forgeReceipt(sender, id);
  assert.equal(sender.service.get(id)?.status, 'sending');
  assert.equal(sender.service.get(id)?.refusalReported, true);
  await exchange([sender, gateway]);
  assert.equal(sender.service.get(id)?.status, 'confirmed');
  assert.equal(sender.service.get(id)?.refusalReported, false);
});

test('a gateway that is offline submits the payment when it reconnects', async () => {
  const { blockchain, phone } = setup();
  const [sender, gateway] = [phone(), phone(true)];
  sender.service.pay(samplePayment());
  await exchange([sender, gateway]);
  assert.equal(blockchain.submissions, 0);
  await gateway.service.setOnline(true);
  assert.equal(blockchain.mined.size, 1);
});

test('a gateway retries after a network failure, and submits only once', async () => {
  const { blockchain, phone } = setup();
  const [sender, gateway] = [phone(), phone(true)];
  await gateway.service.setOnline(true);
  blockchain.next = { result: 'unavailable' };
  sender.service.pay(samplePayment());
  await exchange([sender, gateway]);
  assert.equal(blockchain.mined.size, 0);
  blockchain.next = null;
  await gateway.service.update();
  await gateway.service.update();
  assert.equal(blockchain.mined.size, 1);
  assert.equal(blockchain.submissions, 2);
});

test('two gateways cannot make a payment happen twice', async () => {
  const { blockchain, phone } = setup();
  const [left, sender, right] = [phone(true), phone(), phone(true)];
  await Promise.all([left, sender, right].map((p) => p.service.setOnline(true)));
  const id = sender.service.pay(samplePayment());
  await exchange([left, sender, right]);
  assert.equal(blockchain.mined.size, 1);
  assert.equal(sender.service.get(id)?.status, 'confirmed');
  assert.equal(sender.service.get(id)?.refusalReported, false);
});

test('a gateway that is too late does not report a refusal', async () => {
  const { blockchain, phone } = setup();
  const gateway = phone(true);
  await gateway.service.setOnline(true);
  blockchain.next = { result: 'already-used' };
  const payload = encodePayment(samplePayment());
  await gateway.service.handleMessage(
    new MeshNode().send(MessageKind.Payment, payload, NOW + 600, NOW)
  );
  assert.equal(blockchain.submissions, 1);
  assert.deepEqual(gateway.node.list(), [], 'no receipt was sent');
});

test('a phone without a fee wallet relays but never submits', async () => {
  const { blockchain, phone } = setup();
  const [sender, relay] = [phone(), phone()];
  await relay.service.setOnline(true);
  sender.service.pay(samplePayment());
  await exchange([sender, relay]);
  assert.equal(blockchain.submissions, 0);
  assert.ok(relay.node.nextFrame(NOW));
});

test('a phone that later receives money for fees submits what it was holding', async () => {
  const { blockchain, phone } = setup();
  const [sender, relay] = [phone(), phone()];
  await relay.service.setOnline(true);
  sender.service.pay(samplePayment());
  await exchange([sender, relay]);
  relay.funded.value = true;
  await relay.service.update();
  assert.equal(blockchain.mined.size, 1);
});

test('badly signed payments and payments for other tokens are not submitted', async () => {
  const { blockchain, phone } = setup();
  const gateway = phone(true);
  await gateway.service.setOnline(true);
  const attacker = new MeshNode();
  const send = (payment: Payment) =>
    attacker.send(MessageKind.Payment, encodePayment(payment), NOW + 600, NOW);

  send({ ...samplePayment(1), value: 1n });
  await exchange([{ node: attacker, service: gateway.service }, gateway]);
  assert.equal(gateway.node.nextFrame(NOW), null, 'a bad signature is not relayed');
  await gateway.service.handleMessage(send({ ...samplePayment(2), chainId: 1 }));
  assert.equal(blockchain.submissions, 0);
});

test('an online sender with a fee wallet submits its own payment', async () => {
  const { blockchain, phone } = setup();
  const sender = phone(true);
  await sender.service.setOnline(true);
  const id = sender.service.pay(samplePayment());
  await sender.service.update();
  await sender.service.update();
  assert.equal(blockchain.submissions, 1);
  assert.equal(sender.service.get(id)?.status, 'confirmed');
});

test('stopping before going online means this phone does not submit the payment', async () => {
  const { blockchain, phone } = setup();
  const sender = phone(true);
  sender.service.stopSending(sender.service.pay(samplePayment()));
  await sender.service.setOnline(true);
  assert.equal(blockchain.submissions, 0);
});

test('an unconfirmed payment expires', async () => {
  const { clock, phone } = setup();
  const sender = phone();
  const payment = samplePayment();
  const id = sender.service.pay(payment);
  clock.now = payment.validBefore;
  await sender.service.update();
  assert.equal(sender.service.get(id)?.status, 'expired');
});

test('a reported payment does not expire until the phone is online to check it', async () => {
  const { blockchain, clock, phone } = setup();
  const [sender, gateway] = [phone(), phone(true)];
  await gateway.service.setOnline(true);
  const payment = samplePayment();
  const id = sender.service.pay(payment);
  await exchange([sender, gateway]);
  clock.now = payment.validBefore + 10;
  await sender.service.update();
  assert.equal(sender.service.get(id)?.status, 'reported');
  assert.equal(blockchain.mined.size, 1);
  await sender.service.setOnline(true);
  assert.equal(sender.service.get(id)?.status, 'confirmed');
});

test('stopping ends the broadcast but still accepts a later confirmation', async () => {
  const { blockchain, phone } = setup();
  const sender = phone();
  const payment = samplePayment();
  const id = sender.service.pay(payment);
  sender.service.stopSending(id);
  assert.equal(sender.node.nextFrame(NOW), null);
  blockchain.mined.set(REAL_HASH, payment.nonce);
  await sender.service.setOnline(true);
  await forgeReceipt(sender, id, REAL_HASH);
  assert.equal(sender.service.get(id)?.status, 'confirmed');
});

test('a transaction only counts if it moved exactly this payment', () => {
  const payment = samplePayment();
  const events = new Interface([
    'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
    'event Transfer(address indexed from, address indexed to, uint256 value)',
  ]);
  const receipt = (p: Payment, address = p.contractAddress, status = 1) =>
    ({
      status,
      logs: [
        { address, ...events.encodeEventLog('Transfer', [p.from, p.to, p.value]) },
        { address, ...events.encodeEventLog('AuthorizationUsed', [p.from, p.nonce]) },
      ],
    }) as unknown as Parameters<typeof containsPayment>[0];

  assert.ok(containsPayment(receipt(payment), payment));
  assert.ok(!containsPayment(receipt(payment, payment.contractAddress, 0), payment), 'failed');
  assert.ok(!containsPayment(receipt(payment, payment.to), payment), 'another contract');
  assert.ok(!containsPayment(receipt({ ...payment, value: 1n }), payment), 'another amount');
  assert.ok(!containsPayment(receipt({ ...payment, to: payment.from }), payment), 'another recipient');
  assert.ok(!containsPayment(receipt({ ...payment, nonce: REAL_HASH }), payment), 'another payment');
  assert.ok(!containsPayment({ status: 1, logs: [] } as never, payment), 'no events');
});
