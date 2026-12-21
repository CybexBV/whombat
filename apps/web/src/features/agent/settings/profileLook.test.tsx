/**
 * Settings → Personalization → Name and look: the agent's look (five characters, saved with Save), names to try
 * under the name, and the quiet line when another of the person's Whombats' agents has the typed name. The fixture
 * world's agent is Neo, with Dusty's look.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { agentWords, type KnownAgentOf, settingsAssistantWords } from '@whombat/client';
import { tClient } from '@whombat/client/i18n';
import { AGENT_LOOK_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { createWebFixtureFetch } from '../../../app/fixtureFetch';
import type { ManagedContext } from '../../../app/services';
import type { ManagedAgents } from '../../../managed/knownAgents';
import { mockedServices, renderApp } from '../../../test/renderApp';

const W = settingsAssistantWords('Neo');

/** Opens Name and look from the assistant's card: the editor, with its name field. */
async function editor() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: W.personal.editLabel }));
  return (await screen.findByRole('textbox', { name: W.personal.name })).closest('form') as HTMLElement;
}

const lookOf = (radio: HTMLElement) => radio.closest<HTMLElement>('[data-look-tile]')?.dataset.lookTile;

/** The fixture world over a session; records every `agent.update` body. `boxes`: the Whombats this browser knows. */
function world(options: { protocolMinor?: number; boxes?: KnownAgentOf[] } = {}) {
  const base = createWebFixtureFetch({});
  const updates: unknown[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = new Request(url, input instanceof Request ? input : init);
    if (req.method === 'PATCH' && url.pathname.endsWith('/agent')) updates.push(await req.clone().json());
    return base(req);
  };
  const services = mockedServices(
    fetch as typeof globalThis.fetch,
    options.protocolMinor !== undefined ? { protocolMinor: options.protocolMinor } : {},
  );
  if (options.boxes || options.protocolMinor !== undefined) {
    const boxes = options.boxes ?? [];
    const agents: ManagedAgents = {
      list: () => boxes,
      remember: () => {},
      keepName: () => {},
      subscribe: () => () => {},
    };
    // Only what these screens read of a box's session: which Whombat this is and the others' agents.
    Object.assign(services, { managed: { applianceId: 'dev_here', agents } as unknown as ManagedContext });
  }
  return { services, updates };
}

const HOME: KnownAgentOf = { device: 'dev_home', name: 'Home', assistantName: 'Rex', assistantLook: 'penny' };

describe('Settings → the assistant → the look', () => {
  it('shows the five characters with the agent’s own picked, and saves another with only the look on Save', async () => {
    const user = userEvent.setup();
    const { services, updates } = world();
    renderApp('/settings?tab=agent', services);
    const c = await editor();
    const looks = within(c).getByRole('radiogroup', { name: agentWords('Neo').lookTitle });
    expect(within(looks).getAllByRole('radio').map(lookOf)).toEqual([
      'dusty',
      'penny',
      'clover',
      'bram',
      'romy',
    ]);
    expect((within(looks).getByRole('radio', { name: 'Dusty' }) as HTMLInputElement).checked).toBe(true);

    await user.click(within(looks).getByRole('radio', { name: 'Clover' }));
    expect(c.querySelector('[data-look-tile="clover"]')?.getAttribute('data-selected')).toBe('true');
    expect(updates).toEqual([]);
    await user.click(within(c).getByRole('button', { name: W.common.save }));
    expect(await screen.findByText(agentWords('Neo').newLook)).toBeTruthy();
    expect(updates).toEqual([{ look: 'clover' }]);
    // Back on the page, the card shows the new look.
    await waitFor(() =>
      expect(document.querySelector('[data-assist-hero] [data-avatar]')?.getAttribute('data-look')).toBe(
        'clover',
      ),
    );
  });

  it('isn’t offered by a box from before looks, which keeps Dusty', async () => {
    const { services } = world({ protocolMinor: AGENT_LOOK_MINOR - 1 });
    renderApp('/settings?tab=agent', services);
    const c = await editor();
    expect(c.querySelector('[data-look-tile]')).toBeNull();
    expect(within(c).queryByRole('radiogroup', { name: agentWords('Neo').lookTitle })).toBeNull();
  });
});

describe('Settings → the assistant → names to try', () => {
  it('offers names for the look under the field; one fills the field and still waits for Save', async () => {
    const user = userEvent.setup();
    const { services, updates } = world();
    renderApp('/settings?tab=agent', services);
    const c = await editor();
    const ideas = within(c).getByRole('group', { name: 'Ideas' });
    // Dusty's look: his own name first, then names that fit any look; never the name it has now.
    const names = within(ideas)
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(names[0]).toBe('Dusty');
    expect(names).not.toContain('Neo');
    await user.click(within(ideas).getByRole('button', { name: 'Dusty' }));
    expect((within(c).getByRole('textbox', { name: W.personal.name }) as HTMLInputElement).value).toBe(
      'Dusty',
    );
    expect(within(c).getByRole('button', { name: W.common.save }).hasAttribute('disabled')).toBe(false);
    expect(updates).toEqual([]);
  });

  it('names the other Whombat that has a look, leaves out its agent’s name, and says so when it is typed', async () => {
    const user = userEvent.setup();
    const { services } = world({ boxes: [HOME, { device: 'dev_here', name: 'Work', assistantName: 'Neo' }] });
    renderApp('/settings?tab=agent', services);
    const c = await editor();
    const penny = c.querySelector('[data-look-tile="penny"]') as HTMLElement;
    expect(penny.textContent).toContain(tClient(undefined, 'agent.look.usedOn', { whombat: 'Home' }));
    // This Whombat's own record never counts as another's.
    expect(c.querySelector('[data-look-tile="dusty"]')?.textContent).not.toContain('On ');

    const field = within(c).getByRole('textbox', { name: W.personal.name });
    await user.clear(field);
    await user.type(field, 'rex');
    expect(
      (await within(c).findByText(tClient(undefined, 'agent.name.usedOn', { whombat: 'Home', name: 'rex' })))
        .dataset.nameUsedOn,
    ).toBe('');
    // A hint only: Save still works.
    expect(within(c).getByRole('button', { name: W.common.save }).hasAttribute('disabled')).toBe(false);
    const ideas = within(within(c).getByRole('group', { name: 'Ideas' })).getAllByRole('button');
    expect(ideas.map((b) => b.textContent?.toLowerCase())).not.toContain('rex');
    await user.clear(field);
    await user.type(field, 'Moss');
    expect(c.querySelector('[data-name-used-on]')).toBeNull();
  });
});
