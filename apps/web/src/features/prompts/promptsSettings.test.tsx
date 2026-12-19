import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { promptWords } from '@whombat/client';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';

/** Skills and prompts, at the prompts. */
const PART = '/settings?tab=skills#prompts';

async function rows() {
  const part = await screen.findByTestId('prompts');
  await within(part).findAllByRole('button', { name: /Find what’s broken/ });
  return part;
}

describe('Settings → Skills and prompts → Prompts', () => {
  it('lists the prompts with where they last ran and keeps a new one', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingWorld();
    renderApp(PART, mockedServices(fetch));
    const part = await rows();
    const audit = part.querySelector('[data-prompt-row="starter-audit"]') as HTMLElement;
    expect(audit.textContent).toContain(promptWords().onRepository);
    expect(audit.textContent).toContain('Fusebox');
    // Nothing missing or changed: nothing to bring back.
    expect(within(part).queryByRole('button', { name: promptWords().restore })).toBeNull();

    await user.click(within(part).getByRole('button', { name: promptWords().add }));
    const dialog = await screen.findByRole('dialog', { name: promptWords().add });
    await user.click(within(dialog).getByRole('button', { name: promptWords().save }));
    // An empty title is refused before anything is sent.
    expect(within(dialog).getByRole('alert')).toBeTruthy();
    await user.type(within(dialog).getByLabelText(promptWords().fieldTitle), 'Release notes');
    await user.type(within(dialog).getByLabelText(promptWords().fieldDescription), 'Notes for the release.');
    await user.type(within(dialog).getByLabelText(promptWords().fieldText), 'Write the release notes.');
    // A new prompt starts as for a repository; without it the ownership switch and the question go.
    expect(within(dialog).getByRole('switch', { name: promptWords().ownIt })).toBeTruthy();
    await user.click(within(dialog).getByRole('switch', { name: promptWords().onRepository }));
    expect(within(dialog).queryByLabelText(promptWords().ownIt)).toBeNull();
    expect(within(dialog).queryByLabelText(promptWords().merge)).toBeNull();
    expect(within(dialog).queryByLabelText(promptWords().fieldAsk)).toBeNull();
    await user.click(within(dialog).getByRole('switch', { name: promptWords().onRepository }));
    await user.type(within(dialog).getByLabelText(promptWords().fieldAsk), 'Which version?');
    await user.click(within(dialog).getByRole('switch', { name: promptWords().merge }));
    await user.click(within(dialog).getByRole('button', { name: promptWords().save }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const made = calls.find((c) => c.method === 'POST' && c.path.endsWith('/prompts'));
    expect(made?.body).toMatchObject({
      title: 'Release notes',
      description: 'Notes for the release.',
      ask: 'Which version?',
      onRepository: true,
      ownIt: false,
      merge: true,
      ai: null,
    });
    const kept = await within(part).findByRole('button', { name: /Release notes/ });
    // The list shows the description under the title.
    expect(kept.textContent).toContain('Notes for the release.');
  });

  it('removes a prompt after asking, then offers Whombat’s back', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingWorld();
    renderApp(PART, mockedServices(fetch));
    const part = await rows();
    await user.click(part.querySelector('[data-prompt-row="starter-bugs"]') as HTMLElement);
    const dialog = await screen.findByRole('dialog', { name: promptWords().edit });
    await user.click(within(dialog).getByRole('button', { name: promptWords().remove }));
    expect(within(dialog).getByText(promptWords().removeAsk('Hunt for bugs'))).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: promptWords().remove }));
    await waitFor(() => expect(part.querySelector('[data-prompt-row="starter-bugs"]')).toBeNull());
    expect(calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/prompts/starter-bugs'))).toBe(true);

    await user.click(await within(part).findByRole('button', { name: promptWords().restore }));
    await waitFor(() => expect(part.querySelector('[data-prompt-row="starter-bugs"]')).toBeTruthy());
    expect(within(part).queryByRole('button', { name: promptWords().restore })).toBeNull();
  });

  it('hides repository starter prompts in Settings and /code in Chat when T3 Code isn’t connected', async () => {
    const user = userEvent.setup();
    const { fetch } = recordingWorld({ prompts: { t3: 'not_connected' } });
    renderApp(PART, mockedServices(fetch));
    const part = await screen.findByTestId('prompts');
    await within(part).findByRole('button', { name: /Weekly summary/ });
    expect(part.querySelector('[data-prompt-row="starter-audit"]')).toBeNull();
    expect(within(part).queryByRole('button', { name: promptWords().restore })).toBeNull();

    renderApp('/chat?new=1', mockedServices(fetch));
    const box = await screen.findByRole('textbox', { name: /anything/ });
    await user.type(box, '/');
    const commands = await screen.findByRole('group', { name: promptWords().commandsGroup });
    expect(within(commands).queryByRole('option', { name: /\/code/ })).toBeNull();
    expect(within(commands).queryByRole('option', { name: /\/council/ })).toBeNull();
    expect(within(commands).getByRole('option', { name: /\/prompt/ })).toBeTruthy();
  });

  it('shows no Prompts on a Whombat that doesn’t have them, and hides /prompt and /code in Chat', async () => {
    const user = userEvent.setup();
    const { fetch } = recordingWorld({ prompts: { available: false } });
    renderApp('/settings?tab=skills', mockedServices(fetch));
    await screen.findByRole('heading', { level: 1, name: 'Skills and prompts' });
    await waitFor(() => expect(screen.queryByTestId('prompts')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();

    renderApp('/chat?new=1', mockedServices(fetch));
    const box = await screen.findByRole('textbox', { name: /anything/ });
    await user.type(box, '/');
    const commands = await screen.findByRole('group', { name: promptWords().commandsGroup });
    expect(within(commands).queryByRole('option', { name: /\/prompt/ })).toBeNull();
    expect(within(commands).queryByRole('option', { name: /\/code/ })).toBeNull();
    expect(within(commands).getByRole('option', { name: /\/automate/ })).toBeTruthy();
  });
});

describe('Save as prompt', () => {
  it('keeps the person’s own message as a prompt from its menu', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingWorld();
    renderApp('/chat', mockedServices(fetch));
    // In the thread of a question of hers (Chat's list has no menus, chat-inbox-web.md).
    await user.click(await screen.findByRole('link', { name: /^Is there new firmware/ }));
    const pane = await screen.findByRole('complementary', { name: 'Thread' });
    const more = await within(pane).findAllByRole('button', { name: 'More actions for your message' });
    await user.click(more[0] as HTMLElement);
    const menu = await screen.findByRole('menu', { name: 'Message actions' });
    await user.click(within(menu).getByRole('menuitem', { name: promptWords().saveFromMessage }));
    const dialog = await screen.findByRole('dialog', { name: promptWords().add });
    const title = within(dialog).getByLabelText(promptWords().fieldTitle) as HTMLInputElement;
    const text = within(dialog).getByLabelText(promptWords().fieldText) as HTMLTextAreaElement;
    expect(title.value.length).toBeGreaterThan(0);
    expect(text.value.startsWith(title.value.replace(/…$/, ''))).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: promptWords().save }));
    expect(await screen.findByText(promptWords().saved)).toBeTruthy();
    const made = calls.find((c) => c.method === 'POST' && c.path.endsWith('/prompts'));
    expect(made?.body).toMatchObject({ text: text.value, onRepository: false });
  });
});

describe('using /code in Chat', () => {
  it('opens the modal, lets you pick prompt, repository, its parts and T3 Code model + effort, and opens its thread', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingWorld();
    const { location } = renderApp('/chat?new=1', mockedServices(fetch));
    const box = await screen.findByRole('textbox', { name: /anything/ });
    await user.type(box, '/code');
    await screen.findByRole('group', { name: promptWords().commandsGroup });
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: promptWords().code.title });
    // It ran before, so it shows in Recent as well as in its own group.
    const audit = await within(dialog).findAllByRole('option', { name: /Find what’s broken/ });
    expect(audit.length).toBe(2);
    await user.click(audit[0] as HTMLElement);
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.choose }));
    await user.click(await within(dialog).findByRole('option', { name: /Fusebox/ }));
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.next }));
    const whole = (await within(dialog).findByRole('checkbox', {
      name: new RegExp(promptWords().code.partsWhole),
    })) as HTMLInputElement;
    expect(whole.checked).toBe(true);
    await user.click(await within(dialog).findByRole('checkbox', { name: /^Billing/ }));
    expect(whole.checked).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.next }));
    await user.click(await within(dialog).findByRole('radio', { name: 'Codex' }));
    await user.click(await within(dialog).findByRole('radio', { name: /GPT 6\.1 Sol/ }));
    await user.click(within(dialog).getByRole('switch', { name: promptWords().code.goOn }));
    await user.click(within(dialog).getByRole('switch', { name: promptWords().code.sameAi }));
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.start }));
    await waitFor(() => expect(location()).toContain('thread='));
    const used = calls.find((c) => c.path.endsWith('/prompts/starter-audit/use'));
    expect(used?.body).toMatchObject({
      project: { id: 'prj_fusebox', title: 'Fusebox' },
      ai: { provider: 'codex', model: 'gpt-6.1-sol' },
      focus: [expect.objectContaining({ name: 'Billing' })],
      goOn: true,
      sameAi: true,
    });
    expect((used?.body as { conversationId?: string } | undefined)?.conversationId).toMatch(/^cnv_/);
  });

  it('sends the answer of a shipped prompt that asks, which the box needs', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingWorld();
    const { location } = renderApp('/chat?new=1', mockedServices(fetch));
    const box = await screen.findByRole('textbox', { name: /anything/ });
    await user.type(box, '/code');
    await screen.findByRole('group', { name: promptWords().commandsGroup });
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: promptWords().code.title });
    await user.type(within(dialog).getByRole('combobox', { name: promptWords().code.promptSearch }), 'swarm');
    await user.click(await within(dialog).findByRole('option', { name: /Unleash the swarm/ }));
    await user.type(await within(dialog).findByRole('textbox', { name: /swarm do/ }), 'Speed up the sync');
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.choose }));
    await user.click(await within(dialog).findByRole('option', { name: /Fusebox/ }));
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.next }));
    await within(dialog).findByRole('checkbox', { name: /^Billing/ });
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.next }));
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.start }));
    await waitFor(() => expect(location()).toContain('thread='));
    const used = calls.find((c) => c.path.endsWith('/prompts/starter-swarm/use'));
    expect(used?.body).toMatchObject({ answer: 'Speed up the sync', project: { id: 'prj_fusebox' } });
    expect(used?.body).not.toHaveProperty('focus');
    expect(used?.body).not.toHaveProperty('goOn');
    expect(used?.body).not.toHaveProperty('sameAi');
    // As the server does, the world refuses it without one.
    const refused = await fetch(`/api/v1/burrows/${burrow.slug}/prompts/starter-swarm/use`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...(used?.body as object), answer: undefined }),
    });
    expect(refused.status).toBe(409);
  });
});
