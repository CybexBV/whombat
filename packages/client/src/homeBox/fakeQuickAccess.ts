/**
 * Quick access on a made-up Home box (Home API 2.8): each person's favourites (`favourites`, `favourites.set`) and
 * switching the lights off in the whole home, a floor or a room (`lights.off`), for fixture mode, the phone's demo and
 * tests. It reads and sets the made-up home through its own calls (`overview`, `devices`, `device`, `control`) and the
 * scenes through the automations' fake, so a favourite shows what the home reads now and lights go off as they would.
 */
import type { DevicePage, DeviceRow, Overview, Value } from '@whombat/home-api';
import {
  type FavouriteRef,
  type FavouriteRow,
  FavouritesSetInput,
  favouriteRefKey,
  type HomeError,
  LIGHTS_OFF_FAILED_MAX,
  type LightsOffFailure,
  LightsOffInput,
  type LightsOffOutput,
  type SceneRow,
} from '@whombat/home-api/v2';

export type FakeQuickAnswer = { ok: true; output: unknown } | { ok: false; error: HomeError };

/** Who asks: favourites are theirs alone. */
export interface FakeQuickCaller {
  person: string;
  role: 'owner' | 'admin' | 'member';
}

export interface FakeHomeQuickAccess {
  /** One of quick access's calls; undefined for any other call. */
  answer(
    call: string,
    input: Record<string, unknown>,
    who: FakeQuickCaller,
  ): Promise<FakeQuickAnswer> | undefined;
}

export interface FakeHomeQuickAccessOptions {
  /** One of the made-up home's own calls (its 1.2 shapes). */
  home: (call: string, input: Record<string, unknown>) => Promise<FakeQuickAnswer>;
  /** The scenes the Home box keeps. */
  scenes: () => Promise<readonly SceneRow[]>;
  now: () => Date;
  /** A person's favourites changed: their own sessions hear `changed` with `favourites`. */
  changed?: (person: string) => void;
  /**
   * What the owner starts with, so the made-up Home box shows favourites at once: values by id and scenes by name.
   * Everyone else starts with none.
   */
  ownerStarts?: { values: readonly string[]; scenes: readonly string[] };
}

const OWNER_STARTS = {
  values: [
    'kitchen-ceiling.on',
    'living-blind.position',
    'kitchen-thermostat.set-to',
    'living-reading-lamp.on',
  ],
  scenes: ['Dinner', 'Movie'],
} as const;

const CALLS = new Set(['favourites', 'favourites.set', 'lights.off']);

export function createFakeHomeQuickAccess(options: FakeHomeQuickAccessOptions): FakeHomeQuickAccess {
  const lists = new Map<string, FavouriteRef[]>();
  const starts = options.ownerStarts ?? OWNER_STARTS;
  let seq = 0;

  const read = async <T>(call: string, input: Record<string, unknown> = {}): Promise<T | HomeError> => {
    const out = await options.home(call, input);
    return out.ok ? (out.output as T) : out.error;
  };
  const failed = (x: unknown): x is HomeError =>
    typeof x === 'object' && x !== null && 'code' in x && typeof (x as { code: unknown }).code === 'string';

  /** Every device the home reads, page after page. */
  const allDevices = async (): Promise<DeviceRow[] | HomeError> => {
    const rows: DeviceRow[] = [];
    let after: string | undefined;
    for (let page = 0; page < 8; page++) {
      const out = await read<{ rows: DeviceRow[]; next: string | null }>('devices', {
        limit: 200,
        ...(after ? { after } : {}),
      });
      if (failed(out)) return out;
      rows.push(...out.rows);
      if (!out.next) break;
      after = out.next;
    }
    return rows;
  };

  const roomNames = async (): Promise<Map<string, string>> => {
    const out = await read<Overview>('overview');
    const names = new Map<string, string>();
    if (failed(out)) return names;
    for (const floor of out.floors) for (const room of floor.rooms) names.set(room.id, room.name);
    return names;
  };

  const resolveValue = async (id: string): Promise<FavouriteRow | null> => {
    const device = id.slice(0, id.indexOf('.'));
    if (!device) return null;
    const page = await read<DevicePage>('device', { device });
    if (failed(page)) return null;
    const value: Value | undefined = page.values.find((v) => v.id === id);
    if (!value) return null;
    const word = id.slice(device.length + 1);
    return {
      kind: 'value',
      value: id,
      device,
      deviceName: page.device.name,
      name: value.name,
      deviceKind: page.device.kind,
      room: page.device.room,
      roomName: page.device.roomName,
      reading: value.reading,
      control: value.writable && value.range ? { word, range: value.range } : null,
    } as FavouriteRow;
  };

  const resolve = async (refs: readonly FavouriteRef[]): Promise<FavouriteRow[] | HomeError> => {
    const scenes = await options.scenes();
    const names = await roomNames();
    const rows: FavouriteRow[] = [];
    for (const ref of refs) {
      if (ref.kind === 'value') {
        const row = await resolveValue(ref.value);
        if (!row) return { code: 'not_found', what: 'value' };
        rows.push(row);
      } else {
        const scene = scenes.find((s) => s.scene === ref.scene);
        if (!scene) return { code: 'not_found', what: 'scene' };
        rows.push({
          kind: 'scene',
          scene: scene.scene,
          name: scene.name,
          room: scene.room,
          roomName: scene.room ? (names.get(scene.room) ?? null) : null,
        });
      }
    }
    return rows;
  };

  const listOf = async (who: FakeQuickCaller): Promise<FavouriteRef[]> => {
    const kept = lists.get(who.person);
    if (kept) return kept;
    let first: FavouriteRef[] = [];
    if (who.role === 'owner') {
      const scenes = await options.scenes();
      first = [
        ...starts.values.map((value): FavouriteRef => ({ kind: 'value', value })),
        ...starts.scenes.flatMap((name): FavouriteRef[] => {
          const scene = scenes.find((s) => s.name === name);
          return scene ? [{ kind: 'scene', scene: scene.scene }] : [];
        }),
      ];
      // Only what the made-up home really has.
      const kept: FavouriteRef[] = [];
      for (const ref of first) {
        if (ref.kind === 'scene' || (await resolveValue(ref.value))) kept.push(ref);
      }
      first = kept;
    }
    lists.set(who.person, first);
    return first;
  };

  const lightsOff = async (input: LightsOffInput): Promise<FakeQuickAnswer> => {
    const where = input.where;
    const overview = await read<Overview>('overview');
    if (failed(overview)) return { ok: false, error: overview };
    if (overview.pause?.paused)
      return {
        ok: false,
        error: {
          code: 'paused',
          since: overview.pause.since ?? options.now().toISOString(),
          by: overview.pause.by ?? null,
        },
      };
    const roomFloor = new Map<string, string>();
    for (const floor of overview.floors) for (const room of floor.rooms) roomFloor.set(room.id, floor.id);
    if ('floor' in where && !overview.floors.some((f) => f.id === where.floor))
      return { ok: false, error: { code: 'not_found', what: 'floor' } };
    if ('room' in where && !roomFloor.has(where.room))
      return { ok: false, error: { code: 'not_found', what: 'room' } };
    const devices = await allDevices();
    if (failed(devices)) return { ok: false, error: devices };
    const inside = (row: DeviceRow) =>
      'home' in where
        ? true
        : 'floor' in where
          ? row.room !== null && roomFloor.get(row.room) === where.floor
          : row.room === where.room;
    let switched = 0;
    let alreadyOff = 0;
    const failures: LightsOffFailure[] = [];
    const press = input.request ?? `lights-off-${String(++seq).padStart(8, '0')}`;
    for (const row of devices) {
      if (row.kind !== 'light' || !inside(row)) continue;
      const on = [row.main, ...row.more].find((v): v is Value => v?.id === `${row.id}.on`);
      if (!on?.writable) continue;
      if (on.reading?.kind !== 'on' || !on.reading.on) {
        alreadyOff++;
        continue;
      }
      const request = `${press.slice(0, 40)}-${String(switched + failures.length).padStart(3, '0')}`;
      const out = await options.home('control', { device: row.id, control: 'on', value: false, request });
      if (out.ok) switched++;
      else if (out.error.code === 'paused')
        // Paused while it went: nothing more is sent.
        return { ok: false, error: out.error };
      else if (failures.length < LIGHTS_OFF_FAILED_MAX)
        failures.push({
          device: row.id,
          name: row.name,
          why:
            out.error.code === 'not_confirmed'
              ? 'not_confirmed'
              : out.error.code === 'unreachable'
                ? 'unreachable'
                : 'refused',
        });
    }
    const output: LightsOffOutput = {
      where,
      switched,
      alreadyOff,
      failed: failures,
      at: options.now().toISOString(),
    };
    return { ok: true, output };
  };

  const answer = async (
    call: string,
    input: Record<string, unknown>,
    who: FakeQuickCaller,
  ): Promise<FakeQuickAnswer> => {
    if (call === 'favourites') {
      const rows = await resolve(await listOf(who));
      return failed(rows) ? { ok: false, error: rows } : { ok: true, output: { items: rows } };
    }
    if (call === 'favourites.set') {
      const parsed = FavouritesSetInput.safeParse(input);
      if (!parsed.success) return { ok: false, error: { code: 'invalid_input', paths: ['items'] } };
      const items = parsed.data.items.map((i) => ({ ...i }));
      const rows = await resolve(items);
      if (failed(rows)) return { ok: false, error: rows };
      const before = (lists.get(who.person) ?? []).map(favouriteRefKey).join(',');
      lists.set(who.person, items);
      if (before !== items.map(favouriteRefKey).join(',')) options.changed?.(who.person);
      return { ok: true, output: { items: rows } };
    }
    const parsed = LightsOffInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: { code: 'invalid_input', paths: ['where'] } };
    return lightsOff(parsed.data);
  };

  return {
    answer(call, input, who) {
      if (!CALLS.has(call)) return undefined;
      return answer(call, input, who);
    },
  };
}
