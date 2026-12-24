/** Binary formats for the two things the mesh carries: payments and receipts. */

import { getAddress, getBytes, hexlify, toBeArray, toBigInt } from 'ethers';

/** An EIP-3009-style signed transfer. Times are Unix seconds. */
export interface Payment {
  contractAddress: string;
  chainId: number;
  from: string;
  to: string;
  value: bigint;
  validAfter: number;
  validBefore: number;
  nonce: string;
  signature: string;
}

/**
 * What a gateway phone says happened. It is NOT signed, so any nearby phone can
 * forge one. Never show a payment as confirmed until it is checked on-chain.
 */
export interface Receipt {
  /** Mesh ID of the payment this answers. */
  paymentId: string;
  submitted: boolean;
  /** Present only when `submitted` is true. */
  txHash?: string;
}

class Writer {
  private bytes: number[] = [];

  hex(value: string, length: number, name: string): this {
    const data = getBytes(value);
    if (data.length !== length) throw new Error(`${name} must be ${length} bytes`);
    this.bytes.push(...data);
    return this;
  }

  uint32(value: number, name: string): this {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
      throw new Error(`${name} does not fit in 32 bits`);
    }
    this.bytes.push(value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255);
    return this;
  }

  /** One length byte, then only as many bytes as the number needs. */
  bigint(value: bigint, name: string): this {
    if (value < 0n) throw new Error(`${name} must not be negative`);
    const data = toBeArray(value);
    if (data.length > 32) throw new Error(`${name} does not fit in 256 bits`);
    this.bytes.push(data.length, ...data);
    return this;
  }

  byte(value: number): this {
    this.bytes.push(value);
    return this;
  }

  done(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

class Reader {
  private offset = 0;
  private readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  take(length: number): Uint8Array {
    if (this.offset + length > this.bytes.length) throw new Error('Payload is too short');
    this.offset += length;
    return this.bytes.slice(this.offset - length, this.offset);
  }

  hex(length: number): string {
    return hexlify(this.take(length));
  }

  uint32(): number {
    return Number(toBigInt(this.take(4)));
  }

  bigint(): bigint {
    const length = this.take(1)[0];
    if (length > 32) throw new Error('Number is too long');
    return length === 0 ? 0n : toBigInt(this.take(length));
  }

  end(): void {
    if (this.offset !== this.bytes.length) throw new Error('Payload has extra bytes');
  }
}

export function encodePayment(payment: Payment): Uint8Array {
  return new Writer()
    .hex(payment.contractAddress, 20, 'contractAddress')
    .uint32(payment.chainId, 'chainId')
    .hex(payment.from, 20, 'from')
    .hex(payment.to, 20, 'to')
    .bigint(payment.value, 'value')
    .uint32(payment.validAfter, 'validAfter')
    .uint32(payment.validBefore, 'validBefore')
    .hex(payment.nonce, 32, 'nonce')
    .hex(payment.signature, 65, 'signature')
    .done();
}

/** Throws if the bytes are malformed. Does not check the signature. */
export function decodePayment(bytes: Uint8Array): Payment {
  const reader = new Reader(bytes);
  const payment: Payment = {
    contractAddress: getAddress(reader.hex(20)),
    chainId: reader.uint32(),
    from: getAddress(reader.hex(20)),
    to: getAddress(reader.hex(20)),
    value: reader.bigint(),
    validAfter: reader.uint32(),
    validBefore: reader.uint32(),
    nonce: reader.hex(32),
    signature: reader.hex(65),
  };
  reader.end();
  return payment;
}

export function encodeReceipt(receipt: Receipt): Uint8Array {
  const writer = new Writer()
    .hex(`0x${receipt.paymentId}`, 4, 'paymentId')
    .byte(receipt.submitted ? 1 : 0);
  if (receipt.submitted) {
    if (!receipt.txHash) throw new Error('A submitted receipt needs a txHash');
    writer.hex(receipt.txHash, 32, 'txHash');
  }
  return writer.done();
}

export function decodeReceipt(bytes: Uint8Array): Receipt {
  const reader = new Reader(bytes);
  const paymentId = reader.hex(4).slice(2);
  const status = reader.take(1)[0];
  if (status > 1) throw new Error('Unknown receipt status');
  const receipt: Receipt =
    status === 1
      ? { paymentId, submitted: true, txHash: reader.hex(32) }
      : { paymentId, submitted: false };
  reader.end();
  return receipt;
}
