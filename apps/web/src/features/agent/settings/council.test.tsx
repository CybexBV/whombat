/**
 * Settings → the assistant → Council against the fixture world's council (`councilSetupFixtures.ts`): T3 Code's own
 * council (GPT 6.2 Sol, Claude Opus 5.5, Muse Wonder Full 1.0 and Gemini 4 Neon) to read, with the hint that T3 Code's
 * council skill decides who sits and how it runs; nothing to change, save or reset; without T3 Code's list the council
 * stays readable; the live card's link opens this part. Facts (ids, requests, the client's words).
 */
import { screen, waitFor, within } from '@testing-library/react';
import { COUNCIL_SETUP_WORDS as W } from '@whombat/client';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import type { WebFixtureOptions } from '../../../app/fixtureFetch';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../../test/recordingWorld';
import { mockedServices, renderApp } from '../../../test/renderApp';
import { COUNCIL_SETTINGS_HREF } from '../../cards/CouncilCard';

const B = `/burrows/${burrow.slug}`;
const SETUP = `${B}/councils/setup`;
const COUNCIL = '/settings?tab=assistant&part=council';

function open(
  options: WebFixtureOptions = {},
  answer?: (call: RecordedCall, response: Response) => Response | Promise<Response>,
  at = COUNCIL,
) {
  const { fetch, calls } = recordingWorld(options, answer);
  const app = renderApp(at, mockedServices(fetch));
  return { calls, app };
}

/** The council as it reads. */
const council = async () => {
  // Inside the page, which is itself a region named by its title, Council.
  const pane = await waitFor(() => {
    const el = document.querySelector('[data-settings-pane="assistant"]');
    expect(el).toBeTruthy();
    return el as HTMLElement;
  });
  const region = await within(pane).findByRole('region', { name: W.title });
  await waitFor(() => expect(document.querySelector('[data-council]')).toBeTruthy());
  return { row: document.querySelector('[data-council]') as HTMLElement, region };
};

const seatLines = (el: HTMLElement) => [...el.querySelectorAll('li')].map((li) => li.textContent);

describe('Settings → the assistant → Council', () => {
  it('shows T3 Code’s council to read, with the skill that decides who sits and how it runs', async () => {
    const { calls } = open();
    const { row, region } = await council();
    expect(row.textContent).toContain(W.sits);
    expect(row.querySelector('[data-council-hint]')?.textContent).toBe(W.sitsHint);
    expect(seatLines(row)).toEqual([
      expect.stringContaining('GPT 6.2 Sol · Extra high'),
      expect.stringContaining('Claude Opus 5.5 · Extra high'),
      expect.stringContaining('Muse Wonder Full 1.0 · Extra high'),
      expect.stringContaining('Gemini 4 Neon · Extra high'),
    ]);
    expect(seatLines(row)[3]).toContain('Antigravity');
    // Nothing to choose, save or reset: T3 Code's council skill decides.
    expect(within(region).queryByRole('button')).toBeNull();
    expect(within(region).queryByRole('combobox')).toBeNull();
    expect(within(region).queryByRole('form')).toBeNull();
    expect(document.querySelectorAll('[data-council]')).toHaveLength(1);
    expect(calls.filter((c) => c.path.startsWith(SETUP))).toEqual([]);
  });

  it('shows T3 Code’s council when none was ever saved', async () => {
    open({ councilSetups: { seeded: false } });
    const { row } = await council();
    expect(row.textContent).toContain(W.sits);
    expect(seatLines(row)).toHaveLength(4);
  });

  it('keeps the council readable without T3 Code’s list, and says why', async () => {
    open({ councilSetups: { t3: 'not_connected' } });
    await screen.findByText(W.t3.not_connected);
    const { row, region } = await council();
    expect(seatLines(row)).toHaveLength(4);
    expect(within(region).queryByRole('button')).toBeNull();
  });

  it('says T3 Code’s council sits when it can’t say who', async () => {
    open({ councilSetups: { seeded: false, t3: 'not_connected' } });
    const { row } = await council();
    expect(row.textContent).toContain(W.sitsUnknown);
    expect(row.querySelector('li')).toBeNull();
  });

  it('mutes a seat T3 Code can’t run now', async () => {
    open({}, async (call, res) => {
      if (call.method !== 'GET' || call.path !== SETUP) return res;
      const data = await res.json();
      return jsonAnswer({ ...data, options: data.options.filter((p: { id: string }) => p.id !== 'muse') });
    });
    const { row } = await council();
    const muse = row.querySelectorAll('li')[2] as HTMLElement;
    expect(muse.dataset.seatAvailable).toBe('false');
    expect(muse.textContent).toContain(W.notAvailable);
    expect((row.querySelectorAll('li')[0] as HTMLElement).dataset.seatAvailable).toBe('true');
  });

  it('is where the live council card’s link goes', async () => {
    open({}, undefined, COUNCIL_SETTINGS_HREF);
    const { row } = await council();
    expect(seatLines(row)).toHaveLength(4);
  });
});
