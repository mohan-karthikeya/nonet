/** Creating and checking signed payments. */

import { getAddress, getBytes, hexlify, parseUnits, randomBytes, solidityPackedKeccak256, verifyMessage } from 'ethers';
import type { Wallet } from 'ethers';
import type { Payment } from '../mesh/index.ts';

export const TOKEN_DECIMALS = 18;
export const PAYMENT_LIFETIME = 60 * 60;

/** The hash checked by the EIPThreeDoubleZeroNine contract. */
export function paymentHash(p: Omit<Payment, 'signature'>): Uint8Array {
  return getBytes(
    solidityPackedKeccak256(
      ['address', 'address', 'uint256', 'uint256', 'uint256', 'bytes32', 'address', 'uint256'],
      [p.from, p.to, p.value, p.validAfter, p.validBefore, p.nonce, p.contractAddress, p.chainId]
    )
  );
}

export async function createPayment(
  wallet: Pick<Wallet, 'address' | 'signMessage'>,
  details: { to: string; amount: string; contractAddress: string; chainId: number },
  now: number
): Promise<Payment> {
  const value = parseUnits(details.amount, TOKEN_DECIMALS);
  if (value <= 0n) throw new Error('Amount must be more than 0');
  const unsigned = {
    contractAddress: getAddress(details.contractAddress),
    chainId: details.chainId,
    from: wallet.address,
    // Standard capitalisation, so it matches the address in blockchain events.
    to: getAddress(details.to),
    value,
    validAfter: 0,
    validBefore: now + PAYMENT_LIFETIME,
    nonce: hexlify(randomBytes(32)),
  };
  return { ...unsigned, signature: await wallet.signMessage(paymentHash(unsigned)) };
}

export function isSignedBySender(payment: Payment): boolean {
  try {
    return verifyMessage(paymentHash(payment), payment.signature) === payment.from;
  } catch {
    return false;
  }
}
