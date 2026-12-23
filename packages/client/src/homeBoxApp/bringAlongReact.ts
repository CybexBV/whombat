/**
 * What the web and the phone draw of “what your Whombat is connected to comes along”: `useBringAlong` for the page where the
 * person chooses their Whombat, `useBringForConnector` for one connector's page, and `useBringLater` for the notice when
 * Home opens. All three look at the one run of the Home box (`bringRunFor`), so a result shows wherever the person is.
 *
 * Only reads go through the query cache: names, models, addresses and certificate fingerprints. The ticket, the touch, the
 * locks and the sealed logins stay inside the run's own calls and never reach a hook, a cache or a screen.
 *
 *   const bring = useBringAlong({ here, homeName, sources: hub.assistantSources(), endpoint, passkeys, device });
 *   <Button onClick={() => bring.start({ on: true, first: () => agent.choose(id) })}>{bring.w.bring}</Button>
 *
 * Call `start`, `touch` and `again` straight from the person's tap: a browser opens the passkey's prompt only from one.
 */
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BRING_DIRECTORY_IDS,
  type BringCandidates,
  type ConnectorsList,
  HOME_BRING_MINOR,
} from '@whombat/home-api/v2';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { type HaWhombatSource, HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { ApplianceSession } from '../session/types';
import type { HomeAppApi } from './api';
import {
  type BringItem,
  type BringRow,
  type BringRowView,
  type BringWhombat,
  bringAlongWords,
  bringByDefault,
  bringDoneText,
  bringGroups,
  bringItemLine,
  bringMayAgain,
  bringMemoryOf,
  bringNames,
  bringRowView,
  bringWay,
  bringWhombats,
  isBringChosen,
  matchBring,
  readBringHome,
} from './bringAlong';
import { type BringPasskeys, type BringStart, bringRunFor } from './bringAlongRun';
import { sourcesSetupAccess } from './connectionsSetupChange';
import { type SourcesHere, useReadSourcesAgain } from './connectionsSetupReact';
import { homeAppQueryKey } from './reactBase';
import { fillWords } from './words';

export interface BringProps {
  /** The open Home box; `HomeBoxHere` of either app fits. */
  here: SourcesHere;
  /** As the person knows it: a login the Whombat makes is named after it. */
  homeName: string;
  /** The person's Whombats with the app's session to each. None on a phone's Home app, which holds no such session. */
  sources: readonly HaWhombatSource[];
  /** This app's own key (its PeerId) in its sessions with Whombats: the passkey's challenge names it. */
  endpoint: string | null;
  passkeys: BringPasskeys;
  locale?: string | null;
  enabled?: boolean;
}

/**
 * Whether anything can come along here now. `older_home`, `older_whombat`: one of the two needs an update. `owner`: only
 * Home's owner connects things. `route`: not at home nor over Home's own Link. `none`: no Whombat of the person's own is
 * open. A screen shows the whole of it only at `ready` and, where it fits, a word about an update.
 */
export type BringAccess =
  | 'checking'
  | 'ready'
  | 'older_home'
  | 'older_whombat'
  | 'owner'
  | 'route'
  | 'offline'
  | 'none';

const ids = new WeakMap<ApplianceSession, number>();
let next = 0;
const idOf = (session: ApplianceSession | null) => {
  if (!session) return null;
  let id = ids.get(session);
  if (!id) {
    next += 1;
    id = next;
    ids.set(session, id);
  }
  return id;
};
const retry = (count: number, error: unknown) => !(error instanceof HomeBoxV2Error) && count < 1;
/** Each person's own: somebody else can sign in on the same connection. Without a person: everybody's, to read again. */
const homeKey = (person?: string | null) =>
  homeAppQueryKey('connections.setup', { action: 'bring', ...(person && { person }) });
const choiceKey = (person?: string | null) =>
  homeAppQueryKey('assistant.choice', { action: 'bring', ...(person && { person }) });
const candidatesKey = (w: BringWhombat) =>
  [
    QUERY_ROOT,
    'homeBox',
    { call: 'bring.candidates' },
    { appliance: w.appliance, account: w.account },
  ] as const;

const FAMILIES: ReadonlySet<string> = new Set(Object.values(BRING_DIRECTORY_IDS));

/**
 * The two sides, what each has, and the run: what the three hooks below share. A Whombat tries every one of its
 * connections when it is asked for them, so it is only asked where a page shows them (`lists`).
 */
function useBringSides(props: BringProps, lists: boolean) {
  const { here, locale, homeName, passkeys } = props;
  const enabled = props.enabled ?? true;
  const qc = useQueryClient();
  const { connection } = here;
  const app = here.app as HomeAppApi | null;
  const run = bringRunFor(connection);
  const state = useSyncExternalStore(run.subscribe, run.state, run.state);

  const stamp = JSON.stringify([
    props.endpoint,
    props.sources.map((s) => {
      const now = s.session?.state();
      const minor = now?.status === 'open' ? now.info.protocol.minor : null;
      return [s.device, s.name, s.owner, !!s.member, idOf(s.session), now?.status ?? null, minor];
    }),
  ]);
  const now = useRef(props);
  now.current = props;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the stamp stands for the sources
  const whombats = useMemo(
    () => bringWhombats(now.current.sources, now.current.endpoint, () => now.current.locale),
    [stamp],
  );

  const setup = sourcesSetupAccess(here);
  const open = here.state.phase === 'open' ? here.state : null;
  const last = useRef<string | null>(null);
  // A connection that drops for a moment is still the same person's.
  if (open) last.current = open.you.person;
  const person = last.current;
  const speaks = !open || open.api.minor >= HOME_BRING_MINOR;
  const list = useQuery({
    queryKey: homeAppQueryKey('connectors', {}),
    queryFn: (): Promise<ConnectorsList> => (app as HomeAppApi).call('connectors', {}),
    enabled: enabled && setup === 'ready' && speaks && !!app,
    retry,
  });
  const has = list.data?.setup;
  const homeReady = setup === 'ready' && speaks && has?.bring === true && has.connections === true;
  const older =
    !!props.endpoint &&
    props.sources.some((s) => s.owner && !s.member && s.session?.state().status === 'open');
  const access: BringAccess =
    setup === 'older' || !speaks
      ? 'older_home'
      : setup !== 'ready'
        ? setup
        : list.data && !homeReady
          ? 'older_home'
          : !whombats.length
            ? older
              ? 'older_whombat'
              : 'none'
            : homeReady
              ? 'ready'
              : list.isError
                ? 'offline'
                : 'checking';
  const ready = enabled && access === 'ready';

  const home = useQuery({
    queryKey: homeKey(person),
    queryFn: () => readBringHome(app as HomeAppApi),
    enabled: ready && lists && !!app,
    retry,
  });
  const choice = useQuery({
    queryKey: choiceKey(person),
    queryFn: async () =>
      bringMemoryOf(await (app as HomeAppApi).call('assistant.choice', { action: 'read' })),
    enabled: ready && !!app,
    retry,
  });
  const theirs = useQueries({
    queries: whombats.map((w) => ({
      queryKey: candidatesKey(w),
      queryFn: (): Promise<BringCandidates> => w.api.call('bring.candidates', {}),
      enabled: ready && lists,
      retry,
      staleTime: 60_000,
    })),
  });

  const readSources = useReadSourcesAgain('connections.setup');
  useEffect(() => {
    const choiceAgain = () => void qc.invalidateQueries({ queryKey: choiceKey() });
    const offs = [
      run.onSaved(() => {
        readSources();
        void qc.invalidateQueries({ queryKey: homeAppQueryKey('discovery').slice(0, 3) });
        choiceAgain();
      }),
      // Chosen, switched off or remembered on another device.
      connection.onLive((event) => {
        const what =
          event.type !== 'read_again' && event.message.kind === 'changed' ? event.message.what : [];
        const you = event.type === 'read_again' || what.includes('you');
        if (you) choiceAgain();
        // Also what the person connected by hand is no offer any more.
        if (you || what.includes('connectors')) void run.offerAgain();
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [run, connection, qc, readSources]);

  // “Undo” goes when the box stops taking it back.
  const [, tick] = useState(0);
  const until = state.rows.reduce((first, r) => {
    const at = r.undo ? Date.parse(r.undo.until) : 0;
    return at > Date.now() && (!first || at < first) ? at : first;
  }, 0);
  useEffect(() => {
    if (!until) return;
    const timer = setTimeout(() => tick((n) => n + 1), Math.max(0, until - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [until]);

  const memory = choice.data ?? null;
  const sides = whombats.map((whombat, i) => {
    const mine = theirs[i];
    const chosen = !!memory && isBringChosen(memory, whombat);
    const items =
      mine?.data && home.data
        ? matchBring(mine.data.candidates, home.data, chosen ? memory?.bring?.handled : [])
        : null;
    return {
      whombat,
      chosen,
      /** Null until both sides answered. */
      items,
      failed: !items && (mine?.isError === true || home.isError),
    };
  });
  return {
    w: bringAlongWords(locale),
    access,
    ready,
    run,
    passkeyPage: passkeys.page,
    /** The run for a tap: it asks under this page's name of the home, with this device's passkeys. */
    tapped() {
      run.use({ homeName, passkeys });
      return run;
    },
    state,
    whombats,
    memory,
    sides,
    /** Asks both sides again. */
    look: () => {
      void home.refetch();
      for (const t of theirs) void t.refetch();
    },
  };
}
type Sides = ReturnType<typeof useBringSides>;

/** What every one of the screens can do with the run. */
function actions({ run, tapped, w, whombats, state, passkeyPage }: Sides, rows: readonly BringRow[]) {
  const view = (r: BringRow): BringRowView => {
    const seen = bringRowView(r, w, { passkeyPage });
    // Another try needs the Whombat, and it isn't connected right now.
    return { ...seen, again: seen.again && !!of(r.whombat.device) };
  };
  const keys = () => rows.map((r) => r.item.key);
  const of = (device: string) => whombats.find((x) => x.device === device) ?? null;
  return {
    /** The whole run's: `asking`, `touch`, `running`. A page dims its own button while it isn't `idle` or `done`. */
    phase: state.phase,
    /** The passkey's prompt is open. At `touch` without it, show a button that calls `touch`. */
    prompt: state.prompt,
    problem: state.problem ? w.problem[state.problem] : null,
    rows: rows.map(view),
    groups: bringGroups(rows, (r) => r.item, w),
    done: rows.length > 0 && state.phase === 'done' ? bringDoneText(rows, w) : null,
    busy: state.phase !== 'idle' && state.phase !== 'done',
    /** A tap can't start anything now. A prompt that was dismissed, maybe on another page, holds nothing up. */
    stuck: state.phase === 'asking' || state.phase === 'running' || state.prompt,
    canUndoAll: rows.filter((r) => view(r).undo?.can).length > 1,
    touch: () => void tapped().touch(),
    cancel: () => void run.cancel(),
    undo: (key: string) => void run.undo(key),
    undoAll: () => void run.undoAll(keys()),
    /** A new yes for what may still come: it failed, or waited for a passkey. */
    again() {
      const some = rows.filter(bringMayAgain);
      const whombat = some[0] && of(some[0].whombat.device);
      if (whombat)
        void tapped().start({
          whombat,
          items: some.filter((r) => r.whombat.device === whombat.device).map((r) => r.item),
        });
    },
    /** The person has seen how it went. */
    close: () => run.clear(keys()),
  };
}

/**
 * The page where the person chooses their Whombat: what comes along, ticked by default, the yes, and how each went.
 * `device`: the Whombat it is about, chosen already or about to be.
 */
export function useBringAlong(props: BringProps & { device: string | null }) {
  const sides = useBringSides(props, true);
  const { w, run, access, look } = sides;
  const side = sides.sides.find((s) => s.whombat.device === props.device) ?? null;
  const items = side?.items ?? null;
  const [picked, pick] = useState<ReadonlyMap<string, boolean>>(new Map());
  const chosen = new Set((items ? bringByDefault(items) : []).map((i) => i.key));
  const isPicked = (i: BringItem) => i.is === 'comes' && (picked.get(i.connection) ?? chosen.has(i.key));
  const rows = sides.state.rows.filter((r) => r.whombat.device === props.device);
  const act = actions(sides, rows);
  /** What the person takes back isn't ticked any more. They can tick it again. */
  const untick = (keys: readonly string[]) => {
    const gone = new Set(rows.filter((r) => keys.includes(r.item.key)).map((r) => r.item.connection));
    pick((was) => new Map([...was].filter(([connection]) => !gone.has(connection))));
  };
  return {
    ...act,
    undo: (key: string) => {
      untick([key]);
      act.undo(key);
    },
    undoAll: () => {
      untick(rows.map((r) => r.item.key));
      act.undoAll();
    },
    w,
    access,
    /** Still asking both sides what they have. */
    reading: access === 'checking' || (access === 'ready' && !!side && !items && !side.failed),
    failed: side?.failed ?? false,
    look,
    /** Whether later connections come along too; null while this Whombat isn't the one chosen. */
    on: side?.chosen ? (sides.memory?.bring?.on ?? false) : null,
    setOn: (on: boolean) => {
      if (side) void run.remember(side.whombat, { on }).catch(() => {});
    },
    /** One line a connection, ready to draw before the yes. */
    list: bringGroups(items ?? [], (i) => i, w).map((g) => {
      const can = g.all.filter((i) => i.is === 'comes');
      const waits = g.all.find((i) => i.step);
      const shown = can[0] ?? waits ?? (g.all[0] as BringItem);
      return {
        ...g,
        title:
          can.length && can.length < g.all.length && g.family === 'esphome'
            ? w.devices(can.length, { name: shown.of })
            : g.title,
        line: bringItemLine(shown, w),
        is: can.length ? ('comes' as const) : waits ? ('step' as const) : ('here' as const),
        /** It came, was left out or was removed before: not ticked by itself. */
        handled: shown.handled,
        picked: g.all.some(isPicked),
        pick: (on: boolean) => pick((was) => new Map(was).set(g.connection, on)),
      };
    }),
    /**
     * The person's yes, in their tap. What is ticked comes; what isn't stays behind and is remembered. `first` runs after
     * the yes and before anything reaches Home, such as choosing this Whombat: `false` brings nothing.
     */
    start(more: Pick<BringStart, 'on' | 'first'> = {}): boolean {
      if (!side || !items || act.stuck) return false;
      const yes = items.filter(isPicked);
      if (!yes.length) return false;
      const leave = items.filter((i) => i.is === 'comes' && !isPicked(i) && !i.handled);
      void sides.tapped().start({ whombat: side.whombat, items: yes, leave, ...more });
      return true;
    },
  };
}
export type BringAlongHook = ReturnType<typeof useBringAlong>;

/**
 * One connector's page. `family` is its id in the directory. `offers` is what the person's own Whombats use it with that
 * Home doesn't have yet (left out before too: here the person came for it), `renews` the Whombat's login for a connection
 * of Home's that doesn't get in any more.
 */
export function useBringForConnector(props: BringProps & { family: string; connection?: string | null }) {
  // Any other connector's page asks nobody anything.
  const may = FAMILIES.has(props.family);
  const sides = useBringSides({ ...props, enabled: may && (props.enabled ?? true) }, may);
  const { w, access } = sides;
  const mine = sides.sides.flatMap(({ whombat, items }) =>
    bringGroups(items ?? [], (i) => i, w)
      .filter((g) => g.directory === props.family)
      .map((g) => ({ whombat, ...g })),
  );
  // By what it is, not by what the Whombat says now: how it went and Undo stay while its session is away.
  const rows = sides.state.rows.filter((r) => BRING_DIRECTORY_IDS[r.item.family] === props.family);
  const act = actions(sides, rows);
  const start = (whombat: BringWhombat, items: readonly BringItem[]) => () => {
    if (!act.stuck) void sides.tapped().start({ whombat, items });
  };
  return {
    ...act,
    w,
    access,
    reading:
      may &&
      (access === 'checking' || (access === 'ready' && sides.sides.some((s) => !s.items && !s.failed))),
    offers: mine.flatMap(({ whombat, title, all }) => {
      const can = all.filter((i) => i.is === 'comes');
      const shown = can[0] ?? all.find((i) => i.is === 'step');
      if (!shown) return [];
      const { about, login, step } = shown;
      const name = can.length > 1 ? title : shown.name;
      return [
        {
          whombat: { device: whombat.device, name: whombat.name },
          title: w.known.title,
          line: fillWords(about ? w.known.about : w.known.line, { name, about: about ?? '' }),
          detail: step ? w.step[step] : w.known[login],
          /** Null: something has to happen first, which `detail` says. */
          use: can.length ? { text: w.known.use, start: start(whombat, can) } : null,
        },
      ];
    }),
    renews: mine
      .flatMap(({ whombat, all }) => all.map((item) => ({ whombat, item })))
      .filter(({ item }) => item.renews && (!props.connection || item.home === props.connection))
      .map(({ whombat, item }) => ({
        connection: item.home as string,
        title: w.renew.title,
        line: w.renew.line,
        text: fillWords(w.renew.use, { whombat: whombat.name }),
        start: start(whombat, [item]),
      })),
  };
}
export type BringForConnectorHook = ReturnType<typeof useBringForConnector>;

/**
 * Once each time Home opens, with the chosen Whombat's session open too: what is new there and takes no login came by
 * itself (`came`, with Undo), and what does is offered (`offer`). Both null while there is nothing to say. It opens no
 * session and shows nothing about what didn't work.
 */
export function useBringLater(props: BringProps) {
  const sides = useBringSides(props, false);
  const { w, run, ready, state } = sides;
  const side = sides.sides.find((s) => s.chosen) ?? null;
  const on = sides.memory?.bring?.on === true;
  const whombat = side?.whombat ?? null;
  useEffect(() => {
    if (ready && on && whombat) void run.later(whombat);
  }, [ready, on, whombat, run]);
  const rows = state.rows.filter((r) => r.by === 'itself');
  const act = actions(sides, rows);
  // What the person said yes to in the notice, so it can say there how that went.
  const [taken, take] = useState<readonly string[]>([]);
  const went = actions(
    sides,
    state.rows.filter((r) => r.by === 'person' && taken.includes(r.item.key)),
  );
  const { offer } = state;
  const offered = offer && whombat?.device === offer.whombat.device ? offer.items : [];
  const count = (items: readonly BringItem[]) => new Set(items.map((i) => i.connection)).size;
  const news = rows.filter((r) => r.is === 'came' || r.is === 'undoing' || r.is === 'undone');
  return {
    w,
    came: news.length
      ? {
          text: w.notice.came(count(news.map((r) => r.item)), {
            names: bringNames(
              news.map((r) => r.item),
              props.locale,
            ),
          }),
          rows: act.rows,
          undo: act.undoAll,
          close: act.close,
        }
      : null,
    offer:
      offered.length && whombat
        ? {
            text: w.notice.offer(count(offered), { names: bringNames(offered, props.locale) }),
            /** The yes, in the person's tap. How it goes is in `went`. */
            start: () => {
              const items = offered.filter((i) => i.is === 'comes');
              if (!items.length || act.stuck) return;
              take(items.map((i) => i.key));
              void sides.tapped().start({ whombat, items });
            },
            /** Something has to be filled in first, so instead of a yes there is the way to that page. */
            way: offered.some((i) => i.is === 'comes')
              ? null
              : bringWay({
                  item: offered[0] as BringItem,
                  step: offered[0]?.step ?? null,
                  home: null,
                  whombat,
                }),
            notNow: () => void run.putOffersAway(whombat),
          }
        : null,
    /** How the offer went, once the person said yes to it here: each with its Undo, its one step left or another try. */
    went: went.rows.length ? went : null,
    phase: act.phase,
    prompt: act.prompt,
    problem: act.problem,
    touch: act.touch,
    cancel: act.cancel,
  };
}
export type BringLaterHook = ReturnType<typeof useBringLater>;
