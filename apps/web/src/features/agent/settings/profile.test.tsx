/**
 * Settings → the assistant → Name and look: the name with Save, the refusals under the field, the four ways of
 * talking (the stored face) with how the picked one sounds, the name everywhere after a rename, and your own Suggestions
 * from the agent. The fixture world's agent is Neo, stored with Neo's face and Dusty's look. The look and the name ideas
 * have their own file (`profileLook.test.tsx`).
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FIGURE_POSES } from '@whombat/avatars/figures';
import { agentFaceStyle, agentTalkName, agentTalkSample, agentWords } from '@whombat/client';
import type { Preferences } from '@whombat/core';
import { AGENT_NAME_FORM_TEXT, AGENT_NAME_RESERVED_TEXT } from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import { createWebFixtureFetch } from '../../../app/fixtureFetch';
import { fixtureServices, mockedServices, renderApp } from '../../../test/renderApp';
import { agentNameProblem } from './ProfileTab';

const card = async () =>
  (await screen.findByLabelText('NAME')).closest('[data-agent-profile]') as HTMLElement;

describe('Settings → the assistant → Name and look', () => {
  it('shows Dusty, the agent’s name and its way of talking, with the four ways to pick from', async () => {
    renderApp('/settings?tab=agent', fixtureServices({}));
    const c = await card();
    expect((within(c).getByLabelText('NAME') as HTMLInputElement).value).toBe('Neo');
    expect(c.closest('[data-agent-part]')?.getAttribute('aria-label')).toBe('Name and look');
    // Whatever face is stored, the picture is Dusty standing in the pose of the time of day, in place of his head; no
    // faces to pick.
    const figure = c.querySelector('[data-dusty-figure]') as HTMLElement;
    expect(FIGURE_POSES).toContain(figure.dataset.dustyFigure);
    expect(c.querySelectorAll('[data-dusty-figure]')).toHaveLength(1);
    expect(c.querySelector('[data-avatar]')).toBeNull();
    const ways = within(c).getByRole('radiogroup', { name: 'Way of talking' });
    expect(within(ways).getAllByRole('radio')).toHaveLength(4);
    expect(
      (within(ways).getByRole('radio', { name: agentTalkName('neo') }) as HTMLInputElement).checked,
    ).toBe(true);
    // No character names: only how each talks. The captain isn't offered any more.
    expect(ways.textContent).not.toMatch(/Banjo|Skipper|Hazel|Captain/);
    // Under them, how the picked one sounds: its line and its answer to the example question.
    const sample = c.querySelector('[data-talk-sample]') as HTMLElement;
    expect(sample.dataset.talkSample).toBe('neo');
    expect(sample.textContent).toContain(agentFaceStyle('neo').split('.')[0]);
    expect(sample.textContent).toContain(agentTalkSample('neo').answer);
    // Names to try are a few chips under the field, not a button that picks one.
    expect(within(c).queryByRole('button', { name: 'Suggest a name' })).toBeNull();
    expect(within(c).getByRole('group', { name: 'Ideas' })).toBeTruthy();
  });

  it('renames on Save, and the name is everywhere at once', async () => {
    const user = userEvent.setup();
    renderApp('/settings?tab=agent', fixtureServices({}));
    const c = await card();
    const field = within(c).getByLabelText('NAME') as HTMLInputElement;
    const save = within(c).getByRole('button', { name: 'Save' });
    expect(save.hasAttribute('disabled')).toBe(true);
    await user.clear(field);
    await user.type(field, 'Rex');
    await user.click(save);
    expect(await screen.findByText(/is now called Rex\.$/)).toBeTruthy();
    // The page's own words say it at once.
    expect(await screen.findByText(agentWords('Rex').talkLine)).toBeTruthy();
  });

  it('says why a name can’t be saved, under the field', async () => {
    const user = userEvent.setup();
    renderApp('/settings?tab=agent', fixtureServices({}));
    const c = await card();
    const field = within(c).getByLabelText('NAME');
    await user.clear(field);
    await user.type(field, 'Whombat');
    await user.click(within(c).getByRole('button', { name: 'Save' }));
    expect((await within(c).findByRole('alert')).textContent).toBe(AGENT_NAME_RESERVED_TEXT);
    expect(field.getAttribute('aria-invalid')).toBe('true');
  });

  it('saves another way of talking and keeps the name: a pick sends only the face', async () => {
    const user = userEvent.setup();
    const { services, updates } = world({});
    renderApp('/settings?tab=agent', services);
    const c = await card();
    await user.click(within(c).getByRole('radio', { name: agentTalkName('hazel') }));
    // The example answers at once, in the voice just picked.
    expect(c.textContent).toContain(agentTalkSample('hazel').answer);
    expect(await screen.findByText(agentWords('Neo').newFace, undefined, { timeout: 3000 })).toBeTruthy();
    await waitFor(() =>
      expect(
        (within(c).getByRole('radio', { name: agentTalkName('hazel') }) as HTMLInputElement).checked,
      ).toBe(true),
    );
    expect(updates).toEqual([{ face: 'hazel' }]);
    expect((within(c).getByLabelText('NAME') as HTMLInputElement).value).toBe('Neo');
  });

  it('checks a name’s form before asking the server, and no other agent holds one', () => {
    expect(agentNameProblem('whombat')).toBe(AGENT_NAME_RESERVED_TEXT);
    expect(agentNameProblem('rex')).toBe(AGENT_NAME_FORM_TEXT);
    expect(agentNameProblem('Two words')).toBe(AGENT_NAME_FORM_TEXT);
    expect(agentNameProblem('Dusty')).toBeNull();
  });
});

/** The fixture world with its preferences; records every preferences PATCH and every `agent.update` body. */
function world(preferences: Partial<Preferences>) {
  const base = createWebFixtureFetch({ preferences });
  const patches: unknown[] = [];
  const updates: unknown[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = new Request(url, input instanceof Request ? input : init);
    if (req.method === 'PATCH' && url.pathname.endsWith('/me/preferences'))
      patches.push(await req.clone().json());
    if (req.method === 'PATCH' && url.pathname.endsWith('/agent')) updates.push(await req.clone().json());
    return base(req);
  };
  return { services: mockedServices(fetch as typeof globalThis.fetch), patches, updates };
}

describe('Suggestions from the agent (assistant-guides.md AG-12)', () => {
  it('resets “Don’t ask again” when there is something to reset', async () => {
    const user = userEvent.setup();
    const { services, patches } = world({ assistant: { suggestions: true, dontAsk: ['email', 'briefing'] } });
    renderApp('/settings?tab=agent', services);
    const row = (await screen.findByRole('switch', { name: 'Suggestions from Neo' })).closest('div');
    await user.click(within(row as HTMLElement).getByRole('button', { name: 'Reset ‘Don’t ask again’' }));
    await waitFor(() => expect(patches).toEqual([{ assistant: { suggestions: true, dontAsk: [] } }]));
    expect(await screen.findByText('Reset. Neo may suggest those again.')).toBeTruthy();
  });
});
