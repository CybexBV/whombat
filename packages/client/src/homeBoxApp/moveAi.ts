/**
 * The AI move from Home Assistant in the apps (Home API 2.14, `move-ai.ts`; docs/decisions/home.md, the design in
 * `docs/design-handoff/home-dashboards/`, screens `move` to `move-ready`): “Let Home sort it out” is step 3 of the move,
 * between Bring in and Rooms and devices. What its screens say, from `move.ai` and `move.ai.proposals`: what the AI may
 * look at and what goes to it, its fixed steps while it works, and “What Home decided”, each suggestion with its reason,
 * evidence and confidence. Pure and shared by the web and the phone; the pages bring their own reads and buttons.
 */
import {
  type DashboardsList,
  HOME_MOVE_AI_MINOR,
  type HomeApiVersion,
  type HomeRole,
  MIGRATION_STEPS,
  type MigrationStep,
  MOVE_AI_STEPS,
  type MoveAi,
  type MoveAiCannot,
  type MoveAiDecided,
  type MoveAiPart,
  type MoveAiProblem,
  type MoveAiProposals,
  type MoveAiStep,
  type Proposal,
  type ProposalKind,
  proposalSafeForBulk,
} from '@whombat/home-api/v2';
import { formatHomeCount } from '../homeBox/views';
import { type HomeViewOptions, homeClock } from '../homeBox/when';
import { homeDashboardWords } from './dashboards';
import { type HomeMoveAiNames, type HomeProposalDoes, homeProposalDoes } from './moveAiDoes';
import { fillWords, homeMigrateWords } from './words';

type Vars = Record<string, string | number>;
const fill = (text: string, vars: Vars) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const words = (o: HomeViewOptions) => homeMigrateWords(o.locale).ai;

/* Who, which version, where ------------------------------------------------------------------------------------- */

/** Whether a Home box offers the AI move: Home API 2 from the minor that brought it. */
export function homeMoveAiSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_MOVE_AI_MINOR;
}

/** Whether this person sees the AI move: owners and admins, on a Home box that has it. */
export function homeMoveAiShown(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  role: HomeRole | null | undefined,
): boolean {
  return homeMoveAiSpoken(api) && (role === 'owner' || role === 'admin');
}

/** A step of the move as the apps show it: the Home box's four, and Sort it out between Bring in and Rooms. */
export type HomeMigrateFlowStep = MigrationStep | 'sort';

/** The move's steps as the stepper shows them: five with the AI move, else the Home box's four. */
export function homeMigrateFlowSteps(withSort: boolean): HomeMigrateFlowStep[] {
  if (!withSort) return [...MIGRATION_STEPS];
  const [ha, bring, ...rest] = MIGRATION_STEPS;
  return [ha, bring, 'sort', ...rest] as HomeMigrateFlowStep[];
}

/* Before it starts ---------------------------------------------------------------------------------------------- */

/** What the parts' lines count: Bring in's open questions, Home Assistant's dashboards, the automations it runs. */
export interface HomeMoveAiFacts {
  /** Bring in's open questions; null while unknown. */
  open?: number | null;
  /** Home Assistant's dashboards and the custom cards in them; null while unknown. */
  dashboards?: { count: number; cards: number } | null;
  /** Home Assistant's automations Home hasn't taken over; null while unknown. */
  automations?: number | null;
  /** Who signed the AI in (the owner), by name; null while unknown. */
  owner?: string | null;
  /** The move is past Rooms and devices (Shadow, or choosing): Skip goes back to where it stands. */
  after?: boolean;
}

export interface HomeMoveAiPartView {
  part: MoveAiPart;
  label: string;
  sub: string;
}

/** Why it can't start now, and whether the way out is in Settings. */
export interface HomeMoveAiOffView {
  why: MoveAiCannot;
  title: string;
  text: string | null;
  settings: boolean;
}

export interface HomeMoveAiStartView {
  title: string;
  lead: string;
  what: string;
  whatSub: string;
  parts: HomeMoveAiPartView[];
  sent: string;
  sentSub: string;
  yesLabel: string;
  noLabel: string;
  yes: string[];
  no: string[];
  /** Which AI and who signed it in; null while none is. */
  who: string | null;
  off: HomeMoveAiOffView | null;
  start: string;
  skip: string;
  time: string;
  offGo: string;
}

const SENT_LINES = [
  ['names', 'yes1'],
  ['automations', 'yes2'],
  ['scenes', 'yes2'],
  ['dashboards', 'yes3'],
] as const;
const NEVER_LINES = [
  ['passwords', 'no1'],
  ['tokens', 'no1'],
  ['addresses', 'no2'],
  ['locations', 'no3'],
  ['history', 'no4'],
] as const;

/** Lines in order, each once, for what the disclosure names. */
function lines<K extends string, L extends string>(
  given: readonly string[],
  map: readonly (readonly [K, L])[],
): L[] {
  const out: L[] = [];
  for (const [what, line] of map) if (given.includes(what) && !out.includes(line)) out.push(line);
  return out;
}

/** Why the AI move can't start, in words: a title and the way out. */
export function homeMoveAiOff(why: MoveAiCannot, o: HomeViewOptions = {}): HomeMoveAiOffView {
  const w = words(o).off;
  switch (why) {
    case 'learning_off':
      return { why, title: w.learning_off, text: w.learning_offText, settings: true };
    case 'signed_out':
      return { why, title: w.signed_out, text: w.signed_outText, settings: true };
    default:
      return { why, title: w[why], text: null, settings: false };
  }
}

export function homeMoveAiStartView(
  ai: Pick<MoveAi, 'can' | 'disclosure'>,
  facts: HomeMoveAiFacts = {},
  o: HomeViewOptions = {},
): HomeMoveAiStartView {
  const w = words(o);
  const count = (n: number) => formatHomeCount(n, o.locale);
  const dash = facts.dashboards;
  const parts: HomeMoveAiPartView[] = [
    {
      part: 'answers',
      label: w.answers,
      sub: facts.open != null ? fill(w.answersSub, { count: count(facts.open) }) : w.answersSubNone,
    },
    {
      part: 'dashboards',
      label: w.dashboards,
      sub: dash
        ? fill(w.dashboardsSub, { count: count(dash.count), cards: count(dash.cards) })
        : w.dashboardsSubNone,
    },
    {
      part: 'automations',
      label: w.automations,
      sub:
        facts.automations != null
          ? fill(w.automationsSub, { count: count(facts.automations) })
          : w.automationsSubNone,
    },
  ];
  const d = ai.disclosure;
  return {
    title: w.title,
    lead: w.lead,
    what: w.what,
    whatSub: w.whatSub,
    parts,
    sent: w.sent,
    sentSub: w.sentSub,
    yesLabel: w.yes,
    noLabel: w.no,
    yes: lines(d.sends, SENT_LINES).map((k) => w[k]),
    no: lines(d.never, NEVER_LINES).map((k) => w[k]),
    who: d.to ? (facts.owner ? fill(w.who, { who: facts.owner }) : w.whoOwner) : null,
    off: ai.can.start ? null : homeMoveAiOff(ai.can.why ?? 'busy', o),
    start: w.start,
    skip: facts.after ? w.notNow : w.skip,
    time: w.time,
    offGo: w.offGo,
  };
}

/** The parts Start sends: those ticked, in the contract's order. */
export function homeMoveAiParts(ticked: ReadonlySet<MoveAiPart>): MoveAiPart[] {
  return (['answers', 'dashboards', 'automations'] as const).filter((p) => ticked.has(p));
}

/* While it works ------------------------------------------------------------------------------------------------ */

export interface HomeMoveAiStepView {
  step: Exclude<MoveAiStep, 'ready'>;
  label: string;
  sub: string | null;
  state: 'done' | 'now' | 'wait' | 'skipped';
}

export interface HomeMoveAiRunningView {
  title: string;
  lead: string;
  steps: HomeMoveAiStepView[];
  cancel: string;
  time: string;
}

/** Which part each of the middle steps works on; reading and checking are always done. */
const STEP_PART: Partial<Record<MoveAiStep, MoveAiPart>> = {
  rooms: 'answers',
  dashboards: 'dashboards',
  automations: 'automations',
};

export function homeMoveAiRunningView(
  run: NonNullable<MoveAi['run']>,
  o: HomeViewOptions = {},
): HomeMoveAiRunningView {
  const w = words(o);
  const at = MOVE_AI_STEPS.indexOf(run.step);
  const done: Partial<Record<MoveAiStep, string>> = {
    rooms: w.st.answersDone(run.counts.answers),
    dashboards: w.st.dashboardsDone(run.counts.dashboards),
    automations: w.st.rulesDone(run.counts.rules),
  };
  const steps: HomeMoveAiStepView[] = MOVE_AI_STEPS.filter(
    (s): s is Exclude<MoveAiStep, 'ready'> => s !== 'ready',
  ).map((step, i) => {
    const part = STEP_PART[step];
    if (part && !run.parts.includes(part))
      return { step, label: w.st[step], sub: w.st.notAsked, state: 'skipped' };
    const state = i < at ? 'done' : i === at ? 'now' : 'wait';
    const sub = step === 'checking' ? w.st.checkingSub : state === 'done' ? (done[step] ?? null) : null;
    return { step, label: w.st[step], sub, state };
  });
  return {
    title: w.workTitle,
    lead: fill(w.workLead, { time: homeClock(run.started, o) }),
    steps,
    cancel: w.cancel,
    time: w.time,
  };
}

/** Why the last run ended without being ready, in words; null when it didn't. */
export function homeMoveAiEndNote(
  ai: Pick<MoveAi, 'state' | 'problem'>,
  o: HomeViewOptions = {},
): { tone: 'warn' | 'plain'; title: string; text: string | null } | null {
  const w = words(o);
  if (ai.state === 'cancelled') return { tone: 'plain', title: w.cancelled, text: null };
  if (ai.state === 'failed')
    return {
      tone: 'warn',
      title: w.failed,
      text: ai.problem ? w.problem[ai.problem as MoveAiProblem] : null,
    };
  return null;
}

/** A refusal of the AI move's calls, in words: why it can't start, it had stopped, or anything else. */
export function homeMoveAiProblemText(error: unknown, o: HomeViewOptions = {}): string {
  const w = words(o);
  const e = (error as { error?: { code?: string; problem?: string } } | null)?.error;
  if (e?.code === 'move_ai' && e.problem) {
    if (e.problem === 'not_running') return w.notRunning;
    return homeMoveAiOff(e.problem as MoveAiCannot, o).title;
  }
  return w.decideFailed;
}

/**
 * A refusal of `move.ai.decide` in words. The Home box takes a safety suggestion only on its own call: one that
 * accepted it with anything else is refused, and so is an admin's, which is the owner's to accept.
 */
export function homeMoveAiDecideProblem(
  error: unknown,
  input: { accept?: readonly string[]; acceptAllSafe?: boolean },
  items: readonly Pick<Proposal, 'id' | 'safety'>[],
  o: HomeViewOptions = {},
): string {
  const w = words(o);
  const code = (error as { error?: { code?: string } } | null)?.error?.code;
  const accept = new Set(input.accept ?? []);
  const safety = items.some((p) => p.safety && accept.has(p.id));
  const together = accept.size + (input.acceptAllSafe ? 1 : 0) > 1;
  if (safety && code === 'not_allowed' && !together) return w.ownerOnly;
  if (safety && (code === 'not_allowed' || code === 'invalid_input')) return w.safetyAlone;
  return homeMoveAiProblemText(error, o);
}

/* What Home decided --------------------------------------------------------------------------------------------- */

export type HomeProposalTone = 'ok' | 'plain' | 'warn';

export interface HomeProposalView {
  id: string;
  kind: ProposalKind;
  says: string;
  why: string;
  evidence: { kind: string; ref: string; says: string }[];
  confidence: { tone: HomeProposalTone; label: string };
  /** The Safety chip; null when it isn't about safety. */
  safety: string | null;
  state: Proposal['state'];
  /** Accepted or Declined, as a chip; null while it waits. */
  chip: { tone: HomeProposalTone; label: string } | null;
  /** Not sure, on an answer: it stays a question. */
  lowNote: string | null;
  /**
   * What its buttons are: Decline and Accept (`decide`, Accept the primary one for safety), only a line why not
   * (`owner_only`, `stale`), or nothing (decided, or what stays).
   */
  act: 'decide' | 'owner_only' | 'stale' | 'none';
  /** The line instead of buttons. */
  note: string | null;
  primary: boolean;
  /** What stays in Home Assistant: its automation and why, the row's two lines. */
  stays: { automation: string; reason: string } | null;
  /** What it does as Home would apply it, beside the AI's sentence; null for what stays. */
  does: HomeProposalDoes | null;
  /**
   * An accepted dashboard: “Make it my start”, or that it is the person's start already; null otherwise or while the
   * dashboards aren't read. Only ever the person's own start: nobody else's Home changes.
   */
  start: { id: string; now: boolean; label: string } | null;
  /** An accepted dashboard: “Open it”, the dashboard it saved; null otherwise. */
  open: { id: string; label: string } | null;
  /**
   * A suggestion Home counts as a safety item since it was made (Home API 2.16 said so when it was accepted): why it
   * waits, in plain words; null otherwise.
   */
  safetyNow: string | null;
}

/** What the review's cards name things by, the person's dashboards for Make it my start, and what deciding told. */
export interface HomeMoveAiViewOptions extends HomeViewOptions {
  names?: HomeMoveAiNames;
  dashboards?: Pick<DashboardsList, 'dashboards' | 'start'> | null;
  outcomes?: HomeMoveAiOutcomes | null;
}

/**
 * What `move.ai.decide` told the app (Home API 2.16), kept while the app runs: the dashboard each accepted dashboard
 * suggestion saved, by suggestion, and the suggestions Home counts as safety items now, which wait for the owner's own
 * accept. The list of suggestions says neither.
 */
export interface HomeMoveAiOutcomes {
  dashboards: Readonly<Record<string, string>>;
  safety: readonly string[];
}

export const HOME_MOVE_AI_NO_OUTCOMES: HomeMoveAiOutcomes = { dashboards: {}, safety: [] };

/** The outcomes with a new answer in: its saved dashboards, and its safety items; one it decided waits no longer. */
export function homeMoveAiOutcomesWith(
  before: HomeMoveAiOutcomes,
  out: Pick<MoveAiDecided, 'applied' | 'declined' | 'stale' | 'dashboards' | 'safety'>,
): HomeMoveAiOutcomes {
  if (!out.dashboards?.length && !out.safety?.length && before.safety.length === 0) return before;
  const dashboards = { ...before.dashboards };
  for (const d of out.dashboards ?? []) dashboards[d.proposal] = d.dashboard;
  const decided = new Set([...out.applied, ...out.declined, ...out.stale]);
  const safety = [...new Set([...before.safety.filter((id) => !decided.has(id)), ...(out.safety ?? [])])];
  return { dashboards, safety };
}

/**
 * Whether a decision told that Home counts a suggestion as a safety item now, while the suggestion still waits. Kept by
 * its id: once the list is read again the Home box marks it `safety` itself, and its card still says why it waits.
 */
function safetyNowOf(p: Pick<Proposal, 'id' | 'state'>, o: HomeMoveAiViewOptions): boolean {
  return p.state === 'proposed' && (o.outcomes?.safety.includes(p.id) ?? false);
}

/** The suggestions as Home has them now: one it said is a safety item now is one, for the cards and Accept all. */
function withSafetyNow(items: readonly Proposal[], o: HomeMoveAiViewOptions): readonly Proposal[] {
  if (!o.outcomes?.safety.length) return items;
  return items.map((p) => (!p.safety && safetyNowOf(p, o) ? ({ ...p, safety: true } as Proposal) : p));
}

/**
 * What a decision said beside what it decided, for a toast: the suggestions that are safety items now and wait, for
 * the owner to accept each on its own, or for an admin that only the owner can. Null when there are none.
 */
export function homeMoveAiDecidedNote(
  out: Pick<MoveAiDecided, 'safety'>,
  role: HomeRole | null | undefined,
  o: HomeViewOptions = {},
): string | null {
  const n = out.safety?.length ?? 0;
  if (n === 0) return null;
  const w = words(o);
  return (role === 'owner' ? w.safetyNowDone : w.safetyNowDoneOwner)(n, { count: n });
}

/**
 * The dashboard an accepted suggestion saved: the newest one Home's AI made with the suggestion's name. The decision's
 * answer names only suggestions, so the list is where the saved dashboard is found.
 */
export function homeMoveAiDashboardOf(
  p: Proposal,
  list: Pick<DashboardsList, 'dashboards'> | null | undefined,
): string | null {
  if (p.kind !== 'dashboard' || p.state !== 'accepted' || !list) return null;
  const name = p.payload.dashboard.name;
  const made = list.dashboards
    .filter((d) => d.madeBy === 'ai' && d.name === name)
    .sort((a, b) => b.changed.localeCompare(a.changed));
  return made[0]?.id ?? null;
}

export type HomeMoveAiEntry =
  | { type: 'one'; item: HomeProposalView }
  | {
      type: 'group';
      key: string;
      /** `Good night · 2 of Home’s automations take over together`, the name apart. */
      name: string;
      after: string;
      /** Accept both: every one still proposed and none about safety (each of those on its own call); null otherwise. */
      accept: { label: string; ids: string[] } | null;
      /** Why there is no Accept both: a safety rule is in the group, accepted one at a time; null otherwise. */
      note: string | null;
      items: HomeProposalView[];
    };

export interface HomeMoveAiGroupView {
  kind: ProposalKind;
  title: string;
  sub: string;
  entries: HomeMoveAiEntry[];
  /** Suggestions hidden under “n more”; 0 when all show. */
  more: number;
  moreLabel: string | null;
}

export interface HomeMoveAiReadyView {
  title: string;
  sub: string;
  tiles: { key: 'safe' | 'look' | 'unsure' | 'stays'; label: string; value: string; sub: string }[];
  acceptAll: { label: string; count: number };
  /** Decline the rest: what Accept all wouldn't take, still proposed; for an admin, never a safety one. */
  declineRest: { label: string; ids: string[] };
  again: string;
  /** A suggestion's two buttons. */
  accept: string;
  decline: string;
  groups: HomeMoveAiGroupView[];
  /** Nothing to show. */
  none: string | null;
  /** The list went on past the most pages the app reads: says that more aren't shown; null otherwise. */
  cut: string | null;
  next: string;
  footNote: string;
}

const CONFIDENCE_TONE = { high: 'ok', medium: 'plain', low: 'warn' } as const;
const KIND_ORDER: ProposalKind[] = ['answer', 'dashboard', 'rule', 'stays'];
/** How many entries a group shows before “n more”. */
export const HOME_MOVE_AI_SHOWN = 4;

export function homeProposalView(
  p: Proposal,
  role: HomeRole | null | undefined,
  o: HomeMoveAiViewOptions = {},
): HomeProposalView {
  const w = words(o);
  const owner = role === 'owner';
  const stays = p.kind === 'stays';
  const now = safetyNowOf(p, o);
  const safe = p.safety || now;
  const act: HomeProposalView['act'] =
    stays || p.state === 'accepted' || p.state === 'declined'
      ? 'none'
      : p.state === 'stale'
        ? 'stale'
        : safe && !owner
          ? 'owner_only'
          : 'decide';
  const made = madeOf(p, o);
  return {
    id: p.id,
    kind: p.kind,
    says: p.says,
    why: p.why,
    evidence: p.evidence.map((e) => ({ kind: w.evKinds[e.kind], ref: e.ref, says: e.says })),
    confidence: { tone: CONFIDENCE_TONE[p.confidence], label: w[p.confidence] },
    safety: safe ? w.safety : null,
    state: p.state,
    chip:
      stays || p.state === 'proposed' || p.state === 'stale'
        ? null
        : p.state === 'accepted'
          ? { tone: 'ok', label: w.accepted }
          : { tone: 'plain', label: w.declined },
    lowNote: p.kind === 'answer' && p.confidence === 'low' && p.state === 'proposed' ? w.lowNote : null,
    act,
    note: act === 'owner_only' ? w.ownerOnly : act === 'stale' ? w.stale : null,
    primary: safe && act === 'decide',
    stays: p.kind === 'stays' ? { automation: p.payload.automation, reason: p.payload.reason } : null,
    does: homeProposalDoes(p, o.names, o),
    start: made ? startOf(made, o) : null,
    open: made ? { id: made, label: w.openIt } : null,
    safetyNow: now ? (owner ? w.safetyNow : w.safetyNowOwner) : null,
  };
}

/**
 * The dashboard an accepted dashboard suggestion saved, while the person's list still has it: the one `move.ai.decide`
 * named (Home API 2.16), else the newest Home's AI made with its name (a Home box below 2.16, or an accept made before
 * the app started). Null while the list isn't read.
 */
function madeOf(p: Proposal, o: HomeMoveAiViewOptions): string | null {
  if (p.kind !== 'dashboard' || p.state !== 'accepted' || !o.dashboards) return null;
  const named = o.outcomes?.dashboards[p.id];
  if (named) return o.dashboards.dashboards.some((d) => d.id === named) ? named : null;
  return homeMoveAiDashboardOf(p, o.dashboards);
}

function startOf(id: string, o: HomeMoveAiViewOptions): HomeProposalView['start'] {
  if (!o.dashboards) return null;
  const now = o.dashboards.start === id;
  const m = homeDashboardWords(o.locale).manage;
  return { id, now, label: now ? m.yourStart : m.makeStart };
}

function groupTitles(kind: ProposalKind, o: HomeViewOptions): { title: string; sub: string } {
  const g = words(o).g;
  switch (kind) {
    case 'answer':
      return { title: g.answers, sub: g.answersSub };
    case 'dashboard':
      return { title: g.dashboards, sub: g.dashboardsSub };
    case 'rule':
      return { title: g.rules, sub: g.rulesSub };
    default:
      return { title: g.stays, sub: g.staysSub };
  }
}

/**
 * The box a rule goes in: its Home Assistant automation's, while nobody has decided it. Only the newest run has
 * suggestions nobody decided (a new run replaces what earlier ones left open), so a box never takes in an earlier run's
 * accepted or declined rule for the same automation, which would hide the newest run's Accept both.
 */
const boxOf = (p: Proposal): string | null =>
  p.group && (p.state === 'proposed' || p.state === 'stale') ? p.group : null;

/** A kind's entries: rules from one Home Assistant automation in one box, where it first comes; the rest one by one. */
function entriesOf(
  items: readonly Proposal[],
  role: HomeRole | null | undefined,
  o: HomeMoveAiViewOptions,
): HomeMoveAiEntry[] {
  const w = words(o);
  const byGroup = new Map<string, Proposal[]>();
  for (const p of items) {
    const box = boxOf(p);
    if (box) byGroup.set(box, [...(byGroup.get(box) ?? []), p]);
  }
  const out: HomeMoveAiEntry[] = [];
  const seen = new Set<string>();
  for (const p of items) {
    const box = boxOf(p);
    const members = box ? (byGroup.get(box) ?? []) : [];
    if (!box || members.length < 2) {
      out.push({ type: 'one', item: homeProposalView(p, role, o) });
      continue;
    }
    if (seen.has(box)) continue;
    seen.add(box);
    const all = members.every((m) => m.state === 'proposed');
    // A safety rule is accepted on its own call, by the owner: never together with its group.
    const safety = members.some((m) => m.safety);
    const together = fill(w.together, { name: '\u0000', count: members.length });
    const [, after = ''] = together.split('\u0000');
    out.push({
      type: 'group',
      key: box,
      name: p.subject,
      after,
      accept:
        all && !safety
          ? {
              label: members.length === 2 ? w.acceptBoth : fill(w.acceptGroup, { count: members.length }),
              ids: members.map((m) => m.id),
            }
          : null,
      note: all && safety ? w.oneByOne : null,
      items: members.map((m) => homeProposalView(m, role, o)),
    });
  }
  return out;
}

const entrySize = (e: HomeMoveAiEntry) => (e.type === 'one' ? 1 : e.items.length);

export function homeMoveAiReadyView(
  ai: Pick<MoveAi, 'run'>,
  proposals: Pick<MoveAiProposals, 'counts'> & { items: readonly Proposal[]; cut?: boolean },
  role: HomeRole | null | undefined,
  // `after`: the move is past Rooms and devices (Shadow, or choosing), so Continue goes back to where it stands.
  o: HomeMoveAiViewOptions & { open?: ReadonlySet<ProposalKind>; after?: boolean } = {},
): HomeMoveAiReadyView {
  const w = words(o);
  const items = withSafetyNow(proposals.items, o);
  const count = (n: number) => formatHomeCount(n, o.locale);
  const proposed = items.filter((p) => p.state === 'proposed' && p.kind !== 'stays');
  const look = proposed.filter((p) => p.safety).length;
  const unsure = proposed.filter((p) => !p.safety && p.confidence === 'low').length;
  const stays = items.filter((p) => p.kind === 'stays').length;
  // Accept all no longer takes what Home said is a safety item now, while the list read before still counts it (a list
  // read since marks it a safety item and leaves it out of `safe` itself).
  const nowSafety = proposals.items.filter((p) => safetyNowOf(p, o) && proposalSafeForBulk(p)).length;
  const safe = Math.max(0, proposals.counts.safe - nowSafety);
  const owner = role === 'owner';
  const groups: HomeMoveAiGroupView[] = [];
  for (const kind of KIND_ORDER) {
    const these = items.filter((p) => p.kind === kind);
    if (!these.length) continue;
    const entries = entriesOf(these, role, o);
    const openAll = o.open?.has(kind) ?? false;
    const shown = openAll ? entries : entries.slice(0, HOME_MOVE_AI_SHOWN);
    const more = these.length - shown.reduce((n, e) => n + entrySize(e), 0);
    const t = groupTitles(kind, o);
    groups.push({
      kind,
      title: `${t.title} · ${count(these.length)}`,
      sub: t.sub,
      entries: shown,
      more,
      moreLabel: more > 0 ? fill(w.moreN, { count: count(more) }) : null,
    });
  }
  const ended = ai.run?.ended ?? null;
  return {
    title: w.readyTitle,
    sub: w.readySub(items.length, { time: ended ? homeClock(ended, o) : '' }),
    tiles: [
      { key: 'safe', label: w.safe, value: count(safe), sub: w.safeSub },
      { key: 'look', label: w.look, value: count(look), sub: w.lookSub },
      { key: 'unsure', label: w.unsure, value: count(unsure), sub: w.unsureSub },
      { key: 'stays', label: w.stays, value: count(stays), sub: w.staysSub },
    ],
    acceptAll: { label: fill(w.acceptAll, { count: count(safe) }), count: safe },
    declineRest: {
      label: w.declineAll,
      ids: proposed.filter((p) => !proposalSafeForBulk(p) && (owner || !p.safety)).map((p) => p.id),
    },
    again: w.again,
    accept: w.accept,
    decline: w.decline,
    groups,
    none: items.length === 0 ? w.none : null,
    cut: proposals.cut ? w.cut : null,
    next: o.after ? w.backToMove : w.next,
    footNote: w.footNote,
  };
}

/** Which screen of Sort it out shows: before it starts, while it works, or what it decided. */
export type HomeMoveAiScreen = 'start' | 'running' | 'ready';

/**
 * The screen for the AI move as it stands: running while a run goes; what it decided once a run made suggestions (a
 * stopped or failed one keeps those it made); otherwise before it starts. `again`: Try again was pressed, so the person
 * sees what goes to the AI once more before a new run.
 */
export function homeMoveAiScreen(
  ai: Pick<MoveAi, 'state' | 'run'>,
  made: number,
  again = false,
): HomeMoveAiScreen {
  if (ai.state === 'running') return 'running';
  if (again || ai.state === 'idle' || !ai.run) return 'start';
  if (ai.state === 'ready') return 'ready';
  return made > 0 ? 'ready' : 'start';
}

/** The notice when a run is ready, with its button. */
export function homeMoveAiDoneNotice(o: HomeViewOptions = {}): { text: string; open: string } {
  const w = words(o);
  return { text: w.done, open: w.doneOpen };
}

/**
 * Whether Rooms and devices points back to what Home decided: a run is ready and a suggestion waits for a person's
 * Accept or Decline. What stays in Home Assistant has no buttons, so it never waits.
 */
export function homeMoveAiWaiting(
  ai: Pick<MoveAi, 'state'> | null | undefined,
  proposals: { items: readonly Pick<Proposal, 'kind' | 'state'>[] } | null | undefined,
): boolean {
  return (
    !!ai &&
    ai.state === 'ready' &&
    !!proposals?.items.some((p) => p.state === 'proposed' && p.kind !== 'stays')
  );
}

/** The line that leads to Sort it out once the move is past it: how far a run is, what waits, or the offer. */
export interface HomeMoveAiOffer {
  key: 'running' | 'ready' | 'offer';
  text: string;
  open: string;
}

/**
 * Shadow's line for owners and admins, where the move's steps no longer lead to Sort it out: a run going, a run whose
 * suggestions wait for a person, or that the AI can still copy what Bring in couldn't. Null while it isn't read yet.
 */
export function homeMoveAiOffer(
  ai: Pick<MoveAi, 'state'> | null | undefined,
  proposals: { items: readonly Pick<Proposal, 'kind' | 'state'>[] } | null | undefined,
  o: HomeViewOptions = {},
): HomeMoveAiOffer | null {
  if (!ai) return null;
  const w = words(o);
  if (ai.state === 'running') return { key: 'running', text: w.workTitle, open: w.workOpen };
  if (homeMoveAiWaiting(ai, proposals)) return { key: 'ready', text: w.done, open: w.doneOpen };
  return { key: 'offer', text: w.offer, open: w.title };
}
