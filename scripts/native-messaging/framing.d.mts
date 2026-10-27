export const MAX_MESSAGE_BYTES: number;
export function encodeFrame(value: unknown): Buffer;
export function decodeFrame(frame: Buffer): Record<string, unknown>;
export function createFrameReader(readable: AsyncIterable<Uint8Array>): () => Promise<Record<string, unknown>>;
