/**
 * Settings → Personalization: the assistant's card with Edit, In chat (way of talking, Memory, Suggestions) and Tools;
 * Edit opens Name and look, where a name is checked before it is sent and saved with Save; Way of talking opens the four
 * voices with how the picked one sounds, saved only on Save. The fixture world's agent is Neo, stored with Neo's face
 * and Dusty's look. The look and the name ideas have their own file (`profileLook.test.tsx`).
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { agentTalkName, agentTalkSample, agentWords, settingsAssistantWords } from '@whombat/client';
import type { Preferences } from '@whombat/core';
import { AGENT_NAME_FORM_TEXT, AGENT_NAME_RESERVED_TEXT } from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import { createWebFixtureFetch } from '../../../app/fixtureFetch';
import { mockedServices, renderApp } from '../../../test/renderApp';
import { agentNameProblem } from './ProfileTab';

const PAGE = '/settings?tab=agent';
const W = settingsAssistantWords('Neo');

const card = async () =>
  (await screen.findByText(W.personal.yourAssistant)).closest('[data-assist-hero]') as HTMLElement;

/** The fixture world with its preferences; records every preferences PATCH and every `agent.update` body. */
function world(preferences: Partial<Preferences> = {}) {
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

describe('Settings → Personalization', () => {
  it('shows the assistant on its card, then its way of talking, Memory and Skills and prompts as rows', async () => {
    renderApp(PAGE, world().services);
    const c = await card();
    expect(c.textContent).toContain('Neo');
    expect(c.querySelector('[data-avatar="welcome"]')?.getAttribute('data-look')).toBe('dusty');
    expect(within(c).getByRole('button', { name: W.personal.editLabel })).toBeTruthy();
    const talk = screen.getByRole('button', { name: new RegExp(W.personal.talk) });
    expect(talk.textContent).toContain(agentTalkName('neo'));
    expect(document.querySelector('[data-settings-detail="memory"]')?.getAttribute('href')).toContain(
      'part=memory',
    );
    expect(document.querySelector('[data-settings-detail="skills"]')?.getAttribute('href')).toContain(
      'tab=skills',
    );
    // Nothing to edit until a row opens it.
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('says why a name can’t be saved, under the field; renames on Save, and the name is everywhere at once', async () => {
    const user = userEvent.setup();
    const { services, updates } = world();
    renderApp(PAGE, services);
    await user.click(within(await card()).getByRole('button', { name: W.personal.editLabel }));
    expect(await screen.findByRole('heading', { name: W.personal.identity })).toBeTruthy();
    const field = screen.getByRole('textbox', { name: W.personal.name }) as HTMLInputElement;
    expect(field.value).toBe('Neo');
    const save = screen.getByRole('button', { name: W.common.save });
    expect(save.hasAttribute('disabled')).toBe(true);
    await user.clear(field);
    await user.type(field, 'Whombat');
    await user.click(save);
    expect((await screen.findByRole('alert')).textContent).toBe(AGENT_NAME_RESERVED_TEXT);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(updates).toEqual([]);

    await user.clear(field);
    await user.type(field, 'Rex');
    await user.click(save);
    expect(await screen.findByText(/is now called Rex\.$/)).toBeTruthy();
    expect(updates).toEqual([{ name: 'Rex' }]);
    // Back on the page, which says the new name at once.
    expect(await screen.findByText(settingsAssistantWords('Rex').personal.suggestionsLine)).toBeTruthy();
  });

  it('keeps nothing of an edit on Cancel', async () => {
    const user = userEvent.setup();
    const { services, updates } = world();
    renderApp(PAGE, services);
    await user.click(within(await card()).getByRole('button', { name: W.personal.editLabel }));
    const field = await screen.findByRole('textbox', { name: W.personal.name });
    await user.clear(field);
    await user.type(field, 'Rex');
    await user.click(screen.getByRole('button', { name: W.common.cancel }));
    expect(await card()).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(updates).toEqual([]);
  });

  it('picks another way of talking with how it sounds, and saves only the face on Save', async () => {
    const user = userEvent.setup();
    const { services, updates } = world();
    renderApp(PAGE, services);
    await card();
    await user.click(screen.getByRole('button', { name: new RegExp(W.personal.talk) }));
    const ways = await screen.findByRole('radiogroup', { name: W.personal.talk });
    expect(within(ways).getAllByRole('radio')).toHaveLength(4);
    expect(
      (within(ways).getByRole('radio', { name: agentTalkName('neo') }) as HTMLInputElement).checked,
    ).toBe(true);
    // No character names: only how each talks. The captain isn't offered any more.
    expect(ways.textContent).not.toMatch(/Banjo|Skipper|Hazel|Captain/);
    expect(document.querySelector('[data-talk-sample]')?.textContent).toContain(
      agentTalkSample('neo').answer,
    );

    await user.click(within(ways).getByRole('radio', { name: agentTalkName('hazel') }));
    // How it sounds follows the pick at once; nothing is sent until Save.
    expect(document.querySelector('[data-talk-sample]')?.textContent).toContain(
      agentTalkSample('hazel').answer,
    );
    expect(updates).toEqual([]);
    await user.click(screen.getByRole('button', { name: W.common.save }));
    await waitFor(() => expect(updates).toEqual([{ face: 'hazel' }]));
    expect(await screen.findByText(agentWords('Neo').newFace)).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: new RegExp(W.personal.talk) }).textContent).toContain(
        agentTalkName('hazel'),
      ),
    );
  });

  it('checks a name’s form before asking the server, and no other agent holds one', () => {
    expect(agentNameProblem('whombat')).toBe(AGENT_NAME_RESERVED_TEXT);
    expect(agentNameProblem('rex')).toBe(AGENT_NAME_FORM_TEXT);
    expect(agentNameProblem('Two words')).toBe(AGENT_NAME_FORM_TEXT);
    expect(agentNameProblem('Dusty')).toBeNull();
  });
});

describe('Suggestions from the assistant (assistant-guides.md)', () => {
  it('turns them off, and resets “Don’t ask again” when there is something to reset', async () => {
    const user = userEvent.setup();
    const { services, patches } = world({ assistant: { suggestions: true, dontAsk: ['email', 'briefing'] } });
    renderApp(PAGE, services);
    await user.click(await screen.findByRole('button', { name: W.personal.resetDontAsk }));
    await waitFor(() => expect(patches).toEqual([{ assistant: { suggestions: true, dontAsk: [] } }]));
    expect(await screen.findByText(W.personal.resetDone)).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: W.personal.suggestions }));
    await waitFor(() => expect(patches.at(-1)).toEqual({ assistant: { suggestions: false, dontAsk: [] } }));
  });
});
