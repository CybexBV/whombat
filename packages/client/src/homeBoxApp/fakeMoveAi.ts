/**
 * The made-up Home box's AI move (Home API 2.14, `move-ai.ts`): a run that reads for a moment and then suggests what
 * the contract's examples suggest in the design's made-up home, so the apps' Sort it out can be tried and tested
 * without an AI. An accepted dashboard is saved as the Home box would (when the made-up home keeps dashboards); anything
 * else accepted is only marked so.
 */
import {
  type HomeError,
  type HomeLiveMessage,
  MOVE_AI_NEVER_SENDS,
  MOVE_AI_SENDS,
  type MoveAi,
  type MoveAiPart,
  type Proposal,
  proposalSafeForBulk,
} from '@whombat/home-api/v2';
import { PROPOSALS } from '@whombat/home-api/v2/examples';

type Answer = { ok: true; output: unknown } | { ok: false; error: HomeError };
type Role = 'owner' | 'admin' | 'member';

export interface FakeMoveAi {
  /** Answers an AI move call; undefined for any other call. */
  answer(call: string, input: Record<string, unknown>, who: { role: Role }): Answer | undefined;
}

export interface FakeMoveAiOptions {
  now: () => Date;
  /** Tells the open pages how a run goes (`move_ai`). */
  emit?: (message: HomeLiveMessage) => void;
  /** How long a run reads before it is ready; 1.5 s by default. */
  runMs?: number;
  /** Saves an accepted dashboard suggestion, as the Home box does; without it accepting only marks it. */
  saveDashboard?: (dashboard: Extract<Proposal, { kind: 'dashboard' }>['payload']['dashboard']) => void;
}

/**
 * The contract's example answer is about a pantry light the made-up home doesn't have. Here it answers the made-up
 * home's own question about its bedside lamp, so the card names a device, a room and a question the home knows.
 */
const BEDSIDE_GUESS = 'guess:room-number:knx_light_bedroom_lamp';
function inThisHome(p: Proposal): Proposal {
  if (p.kind !== 'answer') return p;
  return {
    ...p,
    subject: BEDSIDE_GUESS,
    says: 'The bedside lamp is in the bedroom.',
    why: 'Its KNX name starts with the bedroom’s number, and Home Assistant puts it in the Bedroom area.',
    evidence: [
      { kind: 'entity', ref: 'light.bedside_lamp', says: 'Named “Bedside lamp”.' },
      { kind: 'area', ref: 'bedroom', says: 'Its area in Home Assistant.' },
    ],
    payload: { item: BEDSIDE_GUESS, answer: 'right', room: 'bedroom' },
  };
}

const CALLS = ['move.ai', 'move.ai.start', 'move.ai.cancel', 'move.ai.proposals', 'move.ai.decide'];
const RUN = 'mv_fakeRunAaaa';
const PART_KINDS: Record<MoveAiPart, Proposal['kind'][]> = {
  answers: ['answer'],
  dashboards: ['dashboard'],
  automations: ['rule', 'stays'],
};

export function createFakeMoveAi(options: FakeMoveAiOptions): FakeMoveAi {
  const emit = options.emit ?? (() => {});
  const iso = () => options.now().toISOString();
  let ai: MoveAi = {
    state: 'idle',
    can: { start: true },
    disclosure: { to: 'claude', sends: [...MOVE_AI_SENDS], never: [...MOVE_AI_NEVER_SENDS] },
    run: null,
    canCancel: false,
    problem: null,
  };
  let items: Proposal[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const count = (kind: Proposal['kind']) => items.filter((p) => p.kind === kind).length;
  const finish = () => {
    timer = null;
    if (ai.state !== 'running' || !ai.run) return;
    const parts = ai.run.parts;
    items = (Object.values(PROPOSALS) as unknown as Proposal[])
      .filter((p) => parts.some((part) => PART_KINDS[part].includes(p.kind)))
      .map(inThisHome);
    ai = {
      ...ai,
      state: 'ready',
      can: { start: true },
      canCancel: false,
      run: {
        ...ai.run,
        step: 'ready',
        ended: iso(),
        counts: {
          answers: count('answer'),
          dashboards: count('dashboard'),
          rules: count('rule'),
          stays: count('stays'),
        },
      },
    };
    emit({ kind: 'move_ai', run: RUN, step: 'ready', state: 'ready', problem: null } as HomeLiveMessage);
  };
  const counts = () => ({
    proposed: items.filter((p) => p.state === 'proposed').length,
    accepted: items.filter((p) => p.state === 'accepted').length,
    declined: items.filter((p) => p.state === 'declined').length,
    stale: items.filter((p) => p.state === 'stale').length,
    safe: items.filter(proposalSafeForBulk).length,
  });
  const seen = (role: Role): MoveAi => ({ ...ai, canCancel: ai.state === 'running' && role !== 'member' });
  const refuse = (error: HomeError): Answer => ({ ok: false, error });

  const answer = (call: string, input: Record<string, unknown>, who: { role: Role }): Answer => {
    if (who.role === 'member') return refuse({ code: 'not_allowed', need: 'admin' });
    switch (call) {
      case 'move.ai':
        return { ok: true, output: seen(who.role) };
      case 'move.ai.start': {
        if (ai.state === 'running') return refuse({ code: 'move_ai', problem: 'busy' } as HomeError);
        const parts = input.parts as MoveAiPart[];
        items = [];
        ai = {
          ...ai,
          state: 'running',
          can: { start: false, why: 'busy' },
          problem: null,
          run: {
            id: RUN,
            parts,
            started: iso(),
            ended: null,
            step: 'reading',
            counts: { answers: 0, dashboards: 0, rules: 0, stays: 0 },
          },
        };
        timer = setTimeout(finish, options.runMs ?? 1_500);
        return { ok: true, output: seen(who.role) };
      }
      case 'move.ai.cancel': {
        const run = ai.run;
        if (ai.state !== 'running' || !run || run.id !== input.run)
          return refuse({ code: 'move_ai', problem: 'not_running' } as HomeError);
        if (timer) clearTimeout(timer);
        timer = null;
        ai = { ...ai, state: 'cancelled', can: { start: true }, run: { ...run, ended: iso() } };
        return { ok: true, output: seen(who.role) };
      }
      case 'move.ai.proposals': {
        const kind = input.kind as Proposal['kind'] | undefined;
        const list = kind ? items.filter((p) => p.kind === kind) : items;
        return { ok: true, output: { items: list, next: null, counts: counts() } };
      }
      default: {
        const accept = new Set((input.accept as string[] | undefined) ?? []);
        const decline = new Set((input.decline as string[] | undefined) ?? []);
        // A safety suggestion is accepted on its own call, as the Home box refuses it with anything else.
        const safety = items.some((p) => p.safety && accept.has(p.id));
        if (safety && (accept.size > 1 || input.acceptAllSafe === true))
          return refuse({ code: 'invalid_input', paths: ['accept'] });
        if (input.acceptAllSafe === true) for (const p of items) if (proposalSafeForBulk(p)) accept.add(p.id);
        const applied: string[] = [];
        const declined: string[] = [];
        const stale: string[] = [];
        items = items.map((p) => {
          if (accept.has(p.id)) {
            if (p.state !== 'proposed' || p.kind === 'stays') return p;
            if (p.safety && who.role !== 'owner') return p;
            applied.push(p.id);
            if (p.kind === 'dashboard') options.saveDashboard?.(p.payload.dashboard);
            return { ...p, state: 'accepted' };
          }
          if (decline.has(p.id) && p.state === 'proposed') {
            declined.push(p.id);
            return { ...p, state: 'declined' };
          }
          if (p.state === 'stale' && (accept.has(p.id) || decline.has(p.id))) stale.push(p.id);
          return p;
        });
        return { ok: true, output: { applied, declined, stale } };
      }
    }
  };

  return {
    answer(call, input, who) {
      if (!CALLS.includes(call)) return undefined;
      return answer(call, input, who);
    },
  };
}
