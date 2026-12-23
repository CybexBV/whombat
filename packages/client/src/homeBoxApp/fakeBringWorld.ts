/**
 * What the tests of bringing along play in: a made-up home, a made-up Whombat and as many tabs as a test opens, all on one clock
 * that waiting moves on. A test can lose an answer (`lose`) or stand between the app and either side (`between`).
 */
import { HOME_BOX, KEYS, PEOPLE } from '@whombat/home-api/v2/examples';
import { HomeBoxV2Error, parseHomeV2Output } from '../homeBox/v2/whombat';
import { type HomeAppApi, homeAppApi } from './api';
import { type BringWhombat, bringByDefault, matchBring, readBringHome } from './bringAlong';
import { type BringStart, createBringRun } from './bringAlongRun';
import { createFakeHomeApp, type FakeHomeAppOptions } from './fake';
import {
  createFakeBring,
  createFakeTouch,
  type FakeBringConnection,
  type FakeBringOptions,
  FAKE_BRING_CONNECTIONS as HAS,
} from './fakeBringAlong';

export type BringLoss = { side: 'home' | 'whombat'; call: string; action?: string; how: 'drop' | 'lose' };
export type BringBetween = (ask: {
  side: BringLoss['side'];
  call: string;
  action: string | undefined;
  input: unknown;
  go: () => Promise<unknown>;
  /** This app's clock now. */
  clock: number;
}) => Promise<unknown>;

/** The home, the Whombat and as many tabs as a test opens, all on one clock that waiting moves on. */
export function bringWorld(
  options: {
    has?: readonly FakeBringConnection[];
    home?: FakeHomeAppOptions;
    /** Everything the made-up Whombat takes beside its connections. */
    whombat?: Partial<Omit<FakeBringOptions, 'connections' | 'endpoint' | 'now'>>;
    passkeys?: string[];
    /** How far the boxes' clocks are ahead of this app's. */
    boxAhead?: number;
    /** Stands between the app and either side: holds a call, answers in its place or fails it. */
    between?: BringBetween;
  } = {},
) {
  let clock = Date.parse('2026-12-23T09:00:00Z');
  const now = () => new Date(clock + (options.boxAhead ?? 0));
  let person: string | null = PEOPLE.mara.person;
  const box = createFakeHomeApp({ empty: true, now, ...options.home });
  const bring = createFakeBring({
    connections: options.has ?? [HAS.protect, HAS.esphome, HAS.victron],
    endpoint: KEYS.maraBrowser,
    now,
    ...(options.passkeys && { passkeys: options.passkeys }),
    ...options.whombat,
  });
  const asked: { side: 'home' | 'whombat'; call: string; action?: string; input: unknown }[] = [];
  let losses: BringLoss[] = [];
  async function pass<T>(
    side: BringLoss['side'],
    call: string,
    input: unknown,
    go: () => Promise<T>,
  ): Promise<T> {
    const action = (input as { action?: string }).action;
    asked.push({ side, call, input, ...(action && { action }) });
    const at = losses.findIndex((l) => l.side === side && l.call === call && l.action === action);
    const lost = at < 0 ? null : losses[at];
    if (at >= 0) losses.splice(at, 1);
    const error = new HomeBoxV2Error({ code: 'unreachable', since: now().toISOString() });
    if (lost?.how === 'drop') throw error;
    const { between } = options;
    const out = between ? ((await between({ side, call, action, input, go, clock })) as T) : await go();
    if (lost) throw error;
    return out;
  }
  const direct = homeAppApi(() => box.session);
  const app: Pick<HomeAppApi, 'call'> = {
    call: (call, input) => pass('home', call, input, () => direct.call(call, input)),
  };
  /** The Whombat over one tab's own session with it. */
  const whombatOf = (session: symbol): BringWhombat => ({
    device: 'dev_office',
    name: 'Office',
    appliance: KEYS.maraWhombat,
    account: 'acc_mara',
    endpoint: KEYS.maraBrowser,
    api: {
      call: (call, input) =>
        pass('whombat', call, input, async () =>
          parseHomeV2Output(call, (await bring.answer(call, input, session)) as never),
        ) as never,
    },
  });
  const touch = createFakeTouch();
  function tab() {
    const states: string[] = [];
    const run = createBringRun({
      box: HOME_BOX.key,
      app: () => app,
      person: () => person,
      now: () => clock,
      wait: async (ms) => {
        clock += ms;
      },
    });
    run.subscribe(() => states.push(JSON.stringify(run.state())));
    run.use({ homeName: 'Linden Lane', passkeys: { platform: touch.platform } });
    return { run, states, whombat: whombatOf(Symbol('tab')) };
  }
  const first = tab();
  const { whombat } = first;
  const read = async (handled: string[] = []) =>
    matchBring(
      bring.connections().map((c) => c.candidate),
      await readBringHome(direct),
      handled,
    );
  const rows = () =>
    Object.fromEntries(first.run.state().rows.map((r) => [r.item.name, r.step ?? r.failed ?? r.is]));
  return {
    ...first,
    tab,
    box,
    bring,
    touch,
    asked,
    direct,
    read,
    rows,
    calls: (side: BringLoss['side']) =>
      asked.filter((a) => a.side === side).map((a) => (a.action ? `${a.call}:${a.action}` : a.call)),
    /** Whose session it is now; null: the connection is down. */
    signIn: (who: string | null) => {
      person = who;
    },
    lose: (...next: BringLoss[]) => {
      losses = next;
    },
    pass: (ms: number) => {
      clock += ms;
    },
    /** This app's own clock. */
    now: () => clock,
    passed: () => clock - Date.parse('2026-12-23T09:00:00Z'),
    async start(more: Partial<BringStart> = {}) {
      return first.run.start({ whombat, items: bringByDefault(await read()), ...more });
    },
    /** What the home has now, as its owner reads it. */
    async has() {
      const { connections, single } = await readBringHome(direct);
      return [...connections.map((c) => c.name), ...single.map((s) => s.family)].sort();
    },
    async choose(bringNow?: { on: boolean; handled: string[] }) {
      const pin = {
        device: whombat.device,
        appliance: whombat.appliance,
        account: whombat.account,
        assistant: 'prn_dusty',
        name: 'Office',
        assistantName: 'Dusty',
      };
      const held = await direct.call('assistant.choice', { action: 'read' });
      await direct.call('assistant.choice', {
        action: 'set',
        revision: held.revision,
        choice: {
          kind: 'chosen',
          pin,
          rights: { read: true, suggest: true, control: false },
          ...(bringNow && { bring: bringNow }),
        },
      });
    },
    async remembered() {
      const { choice } = await direct.call('assistant.choice', { action: 'read' });
      return choice.kind === 'chosen' ? choice.bring : null;
    },
  };
}
export type BringWorld = ReturnType<typeof bringWorld>;
