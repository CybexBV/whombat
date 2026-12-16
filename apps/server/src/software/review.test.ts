import type { SoftwareKindSetup } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { STUB_PROVIDERS } from '../connections/testing/t3code-stub';
import { PLAN_WAIT_MARKER } from '../t3code/brief';
import { includeModels } from '../t3code/capabilities';
import { providersOf } from '../t3code/providers';
import { reviewEvidence, reviewsPassed, withoutReviewEvidence } from '../t3code/review-evidence';
import { blockedOf, type T3Caps } from './choose';
import { REVIEWERS_MARK, reviewLines, withReviewers } from './review';

const body = { providers: STUB_PROVIDERS };
const caps: T3Caps = { providers: providersOf(body), blocked: blockedOf(body) };
const sol = { provider: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh' };
const opus = { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high' };
const cursor = { provider: 'cursor', model: 'cursor-fast', effort: null };
const kind = (k: Partial<SoftwareKindSetup>): SoftwareKindSetup => ({
  builder: null,
  reviewers: [],
  mustAgree: false,
  fallback: null,
  ...k,
});

describe('a job’s reviewers', () => {
  it('are none when the kind has none, or none that can run', () => {
    expect(reviewLines(kind({}), caps, 'job')).toBeNull();
    expect(reviewLines(kind({ reviewers: [cursor] }), caps, 'job')).toBeNull();
  });

  it('must all pass, for at most three rounds, then the person is asked', () => {
    const text = reviewLines(kind({ reviewers: [sol, opus], mustAgree: true }), caps, 'job') ?? '';
    expect(text).toContain(REVIEWERS_MARK);
    expect(text).toContain(
      '{"providerInstanceId":"codex","model":"gpt-6.1-sol","options":{"reasoningEffort":"xhigh"',
    );
    expect(text).toContain('"effort":"high"');
    expect(text).toContain('round 3');
    expect(text).toContain(PLAN_WAIT_MARKER);
  });

  it('give one round of points when they needn’t agree, and name one that can’t run', () => {
    const text = reviewLines(kind({ reviewers: [opus, cursor] }), caps, 'job') ?? '';
    expect(text).not.toContain(PLAN_WAIT_MARKER);
    expect(text).toContain('one round');
    expect(text).toContain('can’t run in T3 Code now');
  });

  it('name the model as saved when T3 Code can’t be asked', () => {
    expect(reviewLines(kind({ reviewers: [opus] }), null, 'job')).toContain(
      '{"providerInstanceId":"claudeAgent","model":"claude-opus-5-5"}',
    );
  });

  it('in a project are the stage’s others, which the first reviewer starts', () => {
    expect(reviewLines(kind({ reviewers: [opus] }), caps, 'project')).toBeNull();
    const text = reviewLines(kind({ reviewers: [opus, sol] }), caps, 'project') ?? '';
    expect(text).toContain('"model":"gpt-6.1-sol"');
    expect(text).not.toContain('"model":"claude-opus-5-5"');
  });

  it('are added to a brief once', () => {
    const lines = reviewLines(kind({ reviewers: [opus] }), caps, 'job');
    const once = withReviewers('Do it.', lines);
    expect(withReviewers(once, lines)).toBe(once);
    expect(withReviewers('', lines)).toBe('');
  });
});

it('stops if even the only required reviewer is unavailable', () => {
  const text = reviewLines(kind({ reviewers: [cursor], mustAgree: true }), caps, 'job');
  expect(text).toContain(PLAN_WAIT_MARKER);
  expect(text).toContain('Cursor Fast');
});
it('keeps verdicts tied to a single revision and hides them from chat', () => {
  const sha = '1'.repeat(40);
  const answer =
    'Done.\nWhombat reviews: ' + JSON.stringify({ revision: sha, verdicts: { a: 'pass', b: 'fail' } });
  const proof = reviewEvidence(answer);
  expect(reviewsPassed(['a'], proof, sha)).toBe(true);
  expect(reviewsPassed(['a', 'b'], proof, sha)).toBe(false);
  expect(reviewsPassed(['other'], proof, sha)).toBe(false);
  expect(reviewsPassed(['a'], proof, '2'.repeat(40))).toBe(false);
  expect(reviewsPassed(['a'], reviewEvidence(answer + '\n' + answer), sha)).toBe(false);
  expect(withoutReviewEvidence(answer)).toBe('Done.');
});

it('searches once for an omitted model and respects the chosen account and effort', async () => {
  const short = {
    providers: STUB_PROVIDERS.map((p) =>
      p.providerInstanceId === sol.provider ? { ...p, omittedModels: 1, models: [] } : p,
    ),
  };
  const names: string[] = [];
  const full = await includeModels(short, [sol, opus, sol, cursor], async (name) => {
    names.push(name);
    return body;
  });
  expect(names).toEqual([sol.model]);
  expect(reviewLines(kind({ reviewers: [sol] }), { ...caps, providers: providersOf(full) }, 'job')).toContain(
    'xhigh',
  );
  expect(providersOf(short).some((p) => p.instanceId === sol.provider)).toBe(false);
});
