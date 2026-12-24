import { Wallet, getBytes, solidityPackedKeccak256 } from 'ethers';
import type { Payment } from '../../lib/mesh/index.ts';

export const NOW = 1_800_000_000;

/** Small seeded random generator, so every run gives the same result. */
export function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Hashes a payment the same way as the EIPThreeDoubleZeroNine contract. */
export function paymentHash(p: Omit<Payment, 'signature'>): Uint8Array {
  return getBytes(
    solidityPackedKeccak256(
      ['address', 'address', 'uint256', 'uint256', 'uint256', 'bytes32', 'address', 'uint256'],
      [p.from, p.to, p.value, p.validAfter, p.validBefore, p.nonce, p.contractAddress, p.chainId]
    )
  );
}

/** A signed payment from a throwaway key that exists only in these tests. */
export function samplePayment(seed = 1): Payment {
  const wallet = new Wallet(`0x${seed.toString(16).padStart(64, '0')}`);
  const unsigned = {
    contractAddress: '0xc7a5Fd47Bc5725600E03124263056C897fb96b6c',
    chainId: 545,
    from: wallet.address,
    to: '0xc6C46289fA5FdC583Cdb5e5C2900af4333423787',
    value: 500_000_000_000_000_000n,
    validAfter: 0,
    validBefore: NOW + 3600,
    nonce: `0x${(seed + 0xabc).toString(16).padStart(64, '7')}`,
  };
  const signature = wallet.signingKey.sign(
    // Same prefix as wallet.signMessage, done synchronously.
    solidityPackedKeccak256(
      ['string', 'bytes'],
      ['\x19Ethereum Signed Message:\n32', paymentHash(unsigned)]
    )
  ).serialized;
  return { ...unsigned, signature };
}
