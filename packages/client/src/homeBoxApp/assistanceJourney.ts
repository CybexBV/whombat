/**
 * The optional help pages' journey (docs/design-handoff/home-assistance/), the same on the web and the phone: what the
 * page shows now and what each button does, against the source the app was handed (`assistance.ts`).
 *
 * The rules it keeps:
 * - One request at a time, and only the newest answer counts. A press while another is on its way, or that the screen
 *   doesn't offer, sends nothing.
 * - A write whose answer was lost is never sent again. Withdrawing hides the report at once and reads the status before
 *   saying anything; a lost save, switch or removal reads the ordinary routine list.
 * - A review (the status revision, a suggestion or a manual preview) lasts at most 30 seconds. Once it expires the page
 *   offers Check again in place of the decision; nothing refreshes a decision by itself.
 * - Editing cancels the suggestion's review and starts a separate manual draft. Accepting the suggestion ends the
 *   permission; saving a manual routine leaves it as it was. Either save leaves the routine off.
 * - Turning a routine on, off or removing it asks first, and never while the owner paused control, after a restore or
 *   while another routine controls the light.
 * - Home refusing the person, or the session ending their access, clears every private part at once and drops any
 *   answer still on its way. A lost connection only stops writes; when it opens again, the status is read first.
 */
import {
  ASSISTANCE_REVIEW_MS,
  type AssistanceBlock,
  type AssistanceLight,
  type AssistancePlan,
  type AssistanceProposal,
  type AssistanceReport,
  type AssistanceRoutine,
  type AssistanceRoutinesAnswer,
  AssistanceUnreachable,
  assistanceClock,
  assistanceFreshPlan,
  assistanceManager,
  type HomeAssistanceSource,
  isAssistanceLight,
  isAssistancePlan,
  isAssistanceRoutine,
  parseAssistanceReport,
} from './assistance';

/** Where the page opens: Optional help, the light's saved routine, a new manual routine, or Routines' entry card. */
export type AssistanceStart = 'help' | 'routine' | 'manual' | 'entry';

export type AssistanceNotice =
  | 'ended'
  | 'noThanks'
  | 'declined'
  | 'waiting'
  | 'saveUnknown'
  | 'ruleUnknown'
  | 'removed'
  | 'notSaved';

export type AssistanceScreen =
  | { kind: 'loading' }
  | { kind: 'error'; offline: boolean }
  | { kind: 'unavailable' }
  | { kind: 'unverified' }
  /** After a restore nothing new starts until the owner resumes control. */
  | { kind: 'paused' }
  | { kind: 'locked' }
  | { kind: 'entry' }
  | { kind: 'permission'; light: AssistanceLight; revision: string; expired: boolean }
  | { kind: 'report'; report: AssistanceReport }
  | {
      kind: 'proposal';
      report: AssistanceReport;
      proposal: AssistanceProposal;
      expired: 'expired' | 'changed' | null;
    }
  | { kind: 'form'; light: AssistanceLight; draft: AssistancePlan; invalid: boolean }
  | {
      kind: 'manualReview';
      light: AssistanceLight;
      draft: AssistancePlan;
      review: string;
      conflict: 'another_routine' | 'unverified' | null;
      expired: 'expired' | 'changed' | null;
    }
  | { kind: 'saved' }
  | { kind: 'notice'; notice: AssistanceNotice }
  /** The page goes back to Routines. */
  | { kind: 'left' };

export interface AssistanceGrant {
  light: AssistanceLight;
  revision: string;
  expires: string;
}

export type AssistanceAsk = 'enable' | 'disable' | 'remove';

export type AssistanceCommand =
  | { kind: 'open' }
  | { kind: 'noThanks' }
  | { kind: 'allow' }
  | { kind: 'check' }
  | { kind: 'withdraw' }
  | { kind: 'decline' }
  | { kind: 'edit' }
  | { kind: 'save' }
  | { kind: 'submit'; plan: AssistancePlan }
  | { kind: 'abandon' }
  | { kind: 'detail' }
  | { kind: 'manual' }
  | { kind: 'ask'; ask: AssistanceAsk }
  | { kind: 'close' }
  | { kind: 'confirm' }
  | { kind: 'readStatus' }
  | { kind: 'readRules' };

/** What a screen reader hears after a change that has no new heading. */
export type AssistanceSaid = 'expired' | 'changed' | 'error';

export interface AssistanceJourneyState {
  screen: AssistanceScreen;
  /** The light Home offers, once read. */
  light: AssistanceLight | null;
  /** The person's permission as last read; null while off, unknown or hidden. */
  grant: AssistanceGrant | null;
  /** The light's saved routine (owners and admins), and what keeps it from being turned on. */
  routine: AssistanceRoutine | null;
  blocked: AssistanceBlock | null;
  /** The request on its way; the page offers nothing else until it answers. */
  busy: AssistanceCommand['kind'] | null;
  /** The open confirmation for the saved routine. */
  ask: AssistanceAsk | null;
  /** The session is open, so writes may be offered. */
  online: boolean;
  said: AssistanceSaid | null;
  /** Counts each new screen: the page moves focus to its heading and says it. */
  turn: number;
}

export interface AssistanceJourney {
  state(): AssistanceJourneyState;
  subscribe(listener: () => void): () => void;
  /** Runs a command; resolves once its answer is in (or at once when it sends nothing). */
  run(command: AssistanceCommand): Promise<void>;
  /** The session as it is now. Access ending clears the page; opening again reads the status first. */
  session(session: { online: boolean; ended: boolean }): void;
  /** Leaving the page: timers stop and answers still on their way are dropped. */
  dispose(): void;
}

export interface AssistanceJourneyOptions {
  source: HomeAssistanceSource;
  role: string | null;
  start: AssistanceStart;
  online?: boolean;
  now?: () => number;
  timers?: {
    set(run: () => void, ms: number): unknown;
    clear(handle: unknown): void;
  };
}

/** The page each screen belongs to; the others (loading, an error, a notice, …) leave it as it was. */
const PAGE_OF: Partial<Record<AssistanceScreen['kind'], AssistanceStart>> = {
  entry: 'entry',
  permission: 'help',
  report: 'help',
  proposal: 'help',
  form: 'manual',
  manualReview: 'manual',
  saved: 'routine',
};

/** An answer that came in after the page moved on: ignored. */
const DROPPED = Symbol('dropped');
/** No answer: the source rejected. */
class NoAnswer {
  constructor(readonly offline: boolean) {}
}

export function createAssistanceJourney(options: AssistanceJourneyOptions): AssistanceJourney {
  const { source, start } = options;
  const manager = assistanceManager(options.role);
  const now = options.now ?? Date.now;
  const timers = options.timers ?? {
    set: (run: () => void, ms: number) => setTimeout(run, ms),
    clear: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const listeners = new Set<() => void>();
  let state: AssistanceJourneyState = {
    screen: { kind: 'loading' },
    light: null,
    grant: null,
    routine: null,
    blocked: null,
    busy: null,
    ask: null,
    online: options.online ?? true,
    said: null,
    turn: 0,
  };
  let seq = 0;
  let disposed = false;
  let ended = false;
  let timer: unknown = null;
  /** The last confirmation sent whose answer was lost, so reading the list knows what to look for. */
  let lostAsk: AssistanceAsk | null = null;
  // The page the person is on. Try again and a reconnect open it again: a loading or error screen doesn't say which
  // page it stands for, and Routines' cards must never turn into the help page (or read the report) on their own.
  let page: AssistanceStart = start;

  const emit = () => {
    for (const l of listeners) l();
  };
  const set = (patch: Partial<AssistanceJourneyState>) => {
    state = { ...state, ...patch };
    emit();
  };
  /** A new screen: its heading takes focus and is said. */
  const show = (screen: AssistanceScreen, patch: Partial<AssistanceJourneyState> = {}) => {
    stopTimer();
    page = PAGE_OF[screen.kind] ?? page;
    state = { ...state, said: null, ...patch, screen, turn: state.turn + 1 };
    emit();
  };
  const stopTimer = () => {
    if (timer !== null) timers.clear(timer);
    timer = null;
  };
  const expireIn = (until: number, onExpire: () => void) => {
    stopTimer();
    timer = timers.set(
      () => {
        timer = null;
        if (!disposed && !ended) onExpire();
      },
      Math.max(0, until - now()),
    );
  };

  /** Asks the source; DROPPED when the page moved on before it answered, NoAnswer when it didn't answer. */
  async function ask<T>(call: () => Promise<T>): Promise<T | typeof DROPPED | NoAnswer> {
    const mine = ++seq;
    try {
      const answer = await call();
      return disposed || ended || mine !== seq ? DROPPED : answer;
    } catch (error) {
      return disposed || ended || mine !== seq
        ? DROPPED
        : new NoAnswer(error instanceof AssistanceUnreachable);
    }
  }

  const lock = () => {
    ended = true;
    seq++;
    stopTimer();
    state = {
      ...state,
      screen: { kind: 'locked' },
      light: null,
      grant: null,
      routine: null,
      blocked: null,
      busy: null,
      ask: null,
      said: null,
      turn: state.turn + 1,
    };
    emit();
  };

  const failed = (answer: NoAnswer) => show({ kind: 'error', offline: answer.offline });

  /** Takes the routine list in: the light's own routine and what blocks it. */
  const takeRoutines = (answer: Extract<AssistanceRoutinesAnswer, { kind: 'routines' }>) => {
    const light = state.light;
    const mine = answer.routines.filter(
      (r) => isAssistanceRoutine(r) && (!light || r.light.value === light.value),
    );
    // More than one matching routine is ambiguous: none of them is shown as this light's.
    const routine = mine.length === 1 ? (mine[0] ?? null) : null;
    const blocked =
      answer.blocked === 'paused' || answer.blocked === 'restore' || answer.blocked === 'writer'
        ? answer.blocked
        : null;
    state = { ...state, routine, blocked };
  };

  async function readRoutines(): Promise<boolean | typeof DROPPED | NoAnswer> {
    if (!manager) {
      state = { ...state, routine: null, blocked: null };
      return true;
    }
    const answer = await ask(() => source.routines());
    if (answer === DROPPED || answer instanceof NoAnswer) return answer;
    if (answer.kind === 'refused') {
      lock();
      return DROPPED;
    }
    takeRoutines(answer);
    return true;
  }

  /**
   * Reads the status (and the routines for owners and admins), then opens `target`'s screen; a new routine keeps
   * `draft` when there is one.
   */
  async function open(target: AssistanceStart, draft?: AssistancePlan) {
    page = target;
    show({ kind: 'loading' }, { grant: null, ask: null });
    if (!state.online) return show({ kind: 'error', offline: true });
    const status = await ask(() => source.status());
    if (status === DROPPED) return;
    if (status instanceof NoAnswer) return failed(status);
    if (status.kind === 'refused') return lock();
    if (status.kind === 'unavailable') return show({ kind: 'unavailable' });
    const light = status.light;
    if (!light || !isAssistanceLight(light)) return show({ kind: 'unverified' }, { light: null });
    state = {
      ...state,
      light,
      grant: status.kind === 'on' ? { light, revision: status.revision, expires: status.expires } : null,
    };
    const routines = await readRoutines();
    if (routines === DROPPED) return;
    if (routines instanceof NoAnswer) return failed(routines);
    if (target === 'entry') return show({ kind: 'entry' });
    if (target === 'routine' && manager && state.routine) return show({ kind: 'saved' });
    if (target === 'manual' && manager && !state.routine && !state.blocked)
      return show({ kind: 'form', light, draft: draft ?? assistanceFreshPlan(), invalid: false });
    // After a restore Home answers no help until the owner resumes control.
    if (state.blocked === 'restore') return show({ kind: 'paused' });
    if (status.kind === 'off') return permission(light, status.revision);
    return report();
  }

  function permission(light: AssistanceLight, revision: string) {
    show({ kind: 'permission', light, revision, expired: false });
    expireIn(now() + ASSISTANCE_REVIEW_MS, () => {
      if (state.screen.kind !== 'permission') return;
      set({ screen: { ...state.screen, expired: true }, said: 'expired' });
    });
  }

  /** Reads the report with the current permission. An expired one reads the status: help may have ended. */
  async function report(retried = false): Promise<void> {
    const grant = state.grant;
    if (!grant) return open('help');
    const answer = await ask(() => source.report({ revision: grant.revision }));
    if (answer === DROPPED) return;
    if (answer instanceof NoAnswer) return failed(answer);
    if (answer.kind === 'refused') return lock();
    if (answer.kind === 'expired') {
      const status = await ask(() => source.status());
      if (status === DROPPED) return;
      if (status instanceof NoAnswer) return failed(status);
      if (status.kind === 'refused') return lock();
      if (status.kind !== 'on' || retried) return show({ kind: 'notice', notice: 'ended' }, { grant: null });
      state = {
        ...state,
        grant: { light: status.light, revision: status.revision, expires: status.expires },
      };
      return report(true);
    }
    // A report with a part the apps don't know is never drawn, and nothing can be done from it.
    const parsed = parseAssistanceReport(answer.report);
    if (!parsed) return show({ kind: 'unavailable' }, { grant: null });
    // Home offers a suggestion to owners and admins only; a member's page never shows one.
    const proposal = manager ? parsed.proposal : null;
    if (!proposal) return show({ kind: 'report', report: { ...parsed, proposal: null } });
    show({ kind: 'proposal', report: parsed, proposal, expired: null });
    expireIn(Math.min(now() + ASSISTANCE_REVIEW_MS, Date.parse(proposal.expires)), () => {
      const s = state.screen;
      if (s.kind !== 'proposal' || s.proposal.review !== proposal.review || s.expired) return;
      set({ screen: { ...s, expired: 'expired' }, said: 'expired' });
    });
  }

  async function preview(light: AssistanceLight, draft: AssistancePlan) {
    const answer = await ask(() => source.preview({ value: light.value, plan: draft }));
    if (answer === DROPPED) return;
    if (answer instanceof NoAnswer) return set({ said: 'error' });
    if (answer.kind === 'refused') return lock();
    show({
      kind: 'manualReview',
      light,
      draft,
      review: answer.review,
      conflict: answer.conflict,
      expired: null,
    });
    expireIn(Math.min(now() + ASSISTANCE_REVIEW_MS, Date.parse(answer.expires)), () => {
      const s = state.screen;
      if (s.kind !== 'manualReview' || s.review !== answer.review || s.expired) return;
      set({ screen: { ...s, expired: 'expired' }, said: 'expired' });
    });
  }

  /** After a save, switch or removal whose answer was lost: the ordinary list says what happened. */
  async function readRules() {
    const answer = await readRoutines();
    if (answer === DROPPED) return;
    if (answer instanceof NoAnswer) return set({ said: 'error' });
    const was = lostAsk;
    lostAsk = null;
    if (state.routine) return show({ kind: 'saved' });
    show({ kind: 'notice', notice: was === 'remove' ? 'removed' : 'notSaved' });
  }

  async function readStatus() {
    const status = await ask(() => source.status());
    if (status === DROPPED) return;
    if (status instanceof NoAnswer) return set({ said: 'error' });
    if (status.kind === 'refused') return lock();
    if (status.kind === 'on') {
      state = {
        ...state,
        grant: { light: status.light, revision: status.revision, expires: status.expires },
      };
      return report();
    }
    show({ kind: 'notice', notice: 'ended' }, { grant: null });
  }

  async function withdraw() {
    // The report and any suggestion go at once; only Home's answer says help stopped.
    stopTimer();
    state = { ...state, grant: null };
    const answer = await ask(() => source.withdraw());
    if (answer === DROPPED) return;
    if (answer instanceof NoAnswer) return show({ kind: 'notice', notice: 'waiting' });
    if (answer.kind === 'refused') return lock();
    show({ kind: 'notice', notice: 'ended' });
  }

  async function allow() {
    const s = state.screen;
    if (s.kind !== 'permission' || s.expired) return;
    const answer = await ask(() => source.allow({ revision: s.revision, value: s.light.value }));
    if (answer === DROPPED) return;
    // A lost answer may have given permission: read the status, never ask again.
    if (answer instanceof NoAnswer) return open('help');
    if (answer.kind === 'refused') return lock();
    if (answer.kind === 'expired') return set({ screen: { ...s, expired: true }, said: 'expired' });
    state = {
      ...state,
      grant: { light: answer.light, revision: answer.revision, expires: answer.expires },
    };
    return report();
  }

  async function cancelReview(review: string, manual: boolean) {
    const answer = await ask(() =>
      manual ? source.choose({ action: 'cancel', review }) : source.review({ action: 'cancel', review }),
    );
    if (answer === DROPPED) return DROPPED;
    if (!(answer instanceof NoAnswer) && answer.kind === 'refused') {
      lock();
      return DROPPED;
    }
    // A lost or expired cancel leaves nothing to save: the review ends within 30 seconds anyway.
    return true;
  }

  async function saveSuggestion() {
    const s = state.screen;
    if (s.kind !== 'proposal' || s.expired) return;
    const answer = await ask(() => source.review({ action: 'accept', review: s.proposal.review }));
    if (answer === DROPPED) return;
    if (answer instanceof NoAnswer) {
      // Home may have saved it and ended the permission: hide it and read the list first.
      lostAsk = null;
      return show({ kind: 'notice', notice: 'saveUnknown' }, { grant: null });
    }
    if (answer.kind === 'refused') return lock();
    if (answer.kind === 'saved' && isAssistanceRoutine(answer.routine))
      return show({ kind: 'saved' }, { grant: null, routine: answer.routine });
    // Expired or cancelled: the permission may have ended, or something changed since the review.
    const status = await ask(() => source.status());
    if (status === DROPPED) return;
    if (status instanceof NoAnswer) return failed(status);
    if (status.kind === 'refused') return lock();
    if (status.kind !== 'on') return show({ kind: 'notice', notice: 'ended' }, { grant: null });
    state = {
      ...state,
      grant: { light: status.light, revision: status.revision, expires: status.expires },
    };
    stopTimer();
    set({ screen: { ...s, expired: 'changed' }, said: 'changed' });
  }

  async function saveManual() {
    const s = state.screen;
    if (s.kind !== 'manualReview' || s.expired || s.conflict) return;
    const answer = await ask(() => source.choose({ action: 'save', review: s.review }));
    if (answer === DROPPED) return;
    if (answer instanceof NoAnswer) {
      lostAsk = null;
      return show({ kind: 'notice', notice: 'saveUnknown' });
    }
    if (answer.kind === 'refused') return lock();
    if (answer.kind === 'saved' && isAssistanceRoutine(answer.routine))
      return show({ kind: 'saved' }, { routine: answer.routine });
    stopTimer();
    set({ screen: { ...s, expired: 'changed' }, said: 'changed' });
  }

  async function confirm() {
    const routine = state.routine;
    const which = state.ask;
    if (!routine || !which) return;
    const answer = await ask(() =>
      which === 'remove'
        ? source.removeRoutine({ rule: routine.rule })
        : source.setRoutine({ rule: routine.rule, on: which === 'enable' }),
    );
    if (answer === DROPPED) return;
    if (answer instanceof NoAnswer) {
      lostAsk = which;
      return show({ kind: 'notice', notice: 'ruleUnknown' }, { ask: null, routine: null });
    }
    if (answer.kind === 'refused') return lock();
    takeRoutines(answer);
    if (!state.routine) {
      if (which !== 'remove') lostAsk = which;
      return show({ kind: 'notice', notice: which === 'remove' ? 'removed' : 'ruleUnknown' }, { ask: null });
    }
    show({ kind: 'saved' }, { ask: null });
  }

  async function check() {
    const s = state.screen;
    switch (s.kind) {
      case 'permission':
      case 'entry':
        return open(s.kind === 'entry' ? 'entry' : 'help');
      case 'report':
      case 'proposal':
        return report();
      case 'manualReview':
        return preview(s.light, s.draft);
      case 'saved': {
        const answer = await readRoutines();
        if (answer === DROPPED) return;
        if (answer instanceof NoAnswer) return set({ said: 'error' });
        if (!state.routine) return show({ kind: 'notice', notice: 'removed' });
        return show({ kind: 'saved' });
      }
      default:
        return undefined;
    }
  }

  /** Whether a command is offered on the screen now. */
  function offered(command: AssistanceCommand): boolean {
    const s = state.screen;
    const routine = state.routine;
    switch (command.kind) {
      case 'open':
        return s.kind === 'error' || s.kind === 'locked' ? s.kind === 'error' : true;
      case 'noThanks':
        return s.kind === 'permission';
      case 'allow':
        return s.kind === 'permission' && !s.expired;
      case 'check':
        return (
          s.kind === 'permission' ||
          s.kind === 'entry' ||
          s.kind === 'report' ||
          s.kind === 'proposal' ||
          s.kind === 'manualReview' ||
          (s.kind === 'saved' && state.blocked !== null)
        );
      case 'withdraw':
        return state.grant !== null && s.kind !== 'locked';
      case 'decline':
        return s.kind === 'proposal' || s.kind === 'manualReview';
      case 'edit':
        return (s.kind === 'proposal' || s.kind === 'manualReview') && !s.expired && manager;
      case 'save':
        return (
          manager &&
          ((s.kind === 'proposal' && !s.expired) || (s.kind === 'manualReview' && !s.expired && !s.conflict))
        );
      case 'submit':
        return s.kind === 'form' && manager;
      case 'abandon':
        return s.kind === 'form';
      case 'detail':
        return manager && routine !== null && s.kind !== 'locked';
      case 'manual':
        return manager && !routine && !state.blocked && state.light !== null && s.kind !== 'locked';
      case 'ask':
        if (s.kind !== 'saved' || !routine || !manager) return false;
        if (command.ask === 'enable') return !routine.enabled && !state.blocked;
        if (command.ask === 'disable') return routine.enabled && state.blocked !== 'restore';
        return !routine.enabled && state.blocked !== 'restore';
      case 'close':
        return state.ask !== null;
      case 'confirm':
        return state.ask !== null && s.kind === 'saved';
      case 'readStatus':
        return s.kind === 'notice' && s.notice === 'waiting';
      case 'readRules':
        return s.kind === 'notice' && (s.notice === 'saveUnknown' || s.notice === 'ruleUnknown');
      default:
        return false;
    }
  }

  async function run(command: AssistanceCommand): Promise<void> {
    if (disposed || ended) return;
    if (command.kind === 'close') {
      if (state.ask) set({ ask: null });
      return;
    }
    if (state.busy || !offered(command)) return;
    // Without the session only Try again works, and it says Home can't be reached.
    if (!state.online && command.kind !== 'open') return;
    const s = state.screen;
    // Steps that send nothing.
    switch (command.kind) {
      case 'noThanks':
        return show({ kind: 'notice', notice: 'noThanks' });
      case 'abandon':
        return show({ kind: 'left' });
      case 'detail':
        return show({ kind: 'saved' }, { ask: null });
      case 'manual':
        if (!state.light) return;
        return show({ kind: 'form', light: state.light, draft: assistanceFreshPlan(), invalid: false });
      case 'ask':
        return set({ ask: command.ask });
      case 'submit':
        if (s.kind !== 'form') return;
        if (!isAssistancePlan(command.plan) || !assistanceClock(command.plan.at))
          return set({ screen: { ...s, invalid: true } });
        break;
      case 'decline':
        // An expired or changed review has nothing left to cancel.
        if (s.kind === 'proposal' && s.expired) return show({ kind: 'notice', notice: 'declined' });
        if (s.kind === 'manualReview' && s.expired) return show({ kind: 'left' });
        break;
      default:
        break;
    }
    set({ busy: command.kind });
    try {
      switch (command.kind) {
        case 'open':
          return await open(page);
        case 'allow':
          return await allow();
        case 'check':
          return await check();
        case 'withdraw':
          return await withdraw();
        case 'decline':
          if (s.kind === 'proposal') {
            stopTimer();
            if ((await cancelReview(s.proposal.review, false)) === DROPPED) return;
            return show({ kind: 'notice', notice: 'declined' });
          }
          if (s.kind === 'manualReview') {
            stopTimer();
            if ((await cancelReview(s.review, true)) === DROPPED) return;
            return show({ kind: 'left' });
          }
          return;
        case 'edit':
          if (s.kind === 'proposal') {
            stopTimer();
            // Editing ends this review; the draft starts from the schedule alone. Permission stays as it is.
            if ((await cancelReview(s.proposal.review, false)) === DROPPED) return;
            return show({
              kind: 'form',
              light: s.report.light,
              draft: { ...s.proposal.plan },
              invalid: false,
            });
          }
          if (s.kind === 'manualReview') {
            stopTimer();
            if ((await cancelReview(s.review, true)) === DROPPED) return;
            return show({ kind: 'form', light: s.light, draft: { ...s.draft }, invalid: false });
          }
          return;
        case 'save':
          return await (s.kind === 'proposal' ? saveSuggestion() : saveManual());
        case 'submit':
          if (s.kind === 'form' && command.kind === 'submit')
            return await preview(s.light, { ...command.plan });
          return;
        case 'confirm':
          return await confirm();
        case 'readStatus':
          return await readStatus();
        case 'readRules':
          return await readRules();
        default:
          return;
      }
    } finally {
      if (!disposed && state.busy) set({ busy: null });
    }
  }

  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    run,
    session(next) {
      if (disposed || ended) return;
      if (next.ended) return lock();
      if (next.online === state.online) return;
      if (!next.online) {
        // Writes stop; an open confirmation closes. Any answer on its way is still taken.
        return set({ online: false, ask: null });
      }
      // Back again: read the status and permissions before anything is offered, on the page the person is on. A manual
      // review goes back to its form with the same draft: its review may have ended while the connection was away.
      set({ online: true });
      const s = state.screen;
      if (s.kind === 'form' || s.kind === 'notice' || s.kind === 'left' || state.busy) return;
      set({ busy: 'open' });
      void (s.kind === 'manualReview' ? open('manual', s.draft) : open(page)).finally(() => {
        if (!disposed && state.busy) set({ busy: null });
      });
    },
    dispose() {
      disposed = true;
      seq++;
      stopTimer();
      listeners.clear();
    },
  };
}

/** Whether the journey's screen shows the person's private report or permission. */
export function assistanceShowsPrivate(state: AssistanceJourneyState): boolean {
  const k = state.screen.kind;
  return state.grant !== null || k === 'report' || k === 'proposal';
}
