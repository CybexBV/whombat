/**
 * Reviews of what an automation, scene or draft sends (Home API 2.28, `rules.operations`) for the fixture Home box in
 * web tests: invented steps on the made-up home's own devices, paged as a Home box pages them. Each automation's review
 * may name others that switch on with it, a review may be one Home wouldn't accept, and a switch or save may be refused
 * once with the reason a Home box gives. Every call asked is kept, so a test checks what a save or switch named.
 */

import type {
  HomeError,
  ImportOperationGaps,
  OperationEffect,
  OperationRefusal,
  OperationReview,
  OperationReviewOf,
} from '@whombat/client/home-box-app';
import { vi } from 'vitest';
import type { fixtureHomeBoxHub } from '../app/homeBoxAppFixtures';

type Hub = ReturnType<typeof fixtureHomeBoxHub>;
type Who = Parameters<Hub['app']['rules']['answer']>[2];
type Answer = NonNullable<ReturnType<Hub['app']['rules']['answer']>>;

const AT = '2026-12-17T10:30:00+01:00';
const ENTRY = 'ab'.repeat(16);
const terms = (unit: string | null) =>
  ({ privilege: 'everyday', retry: 'same_value', feedback: 'reading', unit }) as const;

/** What every reviewed automation sends here: a light on, and under its first branch a dimmed lamp; else nothing. */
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
    { order: 4, path: 'actions[3]', when: [], issue: null, kind: 'other', action: 'notify' },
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
  /** Refuses the next reviewed switch or save once, as a Home box at 2.28 does. */
  refuseOnce?: { call: 'rules.switch' | 'rules.save' | 'scenes.save'; error: HomeError };
  /** The gaps view's pages, each answered for its `from`; null when no Bring in kept a list. */
  gaps?: ImportOperationGaps[] | null;
  /** Holds the Home box's answer to one call until the promise settles, so the waiting can be seen. */
  hold?: { call: string; until: Promise<void> };
}

/** The review a Home box at 2.28 would give, page by page. */
export function invented(
  of: OperationReviewOf,
  options: OperationReviewsOptions = {},
  from = 0,
): OperationReview {
  const key = of.of === 'rule' ? of.rule : of.of === 'scene' ? of.scene : of.draft;
  const blocks = (options.blocked ?? []).includes(key) || (of.of === 'draft' && !!options.blockDrafts);
  const all = effects(blocks);
  const limit = options.limit ?? 32;
  const page = all.slice(from, from + limit);
  const digest = reviewDigest(of);
  const together = of.of === 'rule' ? options.together?.[of.rule] : undefined;
  const grant = blocks
    ? null
    : {
        catalogue: 2,
        digest: 'cd'.repeat(16),
        operations: [
          { operation: 'brightness', digest: ENTRY },
          { operation: 'switch', digest: ENTRY },
        ],
      };
  return {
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
      other: 1,
      issues: blocks ? 1 : 0,
      blocking: blocks ? 1 : 0,
    },
    partialScenes: [],
    partialScenesMore: 0,
    held: null,
    grant,
    from,
    effects: page,
    next: from + page.length < all.length ? { digest, from: from + page.length } : null,
  } as OperationReview;
}

/** The refusal a Home box gives beside the error older apps know. */
export function refusal(problem: OperationRefusal['problem'], review: string): OperationRefusal {
  return {
    problem,
    at: null,
    operation: null,
    option: null,
    range: null,
    scene: null,
    review,
  } as OperationRefusal;
}

/**
 * Makes the fixture Home box answer `rules.operations` (and keep every call it was asked), for one test. The returned
 * `asked` lists each call with its input; `restore` puts the fixture back.
 */
export function answerOperationReviews(hub: Hub, options: OperationReviewsOptions = {}) {
  const asked: { call: string; input: Record<string, unknown> }[] = [];
  const answer = hub.app.rules.answer.bind(hub.app.rules);
  // The demo checks the digest too. Pair each invented review with the real digest at
  // read time so the demo will still reject a changed subject at switch or save time.
  const digests = new Map<string, string>();
  let refuse = options.refuseOnce ?? null;
  const spy = vi
    .spyOn(hub.app.rules, 'answer')
    .mockImplementation((call: string, input: Record<string, unknown>, who: Who) => {
      asked.push({ call, input });
      if (call === 'rules.operations') {
        if (input.view === 'gaps') {
          const from = (input.page as { from: number } | undefined)?.from ?? 0;
          const gaps = options.gaps ? (options.gaps.find((g) => g.from === from) ?? null) : null;
          return Promise.resolve({ ok: true, output: { status: 'gaps', gaps } }) as Answer;
        }
        const page = input.page as { from: number } | undefined;
        const review = invented(input.of as OperationReviewOf, options, page?.from ?? 0);
        const read = answer(call, { view: 'review', of: review.of }, who);
        if (!read) throw new Error('Demo did not answer the review');
        return read.then((result) => {
          if (!result.ok) return result;
          const original = result.output as { status: string; review?: OperationReview };
          if (original.review) digests.set(review.digest, original.review.digest);
          return { ok: true as const, output: { status: 'review', review } };
        });
      }
      if (refuse && call === refuse.call && input.reviewed) {
        const error = refuse.error;
        refuse = null;
        return Promise.resolve({ ok: false, error }) as Answer;
      }
      if (typeof input.reviewed === 'string') {
        const peers = input.together as { rule: string; reviewed: string }[] | undefined;
        input = {
          ...input,
          reviewed: digests.get(input.reviewed) ?? input.reviewed,
          ...(peers && {
            together: peers.map((p) => ({ ...p, reviewed: digests.get(p.reviewed) ?? p.reviewed })),
          }),
        };
      }
      const hold = options.hold;
      if (hold && call === hold.call) return hold.until.then(() => answer(call, input, who) as Answer);
      return answer(call, input, who);
    });
  return { asked, restore: () => spy.mockRestore() };
}
