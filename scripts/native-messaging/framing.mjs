export const MAX_MESSAGE_BYTES = 256 * 1024;

export function encodeFrame(value) {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  if (body.byteLength === 0 || body.byteLength > MAX_MESSAGE_BYTES) {
    throw new Error("MESSAGE_TOO_LARGE");
  }
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(body.byteLength, 0);
  return Buffer.concat([header, body]);
}

export function decodeFrame(frame) {
  if (!Buffer.isBuffer(frame) || frame.byteLength < 4) throw new Error("TRUNCATED_HEADER");
  const size = frame.readUInt32LE(0);
  if (size === 0) throw new Error("EMPTY_MESSAGE");
  if (size > MAX_MESSAGE_BYTES) throw new Error("MESSAGE_TOO_LARGE");
  if (frame.byteLength !== size + 4) throw new Error("FRAME_LENGTH_MISMATCH");
  let value;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(frame.subarray(4)));
  } catch {
    throw new Error("INVALID_JSON_OR_UTF8");
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("INVALID_MESSAGE");
  }
  return value;
}

export function createFrameReader(readable) {
  const iterator = readable[Symbol.asyncIterator]();
  let pending = Buffer.alloc(0);

  async function readExactly(length) {
    const chunks = [];
    let received = 0;
    while (received < length) {
      if (pending.byteLength === 0) {
        const next = await iterator.next();
        if (next.done) throw new Error("TRUNCATED_FRAME");
        pending = Buffer.from(next.value);
      }
      const needed = length - received;
      const take = Math.min(needed, pending.byteLength);
      chunks.push(pending.subarray(0, take));
      pending = pending.subarray(take);
      received += take;
    }
    return Buffer.concat(chunks, length);
  }

  return async () => {
    const header = await readExactly(4);
    const size = header.readUInt32LE(0);
    if (size === 0) throw new Error("EMPTY_MESSAGE");
    if (size > MAX_MESSAGE_BYTES) throw new Error("MESSAGE_TOO_LARGE");
    const body = await readExactly(size);
    return decodeFrame(Buffer.concat([header, body]));
  };
}
