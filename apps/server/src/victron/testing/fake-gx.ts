/**
 * Tests only: a Victron GX's Modbus TCP server on 127.0.0.1, as the real one answers (docs/decisions/victron.md). Each
 * device answers at its unit id for its own kind's registers; a unit without a device of the kind that owns an address
 * answers exception 10, an address no kind maps (or one `missing` says this firmware lacks) exception 2, and so does a
 * write to a register that can't be written or while `readOnly`. Reserved registers read 0xFFFF; a register a device
 * wasn't given reads 0, as the GX answers for a value it doesn't have.
 */
import net, { type AddressInfo, type Server, type Socket } from 'node:net';
import { VICTRON_REGISTER_ROWS } from '../registers.gen';

interface Owner {
  service: string;
  /** The register block's first address. */
  start: number;
  reserved: boolean;
  writable: boolean;
}

const OWNERS = new Map<number, Owner>();
for (const [service, path, address, type, size, , writable] of VICTRON_REGISTER_ROWS)
  for (let a = address; a < address + size; a++)
    OWNERS.set(a, {
      service,
      start: address,
      reserved: type === 'reserved' || path === '',
      writable: writable === 1,
    });

export interface FakeDevice {
  unit: number;
  service: string;
  /** Words by address. */
  words: Map<number, number>;
}

export interface FakeGxRequest {
  unit: number;
  fc: number;
  address: number;
  count: number;
  values?: number[];
}

export interface FakeGx {
  port: number;
  devices: FakeDevice[];
  requests: FakeGxRequest[];
  knobs: {
    /** Every write answers exception 2 (the GX's Modbus TCP server set to read-only). */
    readOnly: boolean;
    /** Addresses this firmware doesn't know: any request touching one answers exception 2. */
    missing: Set<number>;
    /** Don't answer writes (their effect still happens unless `dropWrites`). */
    silentWrites: boolean;
    /** Writes have no effect. */
    dropWrites: boolean;
    /** What a written word becomes (ESS's Restart moving on): by address. */
    after: Map<number, (word: number) => number>;
    /** Ends the connection after a write took effect, without answering it. */
    dropAfterWrite: boolean;
    /** Answers a write, then ends the connection before anything else is asked. */
    closeAfterWrite: boolean;
    /** Called after a write took effect (the world keeps a setting's twin registers in step). */
    onWrite: ((device: FakeDevice, address: number) => void) | null;
  };
  /** Adds a device and returns it; `values` by address. */
  add(unit: number, service: string, values?: Record<number, number>): FakeDevice;
  word(unit: number, service: string, address: number): number;
  close(): Promise<void>;
}

export async function startFakeGx(): Promise<FakeGx> {
  const devices: FakeDevice[] = [];
  const requests: FakeGxRequest[] = [];
  const knobs: FakeGx['knobs'] = {
    readOnly: false,
    missing: new Set(),
    silentWrites: false,
    dropWrites: false,
    after: new Map(),
    dropAfterWrite: false,
    closeAfterWrite: false,
    onWrite: null,
  };
  const sockets = new Set<Socket>();

  const deviceAt = (unit: number, service: string) =>
    devices.find((d) => d.service === service && (d.unit === unit || (unit === 0 && d.unit === 100)));

  /** The device a request at `address`…`address+count` reaches, or the exception code. */
  const resolve = (unit: number, address: number, count: number): FakeDevice | number => {
    const first = OWNERS.get(address);
    if (!first) return 2;
    for (let a = address; a < address + count; a++) {
      const o = OWNERS.get(a);
      if (!o || o.service !== first.service || knobs.missing.has(a)) return 2;
    }
    return deviceAt(unit, first.service) ?? 10;
  };

  const handle = (socket: Socket, tid: number, unit: number, pdu: Buffer) => {
    const fc = pdu[0] ?? 0;
    const address = pdu.readUInt16BE(1);
    const count = fc === 6 ? 1 : pdu.readUInt16BE(3);
    const seen: FakeGxRequest = { unit, fc, address, count };
    requests.push(seen);
    const reply = (body: Buffer) => {
      const frame = Buffer.alloc(7 + body.length);
      frame.writeUInt16BE(tid, 0);
      frame.writeUInt16BE(0, 2);
      frame.writeUInt16BE(body.length + 1, 4);
      frame[6] = unit;
      body.copy(frame, 7);
      if (!socket.destroyed) socket.write(frame);
    };
    const exception = (code: number) => reply(Buffer.from([fc | 0x80, code]));
    if (fc === 3 || fc === 4) {
      if (count < 1 || count > 125) return exception(3);
      const d = resolve(unit, address, count);
      if (typeof d === 'number') return exception(d);
      const data = Buffer.alloc(count * 2);
      for (let i = 0; i < count; i++) {
        const o = OWNERS.get(address + i);
        data.writeUInt16BE(o?.reserved ? 0xffff : (d.words.get(address + i) ?? 0), i * 2);
      }
      return reply(Buffer.concat([Buffer.from([fc, data.length]), data]));
    }
    if (fc === 6 || fc === 16) {
      const values: number[] = [];
      if (fc === 6) values.push(pdu.readUInt16BE(3));
      else for (let i = 0; i < count; i++) values.push(pdu.readUInt16BE(6 + i * 2));
      seen.values = values;
      const d = resolve(unit, address, values.length);
      if (typeof d === 'number') return exception(d);
      const owner = OWNERS.get(address);
      if (knobs.readOnly || !owner?.writable || owner.start !== address) return exception(2);
      if (!knobs.dropWrites) {
        values.forEach((v, i) => {
          const f = knobs.after.get(address + i);
          d.words.set(address + i, f ? f(v) : v);
        });
        knobs.onWrite?.(d, address);
      }
      if (knobs.dropAfterWrite) {
        socket.destroy();
        return;
      }
      if (knobs.silentWrites) return;
      reply(pdu.subarray(0, 5));
      if (knobs.closeAfterWrite) socket.end();
      return;
    }
    return exception(1);
  };

  const server: Server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 7) {
        const length = buffer.readUInt16BE(4);
        if (buffer.length < 6 + length) return;
        const tid = buffer.readUInt16BE(0);
        const unit = buffer[6] ?? 0;
        const pdu = Buffer.from(buffer.subarray(7, 6 + length));
        buffer = buffer.subarray(6 + length);
        handle(socket, tid, unit, pdu);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    devices,
    requests,
    knobs,
    add(unit, service, values = {}) {
      const d: FakeDevice = {
        unit,
        service,
        words: new Map(Object.entries(values).map(([a, v]) => [Number(a), v])),
      };
      devices.push(d);
      return d;
    },
    word(unit, service, address) {
      return deviceAt(unit, service)?.words.get(address) ?? 0;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

/** Text as the GX's registers hold it: two characters a register, the first in the high byte. */
export function gxText(text: string, size: number): number[] {
  const bytes = Buffer.alloc(size * 2);
  Buffer.from(text, 'latin1').copy(bytes, 0, 0, size * 2);
  return Array.from({ length: size }, (_, i) => bytes.readUInt16BE(i * 2));
}

/** Spreads words over addresses from `at`: `{...at(800, gxText('c0619ab1d2e3', 6))}`. */
export function at(address: number, words: readonly number[]): Record<number, number> {
  return Object.fromEntries(words.map((w, i) => [address + i, w]));
}

/** A signed 16-bit value as its word. */
export const s16 = (v: number) => (v < 0 ? v + 0x10000 : v);
/** A 32-bit value as its two words, high first. */
export const w32 = (v: number) => {
  const u = v < 0 ? v + 0x100000000 : v;
  return [Math.floor(u / 0x10000), u % 0x10000];
};
