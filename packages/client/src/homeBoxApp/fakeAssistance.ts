/**
 * Made-up optional help for Linden Lane's reading lamp (docs/design-handoff/home-assistance/NOTES.md): one eligible
 * light, the stories the design walks through and a routine list of its own. Every value is invented, and nothing reaches
 * a device, a session or another system: the saved routines live in this object and run nowhere.
 *
 * It answers as Home's local `assistance` call does (whombat-home `services/core/src/home-api/handlers/assistance.ts`):
 * one status revision at a time, a fresh permission with no earlier choices, a suggestion only for owners and admins,
 * reviews that last 30 seconds and are single-use, acceptance that saves the routine turned off and ends the permission,
 * withdrawal that clears the review, and a routine that can't be turned on while the owner paused control, after a
 * restore or while another routine controls the light.
 */
import {
  ASSISTANCE_REVIEW_MS,
  type AssistanceAllowAnswer,
  type AssistanceBlock,
  type AssistanceDecision,
  type AssistanceLight,
  type AssistancePlan,
  type AssistancePreviewAnswer,
  type AssistanceReport,
  type AssistanceReportAnswer,
  type AssistanceRoutine,
  type AssistanceRoutinesAnswer,
  type AssistanceSaveAnswer,
  type AssistanceStatusAnswer,
  AssistanceUnreachable,
  type AssistanceWithdrawAnswer,
  type HomeAssistanceSource,
} from './assistance';

/** The stories the made-up help can tell. */
export const FAKE_ASSISTANCE_SCENARIOS = [
  // Help is off; the reading lamp qualifies.
  'ready',
  // Permission given: a report with nothing yet, with another routine in charge, a reply on its way or confirmed, a
  // private reason, a manual hold, or mixed choices.
  'empty',
  'conflict',
  'waiting',
  'confirmed',
  'private',
  'held',
  'inconsistent',
  // Two evenings later: a suggestion for owners and admins. Saving it then finds something changed, access ending,
  // no answer, the review timed out on Home, or the permission ended; withdrawing gets no answer.
  'proposal',
  'changed',
  'refused',
  'lost',
  'timeout',
  'expiredGrant',
  'late',
  // A saved routine, turned off: free to turn on, with the owner's pause, after a restore, with another routine in
  // charge, access ending at the confirmation, or a switch whose answer is lost.
  'saved',
  'paused',
  'restore',
  'competing',
  'revoking',
  'unknown',
  // The read itself: never answers, fails once, can't reach Home once, no suitable light, or no help here.
  'loading',
  'error',
  'offline',
  'unverified',
  'unsupported',
  'remote',
  'invalid',
] as const;
export type FakeAssistanceScenario = (typeof FAKE_ASSISTANCE_SCENARIOS)[number];

export function isFakeAssistanceScenario(value: unknown): value is FakeAssistanceScenario {
  return typeof value === 'string' && (FAKE_ASSISTANCE_SCENARIOS as readonly string[]).includes(value);
}

/** The made-up home's reading lamp: the one switch help is offered for. */
export const FAKE_ASSISTANCE_LIGHT: AssistanceLight = {
  value: 'ht_g4nxa73wsyfkcazv',
  room: 'Living room',
  name: 'Reading lamp',
};

/** The suggestion two evenings of turning the lamp off between 21:00 and 21:15 make. */
export const FAKE_ASSISTANCE_PLAN: AssistancePlan = { at: '21:00', days: 'every', on: false };

const GRANTED: ReadonlySet<FakeAssistanceScenario> = new Set([
  'empty',
  'conflict',
  'waiting',
  'confirmed',
  'private',
  'held',
  'inconsistent',
  'proposal',
  'changed',
  'refused',
  'lost',
  'timeout',
  'expiredGrant',
  'late',
  'invalid',
]);
const SUGGESTING: ReadonlySet<FakeAssistanceScenario> = new Set([
  'proposal',
  'changed',
  'refused',
  'lost',
  'timeout',
  'expiredGrant',
  'late',
]);
const ROUTINE: ReadonlySet<FakeAssistanceScenario> = new Set([
  'saved',
  'paused',
  'restore',
  'competing',
  'revoking',
  'unknown',
]);
const WRITER: ReadonlySet<FakeAssistanceScenario> = new Set([
  'conflict',
  'waiting',
  'confirmed',
  'competing',
]);

export interface FakeAssistanceOptions {
  scenario?: FakeAssistanceScenario;
  /** The person's role on the made-up Home: owners and admins get suggestions and routines. */
  role?: 'owner' | 'admin' | 'member';
  /** How long each answer takes (a fixture shows its loading state; tests leave it at 0). */
  delayMs?: number;
  now?: () => number;
}

export interface FakeAssistance extends HomeAssistanceSource {
  readonly scenario: FakeAssistanceScenario;
  /** Every call made, by name, in order: reads and writes. */
  readonly calls: readonly string[];
  /** The writes sent (allow, withdraw, review, choose, setRoutine, removeRoutine), in order, with what they sent. */
  readonly writes: readonly { call: string; input: unknown }[];
  /** The saved routines, as the made-up Home holds them. */
  readonly routineList: readonly AssistanceRoutine[];
  /** Whether permission is on now. */
  readonly granted: boolean;
  /** Ends the person's access, as Home would when it refuses them. */
  revoke(): void;
  /** Another routine starts controlling the light: suggestions stop and nothing can be turned on. */
  addWriter(): void;
}

const copy = <T>(value: T): T => structuredClone(value);
const WEEK = 7 * 86_400_000;

export function createFakeAssistance(options: FakeAssistanceOptions = {}): FakeAssistance {
  const scenario = options.scenario ?? 'ready';
  const role = options.role ?? 'owner';
  const manager = role !== 'member';
  const delay = options.delayMs ?? 0;
  const now = options.now ?? Date.now;
  const light = FAKE_ASSISTANCE_LIGHT;
  const calls: string[] = [];
  const writes: { call: string; input: unknown }[] = [];
  let ids = 0;
  const id = (kind: string) => `${kind}_${scenario}_${++ids}`;

  let refused = false;
  let firstRead = true;
  let revision = id('rev');
  let revisionAt = now();
  let grant: { expires: number } | null = GRANTED.has(scenario) ? { expires: now() + WEEK } : null;
  // A fresh permission starts empty: nothing seen before it counts.
  let evidence: 'none' | FakeAssistanceScenario = grant ? scenario : 'none';
  let writer = WRITER.has(scenario);
  let review: { id: string; at: number } | null = null;
  let manual: { id: string; at: number; plan: AssistancePlan } | null = null;
  let waitingReply = scenario === 'waiting';
  const routines: AssistanceRoutine[] =
    manager && ROUTINE.has(scenario)
      ? [{ rule: id('rule'), light, plan: { ...FAKE_ASSISTANCE_PLAN }, enabled: false }]
      : [];
  const block = (): AssistanceBlock | null =>
    scenario === 'paused' ? 'paused' : scenario === 'restore' ? 'restore' : writer ? 'writer' : null;
  // One-off failures the stories rehearse.
  let changeAtSave = scenario === 'changed';
  let refuseAtSave = scenario === 'refused';
  let loseSave = scenario === 'lost';
  let timeoutAtSave = scenario === 'timeout';
  let endGrantAtSave = scenario === 'expiredGrant';
  let loseWithdraw = scenario === 'late';
  let refuseAtSwitch = scenario === 'revoking';
  let loseSwitch = scenario === 'unknown';

  const answer = <T>(value: () => T): Promise<T> =>
    new Promise((resolve) => {
      setTimeout(() => resolve(value()), delay);
    });
  /** Applies the call, then loses its answer. */
  const lose = (apply: () => void): Promise<never> =>
    new Promise((_, reject) => {
      setTimeout(() => {
        apply();
        reject(new Error('no reply'));
      }, delay);
    });
  const fail = (unreachable: boolean): Promise<never> =>
    new Promise((_, reject) => {
      setTimeout(() => reject(unreachable ? new AssistanceUnreachable() : new Error('no reply')), delay);
    });
  const write = (call: string, input: unknown) => {
    calls.push(call);
    writes.push({ call, input: copy(input) });
  };
  const grantLive = () => {
    if (grant && grant.expires <= now()) grant = null;
    return grant;
  };
  const endGrant = () => {
    grant = null;
    review = null;
    evidence = 'none';
    revision = id('rev');
    revisionAt = now();
  };
  const reviewLive = (r: { at: number } | null) => r !== null && now() - r.at < ASSISTANCE_REVIEW_MS;
  const list = (): AssistanceRoutinesAnswer => ({
    kind: 'routines',
    routines: copy(routines),
    blocked: block(),
  });

  function decision(): AssistanceDecision | null {
    switch (evidence) {
      case 'none':
      case 'empty':
      case 'private':
      case 'inconsistent':
        return null;
      case 'held':
        return { trigger: 'time', hold: 'backed_off', wanted: true, confirmed: null, outcome: 'skipped' };
      default:
        if (waitingReply)
          return { trigger: 'time', hold: null, wanted: true, confirmed: null, outcome: 'sent' };
        return { trigger: 'time', hold: null, wanted: true, confirmed: true, outcome: 'confirmed' };
    }
  }

  function report(): AssistanceReport {
    const conflict = writer ? 'another_routine' : evidence === 'inconsistent' ? 'inconsistent_choices' : null;
    let proposal: AssistanceReport['proposal'] = null;
    review = null;
    if (!conflict && manager && SUGGESTING.has(evidence as FakeAssistanceScenario)) {
      const at = now();
      review = { id: id('review'), at };
      proposal = {
        review: review.id,
        expires: new Date(Math.min(at + ASSISTANCE_REVIEW_MS, grant?.expires ?? at)).toISOString(),
        daysObserved: 2,
        plan: { ...FAKE_ASSISTANCE_PLAN },
      };
    }
    const out: AssistanceReport = { light, conflict, decision: decision(), proposal };
    // The reply Home was waiting for arrives before the next look.
    if (waitingReply) waitingReply = false;
    return out;
  }

  const save = (plan: AssistancePlan): AssistanceRoutine => {
    const routine = { rule: id('rule'), light, plan: { ...plan }, enabled: false };
    routines.push(routine);
    return copy(routine);
  };

  return {
    scenario,
    get calls() {
      return calls;
    },
    get writes() {
      return writes;
    },
    get routineList() {
      return copy(routines);
    },
    get granted() {
      return grantLive() !== null;
    },
    revoke() {
      refused = true;
    },
    addWriter() {
      writer = true;
    },

    status(): Promise<AssistanceStatusAnswer> {
      calls.push('status');
      const first = firstRead;
      firstRead = false;
      if (scenario === 'loading') return new Promise(() => {});
      if (first && (scenario === 'error' || scenario === 'offline')) return fail(scenario === 'offline');
      return answer((): AssistanceStatusAnswer => {
        if (refused) return { kind: 'refused' };
        if (scenario === 'unsupported' || scenario === 'remote') return { kind: 'unavailable' };
        if (scenario === 'unverified') return { kind: 'off', revision: id('rev'), light: null };
        const g = grantLive();
        if (g) return { kind: 'on', revision, light, expires: new Date(g.expires).toISOString() };
        revision = id('rev');
        revisionAt = now();
        return { kind: 'off', revision, light };
      });
    },

    allow(input): Promise<AssistanceAllowAnswer> {
      write('allow', input);
      return answer((): AssistanceAllowAnswer => {
        if (refused) return { kind: 'refused' };
        if (grantLive() || input.revision !== revision || now() - revisionAt >= ASSISTANCE_REVIEW_MS)
          return { kind: 'expired' };
        if (input.value !== light.value) return { kind: 'expired' };
        grant = { expires: now() + WEEK };
        evidence = 'none';
        revision = id('rev');
        return { kind: 'on', revision, light, expires: new Date(grant.expires).toISOString() };
      });
    },

    withdraw(): Promise<AssistanceWithdrawAnswer> {
      write('withdraw', {});
      if (loseWithdraw) {
        loseWithdraw = false;
        return lose(endGrant);
      }
      return answer((): AssistanceWithdrawAnswer => {
        if (refused) return { kind: 'refused' };
        endGrant();
        return { kind: 'withdrawn' };
      });
    },

    report(input): Promise<AssistanceReportAnswer> {
      calls.push('report');
      return answer((): AssistanceReportAnswer => {
        if (refused) return { kind: 'refused' };
        if (!grantLive() || input.revision !== revision) return { kind: 'expired' };
        if (scenario === 'invalid') return { kind: 'report', report: { light, conflict: 'maybe' } as never };
        return { kind: 'report', report: report() };
      });
    },

    review(input): Promise<AssistanceSaveAnswer> {
      write('review', input);
      const valid = () =>
        grantLive() !== null && review !== null && review.id === input.review && reviewLive(review);
      if (input.action === 'accept' && loseSave && valid()) {
        loseSave = false;
        return lose(() => {
          save(FAKE_ASSISTANCE_PLAN);
          endGrant();
        });
      }
      return answer((): AssistanceSaveAnswer => {
        if (refused) return { kind: 'refused' };
        if (input.action === 'accept' && refuseAtSave) {
          refuseAtSave = false;
          refused = true;
          return { kind: 'refused' };
        }
        if (input.action === 'accept' && endGrantAtSave) {
          endGrantAtSave = false;
          endGrant();
        }
        if (input.action === 'accept' && timeoutAtSave) {
          timeoutAtSave = false;
          review = null;
        }
        if (input.action === 'accept' && changeAtSave) {
          changeAtSave = false;
          writer = true;
          review = null;
        }
        if (!valid()) return { kind: 'expired' };
        review = null;
        if (input.action === 'cancel') return { kind: 'cancelled' };
        if (!manager) return { kind: 'expired' };
        const routine = save(FAKE_ASSISTANCE_PLAN);
        // Acceptance ends the permission.
        endGrant();
        return { kind: 'saved', routine };
      });
    },

    preview(input): Promise<AssistancePreviewAnswer> {
      calls.push('preview');
      return answer((): AssistancePreviewAnswer => {
        if (refused) return { kind: 'refused' };
        const at = now();
        manual = { id: id('choice'), at, plan: { ...input.plan } };
        const conflict = input.value !== light.value ? 'unverified' : writer ? 'another_routine' : null;
        return {
          kind: 'preview',
          review: manual.id,
          expires: new Date(at + ASSISTANCE_REVIEW_MS).toISOString(),
          conflict,
        };
      });
    },

    choose(input): Promise<AssistanceSaveAnswer> {
      write('choose', input);
      return answer((): AssistanceSaveAnswer => {
        if (refused) return { kind: 'refused' };
        if (!manual || manual.id !== input.review || !reviewLive(manual)) return { kind: 'expired' };
        const plan = manual.plan;
        manual = null;
        if (input.action === 'cancel') return { kind: 'cancelled' };
        if (!manager || writer) return { kind: 'expired' };
        // A manual routine leaves the permission as the person set it.
        return { kind: 'saved', routine: save(plan) };
      });
    },

    routines(): Promise<AssistanceRoutinesAnswer> {
      calls.push('routines');
      return answer((): AssistanceRoutinesAnswer => (refused ? { kind: 'refused' } : list()));
    },

    setRoutine(input): Promise<AssistanceRoutinesAnswer> {
      write('setRoutine', input);
      if (loseSwitch) {
        loseSwitch = false;
        return fail(false);
      }
      return answer((): AssistanceRoutinesAnswer => {
        if (refused) return { kind: 'refused' };
        if (refuseAtSwitch) {
          refuseAtSwitch = false;
          refused = true;
          return { kind: 'refused' };
        }
        const routine = routines.find((r) => r.rule === input.rule);
        // Home checks the role, the pause, a restore and other routines again; any of them keeps it off.
        if (routine && manager && (!input.on || !block())) routine.enabled = input.on;
        return list();
      });
    },

    removeRoutine(input): Promise<AssistanceRoutinesAnswer> {
      write('removeRoutine', input);
      return answer((): AssistanceRoutinesAnswer => {
        if (refused) return { kind: 'refused' };
        if (refuseAtSwitch) {
          refuseAtSwitch = false;
          refused = true;
          return { kind: 'refused' };
        }
        const i = routines.findIndex((r) => r.rule === input.rule);
        // A routine that is on is turned off before it can be removed.
        if (i >= 0 && manager && !routines[i]?.enabled) routines.splice(i, 1);
        return list();
      });
    },
  };
}
