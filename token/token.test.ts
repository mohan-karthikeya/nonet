/** Runs the setup and full payments on a local blockchain, using the app's own code. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { Contract, JsonRpcProvider, Wallet, parseEther } from 'ethers';
import { MeshNode } from '../nonet-app-node/lib/mesh/index.ts';
import { createFlowChain } from '../nonet-app-node/lib/payments/flow.ts';
import { PaymentService } from '../nonet-app-node/lib/payments/service.ts';
import { createPayment, paymentHash } from '../nonet-app-node/lib/payments/sign.ts';
import { FEE_FLOW, PAYER_TOKENS, TOKEN_SYMBOL, ensureToken, fundPhones } from './setup.ts';
import type { TokenInfo } from './setup.ts';

const ganache = createRequire(import.meta.url)('ganache');
const compiled = JSON.parse(readFileSync(new URL('token.compiled.json', import.meta.url), 'utf8'));
const PORT = 18545;
const rpcUrl = `http://127.0.0.1:${PORT}`;
const now = () => Math.floor(Date.now() / 1000);

const deployer = Wallet.createRandom();
const [payer, online, shop] = [Wallet.createRandom(), Wallet.createRandom(), Wallet.createRandom()];
const server = ganache.server({
  logging: { quiet: true },
  chain: { chainId: 545 },
  wallet: { accounts: [{ secretKey: deployer.privateKey, balance: `0x${parseEther('5').toString(16)}` }] },
});
let provider: JsonRpcProvider;
let owner: Wallet;
let token: TokenInfo;
let contract: Contract;

before(async () => {
  await server.listen(PORT);
  provider = new JsonRpcProvider(rpcUrl, 545, { staticNetwork: true, cacheTimeout: -1 });
  owner = new Wallet(deployer.privateKey, provider);
  const notDeployed = { address: shop.address, name: '', symbol: '' };
  token = await ensureToken(owner, compiled, notDeployed);
  contract = new Contract(token.address, compiled.abi, provider);
});
after(async () => {
  provider.destroy();
  await server.close();
});

const phone = (wallet: { privateKey: string }) => {
  const node = new MeshNode();
  const chain = createFlowChain({ rpcUrl, chainId: 545, contractAddress: token.address });
  chain.setWallet(wallet.privateKey);
  return { node, chain, service: new PaymentService(node, chain, now) };
};
type Phone = ReturnType<typeof phone>;

/** Sends frames both ways, as Bluetooth would. */
async function exchange(a: Phone, b: Phone) {
  for (let i = 0; i < 60; i++) {
    for (const [from, to] of [[a, b], [b, a]]) {
      const frame = from.node.nextFrame(now());
      const message = frame && to.node.receive(frame, now());
      if (message) await to.service.handleMessage(message);
    }
  }
}
const pay = (amount: string) =>
  createPayment(new Wallet(payer.privateKey), { to: shop.address, amount, contractAddress: token.address, chainId: 545 }, now());

test('setup creates one token, and running it again changes nothing', async () => {
  await fundPhones(owner, compiled, token, payer.address, online.address);
  const count = await provider.getTransactionCount(owner.address);
  assert.deepEqual(await ensureToken(owner, compiled, token), token);
  await fundPhones(owner, compiled, token, payer.address, online.address);
  assert.equal(await provider.getTransactionCount(owner.address), count);
  assert.equal(await contract.symbol(), TOKEN_SYMBOL);
  assert.equal(await contract.balanceOf(payer.address), PAYER_TOKENS);
  assert.equal(await provider.getBalance(online.address), FEE_FLOW);
});

test('an offline phone pays through an online phone, which pays the fee', async () => {
  const [sender, gateway] = [phone(payer), phone(online)];
  await gateway.service.setOnline(true);
  assert.equal(gateway.chain.canSubmit, true);
  const id = sender.service.pay(await pay('0.5'));
  await exchange(sender, gateway);
  assert.equal(sender.service.get(id)?.status, 'reported');
  assert.equal(await contract.balanceOf(shop.address), parseEther('0.5'));
  assert.ok((await provider.getBalance(online.address)) < FEE_FLOW);
  assert.equal(await provider.getBalance(payer.address), 0n);

  await sender.service.setOnline(true);
  assert.equal(sender.service.get(id)?.status, 'confirmed');
  assert.equal(sender.chain.canSubmit, false, 'a phone without FLOW is not a gateway');
});

test('a payment larger than the balance is refused without costing a fee', async () => {
  const [sender, gateway] = [phone(payer), phone(online)];
  await gateway.service.setOnline(true);
  const before = await provider.getBalance(online.address);
  const id = sender.service.pay(await pay('1000'));
  await exchange(sender, gateway);
  assert.equal(sender.service.get(id)?.refusalReported, true);
  assert.equal(await provider.getBalance(online.address), before);
});

test('a stranger cannot block a payment by using its nonce first', async () => {
  const { chain } = phone(online);
  const payment = await pay('2');
  const stranger = Wallet.createRandom();
  const copied = { ...payment, from: stranger.address, to: stranger.address, value: 0n };
  const attack = { ...copied, signature: await stranger.signMessage(paymentHash(copied)) };
  const balance = await contract.balanceOf(shop.address);

  assert.equal((await chain.submit(attack)).result, 'mined');
  assert.equal((await chain.submit(payment)).result, 'mined');
  assert.equal(await contract.balanceOf(shop.address), balance + parseEther('2'));
});

test('the contract rejects changed, expired and early payments', async () => {
  const contractAs = new Contract(token.address, compiled.abi, owner);
  const attempt = (p: Awaited<ReturnType<typeof pay>>) =>
    contractAs.transferWithAuthorization.staticCall(
      p.from, p.to, p.value, p.validAfter, p.validBefore, p.nonce, p.signature
    );
  const resign = async (changes: object) => {
    const changed = { ...payment, ...changes };
    return { ...changed, signature: await new Wallet(payer.privateKey).signMessage(paymentHash(changed)) };
  };
  const payment = await pay('1');
  await attempt(payment);
  await assert.rejects(attempt({ ...payment, value: 1n }), /signature mismatch/);
  await assert.rejects(attempt({ ...payment, to: online.address }), /signature mismatch/);
  await assert.rejects(attempt(await resign({ validBefore: now() - 60 })), /expired/);
  await assert.rejects(attempt(await resign({ validAfter: now() + 600 })), /not valid yet/);
});

test('the same payment cannot be submitted twice', async () => {
  const { chain } = phone(online);
  const payment = await pay('1');
  assert.equal((await chain.submit(payment)).result, 'mined');
  assert.equal((await chain.submit(payment)).result, 'already-used');
});
