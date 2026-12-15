/**
 * At work's cards: a job from the project chat is the assistant's work here, one from elsewhere links out, and the
 * assistant's own project shows what works under it.
 */
import { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CodeChatWork, CodeProjectRef, CodeProjectWork, ProjectWork } from '@whombat/core';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it, vi } from 'vitest';
import { GENERAL_ID } from '../../app/channelsFixtures';
import { Providers } from '../../app/providers';
import { createAppServices } from '../../app/services';
import { usePlaceWords } from './parts';
import { WorkCards } from './WorkCards';

const PROJECT = {
  id: 'cdp_whombat',
  t3ProjectId: 'prj_whombat',
  name: 'Whombat',
  repo: 'example/whombat',
  beta: true,
  url: null,
  alsoIn: [],
} as unknown as CodeProjectRef;

const job = (title: string, conversationId: string, rootId: string, inProject?: boolean): CodeChatWork => ({
  kind: 'handoff',
  title,
  conversationId: conversationId as CodeChatWork['conversationId'],
  rootId: rootId as CodeChatWork['rootId'],
  label: null,
  stage: 'building',
  live: true,
  needsYou: false,
  since: '2026-12-15T09:00:00.000Z',
  ...(inProject === undefined ? {} : { inProject }),
});

const WORK: CodeProjectWork = {
  dusty: [],
  handed: [],
  own: [],
  ownMore: 0,
  chat: [
    job('Make the docs match the code', 'cnv_cp-whombat', 'msg_cp-docs', true),
    job('Slow search', GENERAL_ID, 'msg_ch-search-1'),
  ],
};

function Cards({
  onOpenThread = () => {},
  work = WORK,
}: {
  onOpenThread?: (rootId: string) => void;
  work?: CodeProjectWork;
}) {
  const words = usePlaceWords(burrow.slug);
  return (
    <WorkCards
      burrow={burrow.slug}
      project={PROJECT}
      work={work}
      timeZone="Europe/Amsterdam"
      words={words}
      onHand={async () => {}}
      handing={null}
      onPressed={() => {}}
      onOpenThread={onOpenThread}
    />
  );
}

describe('jobs started in a chat', () => {
  it('shows a job from the project chat as the assistant’s and opens its thread beside the page', async () => {
    const user = userEvent.setup();
    const onOpenThread = vi.fn();
    const services = createAppServices({
      fixtures: { codeProjects: true, channels: 'owner' },
      queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    });
    render(
      <Providers services={services}>
        <Cards onOpenThread={onOpenThread} />
      </Providers>,
    );

    const here = await screen.findByRole('article', { name: 'Make the docs match the code' });
    expect(here.textContent).not.toContain('From Chat');
    expect(within(here).queryByRole('link')).toBeNull();
    await user.click(within(here).getByRole('button', { name: 'Show in the chat' }));
    expect(onOpenThread).toHaveBeenCalledWith('msg_cp-docs');

    // A job from a channel stays there: its link opens its thread in that channel.
    const elsewhere = screen.getByRole('article', { name: 'Slow search' });
    expect(elsewhere.textContent).toContain('From Chat');
    await waitFor(() =>
      expect(within(elsewhere).getByRole('link').getAttribute('href')).toContain(
        `/channels/${GENERAL_ID}?thread=msg_ch-search-1`,
      ),
    );
  });

  it('lists the subagents and background commands at work under the assistant’s project', async () => {
    const user = userEvent.setup();
    const now = new Date().toISOString();
    const dusty = {
      id: 'cpw_x',
      conversationId: 'cnv_cp-whombat',
      rootId: 'msg_cp-x',
      agentId: null,
      title: 'Projects screen',
      state: 'running',
      needsYou: false,
      live: true,
      steps: 1,
      done: 0,
      step: { n: 1, title: 'Projects screen' },
      label: 'Frontend · Being built',
      waiting: null,
      activity: 'Building the web screen',
      activityAt: now,
      thread: { kind: 'lead', title: 'Lead thread', url: null, program: null, since: now },
      phase: 'building',
      tasks: [],
      helpers: [
        { title: 'Checking the Dutch words', kind: 'subagent', state: 'working', since: now },
        { title: 'pnpm test', kind: 'shell', state: 'working', since: now },
        { title: 'Done already', kind: 'subagent', state: 'done', since: now },
      ],
      checks: [],
      next: null,
      planId: null,
      pausedAt: null,
      phaseAt: null,
      control: null,
      beside: [],
      status: null,
    } as unknown as ProjectWork;
    render(
      <Providers
        services={createAppServices({
          fixtures: { codeProjects: true },
          queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
        })}
      >
        <Cards work={{ ...WORK, chat: [], dusty: [dusty] }} />
      </Providers>,
    );
    const card = await screen.findByRole('article', { name: 'Projects screen' });
    await user.click(within(card).getByRole('button', { expanded: false }));
    const helpers = [...card.querySelectorAll<HTMLElement>('[data-work-helper]')];
    expect(helpers.map((h) => h.dataset.workHelper)).toEqual(['subagent', 'shell']);
    expect(card.textContent).toContain('Checking the Dutch words');
    expect(card.textContent).not.toContain('Done already');
  });
});
