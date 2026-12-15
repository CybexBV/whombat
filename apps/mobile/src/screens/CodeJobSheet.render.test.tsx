/**
 * `/code` on the phone, drawn over the fixture world: the group chips filter the list, a prompt that asks goes on only
 * once answered and sends its answer with `prompts.use`, the parts ticked go with it as its focus, a big swing has no
 * merge switch, and a project's Start something starts nearby code off and has no Merge without a repository.
 */
import { promptWords } from '@whombat/client';
import { type Prompt, STARTER_PROMPTS, starterPromptId } from '@whombat/core';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps } from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { DEFAULT_CHAT_ID } from '../fixtures/assistant';
import { DELEGATION_AI_OPTIONS } from '../fixtures/delegation';
import { renderOnPhone } from '../test/render';
import { CodeJobSheet } from './CodeJobSheet';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
// The chat's runtime sheet beside the model rows reaches for the navigator, which isn't there in a test.
vi.mock('../navigation/hooks', () => ({ useAppNavigation: () => ({ navigate: () => {} }) }));
vi.mock('react-native-svg', async () => {
  const { createElement } = await import('react');
  const shape = (name: string) => (props: object) => createElement(name, props);
  return { default: shape('Svg'), Path: shape('Path'), Circle: shape('Circle'), G: shape('G') };
});

const w = promptWords('en');

const PROMPTS: Prompt[] = STARTER_PROMPTS.map((s) => ({
  id: starterPromptId(s.key),
  title: s.title,
  description: s.description,
  text: s.text,
  group: s.group,
  ask: s.ask,
  skills: [...s.skills],
  badges: [...s.badges],
  onRepository: true,
  ownIt: false,
  merge: false,
  ai: null,
  starter: true,
  edited: false,
  runs: [],
  updatedAt: null,
}));

async function drawSheet(extra: Partial<ComponentProps<typeof CodeJobSheet>> = {}) {
  const uses: unknown[] = [];
  const onUsed = vi.fn();
  const onClose = vi.fn();
  const screen = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      <CodeJobSheet
        visible
        opening={1}
        prompts={PROMPTS}
        conversationId={DEFAULT_CHAT_ID}
        threadRootId={null}
        onClose={onClose}
        onUsed={onUsed}
        {...extra}
      />
    </BurrowProvider>,
    {
      inner: createFixtureFetch(),
      onRequest: (url, init) => {
        if (url.includes('/prompts/') && url.endsWith('/use') && typeof init?.body === 'string')
          uses.push(JSON.parse(init.body));
      },
    },
  );
  await screen.settle();
  const byId = (id: string) => screen.all('Pressable').find((n) => n.props.testID === id);
  const has = (id: string) => screen.all('View').some((n) => n.props.testID === id);
  const switches = () => screen.all('Switch').map((n) => String(n.props.testID));
  const press = async (node: ReactTestInstance | undefined) => {
    if (!node) throw new Error('not drawn');
    await act(async () => {
      node.props.onPress?.({});
    });
    await screen.settle();
  };
  const rows = () =>
    screen
      .all('Pressable')
      .map((n) => String(n.props.testID ?? ''))
      .filter((id) => id.startsWith('code-prompt-'));
  const button = (label: string) => screen.buttons().find((b) => b.label === label);
  return { screen, uses, onUsed, onClose, byId, has, switches, press, rows, button };
}

describe('/code on the phone', () => {
  it('filters the list by the group chips', async () => {
    const { screen, press, rows, byId, onClose } = await drawSheet();
    const chip = (id: string) => byId(`code-chip-${id}`);
    expect(chip('all')?.props.accessibilityRole).toBe('button');
    expect(chip('all')?.props.accessibilityState.selected).toBe(true);
    expect(byId('code-mode-saved')?.props.accessibilityRole).toBe('button');
    const groupsShown = () => new Set(rows().map((id) => id.split('-')[2]));
    expect(groupsShown().size).toBeGreaterThan(1);

    await press(chip('big'));
    expect(chip('big')?.props.accessibilityState.selected).toBe(true);
    expect(chip('all')?.props.accessibilityState.selected).toBe(false);
    expect([...groupsShown()]).toEqual(['big']);
    expect(rows()).toContain(`code-prompt-big-${starterPromptId('swarm')}`);

    // Each row's label is sentences joined once: no “..”.
    expect(
      rows()
        .map((id) => String(byId(id)?.props.accessibilityLabel))
        .some((l) => l.includes('..')),
    ).toBe(false);

    await press(chip('all'));
    expect(groupsShown().size).toBeGreaterThan(1);
    await press(byId('code-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });

  it('a prompt that asks goes on only once answered; project, parts, then provider and model; start sends them all', async () => {
    const { screen, uses, onUsed, byId, has, switches, press, button } = await drawSheet();
    const id = starterPromptId('challenge-idea');
    expect(has(`code-prompt-asks-big-${id}`)).toBe(true);
    expect(has(`code-prompt-dot-big-${id}`)).toBe(true);

    await press(byId(`code-prompt-big-${id}`));
    expect(has('code-prompt-big-tag')).toBe(true);
    await button(w.code.useOnProject)?.press();
    await screen.settle();
    // Still on the prompt, saying the answer is needed.
    expect(screen.texts()).toContain(w.code.askNeeded);
    expect(switches()).toEqual([]);

    const field = screen.all('TextInput').find((n) => n.props.testID === 'code-prompt-answer');
    await act(async () => {
      field?.props.onChangeText('Sell the shop');
    });
    expect(screen.texts()).toContain(w.code.askGoes);
    await button(w.code.useOnProject)?.press();
    await screen.settle();

    // The project: Next needs one.
    expect(switches()).toEqual([]);
    expect(button(w.code.next)?.disabled).toBe(true);
    await button(w.code.next)?.press();
    expect(button(w.code.start)).toBeUndefined();
    await press(byId('code-project-proj-shop'));
    expect(button(w.code.next)?.disabled).toBe(false);
    await button(w.code.next)?.press();
    await screen.settle();

    // The parts: the whole project until one is ticked, and back to it.
    expect(byId('code-part-whole')?.props.accessibilityState.checked).toBe(true);
    await press(byId('code-part-Billing'));
    await press(byId('code-part-API'));
    expect(byId('code-part-whole')?.props.accessibilityState.checked).toBe(false);
    expect(byId('code-part-Billing')?.props.accessibilityState.checked).toBe(true);
    await press(byId('code-part-API'));
    expect(has('code-parts-found')).toBe(true);
    await button(w.code.next)?.press();
    await screen.settle();

    // The AI: T3 Code's default first, then a provider, then its models.
    expect(byId('code-provider-default')?.props.accessibilityRole).toBe('button');
    expect(byId('code-provider-default')?.props.accessibilityState.selected).toBe(true);
    const provider = DELEGATION_AI_OPTIONS[1] ?? DELEGATION_AI_OPTIONS[0];
    const model = provider?.models[1] ?? provider?.models[0];
    if (!provider || !model) throw new Error('no AI in the fixture world');
    await press(byId(`code-provider-${provider.id}`));
    expect(byId(`code-provider-${provider.id}`)?.props.accessibilityState.selected).toBe(true);
    const modelRow = () =>
      screen
        .all('Pressable')
        .find((n) => n.props.accessibilityRole === 'radio' && n.props.accessibilityLabel === model.label);
    await press(modelRow());
    expect(modelRow()?.props.accessibilityState.checked).toBe(true);

    // No merge switch for a big swing, the note in its place; going on with its recommendations is for this run.
    expect(switches()).toEqual(['code-own-it', 'code-go-on']);
    expect(has('code-merge-note')).toBe(true);
    const goOn = screen.all('Switch').find((n) => n.props.testID === 'code-go-on');
    await act(async () => {
      goOn?.props.onValueChange(true);
    });
    await button(w.code.start)?.press();
    await screen.settle();
    expect(uses).toEqual([
      expect.objectContaining({
        answer: 'Sell the shop',
        merge: false,
        project: { id: 'proj-shop', title: 'Shop' },
        focus: [expect.objectContaining({ name: 'Billing' })],
        goOn: true,
        ai: expect.objectContaining({ provider: provider.id, model: model.id }),
      }),
    ]);
    expect(onUsed).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });

  it('a prompt that doesn’t ask goes straight on, with the merge switch and no answer', async () => {
    const { screen, uses, byId, has, switches, press, button } = await drawSheet();
    const id = starterPromptId('bugs');
    await press(byId(`code-prompt-correct-${id}`));
    expect(screen.all('TextInput').some((n) => n.props.testID === 'code-prompt-answer')).toBe(false);
    await button(w.code.useOnProject)?.press();
    await screen.settle();
    await press(byId('code-project-proj-shop'));
    await button(w.code.next)?.press();
    await screen.settle();
    await button(w.code.next)?.press();
    await screen.settle();
    expect(switches()).toEqual(['code-own-it', 'code-go-on', 'code-merge']);
    expect(has('code-merge-note')).toBe(false);

    // Back goes to the parts, the project (still chosen), the prompt with its words folded, then to the list.
    await press(byId('code-back'));
    expect(byId('code-part-whole')?.props.accessibilityState.checked).toBe(true);
    await press(byId('code-back'));
    expect(byId('code-project-proj-shop')?.props.accessibilityState.checked).toBe(true);
    await press(byId('code-back'));
    expect(button(w.code.useOnProject)).toBeTruthy();
    const text = PROMPTS.find((p) => p.id === id)?.text;
    const words = screen.buttons().find((b) => b.label.startsWith(w.code.showWords));
    expect(words?.label).toContain((text?.length ?? -1).toLocaleString('en'));
    await words?.press();
    expect(screen.texts()).toContain(text);
    await button(w.code.useOnProject)?.press();
    await screen.settle();
    await press(byId('code-back'));
    expect(screen.texts()).not.toContain(text);
    await press(byId('code-back'));
    expect(byId(`code-prompt-correct-${id}`)).toBeTruthy();

    await press(byId(`code-prompt-correct-${id}`));
    await button(w.code.useOnProject)?.press();
    await screen.settle();
    await press(byId('code-project-proj-shop'));
    await button(w.code.next)?.press();
    await screen.settle();
    await button(w.code.next)?.press();
    await screen.settle();
    await button(w.code.start)?.press();
    await screen.settle();
    expect(uses).toHaveLength(1);
    expect(uses[0]).not.toHaveProperty('answer');
    // The whole project: no focus; and the switch left off isn't sent.
    expect(uses[0]).not.toHaveProperty('focus');
    expect(uses[0]).not.toHaveProperty('goOn');
    await screen.unmount();
  });

  it('on a project without a repository: nearby code starts off and nothing merges', async () => {
    const id = starterPromptId('bugs');
    const prompts = PROMPTS.map((p) => (p.id === id ? { ...p, ownIt: true, merge: true } : p));
    const { screen, uses, byId, switches, press, button } = await drawSheet({
      prompts,
      t3ProjectId: 'proj-shop',
      hasRepo: false,
      nearbyOff: true,
    });
    await press(byId(`code-prompt-correct-${id}`));
    await button(w.code.useOnProject)?.press();
    await screen.settle();
    // The project is chosen already: the parts, then the AI and the options.
    await button(w.code.next)?.press();
    await screen.settle();
    expect(switches()).toEqual(['code-own-it', 'code-go-on']);
    expect(screen.all('Switch').find((n) => n.props.testID === 'code-own-it')?.props.value).toBe(false);
    await button(w.code.start)?.press();
    await screen.settle();
    expect(uses).toEqual([expect.objectContaining({ ownIt: false, merge: false })]);
    await screen.unmount();
  });
});
