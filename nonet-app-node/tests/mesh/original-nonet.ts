/**
 * The original NONET message encoder, unchanged, kept only so the benchmark can
 * compare against it. Written by team-somehow: https://github.com/team-somehow/nonet
 */

export const encodeMessageToChunks = (
  message: string,
  options: { id?: number; isAck?: boolean } = {}
): Uint8Array[] => {
  const HEADER_SIZE = 3;
  const DATA_PER_CHUNK = 6;
  const MAX_PAYLOAD_SIZE = HEADER_SIZE + DATA_PER_CHUNK;

  const encoder = new TextEncoder();
  const binaryArray = encoder.encode(message);
  const totalChunks = Math.ceil(binaryArray.length / DATA_PER_CHUNK) || 1;

  if (totalChunks > 127) {
    throw new Error('Message is too large and exceeds the 127 chunk limit.');
  }

  let uniqueId = options.id;
  if (uniqueId === undefined) {
    const idArray = new Uint8Array(1);
    if (typeof crypto !== 'undefined' && (crypto as any).getRandomValues) {
      (crypto as any).getRandomValues(idArray);
    } else {
      idArray[0] = Math.floor(Math.random() * 256);
    }
    uniqueId = idArray[0];
  }

  const isAck = options.isAck || false;
  const createdChunks: Uint8Array[] = [];

  for (let i = 0; i < totalChunks; i++) {
    const chunkNumber = i + 1;
    const chunkPayload = new Uint8Array(MAX_PAYLOAD_SIZE);
    const view = new DataView(chunkPayload.buffer);

    view.setUint8(0, uniqueId);
    view.setUint8(1, totalChunks);

    let chunkNumAndFlagByte = chunkNumber & 0b01111111;
    if (isAck) {
      chunkNumAndFlagByte |= 0b10000000;
    }
    view.setUint8(2, chunkNumAndFlagByte);

    const dataStartIndex = i * DATA_PER_CHUNK;
    const dataSlice = binaryArray.slice(
      dataStartIndex,
      dataStartIndex + DATA_PER_CHUNK
    );
    chunkPayload.set(dataSlice, HEADER_SIZE);

    createdChunks.push(chunkPayload);
  }
  return createdChunks;
};
