/** The blockchain side of PaymentService, using ethers. */

import { Contract, Interface, JsonRpcProvider, Network, Wallet, isError } from 'ethers';
import type { ContractRunner, TransactionReceipt } from 'ethers';
import type { Payment } from '../mesh/index.ts';
import type { Chain, SubmitResult } from './service.ts';

const contractInterface = new Interface([
  'function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature)',
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

export interface FlowConfig {
  rpcUrl: string;
  chainId: number;
  contractAddress: string;
  /** Empty when this phone should not submit payments. */
  relayerPrivateKey: string;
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

export function createFlowChain(config: FlowConfig): Chain {
  const provider = new JsonRpcProvider(config.rpcUrl, Network.from(config.chainId), {
    staticNetwork: true,
  });

  let wallet: Wallet | null = null;
  try {
    if (config.relayerPrivateKey) wallet = new Wallet(config.relayerPrivateKey, provider);
  } catch {
    console.warn('The relayer private key is not valid, so this phone will not submit payments.');
  }

  /** Sent transactions we lost track of, by payment nonce, so a retry can pick them up. */
  const unfinished = new Map<string, string>();

  const submit = async (payment: Payment): Promise<SubmitResult> => {
    if (!wallet) return { result: 'unavailable' };
    const contract = new Contract(config.contractAddress, contractInterface, wallet as ContractRunner);
    const args = [
      payment.from, payment.to, payment.value, payment.validAfter,
      payment.validBefore, payment.nonce, payment.signature,
    ];
    try {
      const earlier = unfinished.get(payment.nonce);
      if (earlier) {
        const receipt = await provider.getTransactionReceipt(earlier);
        if (!receipt) return { result: 'unavailable' };
        unfinished.delete(payment.nonce);
        return receipt.status === 1 ? { result: 'mined', txHash: earlier } : { result: 'refused' };
      }
      // Try it without sending first, so a bad payment costs no fee.
      await contract.transferWithAuthorization.staticCall(...args);
      const sent = await contract.transferWithAuthorization(...args);
      unfinished.set(payment.nonce, sent.hash);
      await sent.wait();
      unfinished.delete(payment.nonce);
      return { result: 'mined', txHash: sent.hash };
    } catch (error) {
      if (!isError(error, 'CALL_EXCEPTION')) return { result: 'unavailable' };
      unfinished.delete(payment.nonce);
      return { result: error.reason?.includes('nonce used') ? 'already-used' : 'refused' };
    }
  };

  return {
    chainId: config.chainId,
    contractAddress: config.contractAddress,
    canSubmit: wallet !== null,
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
