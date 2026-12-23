/**
 * The steps of connecting one thing (Home API 2.60): where it is, who answers, the login, what to use of it, the check
 * and the save. A plain state machine for one screen, so the web and the phone walk the same way.
 *
 * - The order is the contract's: nobody signs in before the owner saw who answered, unless that is the one already
 *   trusted. Where a family has no login, `none` goes by itself.
 * - A login is an argument of `signIn` and goes into one call. This object never holds it, not even while it is on its
 *   way, and drops the error of a failed call, which could repeat its input.
 * - A draft belongs to one app session. When that ends, what the owner chose stays and the box is asked again.
 */
import type {
  ConnectionDraft,
  ConnectionLogin,
  ConnectionProblem,
  ConnectionsSetupInput,
  ConnectionsSetupOutput,
} from '@whombat/home-api/v2';
import type { HomeAppApi } from './api';
import {
  CONNECTION_LOGINS,
  type ConnectionFamily,
  type ConnectionItem,
  type ConnectionRow,
  type ConnectionSettings,
  type ConnectionsWords,
  type ConnectionWhere,
  connectionChoiceOf,
  connectionFoundOf,
  connectionNeedsUnderstood,
  connectionProblemText,
  connectionRefusalText,
  connectionSavedChoice,
  connectionSettingsToSend,
  connectionTargetOf,
  connectionWhere,
  type FoundItem,
  type ItemChoice,
  isCameraFamily,
  isPlayerFamily,
} from './connectionsSetup';
import { createSetupChange, type SetupChangeState } from './connectionsSetupChange';

export type ConnectionGuideStep = 'where' | 'identity' | 'signIn' | 'choose' | 'check' | 'done';
export type ConnectionGuideStart =
  | { kind: 'add'; address?: string }
  /** `change`: its name and choices. `login`: a new login. `identity`: another certificate or device answers. */
  | { kind: 'change' | 'login' | 'identity'; connection: ConnectionRow };

type Whys = 'badAddress' | 'badPort' | 'whichHint';
export type ConnectionGuideProblem =
  | { is: 'problem'; problem: ConnectionProblem; triesLeft: number | null }
  | { is: 'refused'; why: Extract<ConnectionsSetupOutput, { status: 'refused' }>['why'] }
  | { is: 'where'; why: Whys }
  /** The box forgot the draft, or the session it belonged to ended. */
  | { is: 'expired' }
  | { is: 'failed' };

export interface ConnectionGuideState {
  step: ConnectionGuideStep;
  busy: 'load' | 'begin' | 'signIn' | 'items' | null;
  where: ConnectionWhere;
  /** The saved connection being changed. */
  saved: ConnectionRow | null;
  draft: ConnectionDraft | null;
  found: FoundItem[];
  settings: ConnectionSettings | null;
  understood: boolean;
  problem: ConnectionGuideProblem | null;
  change: SetupChangeState<'connections.setup'>;
}

/** What a step's problem says; a wrong address or port is said at its own field. */
export function connectionGuideProblemText(
  { problem }: Pick<ConnectionGuideState, 'problem'>,
  family: ConnectionFamily,
  w: ConnectionsWords,
): string | null {
  switch (problem?.is) {
    case undefined:
    case 'where':
      return null;
    case 'problem':
      return connectionProblemText(problem.problem, family, w, problem.triesLeft);
    case 'refused':
      return connectionRefusalText(problem.why, w);
    case 'expired':
      return w.draftExpired;
    default:
      return w.access.failed;
  }
}

/** What a guide leaves for its next one when the session ended under it. Nothing secret: it never has a login. */
export interface ConnectionKeepsake {
  where: ConnectionWhere;
  name: string | null;
  choices: ReadonlyMap<string, ItemChoice>;
}

/** 32 items at 16 a page; more pages than that means the box changed under us. */
const ITEM_PAGES = 4;
const BLANK: ConnectionSettings = { name: '', on: true, items: [] };

export function createConnectionGuide(
  family: ConnectionFamily,
  start: ConnectionGuideStart,
  options: {
    api: () => HomeAppApi | null;
    /** The name to start with when the box suggests none. */
    familyName: string;
    onState: () => void;
    onSaved?: () => void;
    /** From a guide whose session ended before it was done. */
    keepsake?: ConnectionKeepsake | null;
  },
) {
  const saved = start.kind === 'add' ? null : start.connection;
  const change = createSetupChange('connections.setup', options.api, {
    revision: async () => {
      const out = await send({ action: 'summary' });
      if (out.status !== 'summary') throw new Error('No revision');
      return out.summary.revision;
    },
    onState: () => put({ change: change.state() }),
    onSaved: () => {
      if (change.state().saved && !change.state().undone) put({ step: 'done', draft: null, found: [] });
      options.onSaved?.();
    },
  });
  let turn = 0;
  let closed = false;
  /** How each thing was set, by its name at the source, for when the box has to be asked again. Also what is unticked now. */
  let kept = new Map(options.keepsake?.choices);
  /** Which of those were ticked when the last answer went. */
  let ticked: ReadonlySet<string> = new Set(options.keepsake?.choices.keys());
  let keptName = options.keepsake?.name ?? null;
  let state: ConnectionGuideState = {
    step: 'where',
    busy: null,
    where: saved
      ? {
          ...connectionWhere(family, saved.address ?? ''),
          ...(saved.port ? { port: String(saved.port) } : {}),
          tls: saved.protection === 'pinned',
        }
      : (options.keepsake?.where ?? connectionWhere(family, start.kind === 'add' ? start.address : '')),
    saved,
    draft: null,
    found: [],
    settings: null,
    understood: false,
    problem: null,
    change: change.state(),
  };

  function put(patch: Partial<ConnectionGuideState>) {
    if (closed) return;
    state = { ...state, ...patch };
    options.onState();
  }
  async function send(input: ConnectionsSetupInput): Promise<ConnectionsSetupOutput> {
    const app = options.api();
    if (!app) throw new Error('No Home session');
    return app.call('connections.setup', input);
  }

  /** One request at a time; an answer to an older one, or after leaving, changes nothing. */
  async function ask(
    busy: NonNullable<ConnectionGuideState['busy']>,
    input: ConnectionsSetupInput,
    then: (out: ConnectionsSetupOutput) => void | Promise<void>,
  ) {
    if (state.busy || closed) return;
    const mine = ++turn;
    put({ busy, problem: null });
    let out: ConnectionsSetupOutput;
    try {
      out = await send(input);
    } catch {
      if (mine === turn) put({ busy: null, problem: { is: 'failed' } });
      return;
    }
    if (mine !== turn || closed) {
      // Leaving while the box was still looking: it needn't keep the draft.
      if (out.status === 'draft') cancelDraft(out.draft.draft);
      return;
    }
    put({ busy: null });
    if (out.status === 'refused') {
      const gone = out.why === 'expired' || out.why === 'unknown_ref';
      if (gone && state.draft) return startOver({ is: 'expired' });
      return put({ problem: { is: 'refused', why: out.why } });
    }
    if (out.status === 'failed') {
      const problem = { is: 'problem', problem: out.problem, triesLeft: out.triesLeft } as const;
      if (state.step !== 'where' && !out.draft) return startOver(problem);
      return put({ problem });
    }
    await then(out);
  }

  function cancelDraft(draft: ConnectionDraft['draft']) {
    void send({ action: 'cancel', draft }).catch(() => {});
  }
  function keep() {
    if (!state.settings) return;
    keptName = state.settings.name;
    // Without what was found it was kept before: only that says what each is called at the source.
    if (!state.found.length) return;
    const names = new Map(
      state.found.flatMap((f) => (f.kind === 'devices' ? [] : [[f.item, f.name] as const])),
    );
    const now = state.settings.items.map((item) => [names.get(item.item) ?? item.name, item] as const);
    for (const [name, item] of now) kept.set(name, item);
    ticked = new Set(now.map(([name]) => name));
  }
  function startOver(problem: ConnectionGuideProblem | null) {
    keep();
    change.clear();
    put({ step: 'where', draft: null, found: [], understood: false, problem });
  }

  async function begin(login?: 'keep') {
    const where =
      saved && family === 'home_screen'
        ? null
        : connectionTargetOf(family, { ...state.where, address: state.where.address });
    if (!where) return;
    if ('problem' in where) return put({ problem: { is: 'where', why: where.problem } });
    if (state.draft) cancelDraft(state.draft.draft);
    await ask(
      'begin',
      { action: 'begin', target: where.target, ...(saved ? { connection: saved.connection } : {}) },
      async (out) => {
        if (out.status !== 'draft') return put({ problem: { is: 'failed' } });
        const { draft } = out;
        put({ draft });
        const known = !!draft.connection && !draft.identityChanged;
        if (draft.identityChanged || (draft.identity.kind !== 'plain' && !known))
          return put({ step: 'identity' });
        if (login && known) return signIn({ kind: 'keep' });
        return toSignIn();
      },
    );
  }

  async function toSignIn() {
    put({ step: 'signIn', problem: null });
    if (CONNECTION_LOGINS[family].kind === 'none') await signIn({ kind: 'none' });
  }

  async function signIn(login: ConnectionLogin) {
    const { draft } = state;
    if (!draft) return;
    await ask(
      'signIn',
      { action: 'signIn', draft: draft.draft, identity: draft.identity, login },
      async (out) => {
        if (out.status !== 'draft') return put({ problem: { is: 'failed' } });
        const found = [...(out.draft.found ?? [])];
        let { next } = out.draft;
        for (let page = 1; next && page < ITEM_PAGES; page++) {
          let more: ConnectionsSetupOutput;
          put({ busy: 'items' });
          const mine = turn;
          try {
            more = await send({ action: 'items', draft: draft.draft, after: next });
          } catch {
            if (mine === turn) startOver({ is: 'failed' });
            return;
          }
          if (mine !== turn || closed) return;
          if (more.status !== 'draft') return startOver({ is: 'expired' });
          found.push(...(more.draft.found ?? []));
          next = more.draft.next;
        }
        put({ busy: null, draft: out.draft, found, settings: choose(out.draft, found), step: 'choose' });
      },
    );
  }

  /** What a new or repeated sign-in starts from: the owner's own choices first, then the box's suggestion. */
  function choose(draft: ConnectionDraft, found: readonly FoundItem[]): ConnectionSettings {
    // A second sign-in on one draft starts from what is ticked now.
    keep();
    const suggested = draft.suggested ?? BLANK;
    const before = state.settings;
    const items = found.flatMap((f): ItemChoice[] => {
      if (f.kind === 'devices') return [];
      const mine =
        before?.items.find((i) => i.item === f.item) ?? (ticked.has(f.name) ? kept.get(f.name) : undefined);
      return mine && mine.kind === f.kind ? [{ ...mine, item: f.item } as ItemChoice] : [];
    });
    const only = found[0];
    // One player is what the person came for. A camera is never ticked for them.
    if (!before && !kept.size && !saved && found.length === 1 && only?.kind === 'player') {
      const choice = connectionChoiceOf(only, suggested.items);
      if (choice) items.push(choice);
    }
    return {
      ...suggested,
      ...(before ?? {}),
      name: before?.name || keptName || suggested.name || options.familyName,
      on: before?.on ?? true,
      items,
    };
  }

  /** The saved name and choices, without reaching the device. */
  async function load() {
    if (!saved) return;
    const items: ConnectionItem[] = [];
    let settings: Omit<ConnectionSettings, 'items'> | null = null;
    let after: string | undefined;
    for (let page = 0; page < ITEM_PAGES; page++) {
      let next: string | null = null;
      const before = items.length;
      await ask(
        'load',
        { action: 'connection', connection: saved.connection, ...(after ? { after } : {}) },
        (out) => {
          if (out.status !== 'connection') return put({ problem: { is: 'failed' } });
          settings = out.settings;
          items.push(...out.items);
          next = out.next;
        },
      );
      if (!settings || closed) return;
      if (!next || items.length === before) break;
      after = next;
    }
    put({
      settings: { ...(settings as unknown as ConnectionSettings), items: items.map(connectionSavedChoice) },
      found: items.map(connectionFoundOf),
      ...(start.kind === 'change' ? { step: 'choose' as const } : {}),
    });
    if (start.kind !== 'change') await begin();
  }

  function check() {
    const { settings, draft, understood } = state;
    if (!settings) return;
    put({ step: 'check', problem: null });
    if (draft && connectionNeedsUnderstood(draft.protection) && !understood) return change.clear();
    const send = connectionSettingsToSend(settings);
    void change.preview(
      draft
        ? {
            kind: 'save',
            draft: draft.draft,
            settings: send,
            ...(understood ? { understood: true as const } : {}),
          }
        : { kind: 'settings', connection: (saved as ConnectionRow).connection, settings: send },
    );
  }

  return {
    state: () => state,
    /** Once, when the screen opens. */
    open: () => (start.kind === 'add' ? Promise.resolve() : load()),
    setWhere(where: ConnectionWhere) {
      put({ where, problem: null });
    },
    begin: () => begin(),
    /** Ask the source again with the login the box has: a new camera, or an event it can report now. */
    lookAgain: () => begin('keep'),
    /** The owner said the identity shown is theirs. */
    accept: () => toSignIn(),
    /** It isn't theirs: nothing was sent, and the draft goes. */
    reject() {
      if (state.draft) cancelDraft(state.draft.draft);
      startOver(null);
    },
    signIn,
    edit(settings: ConnectionSettings) {
      put({ settings });
    },
    tick(item: string, on: boolean) {
      const { settings, found, draft } = state;
      if (!settings) return;
      const row = found.find((f) => f.kind !== 'devices' && f.item === item);
      if (!on) {
        const gone = settings.items.find((i) => i.item === item);
        if (gone && row && row.kind !== 'devices') kept.set(row.name, gone);
        return put({ settings: { ...settings, items: settings.items.filter((i) => i.item !== item) } });
      }
      const choice =
        row &&
        (kept.get(row.kind === 'devices' ? '' : row.name) ??
          connectionChoiceOf(row, draft?.suggested?.items ?? []));
      if (choice && !settings.items.some((i) => i.item === item))
        put({ settings: { ...settings, items: [...settings.items, { ...choice, item } as ItemChoice] } });
    },
    check,
    understand(understood: boolean) {
      put({ understood });
      if (understood) check();
      else change.clear();
    },
    confirm: () => change.confirm(),
    undo: () => change.undo(),
    back() {
      if (state.busy || state.change.busy) return;
      if (state.step === 'check') {
        change.clear();
        put({ step: 'choose', problem: null });
      } else if (state.step === 'choose' && !(start.kind === 'change' && !state.draft)) startOver(null);
      else if (state.step === 'signIn' || state.step === 'identity') startOver(null);
    },
    startAgain: () => startOver(null),
    /** The app session ended. A confirmation without an answer still waits; everything else asks the box again. */
    sessionEnded() {
      if (state.step === 'done' || state.change.problem?.is === 'lost' || state.change.busy === 'confirm')
        return;
      turn++;
      if (state.busy) put({ busy: null });
      if (state.draft) startOver({ is: 'expired' });
    },
    /** For the next guide of this family, when this one is cut off by its session. */
    keepsake(): ConnectionKeepsake {
      keep();
      return {
        where: state.where,
        name: keptName,
        choices: new Map([...kept].filter(([n]) => ticked.has(n))),
      };
    },
    close() {
      if (closed) return;
      const { draft } = state;
      turn++;
      change.clear();
      closed = true;
      kept = new Map();
      if (draft) cancelDraft(draft.draft);
    },
    choosesItems: isCameraFamily(family) || isPlayerFamily(family),
  };
}
export type ConnectionGuide = ReturnType<typeof createConnectionGuide>;
