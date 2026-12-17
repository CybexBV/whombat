// @vitest-environment jsdom
/**
 * The owner's alarm setup on the web, part by part (Home API 2.34), against a stand-in Home box for an invented home,
 * Brook End: a gate added from scratch through its sheet with the exact output, commands, feedback and safety beam the
 * owner chose, and nobody gains a right; a saved lock changed in one field keeps every other as saved; and what is still
 * to add is listed apart from what is wrong, only the blocking ones holding back the review. Outputs stay disconnected.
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
  homeAlarmFeedbackText,
  homeAlarmGrantSet,
  homeAlarmWords,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomeAlarmPlace } from './HomeAlarm';
import { HomeAlarmSetup } from './HomeAlarmSetup';

const W = homeAlarmWords('en');
const WS = W.setup;
const O: HomeViewOptions = { locale: 'en' };
type Input = Record<string, unknown>;
type Setup = ReturnType<typeof homeAlarmAddPartition>;
type Access = Setup['access'][number];

const FEMKE = 'hp_femkebrookendaaa';

const value = (id: string, name: string, reading: unknown, more: Input = {}) => ({
  id,
  name,
  reading,
  since: null,
  compare: 'not_compared',
  ...more,
});
const row = (id: string, name: string, kind: string, values: ReturnType<typeof value>[]) => ({
  id,
  name,
  room: 'r1',
  roomName: 'Drive',
  kind,
  maker: 'zigbee',
  where: 'model',
  main: values[0] ?? null,
  more: values.slice(1),
  compare: 'not_compared',
});
const percent = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' };
const DEVICES = [
  row('front-contact', 'Front contact', 'contact', [
    value('front-contact.open', 'Open', { kind: 'open', open: false }),
    value('front-contact.tamper', 'Tamper', { kind: 'on', on: false }),
  ]),
  row('drive-gate', 'Drive gate', 'contact', [
    value(
      'drive-gate.position',
      'Position',
      { kind: 'number', value: 100, unit: '%' },
      { writable: true, range: percent },
    ),
    value('drive-gate.closed', 'Closed', { kind: 'open', open: false }),
  ]),
  row('drive-beam', 'Drive beam', 'sensor', [
    value('drive-beam.presence', 'Beam', { kind: 'presence', present: false }),
  ]),
  // A valve counts its position the other way round: never offered for a lock or gate.
  row('hall-valve', 'Hall valve', 'valve', [
    value('hall-valve.position', 'Position', null, { writable: true, range: percent }),
  ]),
  row('side-lock', 'Side lock', 'power', [
    value('side-lock.on', 'Bolt', { kind: 'on', on: true }, { writable: true, range: { kind: 'on' } }),
    value(
      'side-lock.state',
      'Lock',
      { kind: 'state', state: 'locked' },
      { range: { kind: 'state', states: ['locked', 'unlocked'] } },
    ),
  ]),
];

const CONTACT: HomeAlarmValueChoice = {
  deviceId: 'front-contact',
  valueId: 'front-contact.open',
  label: 'Front contact · Open',
  room: 'Hall',
  sense: 'open',
};
const SAVED: Setup = (() => {
  let d = homeAlarmAddPartition(null, 'House', ['armed_away']);
  d = homeAlarmAddZone(d, { partition: 'house', name: 'Front door', type: 'entry_exit', value: CONTACT });
  d = homeAlarmGrantSet(d, FEMKE, 'arm', 'house', true);
  return homeAlarmGrantSet(d, FEMKE, 'disarm', 'house', true);
})();
/** A side lock saved with commands the sheet doesn't offer anew: they stay exactly as saved. */
const LOCK: Access = {
  id: 'side_lock',
  name: 'Side lock',
  kind: 'lock',
  output: { deviceId: 'side-lock', valueId: 'side-lock.on' },
  release: { kind: 'move', direction: 'up' },
  secure: { kind: 'move', direction: 'down' },
  feedback: {
    deviceId: 'side-lock',
    valueId: 'side-lock.state',
    sense: 'state',
    securedWhen: 'locked',
    maxAgeS: 45,
  },
  obstruction: null,
  partition: 'house',
  armRequiresSecured: true,
  remoteRelease: false,
  automationMaySecure: false,
};

const PREVIEW = {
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
  expires: new Date(Date.now() + 120_000).toISOString(),
};

function homeBox(setup: Setup = SAVED) {
  const sent: { call: string; input: Input }[] = [];
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      sent.push({ call, input });
      if (call === 'people')
        return {
          you: FEMKE,
          people: [
            { person: FEMKE, name: 'Femke', role: 'owner', since: '2026-01-01T00:00:00Z', ways: null },
          ],
        };
      if (call === 'devices') return { rows: DEVICES, total: DEVICES.length, next: null };
      if (call === 'alarm.setup')
        return {
          status: 'setup',
          revision: 3,
          setup,
          digest: 'd'.repeat(64),
          operation: 'off',
          savedAt: '2026-12-01T00:00:00Z',
          undo: { to: 'none' },
        };
      if (call === 'alarm.setup.preview') return PREVIEW;
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  const place = {
    app,
    box: 'hb_brookend',
    version: { major: 2, minor: 34 },
    role: 'owner',
    route: 'home_network',
    connected: true,
    person: FEMKE,
    session: `${FEMKE}|owner|home_network`,
  } as HomeAlarmPlace;
  render(
    <QueryClientProvider client={makeHomeBoxQueryClient()}>
      <HomeAlarmSetup place={place} o={O} />
    </QueryClientProvider>,
  );
  return { sent };
}

const of = (action: string, name: string) => fillWords(WS.of, { action, name });
const valueName = (device: string, v: string) => fillWords(WS.pick.value, { device, value: v });
const radio = (sheet: HTMLElement, startsWith: string) =>
  [...sheet.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((r) =>
    r.closest('label')?.textContent?.startsWith(startsWith),
  );
/** What the owner asked Home to review last. */
const reviewed = (sent: { call: string; input: Input }[]) =>
  sent.filter((s) => s.call === 'alarm.setup.preview').at(-1)?.input.setup as Setup | undefined;

afterEach(() => cleanup());

describe('a lock or gate in the alarm setup on the web', () => {
  it('adds a gate from scratch with exactly what the owner chose, and gives nobody a right', async () => {
    const { sent } = homeBox();
    fireEvent.click(await screen.findByRole('button', { name: WS.add.access }));
    const sheet = await screen.findByRole('dialog');
    expect(sheet.querySelector('[data-alarm-setup-no-rights]')?.textContent).toBe(WS.door.rights);
    // Nothing is chosen for the owner: trying to add says what is missing and adds nothing.
    fireEvent.click(within(sheet).getByRole('button', { name: WS.add.add }));
    expect(
      within(sheet)
        .getAllByRole('alert')
        .map((x) => x.textContent),
    ).toEqual([
      WS.newPartition.chooseName,
      WS.door.choose.kind,
      WS.door.choose.output,
      WS.door.choose.commands,
      WS.door.choose.feedback,
    ]);
    fireEvent.change(within(sheet).getByLabelText(WS.name), { target: { value: 'Drive gate' } });
    fireEvent.click(within(sheet).getByRole('radio', { name: WS.gateKind }));
    await waitFor(() => expect(radio(sheet, valueName('Drive gate', 'Position'))).toBeTruthy());
    // Only what Home could switch with a pair the alarm takes: no valve, and a sensor is never an output.
    expect(radio(sheet, valueName('Hall valve', 'Position'))).toBeUndefined();
    fireEvent.click(radio(sheet, valueName('Drive gate', 'Position')) as HTMLInputElement);
    fireEvent.click(within(sheet).getByRole('radio', { name: WS.door.gate.position }));
    const closed = `${valueName('Drive gate', 'Closed')} · ${homeAlarmFeedbackText({ sense: 'open', securedWhen: false }, 'gate', O)}`;
    fireEvent.click(within(sheet).getByRole('radio', { name: closed }));
    fireEvent.change(within(sheet).getByLabelText(WS.door.maxAgeS), { target: { value: '90' } });
    fireEvent.click(within(sheet).getByRole('button', { name: WS.add.add }));
    // A gate needs its safety beam: still nothing goes into the draft.
    expect(
      within(sheet)
        .getAllByRole('alert')
        .map((x) => x.textContent),
    ).toEqual([WS.door.choose.obstruction]);
    expect(screen.queryByText(WS.draft)).toBeNull();
    fireEvent.click(radio(sheet, valueName('Drive beam', 'Beam')) as HTMLInputElement);
    fireEvent.click(within(sheet).getByRole('radio', { name: 'House' }));
    fireEvent.click(within(sheet).getByRole('checkbox', { name: WS.armRequiresSecured }));
    fireEvent.click(within(sheet).getByRole('button', { name: WS.add.add }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText(WS.draft)).toBeTruthy();
    expect(screen.getByRole('button', { name: of(WS.change, 'Drive gate') })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: WS.review }));
    await waitFor(() => expect(reviewed(sent)).toBeTruthy());
    const setup = reviewed(sent) as Setup;
    expect(setup.access).toEqual([
      {
        id: 'drive_gate',
        name: 'Drive gate',
        kind: 'gate',
        output: { deviceId: 'drive-gate', valueId: 'drive-gate.position' },
        release: { kind: 'position', percent: 0 },
        secure: { kind: 'position', percent: 100 },
        feedback: {
          deviceId: 'drive-gate',
          valueId: 'drive-gate.closed',
          sense: 'open',
          securedWhen: false,
          maxAgeS: 90,
        },
        obstruction: { deviceId: 'drive-beam', valueId: 'drive-beam.presence', sense: 'presence' },
        partition: 'house',
        armRequiresSecured: true,
        remoteRelease: false,
        automationMaySecure: false,
      },
    ]);
    expect(setup.grants).toEqual(SAVED.grants);
    expect(sent.some((s) => s.call === 'alarm.operation' || s.call === 'alarm.setup.save')).toBe(false);
  });

  it('changes one field of a saved lock and keeps every other as saved, commands saved another way too', async () => {
    const { sent } = homeBox({ ...SAVED, access: [LOCK] });
    fireEvent.click(await screen.findByRole('button', { name: of(WS.change, 'Side lock') }));
    const sheet = await screen.findByRole('dialog');
    await waitFor(() => expect(within(sheet).queryByText(WS.pick.loading)).toBeNull());
    const kept = fillWords(WS.door.commandsKept, {
      release: WS.door.command.up,
      secure: WS.door.command.down,
    });
    expect((within(sheet).getByRole('radio', { name: kept }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(sheet).getByRole('checkbox', { name: WS.remoteRelease }));
    fireEvent.click(within(sheet).getByRole('button', { name: WS.done }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(await screen.findByRole('button', { name: WS.review }));
    await waitFor(() => expect(reviewed(sent)).toBeTruthy());
    expect(reviewed(sent)?.access).toEqual([{ ...LOCK, remoteRelease: true }]);
    expect(reviewed(sent)?.grants).toEqual(SAVED.grants);
  });
});

describe('what is still to add, apart from what is wrong', () => {
  it('lists a zone without modes as still to add and a silence out of range as wrong, and holds back the review', async () => {
    homeBox();
    fireEvent.click(await screen.findByRole('button', { name: of(WS.change, 'Front door') }));
    let sheet = await screen.findByRole('dialog');
    // The zone's own sensor offers its tamper input; another device's value never does.
    await waitFor(() => expect(radio(sheet, valueName('Front contact', 'Tamper'))).toBeTruthy());
    expect(radio(sheet, valueName('Side lock', 'Bolt'))).toBeUndefined();
    fireEvent.click(within(sheet).getByRole('checkbox', { name: W.modes.armed_away }));
    fireEvent.click(within(sheet).getByRole('button', { name: WS.done }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const gaps = document.querySelector('[data-alarm-setup-gaps]');
    expect(gaps?.textContent).toContain(fillWords(WS.problems.zoneModes, { name: 'Front door' }));
    expect(document.querySelector('[data-alarm-setup-problems]')).toBeNull();
    expect((screen.getByRole('button', { name: WS.review }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: of(WS.change, 'Front door') }));
    sheet = await screen.findByRole('dialog');
    fireEvent.click(within(sheet).getByRole('checkbox', { name: W.modes.armed_away }));
    fireEvent.click(within(sheet).getByRole('checkbox', { name: WS.zone.supervised }));
    fireEvent.change(within(sheet).getByLabelText(WS.zone.supervisionS), { target: { value: '30' } });
    fireEvent.click(within(sheet).getByRole('button', { name: WS.done }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.querySelector('[data-alarm-setup-gaps]')).toBeNull();
    expect(document.querySelector('[data-alarm-setup-problems]')?.textContent).toContain(
      fillWords(WS.problems.supervision, { name: 'Front door' }),
    );
    expect((screen.getByRole('button', { name: WS.review }) as HTMLButtonElement).disabled).toBe(true);
  });
});
