/**
 * A software project's live card at the end of its thread, on the phone (Whombat projects.md): the step and where it
 * stands, what its reviewer does and the T3 Code thread at work, with a clock only while someone works on the step.
 */
import type { ProjectWork } from '@whombat/core';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { ProjectPanel } from './projectCard';

const opened = vi.fn();
vi.mock('../navigation/hooks', () => ({ useOpenUrl: () => opened }));
// T3 Code's mark breathes with React Native's animations, which the stand-in doesn't draw: it says how it would glow.
vi.mock('./handoff', async () => {
  const { createElement } = await import('react');
  return {
    T3Tile: ({ live, warn }: { live?: boolean; warn?: boolean }) =>
      createElement('View', { testID: `t3-tile-${live ? 'live' : warn ? 'warn' : 'quiet'}` }),
  };
});

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const REVIEW: NonNullable<ProjectWork['thread']> = {
  kind: 'review',
  title: 'Review - Rooms page',
  url: 'https://t3.example.com/review-rooms-page',
  program: 'Claude · claude-opus-5-5',
  since: ago(22),
};

const work = (over: Partial<ProjectWork> = {}): ProjectWork => ({
  id: 'prj_1',
  conversationId: 'cnv_chat' as ProjectWork['conversationId'],
  rootId: 'msg_root' as ProjectWork['rootId'],
  agentId: 'prn_dusty' as ProjectWork['agentId'],
  title: 'Whombat Home stage two',
  state: 'running',
  needsYou: false,
  live: true,
  steps: 8,
  done: 4,
  step: { n: 5, title: 'Rooms page' },
  label: 'Frontend · Being reviewed',
  waiting: null,
  activity: 'Reviewer: Running the tests',
  activityAt: ago(3),
  thread: REVIEW,
  ...over,
});

async function draw(w: ProjectWork) {
  const phone = await renderOnPhone(<ProjectPanel work={w} />);
  const panel = phone.all('View').find((n) => n.props.testID === `project-panel-${w.state}`);
  const clock = phone.all('Text').some((n) => n.props.testID === 'project-clock');
  const link = phone.all('Pressable').find((n) => n.props.accessibilityRole === 'link');
  const tile = phone
    .all('View')
    .map((n) => String(n.props.testID ?? ''))
    .find((id) => id.startsWith('t3-tile-'));
  return { phone, panel, clock, link, tile, text: phone.texts().join('\n') };
}

describe('a project’s card on the phone', () => {
  it('says the step, where it stands, what the reviewer does and which T3 Code thread works on it', async () => {
    const { phone, panel, clock, link, tile, text } = await draw(work());
    try {
      expect(tile).toBe('t3-tile-live');
      for (const words of [
        'Whombat Home stage two',
        'Step 5 of 8',
        'Rooms page',
        'Being reviewed',
        'Running the tests',
      ])
        expect(text).toContain(words);
      expect(text).toContain('Review - Rooms page');
      expect(text).toContain('Opus 5.5');
      expect(clock).toBe(true);
      // One label for a screen reader, with the project, its step and where it stands.
      expect(panel?.props.accessibilityLabel).toMatch(/Whombat Home stage two.*step 5 of 8.*Being reviewed/);
      expect(link?.props.accessibilityLabel).toBe('Open in T3 Code');
      await act(async () => link?.props.onPress?.({}));
      expect(opened).toHaveBeenCalledWith('https://t3.example.com/review-rooms-page');
      // Whombat drives a project's threads: nothing on the card to press but its link.
      expect(phone.buttons()).toHaveLength(0);
    } finally {
      await phone.unmount();
    }
  });

  it('runs no clock while nobody works on the step', async () => {
    const waiting = work({
      live: false,
      label: 'Waiting for repo',
      waiting: 'Waiting for “Whombat Home” to finish its step in this repository.',
      activity: null,
      activityAt: null,
      thread: { ...REVIEW, kind: 'lead', title: 'Dusty - Rooms page' },
    });
    const { phone, clock, tile, text } = await draw(waiting);
    try {
      expect(clock).toBe(false);
      expect(tile).toBe('t3-tile-quiet');
      expect(text).toContain('Waiting for repo');
      expect(text).toContain('Whombat Home');
    } finally {
      await phone.unmount();
    }
  });

  it('says why a paused project waits', async () => {
    const paused = work({
      state: 'paused',
      needsYou: true,
      live: false,
      label: 'Frontend · Paused',
      waiting: 'This step didn’t pass review and checks after several tries.',
      activity: null,
      activityAt: null,
    });
    const { phone, panel, clock, tile, text } = await draw(paused);
    try {
      expect(panel).toBeTruthy();
      expect(tile).toBe('t3-tile-warn');
      expect(clock).toBe(false);
      expect(text).toContain('Paused');
      expect(text).toContain('review and checks');
    } finally {
      await phone.unmount();
    }
  });
});
