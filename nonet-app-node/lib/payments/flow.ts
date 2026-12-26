/** The blockchain side of PaymentService, using ethers. */

import { Contract, Interface, JsonRpcProvider, Network, Wallet, isError } from 'ethers';
import type { ContractRunner, TransactionReceipt } from 'ethers';
import type { Payment } from '../mesh/index.ts';
import type { Chain, SubmitResult } from './service.ts';

/** A payment uses less than this much gas. */
const GAS_NEEDED = 200_000n;
const BALANCE_CHECK_MS = 30_000;

const contractInterface = new Interface([
  'function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature)',
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

export interface FlowConfig {
  rpcUrl: string;
  chainId: number;
  contractAddress: string;
}

export interface FlowChain extends Chain {
  /** This phone's own wallet, which pays the fees when it submits payments. */
  setWallet(privateKey: string | null): void;
}

/** True only if the transaction succeeded and moved exactly this payment. */
export function containsPayment(
  receipt: Pick<TransactionReceipt, 'status' | 'logs'>,
  payment: Payment
): boolean {
  if (receipt.status !== 1) return false;
  let authorized = false;
  let transferred = false;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== payment.contractAddress.toLowerCase()) continue;
    const event = contractInterface.parseLog(log);
    if (event?.name === 'AuthorizationUsed') {
      authorized ||= event.args.authorizer === payment.from && event.args.nonce === payment.nonce;
    } else if (event?.name === 'Transfer') {
      transferred ||=
        event.args.from === payment.from &&
        event.args.to === payment.to &&
        event.args.value === payment.value;
    }
  }
  return authorized && transferred;
}

export function createFlowChain(config: FlowConfig): FlowChain {
  const provider = new JsonRpcProvider(config.rpcUrl, Network.from(config.chainId), {
    staticNetwork: true,
    // The cache can return an old transaction count when two payments are submitted in a row.
    cacheTimeout: -1,
  });

  let wallet: Wallet | null = null;
  let canPayFees = false;
  let nextBalanceCheck = 0;

  /** Sent transactions we lost track of, by sender and nonce, so a retry can pick them up. */
  const unfinished = new Map<string, string>();

  const submit = async (payment: Payment): Promise<SubmitResult> => {
    if (!wallet) return { result: 'unavailable' };
    // Not the nonce alone: another sender may have copied it.
    const key = `${payment.from}:${payment.nonce}`;
    const contract = new Contract(config.contractAddress, contractInterface, wallet as ContractRunner);
    const args = [
      payment.from, payment.to, payment.value, payment.validAfter,
      payment.validBefore, payment.nonce, payment.signature,
    ];
    try {
      const earlier = unfinished.get(key);
      if (earlier) {
        const receipt = await provider.getTransactionReceipt(earlier);
        if (!receipt) return { result: 'unavailable' };
        unfinished.delete(key);
        return receipt.status === 1 ? { result: 'mined', txHash: earlier } : { result: 'refused' };
      }
      // Try it without sending first, so a bad payment costs no fee.
      await contract.transferWithAuthorization.staticCall(...args);
      const sent = await contract.transferWithAuthorization(...args);
      unfinished.set(key, sent.hash);
      await sent.wait();
      unfinished.delete(key);
      return { result: 'mined', txHash: sent.hash };
    } catch (error) {
      if (isError(error, 'INSUFFICIENT_FUNDS')) canPayFees = false;
      if (!isError(error, 'CALL_EXCEPTION')) return { result: 'unavailable' };
      unfinished.delete(key);
      return { result: error.reason?.includes('nonce used') ? 'already-used' : 'refused' };
    }
  };

  return {
    chainId: config.chainId,
    contractAddress: config.contractAddress,
    get canSubmit() {
      return canPayFees;
    },
    setWallet(privateKey) {
      wallet = privateKey ? new Wallet(privateKey, provider) : null;
      canPayFees = false;
      nextBalanceCheck = 0;
    },
    async refresh() {
      const checked = wallet;
      if (!checked || Date.now() < nextBalanceCheck) return;
      nextBalanceCheck = Date.now() + BALANCE_CHECK_MS;
      try {
        const [balance, fees] = await Promise.all([
          provider.getBalance(checked.address),
          provider.getFeeData(),
        ]);
        const price = fees.maxFeePerGas ?? fees.gasPrice ?? 0n;
        // Ignore the answer if the wallet changed in the meantime.
        if (checked === wallet) canPayFees = balance > 0n && balance >= price * GAS_NEEDED;
      } catch {
        nextBalanceCheck = 0;
      }
    },
    submit,
    async check(payment, txHash) {
      try {
        const receipt = await provider.getTransactionReceipt(txHash);
        if (!receipt) return 'not-found';
        return containsPayment(receipt, payment) ? 'confirmed' : 'mismatch';
      } catch {
        return 'unavailable';
      }
    },
  };
}
