// @vitest-environment jsdom
/**
 * The alarm on the web (Home API 2.34), against a stand-in Home box for an invented home, Brook End: nothing below
 * 2.34; the card always says it is a rehearsal; a member sees only the buttons their own rights give, chooses a mode
 * before arming, and a request goes once at the revision seen; a refusal is an alert naming what was in the way and is
 * never sent again. The owner's setup reviews a change with Home and saves it switched off with Home's token, switches
 * the saved setup into shadow by revision and digest, and is neither shown to nor read for anyone else or over a
 * Whombat.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  type HomeAlarmValueChoice,
  type HomeAppApi,
  homeAlarmAddPartition,
  homeAlarmAddZone,
  homeAlarmGrantSet,
  homeAlarmWords,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { HomeAlarm, type HomeAlarmPlace } from './HomeAlarm';
import { HomeAlarmSetup } from './HomeAlarmSetup';

const W = homeAlarmWords('en');
const O: HomeViewOptions = { locale: 'en' };
type Input = Record<string, unknown>;

const FEMKE = 'hp_femkebrookendaaa';
const JOOST = 'hp_joostbrookendaaa';
const iso = (s: number) => new Date(Date.now() + s * 1000).toISOString();

/** Joost's own copy: he may arm the house and open the garden gate, nothing else. */
function status(over: Input = {}) {
  return {
    status: 'alarm',
    revision: 12,
    setupRevision: 3,
    operation: 'shadow',
    outputs: 'disconnected',
    fault: null,
    fenced: false,
    checked: iso(-2),
    partitions: [
      {
        id: 'main',
        name: 'House',
        modes: ['armed_away'],
        phase: 'disarmed',
        mode: null,
        since: iso(-3600),
        deadline: null,
        sirenUntil: null,
        audible: false,
        bypassed: [],
        maxBypass: 1,
        remoteDisarm: false,
        blocking: [{ kind: 'zone', id: 'study_window', problem: 'open', tamper: false }],
        lockedUntil: null,
      },
    ],
    zones: [
      {
        id: 'front_door',
        name: 'Front door',
        partition: 'main',
        type: 'entry_exit',
        modes: ['armed_away'],
        bypassable: false,
      },
      {
        id: 'study_window',
        name: 'Study window',
        partition: 'main',
        type: 'instant',
        modes: ['armed_away'],
        bypassable: true,
      },
    ],
    sirens: [],
    access: [
      {
        id: 'garden_gate',
        name: 'Garden gate',
        kind: 'gate',
        partition: null,
        armRequiresSecured: false,
        remoteRelease: true,
        secured: 'secured',
        lockedUntil: null,
      },
    ],
    latches: [],
    you: { arm: ['main'], disarm: [], access: ['garden_gate'] },
    gaps: null,
    needed: [],
    ...over,
  };
}

const CONTACT: HomeAlarmValueChoice = {
  deviceId: 'front-contact',
  valueId: 'front-contact.open',
  label: 'Front contact · Open',
  room: 'Hall',
  sense: 'open',
};
const SAVED = (() => {
  let d = homeAlarmAddPartition(null, 'House', ['armed_away']);
  d = homeAlarmAddZone(d, { partition: 'house', name: 'Front door', type: 'entry_exit', value: CONTACT });
  d = homeAlarmGrantSet(d, FEMKE, 'arm', 'house', true);
  return homeAlarmGrantSet(d, FEMKE, 'disarm', 'house', true);
})();
const PEOPLE = {
  you: FEMKE,
  people: [
    { person: FEMKE, name: 'Femke', role: 'owner', since: '2026-01-01T00:00:00Z', ways: null },
    { person: JOOST, name: 'Joost', role: 'member', since: '2026-01-01T00:00:00Z', ways: null },
  ],
};

function homeBox(answer: (call: string, input: Input) => unknown = () => undefined) {
  const sent: { call: string; input: Input }[] = [];
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      sent.push({ call, input });
      const own = answer(call, input);
      if (own !== undefined) return own;
      if (call === 'alarm') return status();
      if (call === 'people') return PEOPLE;
      if (call === 'alarm.setup')
        return {
          status: 'setup',
          revision: 3,
          setup: SAVED,
          digest: 'd'.repeat(64),
          operation: 'off',
          savedAt: iso(-86_400),
          undo: { to: 'none' },
        };
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  return { app, sent };
}

function placeOf(
  app: HomeAppApi,
  {
    minor = 34,
    role = 'member',
    route = 'home_network',
    person = JOOST,
  }: { minor?: number; role?: string; route?: string; person?: string } = {},
): HomeAlarmPlace {
  return {
    app,
    box: 'hb_brookend',
    version: { major: 2, minor },
    role,
    route,
    connected: true,
    person,
    session: `${person}|${role}|${route}`,
  } as HomeAlarmPlace;
}

function show(page: ReactNode) {
  return render(<QueryClientProvider client={makeHomeBoxQueryClient()}>{page}</QueryClientProvider>);
}
const calls = <T extends { call: string }>(sent: readonly T[], call: string) =>
  sent.filter((s) => s.call === call);
const of = (action: string, name: string) => fillWords(W.act.of, { action, name });

afterEach(() => cleanup());

describe('the alarm on Home on the web', () => {
  it('shows nothing and asks nothing below 2.34', async () => {
    const { app, sent } = homeBox();
    const { container } = show(<HomeAlarm place={placeOf(app, { minor: 33 })} o={O} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe('');
    expect(sent).toEqual([]);
  });

  it('says it is a rehearsal and offers a member only what their own rights give', async () => {
    const { app } = homeBox();
    show(<HomeAlarm place={placeOf(app)} o={O} />);
    expect(await screen.findByText(W.rehearsal.shadow)).toBeTruthy();
    expect(screen.getByRole('button', { name: of(W.act.arm, 'House') })).toBeTruthy();
    expect(screen.queryByRole('button', { name: of(W.act.disarm, 'House') })).toBeNull();
    expect(screen.getByRole('button', { name: of(W.act.open, 'Garden gate') })).toBeTruthy();
    expect(screen.getByText('Study window', { exact: false })).toBeTruthy();
  });

  it('says it in Dutch too', async () => {
    const { app } = homeBox();
    show(<HomeAlarm place={placeOf(app)} o={{ locale: 'nl' }} />);
    expect(await screen.findByText(homeAlarmWords('nl').rehearsal.shadow)).toBeTruthy();
  });

  it('asks for a mode, then arms once at the revision seen', async () => {
    const { app, sent } = homeBox((call) =>
      call === 'alarm.arm' ? { status: 'done', revision: 13 } : undefined,
    );
    show(<HomeAlarm place={placeOf(app)} o={O} />);
    fireEvent.click(await screen.findByRole('button', { name: of(W.act.arm, 'House') }));
    const sheet = await screen.findByRole('dialog');
    fireEvent.click(within(sheet).getByRole('button', { name: W.arm.send }));
    expect(within(sheet).getByRole('alert').textContent).toBe(W.arm.chooseMode);
    expect(calls(sent, 'alarm.arm')).toEqual([]);
    fireEvent.click(within(sheet).getByRole('radio', { name: W.modes.armed_away }));
    fireEvent.click(within(sheet).getByRole('button', { name: W.arm.send }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls(sent, 'alarm.arm').map((s) => s.input)).toEqual([
      { revision: 12, partition: 'main', mode: 'armed_away', bypass: [] },
    ]);
  });

  it('shows a refusal as an alert naming what was in the way, and never sends it again', async () => {
    const { app, sent } = homeBox((call) =>
      call === 'alarm.arm'
        ? {
            status: 'refused',
            why: 'not_ready',
            items: [{ kind: 'zone', id: 'study_window', problem: 'open' }],
            revision: 12,
          }
        : undefined,
    );
    show(<HomeAlarm place={placeOf(app)} o={O} />);
    fireEvent.click(await screen.findByRole('button', { name: of(W.act.arm, 'House') }));
    const sheet = await screen.findByRole('dialog');
    fireEvent.click(within(sheet).getByRole('radio', { name: W.modes.armed_away }));
    fireEvent.click(within(sheet).getByRole('button', { name: W.arm.send }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(W.refused.not_ready);
    expect(alert.textContent).toContain('Study window');
    await new Promise((r) => setTimeout(r, 50));
    expect(calls(sent, 'alarm.arm')).toHaveLength(1);
  });
});

describe('the alarm setup in Settings', () => {
  const owner = { role: 'owner', person: FEMKE };

  it('reviews a change with Home and saves it switched off with Home’s token', async () => {
    const { app, sent } = homeBox((call) => {
      if (call === 'alarm.setup.preview')
        return {
          status: 'preview',
          revision: 3,
          change: 'save',
          ready: true,
          digest: 'e'.repeat(64),
          issues: [],
          notes: [],
          owns: [],
          frees: [],
          grants: [],
          clears: { latches: 0, lockouts: 0, evidence: false },
          armed: [],
          confirm: 'c'.repeat(64),
          expires: iso(120),
        };
      if (call === 'alarm.setup.save')
        return { status: 'saved', change: 'save', revision: 4, digest: 'e'.repeat(64), operation: 'off' };
      return undefined;
    });
    show(<HomeAlarmSetup place={placeOf(app, owner)} o={O} />);
    const leave = await screen.findByRole('button', {
      name: fillWords(W.setup.of, { action: W.setup.bypassable, name: 'Front door' }),
    });
    fireEvent.click(leave);
    expect(await screen.findByText(W.setup.draft)).toBeTruthy();
    // With a change not yet saved, the saved setup isn't switched from here.
    expect(screen.queryByRole('button', { name: W.setup.toShadow })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: W.setup.review }));
    const sheet = await screen.findByRole('dialog');
    const reviewed = calls(sent, 'alarm.setup.preview')[0]?.input as {
      from: string;
      revision: number;
      setup: typeof SAVED;
    };
    expect(reviewed).toMatchObject({ from: 'draft', revision: 3 });
    expect(reviewed.setup.zones.find((z) => z.id === 'front_door')?.bypassable).toBe(true);
    expect(within(sheet).getByText(W.setup.preview.offLine)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: W.setup.preview.save }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls(sent, 'alarm.setup.save').map((s) => s.input)).toEqual([
      { revision: 3, confirm: 'c'.repeat(64) },
    ]);
    expect(calls(sent, 'alarm.operation')).toEqual([]);
    expect(await screen.findAllByText(W.setup.saved.save)).not.toHaveLength(0);
  });

  it('switches the saved setup into shadow by its revision and digest', async () => {
    const { app, sent } = homeBox((call) =>
      call === 'alarm.operation' ? { status: 'set', revision: 3, operation: 'shadow' } : undefined,
    );
    show(<HomeAlarmSetup place={placeOf(app, owner)} o={O} />);
    fireEvent.click(await screen.findByRole('button', { name: W.setup.toShadow }));
    await waitFor(() => expect(calls(sent, 'alarm.operation')).toHaveLength(1));
    expect(calls(sent, 'alarm.operation')[0]?.input).toEqual({
      revision: 3,
      digest: 'd'.repeat(64),
      operation: 'shadow',
    });
  });

  it('is not shown to an admin, and not read for the owner over a Whombat', async () => {
    const admin = homeBox();
    const { container } = show(<HomeAlarmSetup place={placeOf(admin.app, { role: 'admin' })} o={O} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe('');
    expect(admin.sent).toEqual([]);
    cleanup();
    const away = homeBox();
    show(<HomeAlarmSetup place={placeOf(away.app, { ...owner, route: 'whombat' })} o={O} />);
    expect(await screen.findByText(W.setup.route)).toBeTruthy();
    expect(calls(away.sent, 'alarm.setup')).toEqual([]);
    expect(calls(away.sent, 'people')).toEqual([]);
  });
});
