/**
 * Regroups a byte stream into pieces of exactly `size` bytes (the last one shorter), so a stream made of many small
 * writes goes out as few full frames instead of thousands of tiny ones. Holds at most one piece in memory.
 */
export async function* inPieces(
  source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  size: number,
): AsyncGenerator<Uint8Array> {
  if (!Number.isInteger(size) || size <= 0) throw new Error('A piece needs a positive size.');
  let piece = new Uint8Array(size);
  let held = 0;
  for await (const chunk of source) {
    let at = 0;
    // A large chunk that starts on a piece's edge goes out in slices, without a copy.
    while (held === 0 && chunk.byteLength - at >= size) {
      yield chunk.subarray(at, at + size);
      at += size;
    }
    while (at < chunk.byteLength) {
      const n = Math.min(size - held, chunk.byteLength - at);
      piece.set(chunk.subarray(at, at + n), held);
      held += n;
      at += n;
      if (held === size) {
        yield piece;
        piece = new Uint8Array(size);
        held = 0;
      }
    }
  }
  if (held > 0) yield piece.subarray(0, held);
}
