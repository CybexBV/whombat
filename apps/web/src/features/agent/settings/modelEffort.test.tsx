/**
 * The agent's model and effort on Settings → AI account (Whombat model-effort.md ME-01…ME-07; AP-1128…AP-1130;
 * one-agent.md AP-4927), in the fixture world with the models (modelFixtures.ts, AP-1134): the agent on Claude Code with
 * Fable at High effort, whose last turn ran on the default model.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { settingsAssistantWords } from '@whombat/client';
import type { AgentSetupStatus } from '@whombat/core/domain';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../../app/fixtureFetch';
import { ASSISTANT_NAME } from '../../../app/oneFixtures';
import { mockedServices, renderApp } from '../../../test/renderApp';

const AUTOMATIC = /Medium for conversations/;
/** The note on the last turn, which ran on the default model. */
const NOTE = /Fable wasn’t available on Priya’s sign-in/;
const MODEL = '/settings?tab=ai';

type Write = { method: string; path: string; body: unknown };

/**
 * The fixture world with the models, recording every write; `respond` may answer one itself, `setup` change what the
 * runner reports.
 */
function server(
  options: {
    respond?: (w: Write) => Response | undefined;
    setup?: (s: AgentSetupStatus) => AgentSetupStatus;
    /** A model on the network saved (hermes-engine-app.md AP-5047). */
    localModel?: boolean;
  } = {},
) {
  const base = createWebFixtureFetch({ models: true, localModel: options.localModel ?? false });
  const writes: Write[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const method = init?.method ?? 'GET';
    const path = url.pathname.replace('/api/v1', '');
    if (method !== 'GET') {
      const write = { method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined };
      writes.push(write);
      const scripted = options.respond?.(write);
      if (scripted) return scripted;
    }
    const res = await base(new Request(url, init), init);
    if (options.setup && method === 'GET' && path === `/burrows/${burrow.slug}/host/agents`)
      return Response.json(options.setup((await res.json()) as AgentSetupStatus));
    return res;
  }) as unknown as typeof globalThis.fetch;
  return { fetch, writes };
}

const W = settingsAssistantWords(ASSISTANT_NAME);

async function modelGroup() {
  return screen.findByRole('radiogroup', { name: 'Model' });
}

type User = ReturnType<typeof userEvent.setup>;

/** AI account → How it works → Customize: the model editor, with its models. */
async function openModel(user: User) {
  await user.click(await screen.findByRole('button', { name: W.ai.customizeLabel }));
  return modelGroup();
}

/** AI account → Change: the provider editor. */
async function openProvider(user: User) {
  await user.click(await screen.findByRole('button', { name: W.ai.changeLabel }));
  return screen.findByRole('group', { name: 'AI provider' });
}

const saveButton = () => screen.getByRole('button', { name: W.common.save });

const checked = (group: HTMLElement) =>
  within(group)
    .getAllByRole('radio')
    .filter((r) => (r as HTMLInputElement).checked)
    .map((r) => r.closest('label')?.textContent);

describe('Settings → AI account: MODEL and EFFORT (AP-1128)', () => {
  it('opens the editor straight from the model preferences shortcut', async () => {
    renderApp(`${MODEL}#model-preferences`, mockedServices(server().fetch));
    expect(await modelGroup()).toBeTruthy();
  });

  it('lists the tool’s models after “Default (Opus)”, the levels the model takes, and the note on the last turn', async () => {
    const user = userEvent.setup();
    renderApp(MODEL, mockedServices(server().fetch));
    // The page says the model in one line, with the note on its last turn, and edits nothing until Customize.
    const row = await screen.findByRole('button', { name: W.ai.customizeLabel });
    expect(row.textContent).toMatch(/Fable/);
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(screen.queryByRole('radiogroup', { name: 'Model' })).toBeNull();
    const models = await openModel(user);
    const labels = within(models)
      .getAllByRole('radio')
      .map((r) => r.closest('label')?.textContent);
    expect(labels).toHaveLength(5);
    expect(labels[0]).toBe('Default (Opus)');
    expect(checked(models)).toEqual([expect.stringMatching(/^Fable/)]);
    expect(screen.getByText(NOTE)).toBeTruthy();
    const effort = screen.getByRole('radiogroup', { name: 'Effort' });
    expect(within(effort).getAllByRole('radio')).toHaveLength(6);
    expect((within(effort).getByRole('radio', { name: 'High' }) as HTMLInputElement).checked).toBe(true);
    // Nothing changed yet.
    expect(saveButton().hasAttribute('disabled')).toBe(true);
  });

  it('offers only the default and every level while the runner hasn’t listed the models', async () => {
    const setup = (s: AgentSetupStatus) => ({
      ...s,
      providers: s.providers.map(({ models: _models, ...p }) => p),
    });
    const user = userEvent.setup();
    renderApp(MODEL, mockedServices(server({ setup }).fetch));
    const models = await openModel(user);
    expect(
      within(models)
        .getAllByRole('radio')
        .map((r) => r.closest('label')?.textContent),
    ).toEqual(['Default', 'fable']);
    const effort = screen.getByRole('radiogroup', { name: 'Effort' });
    expect(within(effort).getAllByRole('radio')).toHaveLength(7);
    expect(screen.getByText(/fable wasn’t available/)).toBeTruthy();
  });
});

describe('Saving the model runtime (AP-1129)', () => {
  it('sends the model with an effort change, in one agents.update, and says so', async () => {
    const { fetch, writes } = server();
    const user = userEvent.setup();
    renderApp(MODEL, mockedServices(fetch));
    await openModel(user);
    await user.click(screen.getByRole('radio', { name: 'Max' }));
    await user.click(saveButton());
    expect((await screen.findByRole('status')).textContent).toBe(
      `Updated ${ASSISTANT_NAME}’s model and effort.`,
    );
    expect(writes).toEqual([
      {
        method: 'PATCH',
        path: `/burrows/burrow-hq/agent`,
        body: { runtime: { provider: 'claude', model: 'fable', effort: 'max' } },
      },
    ]);
    // Back on the page with the new line; the same model, so the note about its last turn stays.
    expect((await screen.findByRole('button', { name: W.ai.customizeLabel })).textContent).toMatch(/Max/);
    expect(screen.getByText(NOTE)).toBeTruthy();
  });

  it('saves a new model with Automatic, and the note goes', async () => {
    const { fetch, writes } = server();
    const user = userEvent.setup();
    renderApp(MODEL, mockedServices(fetch));
    const models = await openModel(user);
    await user.click(within(models).getByRole('radio', { name: /^Sonnet/ }));
    await user.click(screen.getByRole('radio', { name: 'Automatic' }));
    expect(screen.getByText(AUTOMATIC)).toBeTruthy();
    await user.click(saveButton());
    expect((await screen.findByRole('status')).textContent).toBe(
      `Updated ${ASSISTANT_NAME}’s model and effort.`,
    );
    expect(writes.map((w) => w.body)).toEqual([{ runtime: { provider: 'claude', model: 'sonnet' } }]);
    await waitFor(() => expect(screen.queryByText(NOTE)).toBeNull());
    expect(checked(await openModel(userEvent.setup()))).toEqual([expect.stringMatching(/^Sonnet/)]);
  });

  it('runs on Claude Code or ChatGPT, and ChatGPT is “Ready” without the runner’s version (AP-5611, AP-5613)', async () => {
    const { fetch } = server();
    const user = userEvent.setup();
    renderApp(MODEL, mockedServices(fetch));
    const providers = await openProvider(user);
    expect(within(providers).getByRole('radio', { name: 'Claude Code' })).toBeTruthy();
    expect(within(providers).getByRole('radio', { name: 'ChatGPT' })).toBeTruthy();
    expect(within(providers).queryByRole('radio', { name: 'Codex' })).toBeNull();
    expect(screen.getByText(/^Ready · 2\.1\.296 \(Claude Code\) on this machine\.$/)).toBeTruthy();
    await user.click(within(providers).getByRole('radio', { name: 'ChatGPT' }));
    expect(await screen.findByText('Ready on this machine.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Hermes|Codex/);
  });

  it('keeps the effort within what a new model takes, and a new provider clears both', async () => {
    const { fetch, writes } = server();
    const user = userEvent.setup();
    renderApp(MODEL, mockedServices(fetch));
    const providers = await openProvider(user);
    await user.click(within(providers).getByRole('radio', { name: 'ChatGPT' }));
    await user.click(saveButton());
    await waitFor(() => expect(writes.map((w) => w.body)).toEqual([{ runtime: { provider: 'codex' } }]));
    const models = await openModel(user);
    await user.click(within(models).getByRole('radio', { name: /^GPT-6\.1-Sol/ }));
    const effort = screen.getByRole('radiogroup', { name: 'Effort' });
    await user.click(within(effort).getByRole('radio', { name: 'Ultra' }));
    // GPT-5.5 goes up to Extra high: the nearest level it takes.
    await user.click(within(models).getByRole('radio', { name: /^GPT-5\.5/ }));
    expect((within(effort).getByRole('radio', { name: 'Extra high' }) as HTMLInputElement).checked).toBe(
      true,
    );
    expect(within(effort).queryByRole('radio', { name: 'Ultra' })).toBeNull();
    await user.click(screen.getByRole('button', { name: W.common.cancel }));

    const again = await openProvider(user);
    await user.click(within(again).getByRole('radio', { name: 'Claude Code' }));
    await user.click(saveButton());
    expect((await screen.findByRole('status')).textContent).toContain(ASSISTANT_NAME);
    expect(writes.map((w) => w.body)).toEqual([
      { runtime: { provider: 'codex' } },
      { runtime: { provider: 'claude' } },
    ]);
    expect(checked(await openModel(user))).toEqual(['Default (Opus)']);
    expect((screen.getByRole('radio', { name: 'Automatic' }) as HTMLInputElement).checked).toBe(true);
  });

  it('shows the server’s refusal and keeps the choice', async () => {
    const message = 'Fable doesn’t take Max effort.';
    const { fetch } = server({
      respond: (w) =>
        w.method === 'PATCH'
          ? Response.json(
              { error: { code: 'validation_failed', message, fields: { runtime: [message] } } },
              { status: 422 },
            )
          : undefined,
    });
    const user = userEvent.setup();
    renderApp(MODEL, mockedServices(fetch));
    await openModel(user);
    await user.click(screen.getByRole('radio', { name: 'Max' }));
    await user.click(saveButton());
    expect(await screen.findByText(message)).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'Max' }) as HTMLInputElement).checked).toBe(true);
    expect(saveButton().hasAttribute('disabled')).toBe(false);
  });
});

describe('Settings → AI account on Custom', () => {
  it('lists the burrow’s models and takes another by name; no effort or fast replies', async () => {
    const { fetch, writes } = server({ localModel: true });
    const user = userEvent.setup();
    renderApp(MODEL, mockedServices(fetch));
    const providers = await openProvider(user);
    await user.click(within(providers).getByRole('radio', { name: 'Custom' }));
    expect(screen.getByText('Llama on the NAS. It answers.')).toBeTruthy();
    await user.click(saveButton());
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.body).toEqual({ runtime: { provider: 'local' } });
    const models = await openModel(user);
    expect(
      within(models)
        .getAllByRole('radio')
        .map((r) => r.closest('label')?.textContent),
    ).toEqual(['Default (Llama on the NAS)', 'Llama on the NAS', 'qwen3:32b', 'mistral-small']);
    expect(screen.queryByRole('radiogroup', { name: 'Effort' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Fast replies' })).toBeNull();

    await user.type(screen.getByLabelText('Another model'), 'gemma3:27b');
    await user.click(screen.getByRole('button', { name: 'Use' }));
    expect(checked(models)).toEqual(['gemma3:27b']);
    await user.click(saveButton());
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]?.body).toEqual({ runtime: { provider: 'local', model: 'gemma3:27b' } });
  });
});

describe('Settings → AI account background model', () => {
  it('defaults to “Same as the main model”, lists only the chosen provider’s models, saves and clears on provider switch', async () => {
    const { fetch, writes } = server();
    const user = userEvent.setup();
    renderApp(MODEL, mockedServices(fetch));
    await openModel(user);
    const bgGroup = screen.getByRole('radiogroup', { name: 'Background model' });
    expect(checked(bgGroup)).toEqual(['Same as the main model']);
    expect(
      within(bgGroup)
        .getAllByRole('radio')
        .map((r) => r.closest('label')?.querySelector('span > span')?.textContent),
    ).toEqual(['Same as the main model', 'Opus', 'Fable', 'Sonnet', 'Haiku']);

    await user.click(within(bgGroup).getByRole('radio', { name: /^Haiku/ }));
    await user.click(saveButton());
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.body).toEqual({
      runtime: { provider: 'claude', model: 'fable', backgroundModel: 'haiku', effort: 'high' },
    });

    // Picking “Same as the main model” sends explicit null so the server clears it.
    await openModel(user);
    await user.click(
      within(screen.getByRole('radiogroup', { name: 'Background model' })).getByRole('radio', {
        name: 'Same as the main model',
      }),
    );
    await user.click(saveButton());
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]?.body).toEqual({
      runtime: { provider: 'claude', model: 'fable', backgroundModel: null, effort: 'high' },
    });

    // Another provider starts from its own defaults and offers only its own models.
    const providers = await openProvider(user);
    await user.click(within(providers).getByRole('radio', { name: 'ChatGPT' }));
    await user.click(saveButton());
    await waitFor(() => expect(writes).toHaveLength(3));
    await openModel(user);
    const codexBg = screen.getByRole('radiogroup', { name: 'Background model' });
    expect(checked(codexBg)).toEqual(['Same as the main model']);
    expect(within(codexBg).queryByRole('radio', { name: /^Haiku/ })).toBeNull();
    expect(within(codexBg).getByRole('radio', { name: /^GPT-6\.1-Sol/ })).toBeTruthy();
  });

  it('hides the background model picker on an older box (protocol minor 2) and omits it when saving', async () => {
    const { fetch, writes } = server();
    const user = userEvent.setup();
    renderApp(MODEL, mockedServices(fetch, { protocolMinor: 2 }));
    await openModel(user);
    expect(screen.queryByRole('radiogroup', { name: 'Background model' })).toBeNull();

    await user.click(screen.getByRole('radio', { name: 'Max' }));
    await user.click(saveButton());
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.body).toEqual({ runtime: { provider: 'claude', model: 'fable', effort: 'max' } });
    expect((await screen.findByRole('status')).textContent).toBe(
      `Updated ${ASSISTANT_NAME}’s model and effort.`,
    );
  });

  it('confirms saves from the box’s response: warns and never toasts saved when the box strips backgroundModel', async () => {
    const base = createWebFixtureFetch({ models: true });
    const { fetch, writes } = server({
      respond: (w) => {
        if (w.method !== 'PATCH' || w.path !== '/burrows/burrow-hq/agent') return undefined;
        // Simulate an older runtime stripping `backgroundModel` and answering 200 OK without it.
        const body = w.body as { runtime?: Record<string, unknown> };
        const { backgroundModel: _dropped, ...kept } = body.runtime ?? {};
        return base(
          new Request('http://whombat.test/api/v1/burrows/burrow-hq/agent', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ runtime: kept }),
          }),
        ) as unknown as Response;
      },
    });
    const user = userEvent.setup();
    renderApp(MODEL, mockedServices(fetch));
    await openModel(user);
    const bgGroup = screen.getByRole('radiogroup', { name: 'Background model' });
    await user.click(within(bgGroup).getByRole('radio', { name: /^Haiku/ }));
    await user.click(saveButton());
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(await screen.findByText(/Update this Whombat/i)).toBeTruthy();
    expect(screen.queryByText(`Updated ${ASSISTANT_NAME}’s model and effort.`)).toBeNull();
    // Picker reflects what the box actually kept, not the stripped request.
    expect(checked(bgGroup)).toEqual(['Same as the main model']);
  });
});
