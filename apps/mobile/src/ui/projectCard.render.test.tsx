/**
 * A software project's work pinned on top of its thread, on the phone (Whombat projects.md): folded to one line until
 * tapped, then the task list of whoever works on the step, GitHub's checks while the step waits for them, what it waits
 * for from the person, and All steps.
 */
import type { ProjectWork } from '@whombat/core';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { raiseKeyboard } from '../test/native/react-native';
import { renderOnPhone } from '../test/render';
import { type ProjectPress, ProjectWorkBar } from './projectCard';

const opened = vi.fn();
vi.mock('../navigation/hooks', () => ({ useOpenUrl: () => opened }));

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const LEAD: NonNullable<ProjectWork['thread']> = {
  kind: 'lead',
  title: 'Dusty - Rooms page',
  url: 'https://t3.example.com/lead-rooms-page',
  program: 'Claude · claude-opus-5-5',
  since: ago(12),
};

// Each project its own: the open or folded state is remembered per project for the app's session.
let made = 0;
const work = (over: Partial<ProjectWork> = {}): ProjectWork => ({
  id: `prj_${++made}`,
  conversationId: 'cnv_chat' as ProjectWork['conversationId'],
  rootId: 'msg_root' as ProjectWork['rootId'],
  agentId: 'prn_dusty' as ProjectWork['agentId'],
  title: 'Guest Wi-Fi page',
  state: 'running',
  needsYou: false,
  live: true,
  steps: 6,
  done: 2,
  step: { n: 3, title: 'QR code and share screen' },
  label: 'Building',
  waiting: null,
  activity: 'Builder: Editing the share screen',
  activityAt: ago(1),
  thread: LEAD,
  phase: 'building',
  tasks: [
    { text: 'Share screen with the QR code', state: 'done' },
    { text: 'Show the password under the code', state: 'now' },
    { text: 'Tests for the share screen', state: 'next' },
  ],
  helpers: [
    { title: 'Running the tests', kind: 'shell', state: 'working', since: ago(4) },
    { title: 'Checking the Dutch words', kind: 'subagent', state: 'working', since: ago(1) },
  ],
  next: { n: 4, title: 'Time limits for guests' },
  planId: 'pln_guest' as ProjectWork['planId'] & string,
  ...over,
});

async function draw(w: ProjectWork, onOpenPlan = vi.fn(), onPress: ProjectPress | null = null) {
  const phone = await renderOnPhone(
    <ProjectWorkBar work={w} agent="Dusty" onOpenPlan={onOpenPlan} onPress={onPress} />,
  );
  const ids = () =>
    ['View', 'ScrollView', 'Text'].flatMap((type) =>
      phone.all(type).map((n) => String(n.props.testID ?? '')),
    );
  const has = (id: string) => ids().includes(id);
  const count = (prefix: string) => ids().filter((id) => id.startsWith(prefix)).length;
  const head = () => phone.buttons().find((b) => b.label.includes('Guest Wi-Fi page'));
  const text = () => phone.texts().join('\n');
  return { phone, has, count, head, text, onOpenPlan };
}

describe('a project’s work on top of its thread, on the phone', () => {
  it('is one line until tapped, then lists the tasks, helpers, what comes next and All steps', async () => {
    const { phone, has, count, head, text, onOpenPlan } = await draw(work());
    try {
      expect(has('project-work-live')).toBe(true);
      expect(has('project-mark-live')).toBe(true);
      // Folded: the task at work and where the step stands, nothing of the list.
      expect(head()).toBeTruthy();
      expect(text()).toContain('Show the password under the code');
      expect(text()).toContain('Step 3 of 6');
      expect(text()).toContain('2 more at work');
      expect(has('project-work-body')).toBe(false);
      expect(text()).not.toContain('Tests for the share screen');

      await head()?.press();
      expect(has('project-work-body')).toBe(true);
      // Open: the step and its title on top, the builder's tasks, its helpers, and what comes next.
      expect(text()).toContain('QR code and share screen');
      expect(count('project-task-done')).toBe(1);
      expect(count('project-task-now')).toBe(1);
      expect(count('project-task-next')).toBe(1);
      expect(count('project-helper-shell')).toBe(1);
      expect(count('project-helper-subagent')).toBe(1);
      expect(text()).toContain('in the background');
      expect(text()).toContain('Builder');
      expect(text()).toContain('Opus 5.5');
      expect(text()).toContain('Time limits for guests');

      const link = phone.all('Pressable').find((n) => n.props.accessibilityRole === 'link');
      expect(link?.props.accessibilityLabel).toBe('Open in T3 Code');
      await act(async () => link?.props.onPress?.({}));
      expect(opened).toHaveBeenCalledWith(LEAD.url);

      await phone
        .buttons()
        .find((b) => b.label === 'All steps')
        ?.press();
      expect(onOpenPlan).toHaveBeenCalledWith('pln_guest');
    } finally {
      await phone.unmount();
    }
  });

  it('folds itself when the keyboard comes up, and stays as it was left', async () => {
    const w = work();
    const first = await draw(w);
    try {
      await first.head()?.press();
      expect(first.has('project-work-body')).toBe(true);
      await act(async () => raiseKeyboard());
      expect(first.has('project-work-body')).toBe(false);
      await first.head()?.press();
    } finally {
      await first.phone.unmount();
    }
    // The same project drawn again (the thread opened again) comes back open.
    const again = await draw(w);
    try {
      expect(again.has('project-work-body')).toBe(true);
    } finally {
      await again.phone.unmount();
    }
  });

  it('lists GitHub’s checks while the step waits for them', async () => {
    const checks = work({
      live: false,
      phase: 'checks',
      label: 'Review passed',
      activity: null,
      activityAt: null,
      tasks: [],
      helpers: [],
      checks: [
        { name: 'public-ci', state: 'running' },
        { name: 'guard', state: 'passed' },
        { name: 'lint', state: 'failed' },
      ],
    });
    const { phone, has, count, head, text } = await draw(checks);
    try {
      expect(has('project-mark-calm')).toBe(true);
      expect(text()).toContain('GitHub’s checks are running');
      expect(text()).toContain('1 of 3 done');
      await head()?.press();
      expect(count('project-check-running')).toBe(1);
      expect(count('project-check-passed')).toBe(1);
      expect(count('project-check-failed')).toBe(1);
      for (const word of ['public-ci', 'guard', 'passed', 'failed']) expect(text()).toContain(word);
      // Nobody builds now: no builder row, no tasks.
      expect(text()).not.toContain('Builder');
      expect(count('project-task-')).toBe(0);
    } finally {
      await phone.unmount();
    }
  });

  it('turns amber and says why it waits for the person, and what to tell the assistant', async () => {
    const paused = work({
      state: 'paused',
      needsYou: true,
      live: false,
      phase: null,
      label: 'Paused',
      waiting: 'The share screen failed its review nine times.',
      activity: null,
      activityAt: null,
    });
    const { phone, has, count, head, text } = await draw(paused);
    try {
      expect(has('project-work-warn')).toBe(true);
      expect(has('project-mark-warn')).toBe(true);
      expect(text()).toContain('failed its review nine times');
      expect(text()).toContain('tell Dusty');
      await head()?.press();
      expect(has('project-waiting')).toBe(true);
      // The task list is only for work going on now.
      expect(count('project-task-')).toBe(0);
    } finally {
      await phone.unmount();
    }
  });

  it('has no All steps without the project’s plan', async () => {
    const { phone, head } = await draw(work({ planId: null }));
    try {
      await head()?.press();
      expect(phone.buttons().some((b) => b.label === 'All steps')).toBe(false);
    } finally {
      await phone.unmount();
    }
  });
});

describe('the phone card’s button', () => {
  it('pauses a running project, and is only there when the Whombat offers it', async () => {
    const onPress = vi.fn();
    const running = work({ control: 'pause' });
    const { phone, has } = await draw(running, vi.fn(), onPress);
    try {
      expect(has('project-control-pause')).toBe(true);
      await phone
        .buttons()
        .find((b) => b.label === 'Pause')
        ?.press();
      expect(onPress).toHaveBeenCalledWith(running, 'pause');
    } finally {
      await phone.unmount();
    }
    const none = await draw(work({ control: null }), vi.fn(), onPress);
    try {
      expect(none.phone.buttons().some((b) => b.label === 'Pause')).toBe(false);
    } finally {
      await none.phone.unmount();
    }
  });

  it('folds a project paused for more than a day to one line with Carry on, and opens on a tap', async () => {
    const onPress = vi.fn();
    const paused = work({
      state: 'paused',
      live: false,
      label: null,
      activity: null,
      activityAt: null,
      pausedAt: ago(3 * 24 * 60),
      control: 'carryOn',
    });
    const { phone, has, text } = await draw(paused, vi.fn(), onPress);
    try {
      expect(has('project-work-slim')).toBe(true);
      expect(text()).toContain('Guest Wi-Fi page');
      expect(text()).toContain('Paused since');
      await phone
        .buttons()
        .find((b) => b.label === 'Carry on')
        ?.press();
      expect(onPress).toHaveBeenCalledWith(paused, 'resume');
      await phone
        .buttons()
        .find((b) => b.label.includes('Paused since'))
        ?.press();
      expect(has('project-work-slim')).toBe(false);
      expect(has('project-work-calm')).toBe(true);
    } finally {
      await phone.unmount();
    }
  });
});

describe('a step that waits, and two steps side by side, on the phone', () => {
  it('says how long the step has waited for its checks and shows the other step at work', async () => {
    const waiting = work({
      live: false,
      phase: 'checks',
      phaseAt: ago(12),
      label: 'Backend · Checks running',
      activity: null,
      activityAt: null,
      tasks: [],
      helpers: [],
      beside: [
        { n: 4, title: 'Time limits', label: 'Frontend · Building', phase: 'building', phaseAt: null },
      ],
    });
    const { phone, has, head, text } = await draw(waiting);
    try {
      expect(text()).toContain('Waiting for checks · 12m');
      expect(text()).toContain('step 4 at work too');
      await head()?.press();
      expect(has('project-waited')).toBe(true);
      expect(has('project-beside')).toBe(true);
      expect(text()).toContain('Step 4 of 6 · Time limits');
    } finally {
      await phone.unmount();
    }
  });
});
