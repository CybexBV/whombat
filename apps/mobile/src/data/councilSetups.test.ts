/**
 * Settings → the assistant → Council on the phone (council.md; council-phone.md): the one council from the demo world,
 * to read — T3 Code's council with the skill that decides who sits and how it runs, and why when T3 Code's choices are
 * missing.
 */
import { ApiError, COUNCIL_SETUP_WORDS, PROBLEM_WORDS } from '@whombat/client';
import { api, type CouncilSetupResponse } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { createCouncilSetupFixtures } from '../fixtures/councilSetups';
import { councilActionProblem, olderWhombat } from './council';
import { councilPartView } from './councilSetups';

const now = () => new Date('2026-11-05T12:00:00Z');

async function world(options: Parameters<typeof createCouncilSetupFixtures>[0] = { now }) {
  const res = createCouncilSetupFixtures(options).handle('councils.setup');
  return api.councils.setup.response.parse(await res?.json()) as CouncilSetupResponse;
}

describe('the Council part', () => {
  it('shows T3 Code’s council to read, with the skill that decides who sits and how it runs', async () => {
    const view = councilPartView(await world(), 'Neo');
    expect(view.intro).toContain('Neo');
    const { council } = view;
    expect(council).toMatchObject({
      text: COUNCIL_SETUP_WORDS.sits,
      hint: COUNCIL_SETUP_WORDS.sitsHint,
      note: null,
    });
    expect(council).not.toHaveProperty('summary');
    expect(council.seats.map((s) => [s.model, s.effort])).toEqual([
      ['GPT 6.2 Sol', 'Extra high'],
      ['Claude Opus 5.5', 'Extra high'],
      ['Muse Wonder Full 1.0', 'Extra high'],
      ['Gemini 4 Neon', 'Extra high'],
    ]);
    expect(council.seats[3]?.provider).toBe('Antigravity');
    expect(council.seats.every((s) => s.available)).toBe(true);
    expect(council.label).toContain(COUNCIL_SETUP_WORDS.sitsHint);
    expect(view.t3).toBeNull();
  });

  it('shows T3 Code’s council when none was ever saved', async () => {
    const view = councilPartView(await world({ now, empty: true }), 'Neo');
    expect(view.council).toMatchObject({
      text: COUNCIL_SETUP_WORDS.sits,
      hint: COUNCIL_SETUP_WORDS.sitsHint,
    });
    expect(view.council.seats.map((s) => s.provider)).toEqual(['Codex', 'Claude', 'Muse', 'Antigravity']);
  });

  it('says T3 Code’s council sits when there are no seats to show', async () => {
    const data = await world({ now, empty: true, t3: 'not_connected' });
    const view = councilPartView({ ...data, automatic: [] }, 'Neo');
    expect(view.council).toMatchObject({
      text: COUNCIL_SETUP_WORDS.sitsUnknown,
      hint: null,
      seats: [],
    });
  });

  it('keeps the council to read, with why, while T3 Code isn’t connected', async () => {
    const view = councilPartView(await world({ now, t3: 'not_connected' }), 'Neo');
    expect(view.t3).toBe(COUNCIL_SETUP_WORDS.t3.not_connected);
    expect(view.council.seats).toHaveLength(4);
    // Nothing known to be wrong with the seats: none is muted.
    expect(view.council.seats.every((s) => s.available)).toBe(true);
  });

  it('mutes a seat T3 Code can’t run now and says why', async () => {
    const data = await world();
    const options = data.options?.filter((p) => p.id !== 'muse') ?? null;
    const { council } = councilPartView({ ...data, options }, 'Neo');
    expect(council.seats.map((s) => s.available)).toEqual([true, true, false, true]);
    expect(council.note).toBe(COUNCIL_SETUP_WORDS.notAvailable);
  });
});

describe('when the council can’t be read', () => {
  it('says an older Whombat needs an update, and keeps the server’s own words', () => {
    const older = new ApiError(
      404,
      'unknown',
      'No operation councils.setup',
      { error: { code: 'unknown_op', message: 'No operation councils.setup' } },
      'councils.setup',
    );
    expect(olderWhombat(older)).toBe(true);
    expect(councilActionProblem(older)).toBe(PROBLEM_WORDS.whombatUpdate);
    const refused = new ApiError(400, 'validation_failed', 'T3 Code didn’t answer.', null, 'councils.setup');
    expect(olderWhombat(refused)).toBe(false);
    expect(councilActionProblem(refused)).toBe('T3 Code didn’t answer.');
  });
});
