/**
 * One change to a Home box's setup, from preview to undo: what `connections.setup`, `weather.setup` and
 * `events.setup` (Home API 2.60) share. The preview's token and a webhook's key, which its first saved answer carries
 * once, stay in this object: never in the query cache or storage. When the answer to a confirmation doesn't come, the
 * same request goes again only when the person asks. An error of a call is dropped, never kept or shown: only its
 * outcome is.
 */
import type {
  ConnectionChange,
  ConnectionIdentity,
  ConnectionsSetupOutput,
  EventsChange,
  EventsSetupOutput,
  HomeRole,
  HomeRoute,
  WeatherChange,
  WeatherSetupOutput,
} from '@whombat/home-api/v2';
import { channelSetupRouteAllowed, HOME_SOURCES_SETUP_MINOR } from '@whombat/home-api/v2';
import type { z } from 'zod';
import { newControlRequest } from '../homeBox/control';
import { type HomeAppApi, homeAppError } from './api';
import type { HomeConnectionState } from './connection';

interface Calls {
  'connections.setup': { change: ConnectionChange; out: ConnectionsSetupOutput };
  'weather.setup': { change: z.infer<typeof WeatherChange>; out: WeatherSetupOutput };
  'events.setup': { change: EventsChange; out: EventsSetupOutput };
}
export type SourcesCall = keyof Calls;
export type SourcesFlag = 'connections' | 'weather' | 'events';
export type SetupChangeOf<C extends SourcesCall> = Calls[C]['change'];
export type SetupPreviewOf<C extends SourcesCall> = Extract<Calls[C]['out'], { status: 'preview' }>;
export type SetupSavedOf<C extends SourcesCall> = Extract<Calls[C]['out'], { status: 'saved' }>;
export type SetupWhyOf<C extends SourcesCall> = Extract<Calls[C]['out'], { status: 'refused' }>['why'];

/** `lost`: a confirmation went and no answer came. `failed`: nothing was asked, or the box didn't answer a read. */
export type SetupProblem<W extends string> = { is: 'lost' | 'failed' } | { is: 'refused'; why: W };

/** Who answers where a login would go, before it goes there. Only `events.setup` asks this way, for a calendar server. */
export type SetupAnswers = Omit<Extract<EventsSetupOutput, { status: 'answers' }>, 'status' | 'revision'> & {
  /** Who the owner agreed to before, when somebody else answers now. */
  before: ConnectionIdentity | null;
};

export interface SetupChangeState<C extends SourcesCall> {
  busy: 'preview' | 'confirm' | 'undo' | null;
  /** What was asked, to say what it is. A login in it went into the call only. */
  change: SetupChangeOf<C> | null;
  /** No login went out yet: the owner looks at who answers, then the same change is asked again with that identity. */
  answers: SetupAnswers | null;
  preview: SetupPreviewOf<C> | null;
  problem: SetupProblem<SetupWhyOf<C>> | null;
  saved: SetupSavedOf<C> | null;
  undone: boolean;
}

/* Who may ask ------------------------------------------------------------------------------------------------------ */

export interface SourcesAsker {
  state: HomeConnectionState;
  role: HomeRole | null;
  version?: { major: number; minor: number } | null | undefined;
}
export type SourcesAccess = 'ready' | 'older' | 'owner' | 'route' | 'offline';

/** Reads and writes are the owner's alone, on the home network or the box's own Link; an app asks nothing otherwise. */
export function sourcesSetupAccess({ state, role, version }: SourcesAsker): SourcesAccess {
  const api = state.phase === 'open' ? state.api : version;
  if (api && (api.major !== 2 || api.minor < HOME_SOURCES_SETUP_MINOR)) return 'older';
  if (role && role !== 'owner') return 'owner';
  if (state.phase !== 'open') return 'offline';
  return channelSetupRouteAllowed(state.route as HomeRoute) ? 'ready' : 'route';
}

/** The one place a change carries a login. */
function serverCalendar(change: SetupChangeOf<SourcesCall>) {
  const spec = 'spec' in change ? change.spec : null;
  return spec?.kind === 'calendar' && spec.calendar.from === 'server'
    ? { spec, calendar: spec.calendar }
    : null;
}
function withoutLogin<Change extends SetupChangeOf<SourcesCall>>(change: Change): Change {
  const server = serverCalendar(change);
  if (!server?.calendar.login) return change;
  return { ...change, spec: { ...server.spec, calendar: { ...server.calendar, login: null } } };
}

/* The change ------------------------------------------------------------------------------------------------------- */

export function createSetupChange<C extends SourcesCall>(
  call: C,
  api: () => HomeAppApi | null,
  options: {
    /** The revision the owner is looking at; the box's own one after a refusal. */
    revision: () => Promise<number>;
    onState: () => void;
    /** Something was saved or undone. */
    onSaved?: () => void;
  },
) {
  const empty: SetupChangeState<C> = {
    busy: null,
    change: null,
    answers: null,
    preview: null,
    problem: null,
    saved: null,
    undone: false,
  };
  let state = empty;
  let known: number | null = null;
  let request: { confirm: string; request: string } | null = null;
  let turn = 0;
  const put = (patch: Partial<SetupChangeState<C>>) => {
    state = { ...state, ...patch };
    options.onState();
  };
  const send = async (input: unknown): Promise<Calls[C]['out']> => {
    const app = api();
    if (!app) throw new Error('No Home session');
    return (await app.call(call, input as never)) as Calls[C]['out'];
  };
  const refused = (out: Extract<Calls[C]['out'], { status: 'refused' }>) => {
    known = out.revision;
    request = null;
    put({ busy: null, preview: null, problem: { is: 'refused', why: out.why as SetupWhyOf<C> } });
  };

  async function preview(change: SetupChangeOf<C>) {
    if (state.busy === 'confirm' || state.busy === 'undo') return;
    const mine = ++turn;
    request = null;
    put({ ...empty, busy: 'preview', change: withoutLogin(change) });
    try {
      // The page's own read may be older than the last answer here, and the other way round.
      const revision = Math.max(known ?? 0, await options.revision());
      const out = await send({ action: 'preview', revision, change });
      if (mine !== turn) return;
      if (out.status === 'refused') refused(out as never);
      else if (out.status === 'answers') {
        known = out.revision;
        const { identity, problem } = out;
        const before = problem === 'changed' ? (serverCalendar(change)?.calendar.identity ?? null) : null;
        put({ busy: null, answers: { identity, problem, before } });
      } else if (out.status === 'preview') {
        known = out.revision;
        put({ busy: null, preview: out as SetupPreviewOf<C> });
      } else put({ busy: null, problem: { is: 'failed' } });
    } catch {
      if (mine === turn) put({ busy: null, problem: { is: 'failed' } });
    }
  }

  async function confirm() {
    const lost = state.problem?.is === 'lost';
    if (state.busy || (!state.preview && !lost)) return;
    request ??= { confirm: state.preview?.confirm ?? '', request: newControlRequest() };
    const mine = ++turn;
    put({ busy: 'confirm', problem: null });
    try {
      const out = await send({ action: 'confirm', ...request });
      if (mine !== turn) return;
      if (out.status === 'refused') return refused(out as never);
      if (out.status !== 'saved') return put({ busy: null, problem: { is: 'failed' } });
      request = null;
      known = 'weather' in out ? out.weather.revision : out.revision;
      put({ busy: null, preview: null, saved: out as SetupSavedOf<C> });
      options.onSaved?.();
    } catch (error) {
      if (mine !== turn) return;
      const code = homeAppError(error)?.code;
      const never = code === 'not_allowed' || code === 'unknown_call' || code === 'invalid_input';
      put({ busy: null, problem: { is: never ? 'failed' : 'lost' } });
    }
  }

  async function undo() {
    const { saved } = state;
    if (!saved?.undo || state.busy || state.undone) return;
    const mine = ++turn;
    put({ busy: 'undo', problem: null });
    try {
      const out = await send({ action: 'undo', undo: saved.undo });
      if (mine !== turn) return;
      if (out.status === 'refused') return refused(out as never);
      if (out.status === 'undone') known = 'weather' in out ? out.weather.revision : out.revision;
      put({ busy: null, undone: out.status === 'undone' });
      options.onSaved?.();
    } catch {
      if (mine === turn) put({ busy: null, problem: { is: 'failed' } });
    }
  }

  return {
    state: () => state,
    preview,
    /** Also asks again, with the same request, after an answer that didn't come. */
    confirm,
    undo,
    /** Forgets the preview, the outcome and any key it carried. A sent confirmation can't be taken back. */
    clear() {
      turn++;
      request = null;
      put(empty);
    },
  };
}
export type SetupChange<C extends SourcesCall> = ReturnType<typeof createSetupChange<C>>;
