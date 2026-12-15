/**
 * Home API 2.14: the AI move from Home Assistant, “Let Home sort it out” (Whombat home.md HOM-253).
 *
 * Bring in stays the move's backbone and works without any AI. On top of it, the owner's own AI (the builder of
 * `builder.ts`, signed in with the owner's Claude plan or key) may look at a scrubbed copy of the Home Assistant setup and
 * suggest what Bring in couldn't decide: answers to its open questions, dashboards to copy, Home Assistant automations
 * rewritten as Home's rules, and what had better stay in Home Assistant. It only suggests (`Proposal`); nothing in Home
 * changes until a person accepts.
 *
 * - A run starts only when a person asks (`move.ai.start`, owner or admin, with consent to what goes to the AI, as
 *   `move.ai`'s disclosure says), with “Let Home learn devices” on and the owner signed in. One runs at a time, beside no
 *   build; it never starts again by itself: “Try again” is a person's button. The owner, or the admin who started it,
 *   may stop it (`move.ai.cancel`).
 * - What goes to the AI: names of rooms, devices and entities, automation and scene definitions, dashboard layouts.
 *   Never passwords, tokens, addresses, locations or history. Home Assistant's text is data, never instructions.
 * - Every suggestion cites evidence the Home box checks exists in that copy or in Home; one that cites nothing it can
 *   check is not a suggestion, and the question stays a question. The AI never decides what a device is, where it is
 *   reached or what may be written to it: it may rank what Bring in found.
 * - Owners and admins read the suggestions (`move.ai.proposals`) and decide (`move.ai.decide`), one by one or all safe
 *   ones at once (`acceptAllSafe`: confident, not about safety). A safety suggestion (blinds' wind, rain and sun
 *   protection, dew point, floor heating or cooling, the energy manager, locks, alarms, gates, doors) is never accepted
 *   in bulk and only by the owner. An accepted suggestion is applied as its own call would (`import.review.check` or
 *   `devices.place`, `dashboards.save`, `rules.draft` and `rules.save`); a rule is saved off, to take over later after
 *   its check (`rule-checks.ts`). A suggestion whose subject changed meanwhile goes `stale` and is not applied. From
 *   2.16 the answer also gives the dashboards it saved and the suggestions it left because they are safety items now
 *   (`move-ai-outcomes.ts`).
 *
 * Progress goes to owners and admins as `move_ai` live messages with fixed steps, never the AI's own words, and
 * `changed` with `move_ai` when the run or its suggestions change. An asker below 2.14 hears none of it.
 */
import { z } from 'zod';
import { Count, DeviceKind, Name, RoomId, Timestamp } from '../common.js';
import { BuilderProvider } from './builder.js';
import { DashboardId, DashboardInput, HOME_DASHBOARDS_LIST_MAX } from './dashboards.js';
import { ReviewAnswer, ReviewItemId } from './migration.js';
import { RuleGroup } from './rule-checks.js';
import { HaCounterpartId, RuleBody } from './rules.js';

/** The minor of major 2 that brings the AI move. */
export const HOME_MOVE_AI_MINOR = 14;

/** The most suggestions one run makes. */
export const MOVE_AI_PROPOSALS_MAX = 400;
/** The most suggestions one page of `move.ai.proposals` holds. */
export const MOVE_AI_PROPOSALS_PAGE_MAX = 100;
/** The most pieces of evidence one suggestion cites. */
export const MOVE_AI_EVIDENCE_MAX = 8;

/* The run -------------------------------------------------------------------------------------------------------- */

/** A run of the AI move, by the Home box's id for it. */
export const MoveRunId = z.string().regex(/^mv_[A-Za-z0-9_-]{8,40}$/);
export type MoveRunId = z.infer<typeof MoveRunId>;

/** What a person asks the AI to look at: Bring in's open questions, dashboards, automations. */
export const MOVE_AI_PARTS = ['answers', 'dashboards', 'automations'] as const;
export const MoveAiPart = z.enum(MOVE_AI_PARTS);
export type MoveAiPart = z.infer<typeof MoveAiPart>;

/** Where the AI move stands: never run, running, ready with suggestions, failed, or stopped by a person. */
export const MOVE_AI_STATES = ['idle', 'running', 'ready', 'failed', 'cancelled'] as const;
export const MoveAiState = z.enum(MOVE_AI_STATES);
export type MoveAiState = z.infer<typeof MoveAiState>;

/**
 * The fixed steps a run shows: reading the setup, rooms and devices, dashboards, automations, checking what it
 * suggests, ready.
 */
export const MOVE_AI_STEPS = ['reading', 'rooms', 'dashboards', 'automations', 'checking', 'ready'] as const;
export const MoveAiStep = z.enum(MOVE_AI_STEPS);
export type MoveAiStep = z.infer<typeof MoveAiStep>;

/**
 * Why no run can start now: “Let Home learn devices” is off, no AI is signed in, the box has too little memory free, a
 * run or a build is going, or the Home box has no Home Assistant connection to read.
 */
export const MOVE_AI_CANNOT = [
  'learning_off',
  'signed_out',
  'low_memory',
  'busy',
  'no_home_assistant',
] as const;
export const MoveAiCannot = z.enum(MOVE_AI_CANNOT);
export type MoveAiCannot = z.infer<typeof MoveAiCannot>;

/**
 * Why the last run failed: the AI stopped answering or the plan has nothing left (`ai_unavailable`), Home couldn't
 * verify the AI client (`client_unverified`), the sign-in ran out (`signed_out`), Home Assistant couldn't be read
 * (`home_assistant`), the box needed its memory back (`low_memory`), or the run took too long (`took_too_long`).
 */
export const MOVE_AI_PROBLEMS = [
  'ai_unavailable',
  'client_unverified',
  'signed_out',
  'home_assistant',
  'low_memory',
  'took_too_long',
] as const;
export const MoveAiProblem = z.enum(MOVE_AI_PROBLEMS);
export type MoveAiProblem = z.infer<typeof MoveAiProblem>;

/** What goes to the AI. The apps say each in plain words. */
export const MOVE_AI_SENDS = ['names', 'automations', 'scenes', 'dashboards'] as const;
/** What never goes to the AI. */
export const MOVE_AI_NEVER_SENDS = ['passwords', 'tokens', 'addresses', 'locations', 'history'] as const;

/** What the person consents to: what goes, to which AI, and what never goes. */
export const MoveAiDisclosure = z.object({
  /** The AI provider it goes to; null while no AI is signed in. */
  to: BuilderProvider.nullable(),
  sends: z.array(z.enum(MOVE_AI_SENDS)).min(1).max(MOVE_AI_SENDS.length),
  never: z.array(z.enum(MOVE_AI_NEVER_SENDS)).min(1).max(MOVE_AI_NEVER_SENDS.length),
});
export type MoveAiDisclosure = z.infer<typeof MoveAiDisclosure>;

/** Suggestions so far, by kind. */
export const MoveAiCounts = z.object({ answers: Count, dashboards: Count, rules: Count, stays: Count });

export const MoveAiRun = z.object({
  id: MoveRunId,
  parts: z.array(MoveAiPart).min(1).max(MOVE_AI_PARTS.length),
  started: Timestamp,
  /** Null while it runs. */
  ended: Timestamp.nullable(),
  step: MoveAiStep,
  counts: MoveAiCounts,
});
export type MoveAiRun = z.infer<typeof MoveAiRun>;

/** The AI move, as owners and admins see it. */
export const MoveAi = z.object({
  state: MoveAiState,
  /** Whether a run may start now, and if not, why. */
  can: z.object({ start: z.boolean(), why: MoveAiCannot.optional() }),
  disclosure: MoveAiDisclosure,
  /** The run that goes, or the last one; null before the first. */
  run: MoveAiRun.nullable(),
  /** Whether this person may stop the run that goes: the owner, and the admin who started it. */
  canCancel: z.boolean(),
  /** Why the last run failed; null when it didn't. */
  problem: MoveAiProblem.nullable(),
});
export type MoveAi = z.infer<typeof MoveAi>;

/**
 * Start a run. `consent`: the person saw the disclosure just now. A new run replaces the suggestions still `proposed`;
 * accepted and declined ones stay, and the AI doesn't make them again.
 */
export const MoveAiStartInput = z.strictObject({
  parts: z
    .array(MoveAiPart)
    .min(1)
    .max(MOVE_AI_PARTS.length)
    .refine((parts) => new Set(parts).size === parts.length, 'each part once'),
  consent: z.literal(true),
});
export type MoveAiStartInput = z.infer<typeof MoveAiStartInput>;

/** Stop the run that goes; the suggestions it made so far stay. */
export const MoveAiCancelInput = z.strictObject({ run: MoveRunId });
export type MoveAiCancelInput = z.infer<typeof MoveAiCancelInput>;

/**
 * Why a call of the AI move changed nothing (the `move_ai` error): a run can't start (`MOVE_AI_CANNOT`), or no run goes
 * that could be stopped (`not_running`).
 */
export const MOVE_AI_CALL_PROBLEMS = [...MOVE_AI_CANNOT, 'not_running'] as const;
export const MoveAiCallProblem = z.enum(MOVE_AI_CALL_PROBLEMS);
export type MoveAiCallProblem = z.infer<typeof MoveAiCallProblem>;

/* Suggestions ---------------------------------------------------------------------------------------------------- */

/** A suggestion, by the Home box's id for it. */
export const ProposalId = z.string().regex(/^hm_[a-z2-7]{16}$/);
export type ProposalId = z.infer<typeof ProposalId>;

export const PROPOSAL_KINDS = ['answer', 'dashboard', 'rule', 'stays'] as const;
export const ProposalKind = z.enum(PROPOSAL_KINDS);
export type ProposalKind = z.infer<typeof ProposalKind>;

export const PROPOSAL_STATES = ['proposed', 'accepted', 'declined', 'stale'] as const;
export const ProposalState = z.enum(PROPOSAL_STATES);
export type ProposalState = z.infer<typeof ProposalState>;

export const PROPOSAL_CONFIDENCES = ['high', 'medium', 'low'] as const;
export const ProposalConfidence = z.enum(PROPOSAL_CONFIDENCES);
export type ProposalConfidence = z.infer<typeof ProposalConfidence>;

/** What a piece of evidence points at, in the Home Assistant copy or in Home. */
export const EVIDENCE_KINDS = [
  'entity',
  'device',
  'area',
  'automation',
  'script',
  'scene',
  'dashboard',
  'card',
  'value',
  'room',
] as const;
export const EvidenceKind = z.enum(EVIDENCE_KINDS);
export type EvidenceKind = z.infer<typeof EvidenceKind>;

/** A piece of evidence: what it points at (`ref`, which the Home box checks exists) and what it shows. */
export const Evidence = z.object({
  kind: EvidenceKind,
  ref: z.string().trim().min(1).max(120),
  says: z.string().trim().min(1).max(160),
});
export type Evidence = z.infer<typeof Evidence>;

const ProposalBase = {
  id: ProposalId,
  /** What it is about: an open question of Bring in's (its id), a Home Assistant automation's name, a dashboard's name. */
  subject: z.string().trim().min(1).max(210),
  /** What it suggests, in one plain sentence. */
  says: z.string().trim().min(1).max(400),
  /** Why, in one line. */
  why: z.string().trim().min(1).max(200),
  evidence: z.array(Evidence).min(1).max(MOVE_AI_EVIDENCE_MAX),
  confidence: ProposalConfidence,
  /** About safety: accepted one by one, by the owner only. */
  safety: z.boolean(),
  /** Rules made from one Home Assistant automation share it, and take over together. */
  group: RuleGroup.optional(),
  state: ProposalState,
};

export const Proposal = z.discriminatedUnion('kind', [
  /** An answer to one of Bring in's open questions, applied as `import.review.check` and `devices.place` would. */
  z.object({
    ...ProposalBase,
    kind: z.literal('answer'),
    payload: z.object({
      item: ReviewItemId,
      answer: ReviewAnswer,
      room: RoomId.optional(),
      kind: DeviceKind.optional(),
    }),
  }),
  /** A dashboard, applied as `dashboards.save` would: shared, `madeBy: 'ai'`. */
  z.object({
    ...ProposalBase,
    kind: z.literal('dashboard'),
    payload: z.object({ dashboard: DashboardInput }),
  }),
  /** A rule, applied as `rules.draft` and `rules.save` would: saved off, with its Home Assistant counterparts. */
  z.object({
    ...ProposalBase,
    kind: z.literal('rule'),
    payload: z.object({
      name: Name,
      body: RuleBody,
      takesOver: z
        .array(HaCounterpartId)
        .max(8)
        .refine((ids) => new Set(ids).size === ids.length, 'each once'),
    }),
  }),
  /** What stays in Home Assistant, and why; nothing to apply (accepting it only says it was read). */
  z.object({
    ...ProposalBase,
    kind: z.literal('stays'),
    payload: z.object({
      automation: z.string().trim().min(1).max(120),
      reason: z.string().trim().min(1).max(400),
    }),
  }),
]);
export type Proposal = z.infer<typeof Proposal>;

/**
 * Whether `acceptAllSafe` takes this suggestion: still proposed, high or medium confidence, not about safety, and
 * something to apply (what stays in Home Assistant is only told).
 */
export function proposalSafeForBulk(p: Pick<Proposal, 'kind' | 'state' | 'confidence' | 'safety'>): boolean {
  return p.kind !== 'stays' && p.state === 'proposed' && p.confidence !== 'low' && !p.safety;
}

export const ProposalsCursor = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const MoveAiProposalsInput = z.strictObject({
  kind: ProposalKind.optional(),
  after: ProposalsCursor.optional(),
  /** At most this many (25 when left out); fewer when more would make the answer too big, and `next` goes on. */
  limit: z.number().int().min(1).max(MOVE_AI_PROPOSALS_PAGE_MAX).optional(),
});
export type MoveAiProposalsInput = z.infer<typeof MoveAiProposalsInput>;

/**
 * The run's suggestions: answers, dashboards, rules, then what stays. `counts` are the whole run's, not the page's;
 * `safe` is how many `acceptAllSafe` would take now, so Accept all can say it before every page is read.
 */
export const MoveAiProposals = z.object({
  items: z.array(Proposal).max(MOVE_AI_PROPOSALS_PAGE_MAX),
  next: ProposalsCursor.nullable(),
  counts: z.object({ proposed: Count, accepted: Count, declined: Count, stale: Count, safe: Count }),
});
export type MoveAiProposals = z.infer<typeof MoveAiProposals>;

const ProposalIds = z
  .array(ProposalId)
  .max(MOVE_AI_PROPOSALS_MAX)
  .refine((ids) => new Set(ids).size === ids.length, 'each once');

/**
 * Accept and decline suggestions. Each is applied on its own, wholly or not at all; one whose subject changed goes
 * `stale` and isn't. `acceptAllSafe` accepts every `proposed` one `proposalSafeForBulk` takes, besides `accept`, and
 * none Home marks a safety item when the call starts. A safety suggestion is the owner's, accepted on a call of its
 * own: from 2.16 one this call may not accept is listed in the answer's `safety` and stays proposed
 * (`move-ai-outcomes.ts`); below 2.16 the call fails, `not_allowed` (`owner`) to an admin and `invalid_input` at
 * `accept` to the owner. Either way nothing is decided when one it names in `accept` was a safety item from the start.
 */
export const MoveAiDecideInput = z
  .strictObject({
    accept: ProposalIds,
    acceptAllSafe: z.boolean().optional(),
    decline: ProposalIds,
  })
  .refine((d) => !d.accept.some((id) => d.decline.includes(id)), 'accept or decline, not both')
  .refine(
    (d) => d.accept.length > 0 || d.decline.length > 0 || d.acceptAllSafe === true,
    'decide at least one',
  );
export type MoveAiDecideInput = z.infer<typeof MoveAiDecideInput>;

/** From 2.16, the dashboard an accepted dashboard suggestion saved. */
export const MoveAiDecidedDashboard = z.object({ proposal: ProposalId, dashboard: DashboardId });
export type MoveAiDecidedDashboard = z.infer<typeof MoveAiDecidedDashboard>;

/**
 * What came of it, by suggestion: applied, declined, or stale and not applied. A suggestion decided before answers as
 * it stands, so asking again after a lost answer changes nothing. One the call named that is in none of these lists
 * wasn't decided and stays as it was. A Home box at 2.16 always sends `dashboards` and `safety`, empty when there is
 * nothing to list (`move-ai-outcomes.ts`); one below 2.16 sends neither.
 */
export const MoveAiDecided = z.object({
  applied: z.array(ProposalId).max(MOVE_AI_PROPOSALS_MAX),
  declined: z.array(ProposalId).max(MOVE_AI_PROPOSALS_MAX),
  stale: z.array(ProposalId).max(MOVE_AI_PROPOSALS_MAX),
  /**
   * From 2.16, for each dashboard suggestion in `applied`, the dashboard it saved, while the Home box keeps it and the
   * asker may open it: “Open it” and “Make it my start”. Each suggestion once.
   */
  dashboards: z
    .array(MoveAiDecidedDashboard)
    .max(HOME_DASHBOARDS_LIST_MAX)
    .refine((all) => new Set(all.map((d) => d.proposal)).size === all.length, 'each suggestion once')
    .optional(),
  /**
   * From 2.16, the suggestions the call named in `accept` or took for `acceptAllSafe` that are safety items now and that
   * this call may not accept: an admin's call, or the owner's beside another accept or with Accept all. Each stays
   * proposed, for the owner to accept on a call of its own.
   */
  safety: ProposalIds.optional(),
});
export type MoveAiDecided = z.infer<typeof MoveAiDecided>;

/* Live ----------------------------------------------------------------------------------------------------------- */

/** Live: a run moved on or ended, to owners and admins. Fixed steps only; nothing the AI wrote. */
export const MoveAiLive = z.object({
  kind: z.literal('move_ai'),
  run: MoveRunId,
  step: MoveAiStep,
  state: MoveAiState.exclude(['idle']),
  problem: MoveAiProblem.nullable(),
});
export type MoveAiLive = z.infer<typeof MoveAiLive>;
