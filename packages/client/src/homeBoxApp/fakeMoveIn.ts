/**
 * The made-up Home box's familiar move-in (Home API 2.22, `move-in.ts`), for the fake world, fixture mode and tests:
 * where each thing of the made-up home stands, the owner's compatibility switch, and a control through it by a row's
 * key. Its rows are the made-up home's: the kitchen ceiling and the reading lamp are Home's own, the bedroom lamp goes
 * through Home Assistant (Home found its Hue bridge, so it could be Home's), the garden gate is a gate set up in YAML
 * that Home only shows, and the contract's garage temperature and attic fan stand beside them. Compatibility starts off;
 * once the owner switches it on, a tap on the bedroom lamp goes through Home Assistant and is confirmed (or, with
 * `controls: 'unconfirmed'`, sent without a confirmation).
 */
import {
  type HomeError,
  type HomeLiveMessage,
  MIGRATION_STATUS_PAGE_MAX,
  type MigrationControlOutput,
  MigrationStatusInput,
  type MoveInCompatibility,
  type MoveInReason,
  MoveInRow,
  type MoveInState,
  type Reading,
} from '@whombat/home-api/v2';
import { MOVE_IN_KEYS, MOVE_IN_ROWS } from '@whombat/home-api/v2/examples';

export type FakeMoveInAnswer = { ok: true; output: unknown } | { ok: false; error: HomeError };

/** Where the made-up move stands, as the fake's move from Home Assistant says it. */
export interface FakeMoveInState {
  /** When Bring in was committed; null before. */
  broughtIn: string | null;
  /** Bring in read the Home box's connection, Home Assistant's folder, or both. */
  live: boolean;
  files: boolean;
  /** The Home box has a Home Assistant connection. */
  connected: boolean;
  /** Control is paused (Shadow among the pauses). */
  paused: boolean;
  /** Everything was taken over. */
  done: boolean;
}

export interface FakeMoveInOptions {
  now: () => Date;
  move: () => FakeMoveInState;
  /** A confirmed control's reading, into the made-up home, so its pages show it. */
  set?: (value: string, reading: Reading) => void | Promise<void>;
  /** Tells owners' and admins' pages it changed (`changed` with `migration`). */
  emit?: (message: HomeLiveMessage) => void;
  /** How Home Assistant answers a control: confirmed (the default), or sent and never confirmed. */
  controls?: 'confirmed' | 'unconfirmed';
}

export interface FakeMoveIn {
  /** One of 2.22's calls (`migration.status`, `migration.compatibility`, `migration.control`); undefined for others. */
  answer(
    call: string,
    input: Record<string, unknown>,
    who: { role: 'owner' | 'admin' | 'member'; name: string },
  ): Promise<FakeMoveInAnswer> | undefined;
}

const CALLS = new Set(['migration.status', 'migration.compatibility', 'migration.control']);

export const FAKE_MOVE_IN_KEYS = {
  ...MOVE_IN_KEYS,
  readingLamp: 'mk_readinglampaaaaa',
  bedroomLamp: 'mk_bedroomlampaaaaa',
} as const;

/** A row of the contract's examples, as the made-up home has it (checked against the contract). */
const rowOf = (example: object, change: object = {}): MoveInRow =>
  MoveInRow.parse({ ...structuredClone(example), ...change });

/** The made-up home's rows, before compatibility says what goes now. */
function seedRows(at: string): MoveInRow[] {
  const native = (
    key: string,
    name: string,
    room: { room: string; name: string },
    value: string,
  ): MoveInRow =>
    rowOf(MOVE_IN_ROWS.native, {
      key,
      name,
      room,
      native: { device: value.slice(0, value.indexOf('.')), values: [value] },
      reading: { reading: { kind: 'on', on: false }, from: 'home', at },
      controls: [{ control: 'power', via: 'home', value, now: true }],
    });
  return [
    native(
      MOVE_IN_KEYS.kitchenCeiling,
      'Kitchen ceiling',
      { room: 'kitchen', name: 'Kitchen' },
      'kitchen-ceiling.on',
    ),
    native(
      FAKE_MOVE_IN_KEYS.readingLamp,
      'Reading lamp',
      { room: 'living', name: 'Living room' },
      'living-reading-lamp.on',
    ),
    rowOf(MOVE_IN_ROWS.connected, {
      key: FAKE_MOVE_IN_KEYS.bedroomLamp,
      name: 'Bedroom lamp',
      native: { device: 'bedroom-lamp', values: ['bedroom-lamp.on'] },
      reading: { reading: { kind: 'on', on: false }, from: 'home_assistant', at },
      controls: [{ control: 'power', via: 'home_assistant', value: null, now: false }],
      verification: { reading: 'not_compared', control: 'not_tried', at: null },
    }),
    rowOf(MOVE_IN_ROWS.readOnlySafety, { native: { device: 'garden-gate', values: ['garden-gate.open'] } }),
    rowOf(MOVE_IN_ROWS.readOnlySensor),
    rowOf(MOVE_IN_ROWS.attention),
  ];
}

/** Those that need a look first, then by room and name, as the Home box orders them. */
function ordered(rows: readonly MoveInRow[]): MoveInRow[] {
  return [...rows].sort(
    (a, b) =>
      Number(b.state === 'attention') - Number(a.state === 'attention') ||
      (a.room?.name ?? '').localeCompare(b.room?.name ?? '') ||
      a.name.localeCompare(b.name),
  );
}

export function createFakeMoveIn(options: FakeMoveInOptions): FakeMoveIn {
  const iso = () => options.now().toISOString();
  let rows: MoveInRow[] | null = null;
  let compatibility: { enabled: boolean; since: string | null; by: string | null } = {
    enabled: false,
    since: null,
    by: null,
  };
  /** Each control's answer by its request id, so the same request again is answered as the first time. */
  const answered = new Map<string, MigrationControlOutput>();

  const compat = (): MoveInCompatibility => {
    const m = options.move();
    const why = !m.broughtIn
      ? 'not_brought_in'
      : m.done
        ? 'ended'
        : !m.connected
          ? 'not_connected'
          : m.paused
            ? 'paused'
            : null;
    return {
      enabled: compatibility.enabled,
      available: why === null,
      why,
      since: compatibility.since,
      by: compatibility.by,
    };
  };

  /** The rows as they stand now: a tap through Home Assistant works only while compatibility is on and can. */
  const current = (): MoveInRow[] => {
    if (!options.move().broughtIn) return [];
    rows ??= seedRows(iso());
    const c = compat();
    const through = c.enabled && c.available;
    return rows.map((r) => {
      if (r.state !== 'connected') return r;
      const reasons = r.reasons.filter((x) => x !== 'compatibility_off');
      return {
        ...r,
        reasons: c.enabled ? reasons : ([...reasons, 'compatibility_off'] as MoveInReason[]).slice(0, 8),
        controls: r.controls.map((x) => (x.via === 'home_assistant' ? { ...x, now: through } : x)),
      };
    });
  };

  const status = (input: MigrationStatusInput) => {
    const m = options.move();
    const all = current();
    const count = (s: MoveInState) => all.filter((r) => r.state === s).length;
    const without = (w: MoveInRow['withoutHomeAssistant']) =>
      all.filter((r) => r.withoutHomeAssistant === w).length;
    const totals = {
      things: all.length,
      byState: {
        native: count('native'),
        connected: count('connected'),
        read_only: count('read_only'),
        attention: count('attention'),
      },
      withoutHomeAssistant: {
        keepsWorking: without('keeps_working'),
        partly: without('partly'),
        stops: without('stops'),
      },
      routines: m.broughtIn
        ? { total: 12, home: 3, homeAssistant: 2, stay: 7, toCheck: 1 }
        : { total: 0, home: 0, homeAssistant: 0, stay: 0, toCheck: 0 },
      review: { guesses: all.reduce((n, r) => n + r.review, 0), suggestions: 0 },
    };
    const blockers = (
      [
        ['not_brought_in', m.broughtIn ? 0 : 1],
        ['home_assistant_needed', totals.withoutHomeAssistant.stops + totals.withoutHomeAssistant.partly],
        ['attention', totals.byState.attention],
        ['review_open', totals.review.guesses],
        ['routines_in_home_assistant', totals.routines.homeAssistant + totals.routines.stay],
        ['routines_to_check', totals.routines.toCheck],
      ] as const
    )
      .filter(([, n]) => n > 0)
      .map(([blocker, n]) => ({ blocker, count: n }));
    let chosen = ordered(all);
    if (input.key) chosen = chosen.filter((r) => r.key === input.key);
    if (input.state) chosen = chosen.filter((r) => r.state === input.state);
    if (input.room) chosen = chosen.filter((r) => r.room?.room === input.room);
    if (input.values) {
      const asked = new Set(input.values);
      chosen = chosen.filter((r) =>
        [...(r.native?.values ?? []), ...(r.dashboardValues ?? [])].some((v) => asked.has(v)),
      );
    }
    const from = input.after ? Number(input.after.slice(1)) || 0 : 0;
    const limit = Math.min(input.limit, MIGRATION_STATUS_PAGE_MAX);
    const page = chosen.slice(from, from + limit);
    return {
      checked: iso(),
      broughtIn: m.broughtIn ? { at: m.broughtIn, live: m.live, files: m.files } : null,
      compatibility: compat(),
      totals,
      readiness: { ready: blockers.length === 0, blockers },
      rows: page,
      next: from + limit < chosen.length ? `o${from + limit}` : null,
    };
  };

  const changed = () => options.emit?.({ kind: 'changed', what: ['migration'] });

  const control = async (input: Record<string, unknown>): Promise<MigrationControlOutput> => {
    const request = String(input.request);
    const before = answered.get(request);
    if (before) return before.outcome === 'refused' ? before : { ...before, again: true };
    const key = String(input.key) as MoveInRow['key'];
    const set = input.set as { control: 'power'; on: boolean } | { control: 'brightness'; percent: number };
    const refuse = (why: Extract<MigrationControlOutput, { outcome: 'refused' }>['why']) => {
      const out: MigrationControlOutput = { outcome: 'refused', request, key, why };
      answered.set(request, out);
      return out;
    };
    const row = current().find((r) => r.key === key);
    const c = compat();
    if (!row) return refuse('unknown_key');
    if (row.state === 'native') return refuse('native');
    if (row.reasons.includes('safety')) return refuse('safety');
    const way = row.controls.find((x) => x.control === set.control && x.via === 'home_assistant');
    if (!way) return refuse('not_supported');
    if (!c.enabled) return refuse('compatibility_off');
    if (c.why === 'paused') return refuse('paused');
    if (!c.available) return refuse('unavailable');
    const at = iso();
    if (options.controls === 'unconfirmed') {
      const out: MigrationControlOutput = { outcome: 'unconfirmed', request, key, sentAt: at, again: false };
      answered.set(request, out);
      rows = (rows ?? []).map((r) =>
        r.key === key ? { ...r, verification: { ...r.verification, control: 'unconfirmed', at } } : r,
      );
      changed();
      return out;
    }
    const reading: Reading =
      set.control === 'power'
        ? { kind: 'on', on: set.on }
        : { kind: 'number', value: set.percent, unit: '%' };
    rows = (rows ?? []).map((r) =>
      r.key === key
        ? {
            ...r,
            reading: { reading, from: 'home_assistant', at },
            verification: { ...r.verification, control: 'confirmed', at },
          }
        : r,
    );
    const value = row.native?.values[0];
    if (value) await options.set?.(value, reading);
    const out: MigrationControlOutput = { outcome: 'confirmed', request, key, reading, at, again: false };
    answered.set(request, out);
    changed();
    return out;
  };

  return {
    answer(call, input, who) {
      if (!CALLS.has(call)) return undefined;
      return (async (): Promise<FakeMoveInAnswer> => {
        if (who.role === 'member') return { ok: false, error: { code: 'not_allowed', need: 'admin' } };
        switch (call) {
          case 'migration.status': {
            const parsed = MigrationStatusInput.safeParse(input);
            if (!parsed.success) return { ok: false, error: { code: 'invalid_input', paths: ['limit'] } };
            if (parsed.data.values && who.role !== 'owner')
              return { ok: false, error: { code: 'not_allowed', need: 'owner' } };
            return { ok: true, output: status(parsed.data) };
          }
          case 'migration.compatibility': {
            if (who.role !== 'owner') return { ok: false, error: { code: 'not_allowed', need: 'owner' } };
            const enabled = input.enabled === true;
            if (enabled !== compatibility.enabled && (!enabled || compat().available)) {
              compatibility = { enabled, since: iso(), by: who.name };
              changed();
            }
            return { ok: true, output: compat() };
          }
          default: {
            if (who.role !== 'owner') return { ok: false, error: { code: 'not_allowed', need: 'owner' } };
            return { ok: true, output: await control(input) };
          }
        }
      })();
    },
  };
}
