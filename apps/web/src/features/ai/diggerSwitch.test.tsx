/**
 * The “Use Digger” switch on Settings → AI and model → AI on this Whombat (`docs/decisions/digger.md`):
 * shown on Beta (or while Digger is on so Production can turn it off), updates optimistically, rolls back
 * with a toast on failure, and hides for viewers who cannot manage the Whombat.
 */
import { render, screen, waitFor } from '@testing-library/react';
import { diggerSwitchText } from '@whombat/client';
import { sessionOps } from '@whombat/client/session';
import type { Burrow } from '@whombat/core';
import { burrow } from '@whombat/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { Providers } from '../../app/providers';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { mockedServices, renderApp } from '../../test/renderApp';
import { DiggerSection } from './DiggerSection';

pinMockDate();

const AI = '/settings?tab=ai&part=machine';
const B = burrow.slug;
const W = diggerSwitchText('Neo');

interface WorldOptions {
  diggerNewChats?: boolean;
  diggerAllTurns?: boolean;
  failEndpoint?: 'setDiggerAllTurns' | 'setDiggerNewChats';
  holdAllTurns?: { promise: Promise<void> };
  role?: 'owner' | 'member';
}

function world(options: WorldOptions = {}) {
  const base = createWebFixtureFetch();
  let diggerNewChats = options.diggerNewChats ?? false;
  let diggerAllTurns = options.diggerAllTurns ?? false;
  const calls: Array<{ endpoint: string; body: unknown }> = [];
  let meReads = 0;

  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = new Request(url, init);
    if (req.method === 'GET' && url.pathname === '/api/v1/me' && options.role === 'member') {
      meReads++;
      const res = await base(req, init);
      const data = (await res.json()) as {
        memberships: Array<Record<string, unknown>>;
        [k: string]: unknown;
      };
      return Response.json({
        ...data,
        memberships: data.memberships.map((m) => ({ ...m, role: 'member', access: 'talk' })),
      });
    }
    if (req.method === 'PUT' && url.pathname === `/api/v1/burrows/${B}/digger-all-turns`) {
      const body = (await req.clone().json()) as { diggerAllTurns: boolean };
      calls.push({ endpoint: 'burrows.setDiggerAllTurns', body });
      if (options.holdAllTurns) await options.holdAllTurns.promise;
      if (options.failEndpoint === 'setDiggerAllTurns') {
        return Response.json(
          { error: { code: 'internal', message: 'Could not save Digger setting.' } },
          { status: 500 },
        );
      }
      diggerAllTurns = body.diggerAllTurns;
      const boot = await base(new Request(`http://whombat.test/api/v1/burrows/${B}/bootstrap`));
      const data = (await boot.json()) as { burrow: Burrow };
      return Response.json({
        burrow: { ...data.burrow, diggerNewChats, diggerAllTurns },
        eventId: 'evt_digger_1',
      });
    }
    if (req.method === 'PUT' && url.pathname === `/api/v1/burrows/${B}/digger-new-chats`) {
      const body = (await req.clone().json()) as { diggerNewChats: boolean };
      calls.push({ endpoint: 'burrows.setDiggerNewChats', body });
      if (options.failEndpoint === 'setDiggerNewChats') {
        return Response.json(
          { error: { code: 'internal', message: 'Could not clear pilot switch.' } },
          { status: 500 },
        );
      }
      diggerNewChats = body.diggerNewChats;
      const boot = await base(new Request(`http://whombat.test/api/v1/burrows/${B}/bootstrap`));
      const data = (await boot.json()) as { burrow: Burrow };
      return Response.json({
        burrow: { ...data.burrow, diggerNewChats, diggerAllTurns },
        eventId: 'evt_digger_2',
      });
    }
    const res = await base(req, init);
    if (
      req.method === 'GET' &&
      res.ok &&
      (url.pathname === `/api/v1/burrows/${B}/bootstrap` || url.pathname === `/api/v1/burrows/${B}`)
    ) {
      const data = (await res.json()) as { burrow: Burrow; [k: string]: unknown };
      return Response.json({
        ...data,
        burrow: { ...data.burrow, diggerNewChats, diggerAllTurns },
      });
    }
    return res;
  }) as unknown as typeof globalThis.fetch;

  const services: AppServices = {
    ...mockedServices(fetch),
    managed: {} as NonNullable<AppServices['managed']>,
  };
  return { services, calls, meReads: () => meReads };
}

afterEach(() => vi.restoreAllMocks());

describe('Digger switch in Settings → AI and model → AI on this Whombat', () => {
  it('stays hidden on Beta and Production now that Digger is the default for everyone', async () => {
    vi.spyOn(sessionOps, 'updatesChannelGet').mockResolvedValue({ channel: 'development' });
    const first = renderApp(AI, world({ diggerAllTurns: false, diggerNewChats: false }).services);
    await screen.findByRole('region', { name: 'CUSTOM AI MODEL' });
    expect(screen.queryByRole('switch', { name: W.label })).toBeNull();
    first.unmount();

    vi.spyOn(sessionOps, 'updatesChannelGet').mockResolvedValue({ channel: 'production' });
    const second = renderApp(AI, world({ diggerAllTurns: true, diggerNewChats: true }).services);
    await screen.findByRole('region', { name: 'CUSTOM AI MODEL' });
    expect(screen.queryByRole('switch', { name: W.label })).toBeNull();
    second.unmount();

    const w = world({ role: 'member' });
    render(
      <Providers services={w.services}>
        <DiggerSection burrow={B} burrowView={{ diggerAllTurns: true, diggerNewChats: false }} />
      </Providers>,
    );
    await waitFor(() => expect(w.meReads()).toBeGreaterThan(0));
    expect(screen.queryByRole('switch', { name: W.label })).toBeNull();
  });
});
