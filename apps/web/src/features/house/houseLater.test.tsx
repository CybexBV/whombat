import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearRememberedHouseStatus } from '@whombat/client/house/status';
import type { HouseOverview } from '@whombat/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { mockedServices, renderApp } from '../../test/renderApp';

/**
 * The later fixture house (scenes, people, alerts, the alarm), recording what the page sends. `pinAlarm` puts the
 * alarm on For you as the server would; `alarmRow: false` leaves its row out of the doors.
 */
function laterHouse(opts: { pinAlarm?: boolean; alarmRow?: boolean } = {}) {
  const fixture = createWebFixtureFetch({ house: 'later' });
  const sent: { path: string; body: unknown }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = new Request(url, init);
    if (req.method !== 'GET') {
      const text = await req.clone().text();
      sent.push({ path: url.pathname, body: text ? JSON.parse(text) : null });
    }
    const answer = await fixture(req, init);
    if (!opts.pinAlarm || req.method !== 'GET' || !url.pathname.endsWith('/house/overview')) return answer;
    const overview = (await answer.json()) as HouseOverview;
    const alarm = overview.doors?.find((d) => d.doorKind === 'alarm');
    if (!alarm) throw new Error('the later house has no alarm');
    const tile = {
      kind: 'door' as const,
      deviceId: alarm.deviceId,
      capabilityId: alarm.capabilityId,
      name: alarm.name,
      doorKind: alarm.doorKind,
      open: alarm.open,
      locked: alarm.locked,
      available: alarm.available,
      stale: alarm.stale,
      canAct: alarm.canAct,
      actions: alarm.actions,
    };
    return Response.json({
      ...overview,
      forYou: [tile, ...(overview.forYou ?? [])],
      doors: opts.alarmRow === false ? overview.doors?.filter((d) => d !== alarm) : overview.doors,
    });
  };
  return { fetch, sent };
}

describe('Whombat House: alarm, scenes, people and alerts on the web', () => {
  afterEach(() => {
    clearRememberedHouseStatus();
    localStorage.removeItem('whombat:fixture-house-alarm');
  });

  it('shows what needs a look, who is home, runs a scene and arms the alarm', async () => {
    const user = userEvent.setup();
    const house = laterHouse();
    renderApp('/house', mockedServices(house.fetch));
    await screen.findByRole('heading', { name: 'House', level: 1 });

    // The warm freezer: in the summary, as an alert, and Show opens its room.
    expect(screen.getByText('1 thing needs a look')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^Show: / }));
    const room = await screen.findByRole('dialog', { name: 'Bijkeuken' });
    expect(within(room).getAllByText(/−12/).length).toBeGreaterThan(0);
    await user.click(within(room).getByRole('button', { name: 'Close' }));

    // People: the viewer first, someone not sharing says so.
    const people = screen.getByRole('heading', { name: 'People' }).closest('section') as HTMLElement;
    const names = within(people)
      .getAllByText(/^(Mara|Sam|Anna|Tijn|Noor)$/)
      .map((el) => el.textContent);
    expect(names[0]).toBe('Mara');
    expect(names).toEqual(expect.arrayContaining(['Sam', 'Anna', 'Tijn', 'Noor']));

    // A scene on For you runs once per tap.
    await user.click(screen.getByRole('button', { name: /Goedenavond/ }));
    await waitFor(() => expect(house.sent.some((s) => s.path.endsWith('/house/scenes/run'))).toBe(true));
    const run = house.sent.find((s) => s.path.endsWith('/house/scenes/run'));
    expect(run?.body).toMatchObject({ sceneId: 'hsc_goedenavond' });

    // The alarm arms away and counts down the time to leave.
    await user.click(screen.getByRole('button', { name: 'Arm away' }));
    expect(await screen.findByText(/30 s/)).toBeTruthy();
    const arm = house.sent.find((s) => s.path.endsWith('/house/door'));
    expect(arm?.body).toMatchObject({ action: { kind: 'door', command: 'arm_away' } });
    expect(screen.getByRole('button', { name: 'Disarm' })).toBeTruthy();
    // A sensor that wasn't reporting stays named on the card, not only in the toast.
    expect(await screen.findByText(/^Not reporting: Schuurdeur$/)).toBeTruthy();
  });

  it('gives an alarm pinned to For you the card’s buttons: only Disarm while it goes off, and it asks', async () => {
    const user = userEvent.setup();
    localStorage.setItem('whombat:fixture-house-alarm', 'triggered');
    const house = laterHouse({ pinAlarm: true });
    renderApp('/house', mockedServices(house.fetch));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    // The card at the top and the tile on For you each offer Disarm; nothing offers to arm.
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Disarm' })).toHaveLength(2));
    expect(screen.queryByRole('button', { name: /^Arm / })).toBeNull();
    const top = screen.getByRole('region', { name: 'Alarm' });
    const tileDisarm = screen
      .getAllByRole('button', { name: 'Disarm' })
      .find((button) => !top.contains(button)) as HTMLElement;
    await user.click(tileDisarm);
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    expect(house.sent.some((s) => s.path.endsWith('/house/door'))).toBe(false);
  });

  it('shows a pinned alarm it can’t find as not known, with no button', async () => {
    const house = laterHouse({ pinAlarm: true, alarmRow: false });
    renderApp('/house', mockedServices(house.fetch));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    expect(await screen.findByText('Not known right now')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Arm / })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Disarm' })).toBeNull();
  });

  it('asks before disarming a triggered alarm and names the sensor that set it off', async () => {
    const user = userEvent.setup();
    localStorage.setItem('whombat:fixture-house-alarm', 'triggered');
    const house = laterHouse();
    renderApp('/house', mockedServices(house.fetch));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    expect(await screen.findByText(/Achterdeur/, { selector: 'small' })).toBeTruthy();
    // While it goes off it sits above For you, out of Doors and gates.
    const top = screen.getByRole('region', { name: 'Alarm' });
    const forYou = screen.getByRole('heading', { name: 'For you' });
    expect(top.compareDocumentPosition(forYou) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(top).getByRole('button', { name: 'Disarm' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Disarm' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(house.sent.some((s) => s.path.endsWith('/house/door'))).toBe(false);
    await user.click(within(confirm).getByRole('button', { name: 'Disarm' }));
    await waitFor(() =>
      expect(house.sent.find((s) => s.path.endsWith('/house/door'))?.body).toMatchObject({
        action: { command: 'disarm' },
      }),
    );
  });

  it('lets the owner change a scene and the alarm’s sensors from House settings', async () => {
    const user = userEvent.setup();
    const house = laterHouse();
    renderApp('/house', mockedServices(house.fetch));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await user.click(screen.getByRole('button', { name: 'House settings' }));
    const settings = await screen.findByRole('dialog', { name: 'House settings' });

    // Scenes: open the list, change Goedenavond's name and save it.
    const scenesRow = within(settings).getByText('2 scenes of your own').closest('div')?.parentElement;
    await user.click(within(scenesRow as HTMLElement).getByRole('button'));
    await within(settings).findByText('Goedenavond');
    await user.click(within(settings).getAllByRole('button', { name: 'Change' })[1] as HTMLElement);
    const name = await within(settings).findByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Avond');
    await user.click(within(settings).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(house.sent.find((s) => s.path.endsWith('/house/scenes/set'))?.body).toMatchObject({
        sceneId: 'hsc_goedenavond',
        name: 'Avond',
      }),
    );

    // The alarm: Achterdeur also guards at night, then Save sends the revision it read.
    await user.click(within(settings).getByRole('button', { name: 'Back' }));
    const alarmRow = within(settings).getByText('Alarm', { selector: 'b' }).closest('div')?.parentElement;
    await user.click(within(alarmRow as HTMLElement).getByRole('button'));
    await within(settings).findByText('Use Whombat alarm');
    // The first Achterdeur is its sensor row; it shows again under extra safety sensors.
    const achterdeur = within(settings).getAllByText('Achterdeur', { selector: 'b' })[0]?.closest('div')
      ?.parentElement as HTMLElement;
    const night = within(achterdeur).getByRole('button', { name: 'Night' });
    const nightWas = night.getAttribute('aria-pressed');
    await user.click(night);
    expect(night.getAttribute('aria-pressed')).not.toBe(nightWas);
    await user.click(within(settings).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(house.sent.some((s) => s.path.endsWith('/house/alarm'))).toBe(true));
    const saved = house.sent.find((s) => s.path.endsWith('/house/alarm'))?.body as {
      revision: number;
      config: { sensors: { capabilityId: string; modes: string[] }[] };
    };
    expect(typeof saved.revision).toBe('number');
    expect(saved.config.sensors.length).toBeGreaterThan(0);
  });

  it('runs the alarm as a trial without sirens, and saves it', async () => {
    const user = userEvent.setup();
    const house = laterHouse();
    renderApp('/house', mockedServices(house.fetch));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await user.click(screen.getByRole('button', { name: 'House settings' }));
    const settings = await screen.findByRole('dialog', { name: 'House settings' });
    const alarmRow = within(settings).getByText('Alarm', { selector: 'b' }).closest('div')?.parentElement;
    await user.click(within(alarmRow as HTMLElement).getByRole('button'));
    const trial = await within(settings).findByRole('switch', { name: 'Trial run, no sirens' });
    expect(trial.getAttribute('aria-checked')).toBe('false');
    await user.click(trial);
    expect(trial.getAttribute('aria-checked')).toBe('true');
    await user.click(within(settings).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(house.sent.some((s) => s.path.endsWith('/house/alarm'))).toBe(true));
    const saved = house.sent.find((s) => s.path.endsWith('/house/alarm'))?.body as {
      config: { trial?: boolean };
    };
    expect(saved.config.trial).toBe(true);
  });

  it('asks before Back drops alarm changes that aren’t saved', async () => {
    const user = userEvent.setup();
    const house = laterHouse();
    renderApp('/house', mockedServices(house.fetch));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await user.click(screen.getByRole('button', { name: 'House settings' }));
    const settings = await screen.findByRole('dialog', { name: 'House settings' });
    const alarmRow = within(settings).getByText('Alarm', { selector: 'b' }).closest('div')?.parentElement;
    await user.click(within(alarmRow as HTMLElement).getByRole('button'));
    await within(settings).findByText('Use Whombat alarm');
    const achterdeur = within(settings).getAllByText('Achterdeur', { selector: 'b' })[0]?.closest('div')
      ?.parentElement as HTMLElement;
    await user.click(within(achterdeur).getByRole('button', { name: 'Night' }));

    // Keep editing stays on the page with the change; Discard leaves without saving.
    await user.click(within(settings).getByRole('button', { name: 'Back' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Discard your changes?' });
    await user.click(within(ask).getByRole('button', { name: 'Keep editing' }));
    expect(within(settings).getByText('Use Whombat alarm')).toBeTruthy();
    await user.click(within(settings).getByRole('button', { name: 'Back' }));
    await user.click(
      within(await screen.findByRole('alertdialog', { name: 'Discard your changes?' })).getByRole('button', {
        name: 'Discard',
      }),
    );
    await waitFor(() => expect(within(settings).queryByText('Use Whombat alarm')).toBeNull());
    expect(house.sent.some((s) => s.path.endsWith('/house/alarm'))).toBe(false);
  });
});
