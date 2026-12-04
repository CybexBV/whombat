import { houseAlarmWords, housePeopleWords } from '@whombat/client/house';
import { rememberAlarmNotReporting } from '@whombat/client/house/react';
import type {
  HouseDoorActionKind,
  HouseDoorSummary,
  HouseOverview,
  HouseSettingsResponse,
  HouseTile,
} from '@whombat/core';
import type { ReactTestInstance } from 'react-test-renderer';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import {
  HouseAlarmCard,
  HouseAlarmTile,
  HouseAlertList,
  HouseMySharingSheet,
  HousePeopleSection,
} from './HouseLater';
import { HouseLaterSettingsView } from './HouseLaterSettings';

const BURROW = 'thuis';
const words = houseAlarmWords('en');

async function laterOverview(fetch: (url: string) => Promise<Response>): Promise<HouseOverview> {
  return (await (
    await fetch(`http://fixtures.local/api/v1/burrows/${BURROW}/house/overview`)
  ).json()) as HouseOverview;
}

async function alarmCard(state: string, opts: { owner?: boolean } = {}) {
  const onCommand = vi.fn<(command: HouseDoorActionKind, asksFirst: boolean) => void>();
  const onSettings = vi.fn();
  const card = (d: HouseDoorSummary) => (
    <HouseAlarmCard
      burrow={BURROW}
      door={d}
      locale="en"
      busy={false}
      canChangeSettings={opts.owner ?? true}
      onCommand={onCommand}
      onSettings={onSettings}
    />
  );
  const screen = await renderOnPhone();
  const fixture = (await laterOverview(screen.fetch)).doors?.find((d) => d.doorKind === 'alarm');
  if (!fixture) throw new Error('the later house has no alarm');
  const door: HouseDoorSummary = {
    ...fixture,
    alarmState: state as HouseDoorSummary['alarmState'],
    alarmDeadlineAt: null,
  };
  await screen.rerender(card(door));
  return { screen, door, onCommand, onSettings };
}

const labels = (screen: Awaited<ReturnType<typeof renderOnPhone>>) => screen.buttons().map((b) => b.label);

let unmount: (() => Promise<void> | void) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
});

describe('the alarm card on the phone', () => {
  it('offers the three ways to arm a disarmed alarm, and the settings gear only to the owner', async () => {
    const owner = await alarmCard('disarmed');
    unmount = owner.screen.unmount;
    expect(owner.screen.texts()).toContain(owner.door.name);
    expect(labels(owner.screen)).toEqual([
      words.card.settings,
      words.actions.arm_away,
      words.actions.arm_home,
      words.actions.arm_night,
    ]);
    await owner.screen.buttons()[0]?.press();
    expect(owner.onSettings).toHaveBeenCalledOnce();
    await owner.screen.unmount();

    const member = await alarmCard('disarmed', { owner: false });
    unmount = member.screen.unmount;
    expect(labels(member.screen)).not.toContain(words.card.settings);
    expect(labels(member.screen)).toContain(words.actions.arm_away);
  });

  it('says “not known” with no buttons for a state it doesn’t know, never Disarmed', async () => {
    for (const state of ['armed_whatever', '', 'disarming']) {
      const { screen } = await alarmCard(state);
      const shown = screen.texts().join('\n');
      expect(shown, state).not.toContain(words.states.disarmed);
      expect(shown, state).toContain(state === 'disarming' ? words.states.disarming : words.states.unknown);
      expect(labels(screen), state).toEqual([words.card.settings]);
      await screen.unmount();
    }
  });

  it('names a bridged armed mode and offers only Disarm, which asks first', async () => {
    const { screen, onCommand } = await alarmCard('armed_vacation');
    unmount = screen.unmount;
    expect(screen.texts().join('\n')).toContain(words.states.armed_vacation);
    expect(labels(screen)).toEqual([words.card.settings, words.actions.disarm]);
    await screen.buttons()[1]?.press();
    expect(onCommand).toHaveBeenCalledWith('disarm', true);
  });

  it('keeps naming a sensor that wasn’t reporting when the alarm was armed', async () => {
    const { screen, door } = await alarmCard('armed_away');
    unmount = screen.unmount;
    expect(screen.texts().join('\n')).not.toContain('Schuurdeur');
    // What the arm answer said: the shed door was left out because it wasn't reporting.
    await act(async () => {
      rememberAlarmNotReporting(door.capabilityId, [
        {
          deviceId: 'hdv_schuur',
          capabilityId: 'hcp_schuur_deur',
          name: 'Schuurdeur',
          roomName: null,
          reason: 'offline',
        },
      ]);
    });
    expect(screen.texts().join('\n')).toContain('Schuurdeur');
  });
});

/** The alarm pinned to For you, as the server sends its tile: the door's fixed list of actions, Arm home first. */
async function alarmTile(state: string, opts: { row?: boolean } = {}) {
  const onCommand = vi.fn<(command: HouseDoorActionKind, asksFirst: boolean) => void>();
  const screen = await renderOnPhone();
  const fixture = (await laterOverview(screen.fetch)).doors?.find((d) => d.doorKind === 'alarm');
  if (!fixture) throw new Error('the later house has no alarm');
  const door: HouseDoorSummary = { ...fixture, alarmState: state, alarmDeadlineAt: null };
  const tile: Extract<HouseTile, { kind: 'door' }> = {
    kind: 'door',
    deviceId: door.deviceId,
    capabilityId: door.capabilityId,
    name: door.name,
    doorKind: door.doorKind,
    open: door.open,
    locked: door.locked,
    available: door.available,
    stale: door.stale,
    canAct: door.canAct,
    actions: door.actions,
  };
  await screen.rerender(
    <HouseAlarmTile
      burrow={BURROW}
      tile={tile}
      doors={opts.row === false ? [] : [door]}
      locale="en"
      width={170}
      editing={false}
      busy={false}
      pending={false}
      removeButton={null}
      onCommand={onCommand}
    />,
  );
  return { screen, onCommand };
}

describe('an alarm pinned to For you on the phone', () => {
  it('follows the card: arm while disarmed, only Disarm while it goes off, and Disarm asks first', async () => {
    const calm = await alarmTile('disarmed');
    expect(labels(calm.screen)).toEqual([words.actions.arm_away]);
    await calm.screen.unmount();

    for (const state of ['armed_away', 'pending', 'triggered']) {
      const { screen, onCommand } = await alarmTile(state);
      expect(labels(screen), state).toEqual([words.actions.disarm]);
      await screen.buttons()[0]?.press();
      expect(onCommand, state).toHaveBeenCalledWith('disarm', true);
      await screen.unmount();
    }
  });

  it('offers nothing for a state it doesn’t know or an alarm it can’t find', async () => {
    for (const [state, row] of [
      ['armed_whatever', true],
      ['armed_away', false],
    ] as const) {
      const { screen } = await alarmTile(state, { row });
      expect(screen.texts(), state).toContain(words.states.unknown);
      expect(labels(screen), state).toEqual([]);
      await screen.unmount();
    }
  });
});

describe('alerts, people and your sharing on the phone', () => {
  it('lists what needs a look with a Show button, and the people who live there', async () => {
    const screen = await renderOnPhone();
    unmount = screen.unmount;
    const overview = await laterOverview(screen.fetch);
    await screen.rerender(
      <>
        <HouseAlertList overview={overview} locale="en" timeZone="Europe/Amsterdam" onShow={() => {}} />
        <HousePeopleSection people={overview.people} meId={null} locale="en" onOpenMine={() => {}} />
      </>,
    );
    const w = housePeopleWords('en');
    const shown = screen.texts();
    expect(shown).toContain(w.people);
    expect(shown).toContain('Noor');
    const show = labels(screen).filter((label) => label.startsWith(`${w.alerts.show}: `));
    expect(show).toHaveLength((overview.alerts ?? []).filter((a) => a.roomId).length);
  });

  it('says your Home or Away isn’t known yet, why, and offers no sharing switch', async () => {
    const screen = await renderOnPhone(
      <HouseMySharingSheet burrow={BURROW} visible locale="en" onClose={() => {}} />,
      {
        // No phone has said Home or Away: what every box answers until an app can report it.
        reply: async (url, answer) => {
          if (!url.includes('/house/presence')) return answer;
          const body = await answer.json();
          return Response.json({
            ...body,
            me: { ...body.me, status: 'unknown', since: null, unknownReason: 'no_report' },
          });
        },
      },
    );
    unmount = screen.unmount;
    await screen.settle();
    const w = housePeopleWords('en').me;
    expect(screen.texts()).toEqual(expect.arrayContaining([w.title, w.notKnownYet, w.phonesDontTell]));
    expect(screen.all('Switch')).toEqual([]);
  });

  it('says Home or Away the box has heard, without saying phones don’t tell it', async () => {
    const screen = await renderOnPhone(
      <HouseMySharingSheet burrow={BURROW} visible locale="en" onClose={() => {}} />,
    );
    unmount = screen.unmount;
    await screen.settle();
    const w = housePeopleWords('en').me;
    const shown = screen.texts();
    expect(shown.some((line) => line.startsWith(w.homeNow) || line.startsWith(w.awayNow))).toBe(true);
    expect(shown).not.toContain(w.phonesDontTell);
    expect(shown).not.toContain(w.notKnownYet);
  });
});

describe('the alarm’s settings on the phone', () => {
  it('offers the trial run without sirens, and switches it', async () => {
    // The alarm's settings are the owner's: this world has no `/me`, so it answers one for the owner.
    const owner = {
      account: {
        id: 'acc_mara',
        email: 'mara@example.com',
        name: 'Mara',
        title: '',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      memberships: [
        {
          burrowId: 'bur_thuis',
          burrowSlug: BURROW,
          burrowName: 'Home',
          principalId: 'prn_mara',
          role: 'owner',
        },
      ],
      preferences: { theme: 'system', timeZone: null },
    };
    const screen = await renderOnPhone(null, {
      reply: (url, answer) => (url.endsWith('/api/v1/me') ? Response.json(owner) : answer),
    });
    unmount = screen.unmount;
    const settings = (await (
      await screen.fetch(`http://fixtures.local/api/v1/burrows/${BURROW}/house/settings`)
    ).json()) as HouseSettingsResponse;
    await screen.rerender(
      <HouseLaterSettingsView
        burrow={BURROW}
        sub="alarm"
        settings={settings}
        roomsDraftBase={() => ({ revision: 0, groups: [], rooms: [] }) as never}
        inputStyle={{}}
        setSub={() => undefined}
        onToast={() => undefined}
        onError={() => undefined}
      />,
    );
    // The settings page waits for the alarm's settings and the owner's role.
    for (let i = 0; i < 10 && !screen.texts().includes(words.trialHint); i++) await screen.settle();
    const trial = () =>
      screen.all('Switch').find((n: ReactTestInstance) => n.props.accessibilityLabel === words.trialLabel);
    expect(screen.texts()).toContain(words.trialHint);
    expect(trial()?.props.value).toBe(false);
    await act(async () => {
      trial()?.props.onValueChange?.(true);
    });
    expect(trial()?.props.value).toBe(true);
  });
});
