/**
 * Message: a payload plus its expiry time, split into frames.
 *
 * The ID is the first 4 bytes of a hash of the content, so it does two jobs:
 * the same message always has the same ID (duplicates are easy to spot), and a
 * damaged or mixed-up message no longer matches its ID.
 */

import { getBytes, hexlify, keccak256 } from 'ethers';
import { DATA_BYTES, MAX_FRAMES, MAX_HOPS, encodeFrame } from './frame.ts';
import type { MessageKind } from './frame.ts';

const EXPIRY_BYTES = 4;
export const MAX_PAYLOAD_BYTES = MAX_FRAMES * DATA_BYTES - EXPIRY_BYTES;

export interface MeshMessage {
  id: string;
  kind: MessageKind;
  /** Unix seconds. Phones stop storing and relaying the message after this. */
  expiresAt: number;
  payload: Uint8Array;
}

function messageId(kind: MessageKind, body: Uint8Array): string {
  const input = new Uint8Array(1 + body.length);
  input[0] = kind;
  input.set(body, 1);
  return hexlify(getBytes(keccak256(input)).slice(0, 4)).slice(2);
}

function toBody(expiresAt: number, payload: Uint8Array): Uint8Array {
  const body = new Uint8Array(EXPIRY_BYTES + payload.length);
  new DataView(body.buffer).setUint32(0, expiresAt);
  body.set(payload, EXPIRY_BYTES);
  return body;
}

export function createMessage(
  kind: MessageKind,
  payload: Uint8Array,
  expiresAt: number
): MeshMessage {
  if (payload.length === 0) throw new Error('Payload is empty');
  if (payload.length > MAX_PAYLOAD_BYTES) throw new Error('Payload is too large');
  if (!Number.isInteger(expiresAt) || expiresAt < 0 || expiresAt > 0xffffffff) {
    throw new Error('Invalid expiry time');
  }
  return { id: messageId(kind, toBody(expiresAt, payload)), kind, expiresAt, payload };
}

export function frameCount(message: MeshMessage): number {
  return Math.ceil((EXPIRY_BYTES + message.payload.length) / DATA_BYTES);
}

export function toFrames(message: MeshMessage, hopsLeft: number): Uint8Array[] {
  if (!Number.isInteger(hopsLeft) || hopsLeft < 0 || hopsLeft > MAX_HOPS) {
    throw new Error('Invalid hop limit');
  }
  const body = toBody(message.expiresAt, message.payload);
  const total = frameCount(message);
  return Array.from({ length: total }, (_, index) =>
    encodeFrame({
      kind: message.kind,
      id: message.id,
      index,
      total,
      hopsLeft,
      data: body.slice(index * DATA_BYTES, (index + 1) * DATA_BYTES),
    })
  );
}

/** Rebuilds a message from its ordered frame data, or null if the content does not match the ID. */
export function fromParts(
  id: string,
  kind: MessageKind,
  parts: Uint8Array[]
): MeshMessage | null {
  const body = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    body.set(part, offset);
    offset += part.length;
  }
  if (body.length <= EXPIRY_BYTES || messageId(kind, body) !== id) return null;
  const expiresAt = new DataView(body.buffer).getUint32(0);
  return { id, kind, expiresAt, payload: body.slice(EXPIRY_BYTES) };
}
