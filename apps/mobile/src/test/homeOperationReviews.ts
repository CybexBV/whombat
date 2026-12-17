/**
 * Reviews of what an automation, scene or draft sends (Home API 2.28, `rules.operations`) for the made-up Home box in
 * phone tests: invented steps on the made-up home's own devices, paged as a Home box pages them. An automation's
 * review may name others that switch on with it, and a review may be one Home wouldn't accept.
 */
import type {
  ImportOperationGaps,
  OperationEffect,
  OperationReview,
  OperationReviewOf,
} from '@whombat/client/home-box-app';

const AT = '2026-12-17T10:30:00+01:00';
const ENTRY = 'ab'.repeat(16);
const terms = (unit: string | null) =>
  ({ privilege: 'everyday', retry: 'same_value', feedback: 'reading', unit }) as const;

/** What every reviewed automation sends here: a light on, a wait, and under its first branch a lamp; else nothing. */
function effects(blocks: boolean): OperationEffect[] {
  return [
    {
      order: 0,
      path: 'actions[0]',
      when: [],
      issue: null,
      kind: 'write',
      operation: 'switch',
      terms: terms(null),
      device: 'kitchen-ceiling',
      value: 'kitchen-ceiling.on',
      inScene: null,
    },
    { order: 1, path: 'actions[1]', when: [], issue: null, kind: 'wait', for: 'time', seconds: 120 },
    {
      order: 2,
      path: 'actions[2].branches[0].actions[0]',
      when: [{ at: 'actions[2]', guard: 'branch', index: 0 }],
      issue: blocks
        ? {
            problem: 'out_of_range',
            option: 'percent',
            range: { kind: 'number', min: 0, max: 100, unit: '%' },
            blocks: true,
          }
        : null,
      kind: 'write',
      operation: 'brightness',
      terms: terms('%'),
      device: 'living-reading-lamp',
      value: 'living-reading-lamp.brightness',
      inScene: null,
    },
    {
      order: 3,
      path: 'actions[2].otherwise',
      when: [{ at: 'actions[2]', guard: 'otherwise', index: null }],
      issue: null,
      kind: 'quiet',
    },
  ] as OperationEffect[];
}

/** A digest of its own for each reviewed thing, so a test sees which one a save or switch named. */
export function reviewDigest(of: OperationReviewOf): string {
  const key = of.of === 'rule' ? of.rule : of.of === 'scene' ? of.scene : of.draft;
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h.toString(16).padStart(8, '0').repeat(4).slice(0, 32);
}

export interface OperationReviewsOptions {
  /** For each automation, the others that switch on with it. */
  together?: Record<string, string[]>;
  /** Automations, scenes or drafts (by id) Home wouldn't accept as they are: a level past its range. */
  blocked?: string[];
  /** Every draft is one Home wouldn't accept. */
  blockDrafts?: boolean;
  /** Steps on one page; a review of more is paged. */
  limit?: number;
  /** The gaps view's pages, each answered for its `from`; null when no Bring in kept a list. */
  gaps?: ImportOperationGaps[] | null;
}

/** What a Home box at 2.28 answers `rules.operations` with, page by page. */
export function operationsAnswer(input: Record<string, unknown>, options: OperationReviewsOptions = {}) {
  const from = (input.page as { from: number } | undefined)?.from ?? 0;
  if (input.view === 'gaps')
    return {
      status: 'gaps',
      gaps: options.gaps ? (options.gaps.find((g) => g.from === from) ?? null) : null,
    };
  const of = input.of as OperationReviewOf;
  const key = of.of === 'rule' ? of.rule : of.of === 'scene' ? of.scene : of.draft;
  const blocks = (options.blocked ?? []).includes(key) || (of.of === 'draft' && !!options.blockDrafts);
  const all = effects(blocks);
  const limit = Math.min(options.limit ?? 32, (input.limit as number | undefined) ?? 32);
  const page = all.slice(from, from + limit);
  const digest = reviewDigest(of);
  const together = of.of === 'rule' ? options.together?.[of.rule] : undefined;
  const review = {
    of,
    ...(together?.length ? { together } : {}),
    at: AT,
    catalogue: 2,
    digest,
    complete: true,
    accepts: !blocks,
    counts: {
      effects: all.length,
      writes: 2,
      scenes: 0,
      quiet: 1,
      waits: 1,
      other: 0,
      issues: blocks ? 1 : 0,
      blocking: blocks ? 1 : 0,
    },
    partialScenes: [],
    partialScenesMore: 0,
    held: null,
    grant: blocks
      ? null
      : {
          catalogue: 2,
          digest: 'cd'.repeat(16),
          operations: [
            { operation: 'brightness', digest: ENTRY },
            { operation: 'switch', digest: ENTRY },
          ],
        },
    from,
    effects: page,
    next: from + page.length < all.length ? { digest, from: from + page.length } : null,
  } as OperationReview;
  return { status: 'review', review };
}
