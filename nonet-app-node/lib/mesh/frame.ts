/**
 * Frame: the unit that fits in one Bluetooth advertisement.
 *
 *   byte 0     version (high 4 bits) | message kind (low 4 bits)
 *   bytes 1-4  message ID
 *   byte 5     frame index, from 0
 *   byte 6     total frames in the message
 *   byte 7     hops left
 *   bytes 8-   data
 */

export const PROTOCOL_VERSION = 1;
export const HEADER_BYTES = 8;
export const MAX_FRAMES = 64;
export const MAX_HOPS = 7;

/**
 * A legacy advertisement holds 31 bytes. react-native-ble-advertiser always adds
 * a service UUID and manufacturer data (4 bytes of overhead), so a 16-bit UUID
 * (4 bytes) leaves 31 - 4 - 4 = 23. A 128-bit UUID (18 bytes) would leave only 9.
 */
export const FRAME_BYTES = 23;
export const DATA_BYTES = FRAME_BYTES - HEADER_BYTES;

export const MessageKind = { Payment: 1, Receipt: 2 } as const;
export type MessageKind = (typeof MessageKind)[keyof typeof MessageKind];

export interface Frame {
  kind: MessageKind;
  /** Message ID as 8 lowercase hex characters. */
  id: string;
  index: number;
  total: number;
  hopsLeft: number;
  data: Uint8Array;
}

const isKind = (value: number): value is MessageKind =>
  value === MessageKind.Payment || value === MessageKind.Receipt;

export function encodeFrame(frame: Frame): Uint8Array {
  const { kind, id, index, total, hopsLeft, data } = frame;
  if (!/^[0-9a-f]{8}$/.test(id)) throw new Error('Invalid message ID');
  if (data.length > DATA_BYTES) throw new Error('Frame data is too long');

  const bytes = new Uint8Array(HEADER_BYTES + data.length);
  bytes[0] = (PROTOCOL_VERSION << 4) | kind;
  for (let i = 0; i < 4; i++) {
    bytes[1 + i] = parseInt(id.slice(i * 2, i * 2 + 2), 16);
  }
  bytes[5] = index;
  bytes[6] = total;
  bytes[7] = hopsLeft;
  bytes.set(data, HEADER_BYTES);
  return bytes;
}

/** Returns null for anything that is not a well-formed frame of this version. */
export function decodeFrame(bytes: Uint8Array): Frame | null {
  if (bytes.length <= HEADER_BYTES || bytes.length > FRAME_BYTES) return null;
  if (bytes[0] >> 4 !== PROTOCOL_VERSION) return null;

  const kind = bytes[0] & 0x0f;
  const index = bytes[5];
  const total = bytes[6];
  const hopsLeft = bytes[7];
  if (!isKind(kind)) return null;
  if (total < 1 || total > MAX_FRAMES || index >= total) return null;
  if (hopsLeft > MAX_HOPS) return null;
  // Every frame except the last must be full.
  if (index < total - 1 && bytes.length !== FRAME_BYTES) return null;

  let id = '';
  for (let i = 1; i <= 4; i++) id += bytes[i].toString(16).padStart(2, '0');
  return { kind, id, index, total, hopsLeft, data: bytes.slice(HEADER_BYTES) };
}
