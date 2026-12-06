import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { defaultSlashCommands, delegationAiWords, promptWords } from '@whombat/client';
import type { Prompt, PromptProject } from '@whombat/core';
import { mara, PRINCIPALS } from '@whombat/fixtures';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { COUNCIL_PROVIDER_OPTIONS } from '../../app/councilSetupFixtures';
import { Composer, type ComposerPrompts } from '../messaging/Composer';
import type { SkillCommand } from '../messaging/model';
import type { PromptModelsState, PromptProjectsState } from './usePrompts';

const prompt = (id: string, title: string, extra: Partial<Prompt> = {}): Prompt => ({
  id,
  title,
  description: null,
  text: `${title}: the words.\nSecond line.`,
  group: 'yours',
  ask: null,
  skills: [],
  badges: [],
  onRepository: true,
  ownIt: false,
  merge: false,
  ai: null,
  starter: false,
  edited: false,
  runs: [],
  updatedAt: null,
  ...extra,
});

const PROMPTS = [
  prompt('starter-audit', 'Find what’s broken', {
    runs: [
      { projectId: 'p-tracker', title: 'Acme Desk', at: new Date(Date.now() - 2 * 86_400_000).toISOString() },
    ],
  }),
  prompt('starter-bugs', 'Hunt for bugs', {
    ownIt: true,
    merge: true,
    ai: { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high', fast: null },
  }),
  prompt('prm_weeklyxxxxxx', 'Weekly summary', { onRepository: false }),
];
const PROJECTS: PromptProject[] = [
  { id: 'p-fusebox', title: 'Fusebox', folder: '~/Code/fusebox' },
  { id: 'p-tracker', title: 'Acme Desk', folder: null },
];
const SKILLS: SkillCommand[] = [
  { name: 'pdf', description: 'Read a PDF', agentId: 'prn_a', agentName: 'Neo', insert: '/pdf ' },
];

function Harness({
  t3Connected = true,
  promptsAvailable = true,
  list = PROMPTS,
  projects = { projects: PROJECTS, t3: 'ready', loading: false },
  models = { options: COUNCIL_PROVIDER_OPTIONS, t3: 'ready', loading: false },
  use = vi.fn(async () => true),
  runCustom = vi.fn(async () => true),
  onCodeOpen = vi.fn(),
  skills = SKILLS,
}: {
  t3Connected?: boolean;
  promptsAvailable?: boolean;
  list?: Prompt[];
  projects?: PromptProjectsState;
  models?: PromptModelsState;
  use?: ComposerPrompts['use'];
  runCustom?: ComposerPrompts['runCustom'];
  onCodeOpen?: (open: boolean) => void;
  skills?: SkillCommand[];
}) {
  const [value, setValue] = useState('');
  const commands = defaultSlashCommands({ promptsAvailable, t3Connected });
  return (
    <Composer
      variant="chat"
      placeholder="Ask Neo anything"
      value={value}
      onValueChange={setValue}
      onSubmit={() => {}}
      mentionables={PRINCIPALS}
      viewerId={mara.id}
      skills={skills}
      prompts={{ commands, list, projects, models, onCodeOpen, use, runCustom }}
    />
  );
}

const box = () => screen.getByRole('textbox', { name: 'Ask Neo anything' }) as HTMLTextAreaElement;

describe('default `/` commands and `/code` modal in Chat’s composer', () => {
  it('lists default commands above skills and hides /code and /council without T3 Code', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness t3Connected={true} />);
    await user.type(box(), '/');
    const list = screen.getByRole('listbox');
    const groups = within(list).getAllByRole('group');
    expect(groups[0]).toBe(within(list).getByRole('group', { name: promptWords().commandsGroup }));
    expect(groups[1]).toBe(within(list).getByRole('group', { name: 'SKILLS' }));
    const options = within(list).getAllByRole('option');
    expect(options.map((o) => o.getAttribute('data-command') ?? 'skill')).toEqual([
      'code',
      'council',
      'prompt',
      'automate',
      'remind',
      'remember',
      'skill',
    ]);
    await user.keyboard('{ArrowUp}{Enter}');
    expect(box().value).toBe('/pdf ');
    unmount();

    render(<Harness t3Connected={false} />);
    await user.type(box(), '/');
    const withoutT3 = within(screen.getByRole('listbox')).getAllByRole('option');
    expect(withoutT3.map((o) => o.getAttribute('data-command') ?? 'skill')).toEqual([
      'prompt',
      'automate',
      'remind',
      'remember',
      'skill',
    ]);
  });

  it('inserts the plain-English starter for /automate', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(box(), '/auto');
    await user.keyboard('{Enter}');
    expect(box().value).toBe(promptWords().slash.automate.insert);
  });

  it('opens the everyday saved prompts picker on /prompt and puts the chosen prompt in the draft', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(box(), '/prompt');
    await user.keyboard('{Enter}');
    const search = await screen.findByRole('combobox', { name: promptWords().savedPicker.search });
    await waitFor(() => expect(search).toBe(document.activeElement));
    const options = within(
      screen.getByRole('listbox', { name: promptWords().savedPicker.title }),
    ).getAllByRole('option');
    // Only everyday (non-repository) prompts appear under /prompt.
    expect(options.map((o) => o.getAttribute('data-saved-prompt'))).toEqual(['prm_weeklyxxxxxx']);
    await user.keyboard('{Enter}');
    expect(box().value).toBe(PROMPTS[2]?.text);
  });

  it('opens the /code modal: Prompt, Project, then provider, model and effort, and sends overrides', async () => {
    const user = userEvent.setup();
    const use = vi.fn(async () => true);
    const onCodeOpen = vi.fn();
    render(<Harness use={use} onCodeOpen={onCodeOpen} />);
    await user.type(box(), '/code');
    await user.keyboard('{Enter}');
    expect(onCodeOpen).toHaveBeenLastCalledWith(true);

    const dialog = await screen.findByRole('dialog', { name: promptWords().code.title });
    const step = () => dialog.querySelector('[data-code-job-modal]')?.getAttribute('data-code-step');
    expect(step()).toBe('prompt');

    // 1. Pick a repository prompt (only repository prompts appear in /code); the preview follows.
    const promptOpts = within(
      within(dialog).getByRole('listbox', { name: promptWords().code.promptLabel }),
    ).getAllByRole('option');
    expect(promptOpts.map((o) => o.getAttribute('data-code-prompt'))).toEqual([
      'starter-audit',
      'starter-bugs',
    ]);
    await user.click(promptOpts[0] as HTMLElement);
    expect(dialog.querySelector('[data-code-preview]')?.getAttribute('data-code-preview')).toBe(
      'starter-audit',
    );
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.choose }));
    expect(step()).toBe('project');

    // 2. Pick a T3 Code project (recently run projects come first); Next needs one.
    const next = within(dialog).getByRole('button', { name: promptWords().code.next });
    expect(next.hasAttribute('disabled')).toBe(true);
    const projectOpts = within(
      within(dialog).getByRole('listbox', { name: promptWords().code.projectLabel }),
    ).getAllByRole('option');
    expect(projectOpts.map((o) => o.getAttribute('data-code-project'))).toEqual(['p-tracker', 'p-fusebox']);
    expect(projectOpts[0]?.textContent).toContain('2 days ago');
    await user.click(projectOpts[1] as HTMLElement);
    await user.click(next);
    expect(step()).toBe('model');

    // Back keeps the project, Next comes back to the model.
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.back }));
    expect(step()).toBe('project');
    expect(dialog.querySelector('[data-code-project="p-fusebox"]')?.getAttribute('aria-selected')).toBe(
      'true',
    );
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.next }));

    // 3. T3 Code's default lists no models; a provider lists its own, starting on its first.
    const providers = within(dialog).getByRole('group', { name: promptWords().code.providerLabel });
    expect(
      (within(providers).getByRole('radio', { name: promptWords().aiDefault }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(dialog.querySelector('[data-code-model]')).toBeNull();
    await user.click(within(providers).getByRole('radio', { name: 'Codex' }));
    const modelGroup = within(dialog).getByRole('group', { name: promptWords().code.modelLabel });
    const listed = [...modelGroup.querySelectorAll('[data-code-model]')].map((m) =>
      m.getAttribute('data-code-model'),
    );
    expect(listed.every((key) => key?.startsWith('codex'))).toBe(true);
    expect((within(modelGroup).getAllByRole('radio')[0] as HTMLInputElement).checked).toBe(true);
    await user.click(within(modelGroup).getByRole('radio', { name: /GPT 6\.1 Sol/ }));
    const effortGroup = await within(dialog).findByRole('group', { name: delegationAiWords().effort });
    await user.click(within(effortGroup).getByRole('radio', { name: 'Extra high' }));

    // Toggle merge on for this single run.
    await user.click(within(dialog).getByRole('switch', { name: promptWords().merge }));

    await user.click(within(dialog).getByRole('button', { name: promptWords().code.start }));
    await waitFor(() => expect(use).toHaveBeenCalledTimes(1));
    expect(use).toHaveBeenCalledWith(PROMPTS[0], expect.objectContaining({ id: 'p-fusebox' }), {
      ai: { provider: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh', fast: true },
      ownIt: false,
      merge: true,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(box().value).toBe('');
  });

  it('pre-fills provider, model and switches from a prompt’s saved defaults and runs a custom prompt', async () => {
    const user = userEvent.setup();
    const runCustom = vi.fn(async () => true);
    render(<Harness runCustom={runCustom} />);
    await user.type(box(), '/code');
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: promptWords().code.title });

    // Choosing a prompt with saved AI and switches pre-fills them.
    await user.click(within(dialog).getByRole('option', { name: /Hunt for bugs/ }));
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.choose }));
    await user.click(within(dialog).getByRole('option', { name: /Fusebox/ }));
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.next }));
    const providers = within(dialog).getByRole('group', { name: promptWords().code.providerLabel });
    expect((within(providers).getByRole('radio', { name: 'Claude' }) as HTMLInputElement).checked).toBe(true);
    expect(
      (within(dialog).getByRole('radio', { name: /Claude Opus 5\.5/ }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(
      within(dialog).getByRole('switch', { name: promptWords().ownIt }).getAttribute('aria-checked'),
    ).toBe('true');
    expect(
      within(dialog).getByRole('switch', { name: promptWords().merge }).getAttribute('aria-checked'),
    ).toBe('true');

    // Back twice to the prompt, Custom words, then on to the start.
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.back }));
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.back }));
    await user.click(within(dialog).getByRole('tab', { name: promptWords().code.customTab }));
    const choose = within(dialog).getByRole('button', { name: promptWords().code.choose });
    expect(choose.hasAttribute('disabled')).toBe(true);
    await user.type(
      within(dialog).getByPlaceholderText(promptWords().code.customPlaceholder),
      'Add a health endpoint',
    );
    await user.click(choose);
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.next }));
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.start }));
    await waitFor(() => expect(runCustom).toHaveBeenCalledTimes(1));
    expect(runCustom).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Add a health endpoint',
        project: expect.objectContaining({ id: 'p-fusebox' }),
        ai: expect.objectContaining({ provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high' }),
      }),
    );
  });

  it('keeps a prompt that asks on its first step until it is answered, then sends the answer', async () => {
    const user = userEvent.setup();
    const use = vi.fn(async () => true);
    const swarm = prompt('starter-swarm', 'Unleash the swarm', {
      group: 'big',
      ask: { question: 'What should the swarm do?', hint: 'The task' },
    });
    render(<Harness use={use} list={[...PROMPTS, swarm]} />);
    await user.type(box(), '/code');
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: promptWords().code.title });
    const step = () => dialog.querySelector('[data-code-job-modal]')?.getAttribute('data-code-step');

    const row = dialog.querySelector('[data-code-prompt="starter-swarm"]') as HTMLElement;
    expect(row.querySelector('[data-code-asks]')).toBeTruthy();
    await user.click(row);
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.choose }));
    expect(step()).toBe('prompt');
    const answer = within(dialog).getByRole('textbox', { name: 'What should the swarm do?' });
    expect(document.activeElement).toBe(answer);
    expect(dialog.querySelector('[data-code-ask]')?.getAttribute('data-code-ask')).toBe('needed');

    await user.type(answer, 'Make the sync faster');
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.choose }));
    expect(step()).toBe('project');
    expect(dialog.querySelector('[data-code-chosen]')?.textContent).toContain('Make the sync faster');
    await user.click(within(dialog).getByRole('option', { name: /Fusebox/ }));
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.next }));
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.start }));
    await waitFor(() => expect(use).toHaveBeenCalledTimes(1));
    expect(use).toHaveBeenCalledWith(
      swarm,
      expect.objectContaining({ id: 'p-fusebox' }),
      expect.objectContaining({ answer: 'Make the sync faster', merge: false }),
    );
  });

  it('hides the merge switch for a big swing and never merges it', async () => {
    const user = userEvent.setup();
    const use = vi.fn(async () => true);
    const big = prompt('starter-design', 'Redesign it', { group: 'big', merge: true });
    render(<Harness use={use} list={[...PROMPTS, big]} />);
    await user.type(box(), '/code');
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: promptWords().code.title });
    await user.click(dialog.querySelector('[data-code-prompt="starter-design"]') as HTMLElement);
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.choose }));
    await user.click(within(dialog).getByRole('option', { name: /Fusebox/ }));
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.next }));
    expect(within(dialog).queryByRole('switch', { name: promptWords().merge })).toBeNull();
    expect(dialog.querySelector('[data-code-no-merge]')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: promptWords().code.start }));
    await waitFor(() => expect(use).toHaveBeenCalledTimes(1));
    expect(use).toHaveBeenCalledWith(big, expect.anything(), expect.objectContaining({ merge: false }));
  });

  it('groups the prompts, finds one by its description and moves with the arrow keys through Recent', async () => {
    const user = userEvent.setup();
    const use = vi.fn(async () => true);
    const ran = new Date(Date.now() - 86_400_000).toISOString();
    const list = [
      prompt('starter-simplify', 'Remove needless complexity', {
        group: 'clean',
        description: 'Takes out wrappers that do nothing.',
        runs: [{ projectId: 'p-fusebox', title: 'Fusebox', at: ran }],
      }),
      prompt('starter-faster', 'Make it faster', { group: 'speed', skills: ['delusional-mode'] }),
      ...PROMPTS,
    ];
    render(<Harness use={use} list={list} />);
    await user.type(box(), '/code');
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: promptWords().code.title });
    const groups = () =>
      [...dialog.querySelectorAll('[data-code-group]')].map((g) => g.getAttribute('data-code-group'));
    expect(groups()).toEqual(['recent', 'clean', 'speed', 'yours']);

    // The recent prompt shows in Recent and in its own group; the arrows move on from one to the other.
    const search = within(dialog).getByRole('combobox', { name: promptWords().code.promptSearch });
    await waitFor(() => expect(document.activeElement).toBe(search));
    const activeRow = () => dialog.querySelector('[role="option"][aria-selected="true"]');
    expect(activeRow()?.getAttribute('data-code-prompt')).toBe('starter-simplify');
    expect(activeRow()?.getAttribute('data-code-section')).toBe('recent');
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(activeRow()?.getAttribute('data-code-prompt')).toBe('starter-simplify');
    expect(activeRow()?.getAttribute('data-code-section')).toBe('clean');
    await user.keyboard('{ArrowDown}');
    expect(activeRow()?.getAttribute('data-code-prompt')).toBe('starter-faster');
    expect(dialog.querySelector('[data-code-skills]')?.textContent).toContain('delusional-mode');

    // A word of a description finds its prompt.
    await user.type(search, 'wrappers');
    const found = within(within(dialog).getByRole('listbox')).getAllByRole('option');
    expect(found.map((o) => o.getAttribute('data-code-prompt'))).toEqual(['starter-simplify']);
    await user.keyboard('{Enter}');
    expect(dialog.querySelector('[data-code-chosen]')?.getAttribute('data-code-chosen')).toBe(
      'starter-simplify',
    );
  });
});
