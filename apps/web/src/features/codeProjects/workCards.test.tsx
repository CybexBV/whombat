/** At work's jobs started in a chat: one from the project chat is the assistant's work here, one from elsewhere links out. */
import { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CodeChatWork, CodeProjectRef, CodeProjectWork } from '@whombat/core';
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

function Cards({ onOpenThread }: { onOpenThread: (rootId: string) => void }) {
  const words = usePlaceWords(burrow.slug);
  return (
    <WorkCards
      burrow={burrow.slug}
      project={PROJECT}
      work={WORK}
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
});
