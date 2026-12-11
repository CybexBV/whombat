/**
 * Talking to a Victron GX or EV Charging Station (docs/decisions/victron.md): Modbus TCP to the connection's own host,
 * on its port (502 unless the address names another). Every session checks the address first — the local network only,
 * and only while the connection is where the work under way was checked on it (`connectionDialAddress`) — then opens one
 * TCP connection, sends one request at a time to whichever unit ids it needs, and closes it. Sessions to one device run
 * one after another: a GX serves every client from one process, and a busy old one falls behind.
 *
 * A write that times out after it was sent may have arrived: it is read back once, and when that doesn't settle it the
 * call says so (`ConnectionOutcomeUnknownError`) and is never sent again by itself.
 */
import {
  VICTRON_GX_SYSTEM_UNIT,
  VICTRON_MODBUS_EXCEPTION_NO_ADDRESS,
  VICTRON_MODBUS_EXCEPTION_NOT_THERE,
  VICTRON_MODBUS_PORT,
} from '@whombat/core/devices/victron';
import { externalEffect } from '../commit/scope';
import { connectionDialAddress, keepSendingTo } from '../connections/http';
import { ConnectionOutcomeUnknownError } from '../connections/request';
import type { CatalogConnectionRow } from '../connections/types';
import { DeviceDestinationError } from '../devices/destination';
import { ModbusError, ModbusTcpClient } from '../devices/modbus';
import type { Services } from '../services';

/**
 * The Modbus TCP port of a connection: its address's own, else 502. Read from the address as written, not through
 * `URL`, which drops a scheme's default (`http://host:80` would dial 502).
 */
export function modbusPort(baseUrl: string): number {
  const port = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?(?:\[[^\]]*\]|[^/:?#]+):(\d{1,5})(?=$|[/?#])/i.exec(
    baseUrl,
  )?.[1];
  const n = port === undefined ? NaN : Number(port);
  return Number.isInteger(n) && n > 0 && n < 65_536 ? n : VICTRON_MODBUS_PORT;
}

/** Why a Victron call didn't work, in a sentence for the agent and the person. */
export class VictronError extends Error {
  constructor(
    readonly reason:
      | 'unreachable'
      | 'timeout'
      | 'refused'
      | 'missing'
      | 'readonly'
      | 'invalid'
      | 'destination',
    message: string,
  ) {
    super(message);
    this.name = 'VictronError';
  }
}

/** The GX answered that no device of that kind is at that unit id (exception 10, “gateway path unavailable”). */
export const NOT_THERE = VICTRON_MODBUS_EXCEPTION_NOT_THERE;
/** The GX doesn't have that register (older firmware), or refuses a write to it (exception 2). */
export const NO_ADDRESS = VICTRON_MODBUS_EXCEPTION_NO_ADDRESS;

export interface ModbusLink {
  /** FC3 at `unit`. Rejects with `ModbusError` (`exception` with its code) as the device answered. */
  read(unit: number, address: number, count: number): Promise<number[]>;
  /** FC6 for one register, FC16 for more. */
  write(unit: number, address: number, words: readonly number[]): Promise<void>;
}

export interface SessionOptions {
  /** Where the work under way was checked on the connection (`callTarget`); absent for Whombat's own reads. */
  target?: string;
  /** The effect's label (`victron.read`, `victron.write`). */
  effect: string;
  /** Whether the session writes: a write's effect is never replayed. */
  writes: boolean;
  /** Per request; default 3 s. */
  timeoutMs?: number;
  /** The whole session; default 20 s. */
  deadlineMs?: number;
  /** Who answers, in errors: “The GX” (default), “The charging station”. */
  what?: string;
  /** The unit id the connection opens with (any request may name another); default 100, the GX's own. */
  unitId?: number;
}

const locks = new Map<string, Promise<unknown>>();

async function oneAtATime<T>(key: string, run: () => Promise<T>): Promise<T> {
  const before = locks.get(key) ?? Promise.resolve();
  const mine = before.catch(() => undefined).then(run);
  const tail = mine.catch(() => undefined);
  locks.set(key, tail);
  try {
    return await mine;
  } finally {
    if (locks.get(key) === tail) locks.delete(key);
  }
}

/** A Modbus failure in plain words. */
export function victronErrorOf(err: unknown, what = 'The GX'): Error {
  if (err instanceof VictronError || err instanceof ConnectionOutcomeUnknownError) return err;
  if (err instanceof DeviceDestinationError) return new VictronError('destination', err.message);
  if (err instanceof ModbusError) {
    switch (err.reason) {
      case 'unreachable':
      case 'closed':
        return new VictronError(
          'unreachable',
          what === 'The GX'
            ? 'The GX didn’t accept a Modbus TCP connection. Check that it is on and that Modbus TCP is turned on (Settings → Integrations → Modbus TCP server).'
            : `${what} didn’t accept a Modbus TCP connection. Check that it is on and that Modbus TCP is turned on in its settings.`,
        );
      case 'timeout':
        return new VictronError('timeout', `${what} didn’t answer in time.`);
      case 'exception':
        if (err.code === NOT_THERE)
          return new VictronError(
            'missing',
            `That device isn’t on ${what === 'The GX' ? 'the GX' : 'it'} any more.`,
          );
        return new VictronError(
          'refused',
          `${what} refused: ${err.message.replace(/^The device refused: /, '')}`,
        );
      default:
        return new VictronError('refused', `${what} answered something Whombat doesn’t understand.`);
    }
  }
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Runs `work` with a Modbus link to the connection's device. The link is closed afterwards whatever happens; `work`'s
 * own errors pass through (Modbus ones in plain words).
 */
export async function withModbus<T>(
  services: Services,
  row: Pick<CatalogConnectionRow, 'id' | 'baseUrl'> & Parameters<typeof connectionDialAddress>[1],
  options: SessionOptions,
  work: (link: ModbusLink) => Promise<T>,
): Promise<T> {
  const port = modbusPort(row.baseUrl);
  const what = options.what ?? 'The GX';
  const address = await connectionDialAddress(services, row, port, options.target).catch((err: unknown) => {
    throw victronErrorOf(err, what);
  });
  const timeoutMs = options.timeoutMs ?? 3000;
  const deadlineMs = options.deadlineMs ?? 20_000;
  // Once a write went out, a lost connection or the deadline leaves its outcome unknown, never “unreachable”; a failure
  // before any write (a check that refused, a device that didn't answer) changed nothing, and the receipt says so.
  let wrote = false;
  return oneAtATime(`${address}:${port}`, () =>
    externalEffect(
      options.effect,
      async () => {
        let client: ModbusTcpClient | null = null;
        let timer: NodeJS.Timeout | undefined;
        try {
          // Waiting for the lock may have taken a scan's time: the connection must still be where it was checked.
          await keepSendingTo(services, row, options.target);
          client = await ModbusTcpClient.connect({
            host: address,
            port,
            unitId: options.unitId ?? VICTRON_GX_SYSTEM_UNIT,
            timeoutMs,
            connectTimeoutMs: Math.min(timeoutMs, 3000),
          });
          const c = client;
          const link: ModbusLink = {
            read: (unit, at, count) => c.readHoldingRegistersOf(unit, at, count),
            write: async (unit, at, words) => {
              // Checked again just before each write: nothing goes to a connection repointed since.
              await keepSendingTo(services, row, options.target);
              wrote = true;
              return words.length === 1
                ? c.writeSingleRegisterOf(unit, at, words[0] as number)
                : c.writeMultipleRegistersOf(unit, at, words);
            },
          };
          const late = new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new VictronError('timeout', `${what} took too long to answer.`)),
              deadlineMs,
            );
            timer.unref?.();
          });
          return await Promise.race([work(link), late]);
        } catch (err) {
          if (wrote && isLostAnswer(err))
            throw new ConnectionOutcomeUnknownError(
              `${what} may have taken the change, but the connection ended before it said so. Check the value before trying again.`,
            );
          throw victronErrorOf(err, what);
        } finally {
          clearTimeout(timer);
          client?.close();
        }
      },
      {
        idempotent: !options.writes,
        // The GX answering a write with “read-only” refused it too.
        refused: (err) => !wrote || (err instanceof VictronError && err.reason === 'readonly'),
      },
    ),
  );
}

/** A connection that ended or went quiet: not an answer the device gave. */
function isLostAnswer(err: unknown): boolean {
  if (err instanceof ModbusError) return err.reason !== 'exception';
  return err instanceof VictronError && (err.reason === 'timeout' || err.reason === 'unreachable');
}

export const READ_ONLY_TEXT =
  'The GX refused the change. Its Modbus TCP server may be set to read-only: on the GX, open Settings → Integrations → Modbus TCP server and allow writes.';

export interface WriteCheck {
  /** The words read back last (null when the read back failed). */
  now: number[] | null;
  /** The read back shows the change. */
  taken: boolean;
  /** It showed the change, then went back by itself within `holdMs`: something else switches it. */
  wentBack?: true;
}

/**
 * Writes `words` at `address` of `unit`, then reads them back until `taken` says they show the change or `settleMs`
 * passed: a VE.Bus device takes a moment, and some values move on by themselves (ESS's “Restart” becomes its next
 * state). A refusal says why in plain words (read-only Modbus TCP is the usual one); a lost answer (no reply, or the
 * connection ended) is read back once, and stays uncertain (`ConnectionOutcomeUnknownError`) only when that read
 * doesn't show it either.
 */
export async function writeAndCheck(
  link: ModbusLink,
  unit: number,
  address: number,
  words: readonly number[],
  {
    taken = (now: readonly number[]) => now.every((w, i) => w === words[i]),
    settleMs = 3000,
    stepMs = 250,
    what = 'The GX',
    lostReadBack = true,
    holdMs = 0,
  }: {
    taken?: (now: readonly number[]) => boolean;
    settleMs?: number;
    /**
     * After the change shows, how long to wait before reading it once more: a relay set on the GX to switch by itself
     * (by temperature, for example) is put back within a second, and the change mustn't be reported as made then.
     */
    holdMs?: number;
    stepMs?: number;
    what?: string;
    /** A read-back may confirm a write whose answer was lost: not when it would have read so before the write too. */
    lostReadBack?: boolean;
  } = {},
): Promise<WriteCheck> {
  try {
    await link.write(unit, address, words);
  } catch (err) {
    if (err instanceof ModbusError && err.reason === 'exception' && err.code === NO_ADDRESS)
      throw new VictronError(
        'readonly',
        what === 'The GX'
          ? READ_ONLY_TEXT
          : `${what} refused the change. Check that its Modbus TCP settings allow writes.`,
      );
    // No answer, or the connection ended: the write may have arrived. One read back says; otherwise it stays unknown.
    if (isLostAnswer(err)) {
      const now = lostReadBack ? await link.read(unit, address, words.length).catch(() => null) : null;
      if (now && taken(now))
        return holdMs > 0 ? held(link, unit, address, now, taken, holdMs) : { now, taken: true };
      throw new ConnectionOutcomeUnknownError(
        `${what} may have taken the change, but its answer was lost. Check the value before trying again.`,
      );
    }
    throw err;
  }
  const until = Date.now() + settleMs;
  for (;;) {
    let closed = false;
    const now = await link.read(unit, address, words.length).catch((err: unknown) => {
      // The connection ended after the write's answer: asking again can't say more.
      closed = err instanceof ModbusError && (err.reason === 'closed' || err.reason === 'unreachable');
      return null;
    });
    if (now && taken(now))
      return holdMs > 0 ? held(link, unit, address, now, taken, holdMs) : { now, taken: true };
    if (closed) return { now: null, taken: false };
    if (Date.now() + stepMs > until) return { now, taken: false };
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
}

/** The change read once more after `holdMs`: gone back means something else switches it. */
async function held(
  link: ModbusLink,
  unit: number,
  address: number,
  now: number[],
  taken: (now: readonly number[]) => boolean,
  holdMs: number,
): Promise<WriteCheck> {
  await new Promise((resolve) => setTimeout(resolve, holdMs));
  const again = await link.read(unit, address, now.length).catch(() => null);
  // Unread then, it may have gone back unseen: the outcome isn't known.
  if (!again) return { now: null, taken: false };
  if (taken(again)) return { now: again, taken: true };
  return { now: again, taken: false, wentBack: true };
}
