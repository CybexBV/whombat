import type {
  HomeError,
  ImportOperationGaps,
  OperationReview,
  RulesOperationsInput,
} from '@whombat/home-api/v2';
import {
  OPERATION_DRAFT_REVIEW,
  OPERATION_GAPS,
  OPERATION_REFS,
  OPERATION_REFUSALS,
  OPERATION_REVIEW_FIRST,
  OPERATION_REVIEW_REST,
  OPERATION_SCENE_REVIEW,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import type { HomeAppApi } from './api';
import {
  type HomeOperationNames,
  homeImportGapsMerge,
  homeImportGapsView,
  homeImportOperationLines,
  homeOperationLookAgain,
  homeOperationPlace,
  homeOperationProblemText,
  homeOperationRefusalText,
  homeOperationReviewsMay,
  homeOperationReviewsSpoken,
  homeOperationReviewView,
  homeOperationReviewWhole,
  homeOperationTime,
  homeSwitchReviewed,
  readHomeOperationReview,
} from './operationReview';

const RULE = OPERATION_REFS.rule;
const first = OPERATION_REVIEW_FIRST as unknown as OperationReview;
const rest = OPERATION_REVIEW_REST as unknown as OperationReview;
const whole = homeOperationReviewWhole(rest, [...first.effects, ...rest.effects]);

const NAMES: HomeOperationNames = {
  device: (id) =>
    ({
      'hall-ceiling': 'Hall ceiling',
      'living-lamp': 'Living lamp',
      'reading-lamp': 'Reading lamp',
      'living-blind': 'Living blind',
      'study-blind': 'Study blind',
    })[id] ?? null,
  scene: (id) => (id === OPERATION_REFS.scene ? 'Evening' : id === OPERATION_REFS.partScene ? 'Porch' : null),
};

/** A Home box answering reviews from `pages`, in turn; each answer as the contract's. */
function box(pages: readonly unknown[]) {
  const asked: RulesOperationsInput[] = [];
  let i = 0;
  const app: Pick<HomeAppApi, 'call'> = {
    call: (async (name: string, input: RulesOperationsInput) => {
      expect(name).toBe('rules.operations');
      asked.push(input);
      const out = pages[i++];
      if (out instanceof Error) throw out;
      return out;
    }) as HomeAppApi['call'],
  };
  return { app, asked };
}

describe('who reads reviews', () => {
  it('a Home box at 2.28, for owners and admins only', () => {
    expect(homeOperationReviewsSpoken({ major: 2, minor: 28 })).toBe(true);
    expect(homeOperationReviewsSpoken({ major: 2, minor: 27 })).toBe(false);
    expect(homeOperationReviewsSpoken(null)).toBe(false);
    expect(homeOperationReviewsMay('owner')).toBe(true);
    expect(homeOperationReviewsMay('admin')).toBe(true);
    expect(homeOperationReviewsMay('member')).toBe(false);
    expect(homeOperationReviewsMay(null)).toBe(false);
  });
});

describe('reading a review', () => {
  it('reads every page, each bound to the first page’s digest, and says so as it goes', async () => {
    const { app, asked } = box([
      { status: 'review', review: first },
      { status: 'review', review: rest },
    ]);
    const seen: number[] = [];
    const out = await readHomeOperationReview(
      app,
      { of: 'rule', rule: RULE },
      {
        limit: 6,
        onPage: (r) => seen.push(r.effects.length),
      },
    );
    expect(out.status).toBe('review');
    if (out.status !== 'review') return;
    expect(out.review.effects.map((e) => e.order)).toEqual([...Array(11).keys()]);
    expect(out.review.digest).toBe(first.digest);
    expect(seen).toEqual([6, 11]);
    expect(asked[0]).toEqual({ view: 'review', of: { of: 'rule', rule: RULE }, limit: 6 });
    expect(asked[1]).toMatchObject({ page: { digest: first.digest, from: 6 } });
  });

  it('starts again from the first page when the review changed meanwhile, and says it did', async () => {
    const { app, asked } = box([
      { status: 'review', review: first },
      { status: 'refused', why: 'changed', digest: first.digest },
      { status: 'review', review: first },
      { status: 'review', review: rest },
    ]);
    const out = await readHomeOperationReview(app, { of: 'rule', rule: RULE }, { limit: 6 });
    expect(out).toMatchObject({ status: 'review', restarted: true });
    expect(asked.map((a) => ('page' in a && a.page ? a.page.from : 0))).toEqual([0, 6, 0, 6]);
  });

  it('treats a page bound to another digest as a change, and gives up when it never settles', async () => {
    const other = { ...rest, digest: 'ffffffffffffffffffffffffffffffff', next: null };
    const changing = Array.from({ length: 8 }, (_, n) =>
      n % 2 === 0 ? { status: 'review', review: first } : { status: 'review', review: other },
    );
    const out = await readHomeOperationReview(box(changing).app, { of: 'rule', rule: RULE }, { restarts: 3 });
    expect(out.status).toBe('changing');
  });

  it('says a draft that ran out is gone, and stops when the page or session went away', async () => {
    const gone = await readHomeOperationReview(
      box([{ status: 'refused', why: 'not_found', digest: null }]).app,
      { of: 'draft', draft: OPERATION_REFS.draft },
    );
    expect(gone.status).toBe('gone');
    let alive = true;
    const { app, asked } = box([{ status: 'review', review: first }]);
    const stopped = await readHomeOperationReview(
      app,
      { of: 'rule', rule: RULE },
      {
        stillCurrent: () => alive,
        onPage: () => {
          alive = false;
        },
      },
    );
    expect(stopped.status).toBe('stopped');
    expect(asked).toHaveLength(1);
  });

  it('throws the Home box’s refusal of the call itself', async () => {
    const refusal = Object.assign(new Error('not allowed'), {
      error: { code: 'not_allowed', need: 'admin' },
    });
    await expect(readHomeOperationReview(box([refusal]).app, { of: 'rule', rule: RULE })).rejects.toBe(
      refusal,
    );
  });
});

describe('what a switch names', () => {
  const peerRule = 'hr_gardenlightsaaaa';
  const groupMain = homeOperationReviewWhole(
    { ...rest, together: [peerRule] } as OperationReview,
    whole.effects,
  );
  const peer = homeOperationReviewWhole(
    {
      ...rest,
      of: { of: 'rule', rule: peerRule },
      together: [RULE],
      digest: 'c'.repeat(32),
    } as OperationReview,
    whole.effects,
  );

  it('names the rule’s digest, and each other rule’s once every list is whole and accepted', () => {
    expect(homeSwitchReviewed(whole, new Map())).toEqual({ reviewed: first.digest });
    expect(homeSwitchReviewed(groupMain, new Map([[peerRule, peer]]))).toEqual({
      reviewed: first.digest,
      together: [{ rule: peerRule, reviewed: 'c'.repeat(32) }],
    });
  });

  it('names nothing while a list is partly read, a member is missing, or one isn’t accepted', () => {
    const partly = homeOperationReviewWhole(first, first.effects);
    expect(homeSwitchReviewed(partly, new Map())).toBeNull();
    expect(homeSwitchReviewed(groupMain, new Map())).toBeNull();
    const refusedPeer = { ...peer, accepts: false, grant: null };
    expect(homeSwitchReviewed(groupMain, new Map([[peerRule, refusedPeer]]))).toBeNull();
    const draft = homeOperationReviewWhole(OPERATION_DRAFT_REVIEW as unknown as OperationReview, []);
    expect(homeSwitchReviewed(draft, new Map())).toBeNull();
  });
});

describe('what a review shows', () => {
  it('every step in order with its guards, scene steps nested, and no value', () => {
    const view = homeOperationReviewView(whole, { names: NAMES, purpose: 'switch' });
    expect(view.read).toBe(true);
    expect(view.progress).toBeNull();
    expect(view.rows.map((r) => r.n)).toEqual([...Array(11).keys()].map((n) => n + 1));
    expect(view.rows.map((r) => r.kind)).toEqual([
      'write',
      'scene',
      'write',
      'write',
      'write',
      'quiet',
      'wait',
      'write',
      'other',
      'quiet',
      'write',
    ]);
    expect(view.rows[0]?.title).toContain('Hall ceiling');
    expect(view.rows[1]?.title).toContain('Evening');
    // A scene's steps sit one further in than the scene.
    expect(view.rows[2]?.depth).toBe((view.rows[1]?.depth ?? 0) + 1);
    expect(view.rows[2]?.title).toContain('Living lamp');
    expect(view.rows[2]?.title).toContain('%');
    expect(view.rows[5]?.guard).toBeTruthy();
    expect(view.rows[6]?.title).toContain('5');
    expect(view.rows[10]?.issue).toMatchObject({ blocks: false });
    expect(view.rows[10]?.detail).toBeTruthy();
    expect(JSON.stringify(view)).not.toMatch(/hall-ceiling\.on|living-lamp\.brightness/);
  });

  it('says it would be accepted, what it holds, what changed since and what switching approves', () => {
    const view = homeOperationReviewView(whole, { names: NAMES, purpose: 'switch' });
    expect(view.accepts).toBe(true);
    expect(view.tone).toBe('warn');
    expect(view.grant.held).toBeTruthy();
    expect(view.grant.changed).toContain(view.rows[10]?.title.split(': ')[1]?.split(' ')[0] ?? 'movement');
    expect(view.grant.will).toBeTruthy();
    expect(homeOperationReviewView(whole, { names: NAMES, purpose: 'look' }).grant.will).toBeNull();
  });

  it('keeps the other notes when Home Assistant may still run the same routine', () => {
    const options = { names: NAMES, purpose: 'switch' } as const;
    const usual = homeOperationReviewView(whole, options);
    const warning = homeOperationReviewView(whole, { ...options, ownershipInDoubt: true });
    expect(usual.verdict).toHaveLength(2);
    expect(warning.verdict).toEqual(usual.verdict.slice(1));
    expect(warning.rows).toEqual(usual.rows);
    expect(warning.accepts).toBe(true);
    expect(warning.tone).toBe('warn');
  });

  it('a draft that runs a partial scene and sets a level out of range: its problems, its range, no grant', () => {
    const draft = homeOperationReviewWhole(
      OPERATION_DRAFT_REVIEW as unknown as OperationReview,
      OPERATION_DRAFT_REVIEW.effects as unknown as OperationReview['effects'],
    );
    const view = homeOperationReviewView(draft, { names: NAMES, purpose: 'save' });
    expect(view.accepts).toBe(false);
    expect(view.tone).toBe('bad');
    expect(view.grant).toEqual({ held: null, changed: null, will: null });
    expect(view.partial?.lines.join(' ')).toContain('Porch');
    const out = view.rows.find((r) => r.issue && r.kind === 'write' && r.issue.text.includes('100'));
    expect(out?.issue?.text).toContain('0');
    expect(out?.issue?.blocks).toBe(true);
    expect(view.verdict.length).toBeGreaterThan(0);
  });

  it('a scene’s own review starts with the scene, and a partly read list says how far it got', () => {
    const scene = homeOperationReviewWhole(
      OPERATION_SCENE_REVIEW as unknown as OperationReview,
      OPERATION_SCENE_REVIEW.effects as unknown as OperationReview['effects'],
    );
    const view = homeOperationReviewView(scene, { names: NAMES, purpose: 'save' });
    expect(view.rows[0]?.title).toContain('Evening');
    expect(view.grant.held).toBeTruthy();
    const partly = homeOperationReviewView(homeOperationReviewWhole(first, first.effects), { names: NAMES });
    expect(partly.read).toBe(false);
    expect(partly.progress).toContain('6');
    expect(partly.progress).toContain('11');
  });

  it('in Dutch too', () => {
    const nl = homeOperationReviewView(whole, { names: NAMES, purpose: 'switch', locale: 'nl-NL' });
    const en = homeOperationReviewView(whole, { names: NAMES, purpose: 'switch' });
    expect(nl.counts).not.toBe(en.counts);
    expect(nl.rows[6]?.title).not.toBe(en.rows[6]?.title);
  });

  it('places and times in words', () => {
    expect(homeOperationPlace('actions[1].branches[0].actions[0].scene[2]')).toBe(
      'step 2, branch 1, step 1, scene step 3',
    );
    expect(homeOperationPlace('actions[1].otherwise')).toBe('step 2, otherwise');
    expect(homeOperationTime(300)).toBe('5 minutes');
    expect(homeOperationTime(5400)).toBe('1 hour and 30 minutes');
    expect(homeOperationTime(45)).toBe('45 seconds');
    expect(homeOperationTime(604_800)).toBe('7 days');
  });
});

describe('a refused save or switch', () => {
  const err = (e: unknown) => e as HomeError;

  it('says the problem, its place, the scene and the range; never the value', () => {
    const range = homeOperationRefusalText(
      err({ code: 'invalid_input', paths: ['actions[1]'], operation: OPERATION_REFUSALS.outOfRange }),
      { names: NAMES },
    );
    expect(range).toContain('step 2');
    expect(range).toContain('100');
    const writer = homeOperationRefusalText(
      err({
        code: 'not_controllable',
        value: 'reading-lamp.on',
        why: 'read_only',
        operation: OPERATION_REFUSALS.otherWriter,
      }),
      { names: NAMES },
    );
    expect(writer).toContain('Evening');
    expect(writer).not.toContain('reading-lamp.on');
  });

  it('a changed review or an out-of-date approval asks to look again', () => {
    const changed = err({ code: 'expired', operation: OPERATION_REFUSALS.reviewChanged });
    expect(homeOperationLookAgain(changed)).toBe(true);
    expect(homeOperationRefusalText(changed)).toBeTruthy();
    expect(homeOperationLookAgain(err({ code: 'expired' }))).toBe(false);
  });

  it('an error without why is left to the older words', () => {
    expect(homeOperationRefusalText(err({ code: 'invalid_input', paths: ['draft'] }))).toBeNull();
    expect(homeOperationRefusalText(err({ code: 'not_allowed', need: 'admin' }))).toBeNull();
    expect(homeOperationRefusalText(null)).toBeNull();
  });
});

describe('Bring in’s gaps', () => {
  const gaps = OPERATION_GAPS as unknown as ImportOperationGaps;

  it('counts in its preview and commit, and nothing below 2.28', () => {
    expect(homeImportOperationLines(undefined)).toBeNull();
    const lines = homeImportOperationLines({ gaps: 3, skipped: 1, partialScenes: 2 });
    expect(lines?.lines.map((l) => l.key)).toEqual(['gaps', 'skipped', 'partial']);
    expect(lines?.lines[0]?.text).toContain('3');
    expect(homeImportOperationLines({ gaps: 0, skipped: 0, partialScenes: 0 })?.lines[0]?.key).toBe('exact');
  });

  it('each call by its kind, place and reason; a household’s own call only by its domain', () => {
    const whole = homeImportGapsMerge(null, gaps);
    expect(whole).not.toBeNull();
    if (!whole) return;
    const view = homeImportGapsView(whole, { now: new Date('2026-12-17T12:00:00+01:00') });
    expect(view.rows).toHaveLength(3);
    expect(view.rows[0]?.title).toContain('light.turn_on');
    expect(view.rows[0]?.reason).toContain('transition');
    expect(view.rows[2]?.title).toContain('shell_command');
    expect(view.rows[2]?.title).not.toContain('shell_command.');
    expect(view.reasons.map((r) => r.key)).toEqual([
      'not_exact_option',
      'templated_service',
      'unknown_service',
    ]);
    expect(view.more).toBe(false);
    expect(JSON.stringify(view)).not.toContain(OPERATION_REFS.original);
  });

  it('a page that doesn’t go on from those read starts the list over', () => {
    const one = { ...gaps, gaps: gaps.gaps.slice(0, 1), next: { at: gaps.at, from: 1 } };
    const had = homeImportGapsMerge(null, one);
    expect(had?.gaps).toHaveLength(1);
    const next = { ...gaps, from: 1, gaps: gaps.gaps.slice(1) };
    expect(homeImportGapsMerge(had, next)?.gaps).toHaveLength(3);
    expect(homeImportGapsMerge(had, { ...next, at: '2026-12-17T09:00:00+01:00' })).toBeNull();
    expect(homeImportGapsMerge(null, next)).toBeNull();
  });
});

describe('a light’s fade and lowest level in a review (2.32)', () => {
  it('names the option a light doesn’t take, or that doesn’t go with the others, in plain words', () => {
    for (const locale of ['en', 'nl']) {
      const fade = homeOperationProblemText(
        'unsupported_option',
        { option: 'transition_ms', range: null },
        { locale },
      );
      const floor = homeOperationProblemText(
        'unsupported_option',
        { option: 'min_level', range: null },
        { locale },
      );
      const both = homeOperationProblemText(
        'conflicting_options',
        { option: 'min_level', range: null },
        { locale },
      );
      for (const text of [fade, floor, both]) {
        expect(text).not.toMatch(/_|undefined|\{/);
        expect(text.length).toBeGreaterThan(10);
      }
      expect(fade).not.toBe(floor);
      expect(
        homeOperationProblemText('unsupported_option', { option: null, range: null }, { locale }),
      ).toMatch(/\w/);
      expect(
        homeOperationProblemText('conflicting_options', { option: null, range: null }, { locale }),
      ).toMatch(/\w/);
    }
    expect(
      homeOperationProblemText('unsupported_option', { option: 'transition_ms', range: null }),
    ).toContain('fade');
    expect(homeOperationProblemText('out_of_range', { option: 'min_level', range: null })).not.toContain(
      'min level',
    );
  });
});
