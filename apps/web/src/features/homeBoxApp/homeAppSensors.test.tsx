// @vitest-environment jsdom
/**
 * Phone battery sharing in a Home box's Settings on the web (Home API 2.27), against a stand-in Home box that answers
 * `app.sensors` for a made-up household: an older Home box is never asked; a browser never offers to start sharing and
 * says where it starts; the person's sharings show with when each ends and Stop, a stop is sent once and a lost one
 * goes again with the same request; a sharing past its end shows no reading and no Stop; a reading that's too old says
 * so; offline nothing is asked.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type HomeAppApi, homeAppSensorsWords } from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomeBoxHere } from './context';
import { HomeAppSensorsCard } from './HomeAppSensors';

const W = homeAppSensorsWords('en');
type Version = NonNullable<HomeBoxHere['version']>;
const V27 = { major: 2, minor: 27 } as Version;

const REF = { phone: 'as_elmphoneaaaaaaaa', old: 'as_elmoldphoneaaaaa', way: 'hw_elmphoneaaaaaaaa' } as const;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

const phone = (readingAt = ago(2)) => ({
  binding: REF.phone,
  way: REF.way,
  device: 'Sam’s phone',
  thisOne: false,
  sensors: ['battery_level', 'battery_charging'],
  audience: 'household',
  since: ago(60),
  expires: ahead(7),
  state: 'active',
  readings: [
    { sensor: 'battery_level', percent: 57, at: readingAt, fresh: true },
    { sensor: 'battery_charging', charging: false, at: readingAt, fresh: true },
  ],
});
const ended = {
  binding: REF.old,
  way: 'hw_elmoldphoneaaaaa',
  device: 'Sam’s old phone',
  thisOne: false,
  sensors: ['battery_level'],
  audience: 'self',
  since: ago(60 * 24 * 9),
  expires: ago(60 * 24 * 2),
  state: 'ended',
  readings: [],
};

type Input = { action: string; [k: string]: unknown };
type Answer = (input: Input) => unknown;

function homeBox(over: Partial<Record<string, Answer>> = {}) {
  const sent: Input[] = [];
  const base: Record<string, Answer> = {
    mine: () => ({ status: 'mine', bindings: [phone(), ended] }),
    household: () => ({
      status: 'household',
      phones: [
        {
          person: 'hp_samexampleaaaaaa',
          name: 'Sam Example',
          device: 'Sam’s phone',
          readings: phone().readings,
        },
      ],
      more: 0,
    }),
    revoke: (input) => ({ status: 'revoked', request: input.request, again: false, binding: input.binding }),
  };
  const answers = { ...base, ...over };
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call !== 'app.sensors') throw new Error(`unexpected ${call}`);
      sent.push(input);
      const answer = answers[input.action];
      if (!answer) throw new Error(`no answer for ${input.action}`);
      return answer(input);
    }) as HomeAppApi['call'],
  };
  return { app, sent };
}

function hereOf(app: HomeAppApi, { connected = true, version = V27 } = {}): HomeBoxHere {
  return {
    box: 'box-a',
    base: '/homebox/box-a',
    role: 'member',
    version,
    app,
    state: connected
      ? { phase: 'open', route: 'home_network', api: version, you: null, reach: null }
      : { phase: 'closed', why: 'unreachable', since: new Date().toISOString(), retryAt: null },
  } as unknown as HomeBoxHere;
}

function show(here: HomeBoxHere, qc = makeHomeBoxQueryClient()) {
  return render(
    <QueryClientProvider client={qc}>
      <HomeAppSensorsCard here={here} />
    </QueryClientProvider>,
  );
}

async function found<T extends Element = HTMLElement>(selector: string): Promise<T> {
  return waitFor(() => {
    const el = document.querySelector(selector);
    if (!el) throw new Error(`no ${selector} yet`);
    return el as T;
  });
}

const row = (binding: string) => found<HTMLElement>(`[data-household-row="app-sensors-binding-${binding}"]`);

afterEach(() => cleanup());

describe('phone battery sharing on the web', () => {
  it('never asks an older Home box', async () => {
    const { app, sent } = homeBox();
    const { container } = show(hereOf(app, { version: { major: 2, minor: 26 } as Version }));
    await act(async () => {});
    expect(container.querySelector('[data-household-card="app-sensors"]')).toBeNull();
    expect(sent).toEqual([]);
  });

  it('never offers to start sharing in a browser, and says where it starts', async () => {
    const { app, sent } = homeBox();
    show(hereOf(app));
    await row(REF.phone);
    expect(document.querySelector('[data-household-notice="app-sensors-phone-only"]')?.textContent).toBe(
      W.notPhone,
    );
    expect(screen.queryByRole('button', { name: W.bind })).toBeNull();
    expect(sent.some((s) => s.action === 'bind' || s.action === 'report')).toBe(false);
  });

  it('shows a sharing with its readings and when it ends, and one past its end with nothing', async () => {
    const { app } = homeBox();
    show(hereOf(app));
    const current = await row(REF.phone);
    expect(current.textContent).toContain('57 %');
    expect(within(current).getByRole('button', { name: `${W.stop} · Sam’s phone` })).toBeTruthy();
    const old = await row(REF.old);
    expect(within(old).queryByRole('button')).toBeNull();
    expect(old.textContent).not.toContain('%');
    const phoneRow = await found<HTMLElement>('[data-household-row="app-sensors-phone"]');
    expect(phoneRow.textContent).toContain('Sam Example');
  });

  it('says a reading too old to be current', async () => {
    const { app } = homeBox({ mine: () => ({ status: 'mine', bindings: [phone(ago(45))] }) });
    show(hereOf(app));
    const current = await row(REF.phone);
    expect(current.textContent).toContain('not current');
  });

  it('stops a sharing with one request', async () => {
    const { app, sent } = homeBox();
    show(hereOf(app));
    const current = await row(REF.phone);
    fireEvent.click(within(current).getByRole('button', { name: `${W.stop} · Sam’s phone` }));
    await waitFor(() => expect(document.querySelector('[data-household-said]')?.textContent).toBe(W.stopped));
    const revokes = sent.filter((s) => s.action === 'revoke');
    expect(revokes).toEqual([{ action: 'revoke', binding: REF.phone, request: expect.any(String) }]);
  });

  it('sends a lost stop again only on Try again, with the same request', async () => {
    let lose = true;
    const { app, sent } = homeBox({
      revoke: (input) => {
        if (lose) {
          lose = false;
          throw new Error('connection dropped');
        }
        return { status: 'revoked', request: input.request, again: true, binding: input.binding };
      },
    });
    show(hereOf(app));
    const current = await row(REF.phone);
    fireEvent.click(within(current).getByRole('button', { name: `${W.stop} · Sam’s phone` }));
    const lost = await found<HTMLElement>('[data-household-notice="app-sensors-lost"]');
    fireEvent.click(within(lost).getByRole('button', { name: W.tryAgain }));
    await waitFor(() => expect(sent.filter((s) => s.action === 'revoke')).toHaveLength(2));
    const [first, second] = sent.filter((s) => s.action === 'revoke');
    expect(second).toEqual(first);
  });

  it('asks nothing offline, and says so', async () => {
    const { app, sent } = homeBox();
    show(hereOf(app, { connected: false }));
    await found('[data-household-notice="app-sensors-offline"]');
    expect(sent).toEqual([]);
  });
});
