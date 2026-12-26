/**
 * Puts your own copy of the test token on Flow testnet and prepares two phones.
 * See README.md. Uses a testnet-only wallet, whose key stays in token/.env.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  Contract, ContractFactory, FetchRequest, JsonRpcProvider, Network, Wallet,
  formatEther, getAddress, isAddress, parseEther,
} from 'ethers';
import type { InterfaceAbi } from 'ethers';

const RPC_URL = 'https://testnet.evm.nodes.onflow.org';
const EXPLORER_URL = 'https://evm-testnet.flowscan.io';
const FAUCET_URL = 'https://faucet.flow.com/fund-account';
const CHAIN_ID = 545;

export const TOKEN_NAME = 'Mesh Test Token';
export const TOKEN_SYMBOL = 'MESH';
/** What each phone should have after setup. */
export const PAYER_TOKENS = parseEther('100');
export const FEE_FLOW = parseEther('0.5');
/** Enough to create the token, fund the online phone and pay this script's fees. */
export const FLOW_NEEDED = parseEther('1.5');

export interface TokenInfo {
  address: string;
  name: string;
  symbol: string;
}

interface Compiled {
  abi: InterfaceAbi;
  bytecode: string;
}

/** Reuses the current token if this wallet created it; otherwise creates one. */
export async function ensureToken(wallet: Wallet, compiled: Compiled, current: TokenInfo): Promise<TokenInfo> {
  if ((await wallet.provider!.getCode(current.address)) !== '0x') {
    const owner = await new Contract(current.address, compiled.abi, wallet).owner();
    if (owner === wallet.address) return current;
  }
  const token = await new ContractFactory(compiled.abi, compiled.bytecode, wallet).deploy(TOKEN_NAME, TOKEN_SYMBOL);
  await token.waitForDeployment();
  return { address: await token.getAddress(), name: TOKEN_NAME, symbol: TOKEN_SYMBOL };
}

/** Tops both phones up. Does nothing for a phone that already has enough. */
export async function fundPhones(
  wallet: Wallet, compiled: Compiled, token: TokenInfo, payer: string, online: string
): Promise<void> {
  const contract = new Contract(token.address, compiled.abi, wallet);
  const tokens: bigint = await contract.balanceOf(payer);
  if (tokens < PAYER_TOKENS) await (await contract.transfer(payer, PAYER_TOKENS - tokens)).wait();
  const flow = await wallet.provider!.getBalance(online);
  if (flow < FEE_FLOW) await (await wallet.sendTransaction({ to: online, value: FEE_FLOW - flow })).wait();
}

const file = (name: string) => new URL(name, import.meta.url);
const readJson = (name: string) => JSON.parse(readFileSync(file(name), 'utf8'));

function readKey(): string | null {
  if (!existsSync(file('.env'))) return null;
  return readFileSync(file('.env'), 'utf8').match(/^TESTNET_PRIVATE_KEY=(0x[0-9a-fA-F]{64})$/m)?.[1] ?? null;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function walletCommand(): void {
  let key = readKey();
  if (!key) {
    if (existsSync(file('.env'))) fail('token/.env exists but has no valid key. Check it before going on.');
    key = Wallet.createRandom().privateKey;
    writeFileSync(file('.env'), `# Testnet only. Never send real money to this wallet.\nTESTNET_PRIVATE_KEY=${key}\n`, { mode: 0o600 });
  }
  console.log(`Your testnet wallet address:\n\n  ${new Wallet(key).address}\n`);
  console.log(`Get test FLOW for it at ${FAUCET_URL} (choose Flow EVM / testnet).`);
}

async function setupCommand([payerArg, onlineArg]: string[]): Promise<void> {
  if (!isAddress(payerArg) || !isAddress(onlineArg)) {
    fail('Usage: npm run setup -- PAYING_PHONE_ADDRESS ONLINE_PHONE_ADDRESS');
  }
  const [payer, online] = [getAddress(payerArg), getAddress(onlineArg)];
  if (payer === online) fail('The two phones need different addresses.');
  const key = readKey() ?? fail('Run "npm run wallet" first.');

  const request = new FetchRequest(RPC_URL);
  request.timeout = 30_000;
  const provider = new JsonRpcProvider(request, Network.from(CHAIN_ID), { staticNetwork: true });
  if (BigInt(await provider.send('eth_chainId', [])) !== BigInt(CHAIN_ID)) fail('This is not Flow testnet.');

  const wallet = new Wallet(key, provider);
  const compiled: Compiled = readJson('token.compiled.json');
  const current: TokenInfo = readJson('../nonet-app-node/constants/token.json');

  const balance = await provider.getBalance(wallet.address);
  console.log(`Wallet ${wallet.address} has ${formatEther(balance)} test FLOW.`);
  if (current.symbol !== TOKEN_SYMBOL && balance < FLOW_NEEDED) {
    fail(`It needs at least ${formatEther(FLOW_NEEDED)}. Get some at ${FAUCET_URL}, then try again.`);
  }

  const token = await ensureToken(wallet, compiled, current);
  // Saved before funding, so running this again never creates a second token.
  writeFileSync(file('../nonet-app-node/constants/token.json'), JSON.stringify(token, null, 2) + '\n');
  console.log(`Token: ${EXPLORER_URL}/address/${token.address}`);

  await fundPhones(wallet, compiled, token, payer, online);
  console.log(`Paying phone ${payer} has at least ${formatEther(PAYER_TOKENS)} ${token.symbol}.`);
  console.log(`Online phone ${online} has at least ${formatEther(FEE_FLOW)} test FLOW for fees.`);
  console.log('\nDone. The app now uses your token, so it needs a new build.');
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'wallet') walletCommand();
  else {
    setupCommand([command, ...rest].filter(Boolean)).catch((error) =>
      fail(`Failed: ${error.shortMessage ?? error.message}. It is safe to run this again.`)
    );
  }
}
