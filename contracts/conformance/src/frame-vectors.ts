/** Session frame conformance vectors (`vectors/frames.json`). */
import { encodeFrame, type Frame, utf8Encode } from '@whombat/protocol';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

type FrameJson =
  | { type: 'control' | 'controlDeflate' | 'data'; streamId: number; payloadHex: string }
  | { type: 'credit'; streamId: number; credit: number }
  | { type: 'end'; streamId: number }
  | { type: 'reset'; streamId: number; code: number };

function frameJson(f: Frame): FrameJson {
  switch (f.type) {
    case 'control':
    case 'controlDeflate':
    case 'data':
      return { type: f.type, streamId: f.streamId, payloadHex: hex(f.payload) };
    case 'credit':
      return { type: 'credit', streamId: f.streamId, credit: f.credit };
    case 'end':
      return { type: 'end', streamId: f.streamId };
    case 'reset':
      return { type: 'reset', streamId: f.streamId, code: f.code };
  }
}

export function frameVectors() {
  const valid: Frame[][] = [
    [{ type: 'control', streamId: 0, payload: utf8Encode('{"t":"ping","n":1}') }],
    [
      {
        type: 'controlDeflate',
        streamId: 0,
        payload: new Uint8Array([0xab, 0x56, 0x2a, 0x51, 0xb2, 0x02, 0x00]),
      },
    ],
    [{ type: 'data', streamId: 1, payload: new Uint8Array([0, 255, 1, 254]) }],
    [{ type: 'data', streamId: 3, payload: new Uint8Array(65_536).fill(0xab) }],
    [{ type: 'credit', streamId: 1, credit: 262_144 }],
    [{ type: 'credit', streamId: 1, credit: 16_777_216 }],
    [{ type: 'end', streamId: 5 }],
    [{ type: 'reset', streamId: 0xffff_ffff, code: 5 }],
    [
      { type: 'control', streamId: 0, payload: utf8Encode('{"t":"open","stream":1}') },
      { type: 'data', streamId: 1, payload: new Uint8Array([1, 2, 3]) },
      { type: 'end', streamId: 1 },
    ],
  ];
  const cases: unknown[] = valid.map((fs, i) => ({
    name: `valid ${i}: ${fs.map((f) => f.type).join('+')}`,
    hex: fs.map((f) => hex(encodeFrame(f))).join(''),
    frames: fs.map(frameJson),
    pending: 0,
  }));
  cases.push(
    {
      name: 'truncated after a complete frame',
      hex: `${hex(encodeFrame({ type: 'end', streamId: 1 }))}000000070500`,
      frames: [{ type: 'end', streamId: 1 }],
      pending: 6,
    },
    { name: 'length 4 (shorter than the body header)', hex: '0000000401000000', error: 'frame_too_short' },
    { name: 'length above the maximum', hex: '0001000a', error: 'frame_too_large' },
    { name: 'unknown type 0x07', hex: '000000050700000001', error: 'unknown_type' },
    { name: 'control on stream 1', hex: '00000006010000000178', error: 'bad_stream' },
    { name: 'controlDeflate on stream 1', hex: '00000006060000000178', error: 'bad_stream' },
    { name: 'data on stream 0', hex: '00000006020000000078', error: 'bad_stream' },
    { name: 'empty control', hex: '000000050100000000', error: 'bad_payload' },
    { name: 'empty controlDeflate', hex: '000000050600000000', error: 'bad_payload' },
    { name: 'empty data', hex: '000000050200000001', error: 'bad_payload' },
    { name: 'credit of 3 bytes', hex: '00000008030000000100 0100'.replace(/ /g, ''), error: 'bad_payload' },
    { name: 'credit zero', hex: '000000090300000001 00000000'.replace(/ /g, ''), error: 'bad_payload' },
    {
      name: 'credit above 16 MiB',
      hex: '000000090300000001 01000001'.replace(/ /g, ''),
      error: 'bad_payload',
    },
    { name: 'end with payload', hex: '00000006040000000100', error: 'bad_payload' },
    { name: 'reset with 1 byte', hex: '00000006050000000100', error: 'bad_payload' },
  );
  return {
    description:
      'Session frames: [u32 length BE][u8 type][u32 streamId BE][payload]. Decode `hex` as one byte stream: expect `frames` (and `pending` unconsumed bytes) or `error` (FrameErrorCode). Valid cases must also re-encode to `hex`.',
    cases,
  };
}
