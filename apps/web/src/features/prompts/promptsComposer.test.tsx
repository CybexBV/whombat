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
  text: `${title}: the words.\nSecond line.`,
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

  it('inserts plain-English starters for /automate, /remind, /remember and /council', async () => {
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

  it('opens the /code modal with Prompt → Project → T3 Code model + effort, and sends overrides', async () => {
    const user = userEvent.setup();
    const use = vi.fn(async () => true);
    const onCodeOpen = vi.fn();
    render(<Harness use={use} onCodeOpen={onCodeOpen} />);
    await user.type(box(), '/code');
    await user.keyboard('{Enter}');
    expect(onCodeOpen).toHaveBeenLastCalledWith(true);

    const dialog = await screen.findByRole('dialog', { name: promptWords().code.title });
    const start = within(dialog).getByRole('button', { name: promptWords().code.start });
    expect(start.hasAttribute('disabled')).toBe(true);

    // 1. Pick a repository prompt (only repository prompts appear in /code).
    const promptOpts = within(
      within(dialog).getByRole('listbox', { name: promptWords().code.promptLabel }),
    ).getAllByRole('option');
    expect(promptOpts.map((o) => o.getAttribute('data-code-prompt'))).toEqual([
      'starter-audit',
      'starter-bugs',
    ]);
    await user.click(promptOpts[0] as HTMLElement);

    // 2. Pick a T3 Code project (recently run projects come first).
    const projectOpts = within(
      within(dialog).getByRole('listbox', { name: promptWords().code.projectLabel }),
    ).getAllByRole('option');
    expect(projectOpts.map((o) => o.getAttribute('data-code-project'))).toEqual(['p-tracker', 'p-fusebox']);
    expect(projectOpts[0]?.textContent).toContain('2 days ago');
    await user.click(projectOpts[1] as HTMLElement);

    // 3. Pick a T3 Code model + effort from T3 Code's own options.
    const modelGroup = within(dialog).getByRole('group', { name: promptWords().code.modelLabel });
    const gpt = within(modelGroup).getByRole('radio', { name: /GPT 6\.1 Sol/ });
    await user.click(gpt);
    const effortGroup = await within(dialog).findByRole('group', { name: delegationAiWords().effort });
    const xhigh = within(effortGroup).getByRole('radio', { name: 'Extra high' });
    await user.click(xhigh);

    // Toggle merge on for this single run.
    await user.click(within(dialog).getByRole('switch', { name: promptWords().merge }));

    expect(start.hasAttribute('disabled')).toBe(false);
    await user.click(start);
    await waitFor(() => expect(use).toHaveBeenCalledTimes(1));
    expect(use).toHaveBeenCalledWith(PROMPTS[0], expect.objectContaining({ id: 'p-fusebox' }), {
      ai: { provider: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh', fast: true },
      ownIt: false,
      merge: true,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(box().value).toBe('');
  });

  it('pre-fills model, effort and switches from a prompt’s saved defaults and runs a custom prompt', async () => {
    const user = userEvent.setup();
    const runCustom = vi.fn(async () => true);
    render(<Harness runCustom={runCustom} />);
    await user.type(box(), '/code');
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: promptWords().code.title });

    // Selecting a prompt with saved AI/switches pre-fills them.
    await user.click(within(dialog).getByRole('option', { name: /Hunt for bugs/ }));
    expect(
      within(dialog).getByRole('switch', { name: promptWords().ownIt }).getAttribute('aria-checked'),
    ).toBe('true');
    expect(
      within(dialog).getByRole('switch', { name: promptWords().merge }).getAttribute('aria-checked'),
    ).toBe('true');
    expect(
      (within(dialog).getByRole('radio', { name: /Claude Opus 5\.5/ }) as HTMLInputElement).checked,
    ).toBe(true);

    // Switch to Custom prompt, type text, pick project and start.
    await user.click(within(dialog).getByRole('tab', { name: promptWords().code.customTab }));
    await user.type(
      within(dialog).getByPlaceholderText(promptWords().code.customPlaceholder),
      'Add a health endpoint',
    );
    await user.click(within(dialog).getByRole('option', { name: /Fusebox/ }));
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
});
