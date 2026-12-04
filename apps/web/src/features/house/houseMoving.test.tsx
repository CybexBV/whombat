import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OutcomeUnknownError } from '@whombat/client';
import { clearRememberedHouseStatus } from '@whombat/client/house/status';
import { houseMovingWords } from '@whombat/client/house-moving';
import type { HouseMovePreview, HouseMoveRecord } from '@whombat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { fixtureServices, renderApp } from '../../test/renderApp';

type User = ReturnType<typeof userEvent.setup>;
type Call = AppServices['client']['session']['call'];
type Answer = (pass: () => ReturnType<Call>) => ReturnType<Call>;

const services = (moving: 'seeded' | 'off' = 'seeded') =>
  fixtureServices({ house: 'seeded', houseNative: 'seeded', houseMoving: moving });

/**
 * The fixture box, with some ops answered by the test: `answers[op]` gets the fixture's own answer as `pass` (to
 * apply it first, as a lost answer does), and every call is counted per op.
 */
function servicesAnswering(answers: Record<string, Answer>) {
  const s = services();
  const session = s.client.session;
  const call = session.call.bind(session);
  const calls: Record<string, number> = {};
  vi.spyOn(session, 'call').mockImplementation(async (ep, input, options) => {
    calls[ep.id] = (calls[ep.id] ?? 0) + 1;
    const answer = answers[ep.id];
    const pass = () => call(ep, input, options);
    return answer ? answer(pass) : pass();
  });
  return { services: s, calls };
}

/** The op went through, but its answer was lost on the way back. */
const lost: Answer = async (pass) => {
  const res = await pass();
  throw new OutcomeUnknownError('house.move', `req_${res.requestId}`);
};

/** The op was refused with a move's own code. */
const refused =
  (code: string): Answer =>
  async () => ({
    status: 409,
    body: { error: { code: 'conflict', message: code, details: { code } } },
    requestId: 'req_refused',
  });

async function openHouse(moving: 'seeded' | 'off' = 'seeded', s: AppServices = services(moving)) {
  renderApp('/house', s);
  await screen.findByRole('heading', { name: 'House', level: 1 });
}

async function openSettings(user: User, moving: 'seeded' | 'off' = 'seeded', s?: AppServices) {
  await openHouse(moving, s);
  await user.click(screen.getByRole('button', { name: 'House settings' }));
  return screen.findByRole('dialog', { name: 'House settings' });
}

async function openMoving(user: User, s?: AppServices) {
  const sheet = await openSettings(user, 'seeded', s);
  await user.click(await within(sheet).findByRole('button', { name: 'Open: Devices' }));
  await within(sheet).findByRole('heading', { name: 'Move to Whombat' });
  return sheet;
}

/** Previews Keuken spots and gets its move ready. */
async function readyKeukenSpots(user: User, sheet: HTMLElement) {
  await user.click(await within(sheet).findByRole('button', { name: 'Move: Keuken spots' }));
  await user.click(await within(sheet).findByRole('button', { name: 'Get it ready' }));
  await within(sheet).findByRole('heading', { name: 'Moving Keuken spots' });
}

describe('moving devices off Home Assistant in House settings', () => {
  afterEach(() => {
    clearRememberedHouseStatus();
    try {
      localStorage.removeItem('whombat:house-status:v1');
    } catch {
      // ignore
    }
  });

  it('shows nothing about moving when the box doesn’t move devices', async () => {
    const user = userEvent.setup();
    const sheet = await openSettings(user, 'off');
    await within(sheet).findByText('Sources');
    // Give the hidden section's reads a moment to fail.
    await waitFor(() => expect(within(sheet).queryByText('Moving from Home Assistant')).toBeNull());
    expect(within(sheet).queryByRole('button', { name: 'Move to Whombat' })).toBeNull();
  });

  it('lists what can move, what moves now and what can’t yet, on the Home Assistant source’s page', async () => {
    const user = userEvent.setup();
    const sheet = await openMoving(user);
    await within(sheet).findByText('Moving now');
    expect(within(sheet).getByRole('button', { name: 'Open: Moving Leeslamp' })).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: 'Move: Eettafel' })).toBeTruthy();
    // A network that moves as a whole moves with one button; shared integrations with >=2 matches offer Move all matched.
    expect(within(sheet).getByRole('button', { name: 'Move all: Z-Wave' })).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: 'Move all matched: Philips Hue' })).toBeTruthy();
    // More than one match: Whombat doesn't guess.
    expect(within(sheet).getByText('Voordeurslot')).toBeTruthy();
    expect(within(sheet).getByText(/won’t guess/)).toBeTruthy();
    expect(within(sheet).getByText(/no match in Whombat yet/)).toBeTruthy();
  });

  it('previews a move, gets it ready, switches, checks and says it works', async () => {
    const user = userEvent.setup();
    const sheet = await openMoving(user);
    await user.click(await within(sheet).findByRole('button', { name: 'Move: Keuken spots' }));
    await within(sheet).findByRole('heading', { name: 'Move Keuken spots to Whombat' });
    expect(within(sheet).getByText('What moves')).toBeTruthy();
    expect(within(sheet).getByText('Keuken spots signal')).toBeTruthy();
    expect(within(sheet).getByText('Keuken spots firmware')).toBeTruthy();
    expect(within(sheet).getByText('Spots at dinner time')).toBeTruthy();
    expect(within(sheet).getByText('What Home Assistant keeps')).toBeTruthy();
    expect(within(sheet).getByText('Lights on at sunset')).toBeTruthy();

    await user.click(within(sheet).getByRole('button', { name: 'Get it ready' }));
    await within(sheet).findByRole('heading', { name: 'Moving Keuken spots' });
    await user.click(within(sheet).getByRole('button', { name: 'Switch to Whombat' }));
    await user.click(await within(sheet).findByRole('button', { name: 'Check it' }));
    const works = await within(sheet).findByRole('button', { name: 'It works' });
    await waitFor(() => expect((works as HTMLButtonElement).disabled).toBe(false));
    await user.click(works);
    await within(sheet).findByText('Moved. Whombat runs it now.');
    expect(within(sheet).queryByRole('button', { name: 'Move back' })).toBeNull();

    // Back goes to the source's page, not to a preview that would get it ready twice.
    await user.click(within(sheet).getByRole('button', { name: 'Back' }));
    await within(sheet).findByRole('heading', { name: 'Move to Whombat' });
  });

  it('says how many parts move one by one, folds away the ones that stay and why, and when it used the stored list', async () => {
    const { services: s } = servicesAnswering({
      'house.move.preview': async (pass) => {
        const res = await pass();
        const body = res.body as HouseMovePreview;
        const [first] = body.devices;
        const stay = (name: string, reason: 'made_in_ha_ui' | 'setpoint_shift') => ({
          deviceId: first?.deviceId ?? 'hdv_x',
          capabilityId: `hcp_fx_${name.length}`,
          name,
          entityId: null,
          kind: 'sensor' as const,
          reason,
        });
        return {
          ...res,
          body: {
            ...body,
            dependants: { ...body.dependants, haFromStoredList: true },
            entities: {
              total: 5,
              moving: 3,
              staying: [
                stay('Example hall scene', 'made_in_ha_ui'),
                stay('Example study heating', 'setpoint_shift'),
              ],
            },
          },
        };
      },
    });
    const user = userEvent.setup();
    const sheet = await openMoving(user, s);
    await user.click(await within(sheet).findByRole('button', { name: 'Move: Keuken spots' }));
    await within(sheet).findByText('3 of 5 parts move to Whombat.');
    expect(within(sheet).getByText(/took too long to answer/)).toBeTruthy();
    const fold = within(sheet)
      .getByText(/^2 stay in Home Assistant/)
      .closest('details') as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    await user.click(within(fold).getByText(/^2 stay in Home Assistant/));
    expect(fold.open).toBe(true);
    expect(within(fold).getByText('Example study heating')).toBeTruthy();
    expect(within(fold).getByText(houseMovingWords('en').entities.why.setpoint_shift)).toBeTruthy();
    expect(within(fold).getByText(/Made in Home Assistant’s screens/)).toBeTruthy();
  });

  it('says what stops a move and keeps “Get it ready” off', async () => {
    const user = userEvent.setup();
    const sheet = await openMoving(user);
    await user.click(await within(sheet).findByRole('button', { name: 'Move: Werkbank plug' }));
    await within(sheet).findByText('What stops it');
    expect((within(sheet).getByRole('button', { name: 'Get it ready' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('switches Home Assistant’s automation off during a move, then moves it back', async () => {
    const user = userEvent.setup();
    const sheet = await openMoving(user);
    await user.click(await within(sheet).findByRole('button', { name: 'Open: Moving Leeslamp' }));
    await within(sheet).findByRole('heading', { name: 'Moving Leeslamp' });
    await user.click(within(sheet).getByRole('button', { name: 'Switch it off: Leeslamp uit om 23:00' }));
    await within(sheet).findByText('Off in Home Assistant.');

    await user.click(within(sheet).getByRole('button', { name: 'Move back' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Move Leeslamp back?' });
    await user.click(within(ask).getByRole('button', { name: 'Move back' }));
    await within(sheet).findByText('Moved back. Home Assistant runs it again.');
  });

  it('warns that Home Assistant must answer again before a whole network moves back', async () => {
    const user = userEvent.setup();
    const sheet = await openMoving(user);
    await user.click(await within(sheet).findByRole('button', { name: 'Move all: Z-Wave' }));
    await within(sheet).findByText(/takes the whole Z-Wave network over/);
    await user.click(within(sheet).getByRole('button', { name: 'Get it ready' }));
    // Before the switch nothing changed in Home Assistant, so there's nothing to turn back on.
    await user.click(await within(sheet).findByRole('button', { name: 'Cancel this move' }));
    expect(
      within(await screen.findByRole('alertdialog')).queryByText(/back on in Home Assistant/),
    ).toBeNull();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    await user.click(within(sheet).getByRole('button', { name: 'Switch to Whombat' }));
    await user.click(await within(sheet).findByRole('button', { name: 'Move back' }));
    const ask = await screen.findByRole('alertdialog');
    expect(within(ask).getByText(/turn Z-Wave back on in Home Assistant/)).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    // Escape closed the question, not the page.
    expect(within(sheet).getByRole('button', { name: 'Move back' })).toBeTruthy();
  });

  it('cancels a move that is only ready, since nothing has changed yet', async () => {
    const user = userEvent.setup();
    const sheet = await openMoving(user);
    await readyKeukenSpots(user, sheet);
    await user.click(within(sheet).getByRole('button', { name: 'Cancel this move' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Cancel moving Keuken spots?' });
    expect(within(ask).getByText(/Nothing has changed yet/)).toBeTruthy();
    await user.click(within(ask).getByRole('button', { name: 'Cancel this move' }));
    await within(sheet).findByText('Cancelled. Nothing changed.');
  });

  it('says a switch and “It works” may have happened when their answers are lost, and never sends them again', async () => {
    const user = userEvent.setup();
    const { services: s, calls } = servicesAnswering({
      'house.move.switch': lost,
      'house.move.confirm': lost,
    });
    const sheet = await openMoving(user, s);
    await readyKeukenSpots(user, sheet);

    await user.click(within(sheet).getByRole('button', { name: 'Switch to Whombat' }));
    await within(sheet).findByText(/this may have happened/);
    // Reading the move again shows it went through: the next step is the check.
    await user.click(within(sheet).getByRole('button', { name: 'Look again' }));
    await user.click(await within(sheet).findByRole('button', { name: 'Check it' }));
    const works = await within(sheet).findByRole('button', { name: 'It works' });
    await waitFor(() => expect((works as HTMLButtonElement).disabled).toBe(false));
    await user.click(works);
    await within(sheet).findByText(/this may have happened/);
    await user.click(within(sheet).getByRole('button', { name: 'Look again' }));
    await within(sheet).findByText('Moved. Whombat runs it now.');
    expect(calls['house.move.switch']).toBe(1);
    expect(calls['house.move.confirm']).toBe(1);
  });

  it('says Move back may have happened when its answer is lost, and never sends it again', async () => {
    const user = userEvent.setup();
    const { services: s, calls } = servicesAnswering({ 'house.move.rollback': lost });
    const sheet = await openMoving(user, s);
    await user.click(await within(sheet).findByRole('button', { name: 'Open: Moving Leeslamp' }));
    await user.click(await within(sheet).findByRole('button', { name: 'Move back' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Move Leeslamp back?' });
    // An automation the owner changed since keeps that change.
    expect(within(ask).getByText(/keeps your change/)).toBeTruthy();
    await user.click(within(ask).getByRole('button', { name: 'Move back' }));
    await within(sheet).findByText(/this may have happened/);
    expect(within(sheet).queryByText(/didn’t work/)).toBeNull();
    await user.click(within(sheet).getByRole('button', { name: 'Look again' }));
    await within(sheet).findByText('Moved back. Home Assistant runs it again.');
    expect(calls['house.move.rollback']).toBe(1);
  });

  it('says why a switch was refused and what to do next', async () => {
    const user = userEvent.setup();
    const { services: s } = servicesAnswering({ 'house.move.switch': refused('move_plan_stale') });
    const sheet = await openMoving(user, s);
    await readyKeukenSpots(user, sheet);
    await user.click(within(sheet).getByRole('button', { name: 'Switch to Whombat' }));
    const note = await within(sheet).findByRole('alert');
    expect(note.textContent).toContain('changed since you got this move ready');
    expect(note.textContent).toContain('Cancel this move, then get it ready again.');
    expect(within(note).queryByRole('button', { name: 'Look again' })).toBeNull();
  });

  it('asks about a Home Assistant automation Whombat never heard back on, and takes the owner’s word for it', async () => {
    const user = userEvent.setup();
    let answered = false;
    const stuck = (move: HouseMoveRecord): HouseMoveRecord =>
      answered
        ? move
        : {
            ...move,
            haAutomationHandoffs: move.haAutomationHandoffs.map((h) =>
              h.status === 'offer_turn_off' ? { ...h, status: 'turning_off' } : h,
            ),
          };
    const { services: s, calls } = servicesAnswering({
      'house.move.get': async (pass) => {
        const res = await pass();
        const body = res.body as { move: HouseMoveRecord };
        return { ...res, body: { ...body, move: stuck(body.move) } };
      },
      'house.move.list': async (pass) => {
        const res = await pass();
        const body = res.body as { moves: HouseMoveRecord[] };
        return { ...res, body: { ...body, moves: body.moves.map(stuck) } };
      },
      'house.haAutomations.switchOffHa': async (pass) => {
        answered = true;
        return pass();
      },
    });
    await openHouse('seeded', s);
    await screen.findByText(/didn’t hear back from Home Assistant about “Leeslamp uit om 23:00”/);

    await user.click(screen.getByRole('button', { name: 'House settings' }));
    const sheet = await screen.findByRole('dialog', { name: 'House settings' });
    await user.click(await within(sheet).findByRole('button', { name: 'Open: Devices' }));
    await user.click(await within(sheet).findByRole('button', { name: 'Open: Moving Leeslamp' }));
    await within(sheet).findByText(/so it may be off already/);
    expect(within(sheet).getByRole('button', { name: 'Switch it off: Leeslamp uit om 23:00' })).toBeTruthy();
    await user.click(
      within(sheet).getByRole('button', { name: 'I switched it off there: Leeslamp uit om 23:00' }),
    );
    await within(sheet).findByText('You switched it off in Home Assistant.');
    expect(calls['house.haAutomations.switchOffHa']).toBe(1);
  });

  it('says when a brought-over automation runs, lets the owner say Home Assistant’s is off, and never resends a lost change', async () => {
    const user = userEvent.setup();
    const { services: s, calls } = servicesAnswering({ 'house.haAutomations.setEnabled': lost });
    const sheet = await openSettings(user, 'seeded', s);
    await user.click(await within(sheet).findByRole('button', { name: 'Open: Home Assistant automations' }));
    await user.click(await within(sheet).findByText('Leeslamp uit om 23:00'));
    await within(sheet).findByText('Every day at 23:00');
    expect(within(sheet).queryByText(/0 23/)).toBeNull();
    // Both are on: Whombat can switch Home Assistant's off, or the owner says they did it there.
    expect(within(sheet).getByRole('button', { name: 'Switch it off' })).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: 'I switched it off there' })).toBeTruthy();

    const copy = within(sheet).getByRole('switch', { name: 'Whombat’s copy' });
    expect(copy.getAttribute('aria-checked')).toBe('true');
    await user.click(copy);
    await within(sheet).findByText(/this may have happened/);
    expect(within(sheet).queryByText(/didn’t work/)).toBeNull();
    await user.click(within(sheet).getByRole('button', { name: 'Look again' }));
    await waitFor(() =>
      expect(within(sheet).getByRole('switch', { name: 'Whombat’s copy' }).getAttribute('aria-checked')).toBe(
        'false',
      ),
    );
    expect(calls['house.haAutomations.setEnabled']).toBe(1);
  });

  it('offers moving from an integration’s own page', async () => {
    const user = userEvent.setup();
    const sheet = await openSettings(user);
    const hue = await within(sheet).findByText('Hue Bridge');
    await user.click(
      within(hue.parentElement?.parentElement as HTMLElement).getByRole('button', { name: /^Open\b/ }),
    );
    await within(sheet).findByText('From Home Assistant');
    expect(within(sheet).getByRole('button', { name: 'Move all matched: Philips Hue' })).toBeTruthy();
    await user.click(within(sheet).getByRole('button', { name: 'Move: Eettafel' }));
    await within(sheet).findByRole('heading', { name: 'Move Eettafel to Whombat' });
  });

  it('moves all matched devices for one shared integration and folds staying devices', async () => {
    const user = userEvent.setup();
    const sheet = await openMoving(user);
    await user.click(await within(sheet).findByRole('button', { name: 'Move all matched: Philips Hue' }));
    await within(sheet).findByRole('heading', { name: 'Move matched Philips Hue devices to Whombat' });
    expect(within(sheet).getByText('Eettafel')).toBeTruthy();
    expect(within(sheet).getByText('Keuken spots')).toBeTruthy();

    const stayingSummary = within(sheet).getByText(/Philips Hue devices stay in Home Assistant/);
    const fold = stayingSummary.closest('details') as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    await user.click(stayingSummary);
    expect(fold.open).toBe(true);
    expect(within(fold).getByText('Zolder lamp')).toBeTruthy();
    expect(within(fold).getByText('Leeslamp')).toBeTruthy();

    await user.click(within(sheet).getByRole('button', { name: 'Get it ready' }));
    await within(sheet).findByRole('heading', { name: 'Moving 2 devices' });
    await user.click(within(sheet).getByRole('button', { name: 'Switch to Whombat' }));
    await user.click(await within(sheet).findByRole('button', { name: 'Check it' }));
    const works = await within(sheet).findByRole('button', { name: 'It works' });
    await waitFor(() => expect((works as HTMLButtonElement).disabled).toBe(false));
    await user.click(works);
    await within(sheet).findByText('Moved. Whombat runs it now.');
  });

  it('guides NibeGW handover, requires owner confirmation, checks readings and settings, and names rollback target', async () => {
    const user = userEvent.setup();
    const sheet = await openMoving(user);
    await user.click(await within(sheet).findByRole('button', { name: 'Move all: Nibe' }));
    await within(sheet).findByRole('heading', { name: 'Move Nibe to Whombat' });
    expect(within(sheet).getByText('NibeGW handover')).toBeTruthy();
    expect(within(sheet).getAllByText(/192\.0\.2\.5/).length).toBeGreaterThanOrEqual(2);
    expect(within(sheet).getByText(/allowed sources/i)).toBeTruthy();
    expect(within(sheet).getByText(/40004/)).toBeTruthy();

    // Blocked until owner confirms the heat pump match.
    const getReadyBtn = within(sheet).getByRole('button', { name: 'Get it ready' }) as HTMLButtonElement;
    expect(getReadyBtn.disabled).toBe(true);

    await user.type(within(sheet).getByLabelText(/Home Assistant’s address/), '10.100.0.10');
    await user.click(within(sheet).getByRole('checkbox', { name: /Warmtepomp and Nibe F1145/ }));
    await waitFor(() => expect(getReadyBtn.disabled).toBe(false));

    await user.click(getReadyBtn);
    await within(sheet).findByRole('heading', { name: 'Moving Warmtepomp' });
    await user.click(within(sheet).getByRole('button', { name: 'Switch to Whombat' }));
    await user.click(await within(sheet).findByRole('button', { name: 'Check it' }));
    await within(sheet).findByText(/3\/3 readings, 2\/2 settings/);

    // Rollback dialog names the noted Home Assistant address to point NibeGW back to first.
    await user.click(within(sheet).getByRole('button', { name: 'Move back' }));
    const ask = await screen.findByRole('alertdialog');
    expect(within(ask).getByText(/10\.100\.0\.10/)).toBeTruthy();
  });

  it('configures NibeGW read-only side-by-side relay on its integration page', async () => {
    const user = userEvent.setup();
    const sheet = await openSettings(user);
    const nibe = await within(sheet).findByText('Nibe F1145');
    await user.click(
      within(nibe.parentElement?.parentElement as HTMLElement).getByRole('button', { name: /^Open\b/ }),
    );
    await within(sheet).findByText('Run side by side with Home Assistant');
    expect(within(sheet).getByText(/192\.0\.2\.5/)).toBeTruthy();
    expect(within(sheet).getByText(/allowed sources/i)).toBeTruthy();

    // Non-IPv4 hostnames are rejected with an IPv4 error before calling the server.
    const hostInput = within(sheet).getByLabelText('Home Assistant address');
    await user.type(hostInput, 'homeassistant.local');
    await user.click(within(sheet).getByRole('button', { name: 'Save relay' }));
    await within(sheet).findByText(/IPv4/);

    await user.clear(hostInput);
    await user.type(hostInput, '10.100.0.10');
    await user.click(within(sheet).getByRole('button', { name: 'Save relay' }));
    await within(sheet).findByText(/10\.100\.0\.10:9999/);

    await user.click(within(sheet).getByRole('button', { name: 'Turn off relay' }));
    await within(sheet).findByText(/NibeGW talks to Whombat alone/);
  });

  it('surfaces external controller and fault alerts on the NibeGW relay card', async () => {
    const user = userEvent.setup();
    let injectedStatus:
      | { state: 'external_controller' }
      | { state: 'fault'; faultCode: 'bind_failed'; detail: string } = { state: 'external_controller' };
    const { services: s } = servicesAnswering({
      'house.native.instances': async (pass) => {
        const res = await pass();
        if (res.status === 200 && res.body && typeof res.body === 'object') {
          const data = structuredClone(res.body) as {
            instances: { integration: string; relay?: unknown; relayStatus?: unknown }[];
          };
          for (const inst of data.instances) {
            if (inst.integration === 'nibe') {
              inst.relay = { targetHost: '10.100.0.10', targetPort: 9999, readOnly: true };
              inst.relayStatus = injectedStatus;
            }
          }
          return { ...res, body: data };
        }
        return res;
      },
    });

    const sheet = await openSettings(user, 'seeded', s);
    const nibe = await within(sheet).findByText('Nibe F1145');
    await user.click(
      within(nibe.parentElement?.parentElement as HTMLElement).getByRole('button', { name: /^Open\b/ }),
    );
    await within(sheet).findByText(/Another controller is talking to the gateway/);
    expect(within(sheet).getByText('Answering')).toBeTruthy();

    injectedStatus = { state: 'fault', faultCode: 'bind_failed', detail: 'EADDRINUSE' };
    await s.queryClient.invalidateQueries();
    await within(sheet).findByText(/UDP port 10000/);
    expect(within(sheet).getByText('EADDRINUSE')).toBeTruthy();
  });
});

describe('bringing Home Assistant’s automations over', () => {
  afterEach(() => {
    clearRememberedHouseStatus();
  });

  async function openAutomations(user: User) {
    const sheet = await openSettings(user);
    await user.click(await within(sheet).findByRole('button', { name: 'Open: Home Assistant automations' }));
    await within(sheet).findByRole('heading', { name: 'Home Assistant automations', level: 3 });
    return sheet;
  }

  it('groups them: can come over, comes over with changes, stays in Home Assistant', async () => {
    const user = userEvent.setup();
    const sheet = await openAutomations(user);
    await within(sheet).findByRole('heading', { name: /^Can come over · \d+$/ });
    await within(sheet).findByRole('heading', { name: /^Comes over with changes · \d+$/ });
    await within(sheet).findByRole('heading', { name: /^Stays in Home Assistant · \d+$/ });
    expect(within(sheet).getByText('Open the gate when Sam arrives')).toBeTruthy();

    // Scripts only.
    await user.click(within(sheet).getByRole('button', { name: 'Scripts' }));
    await within(sheet).findByText('Movie time');
    await waitFor(() => expect(within(sheet).queryByText('Open the gate when Sam arrives')).toBeNull());
  });

  it('lets the owner say Home Assistant’s alarm panel is Whombat’s alarm', async () => {
    const user = userEvent.setup();
    const { services: s, calls } = servicesAnswering({});
    const sheet = await openSettings(user, 'seeded', s);
    await user.click(await within(sheet).findByRole('button', { name: 'Open: Home Assistant automations' }));
    const panel = await within(sheet).findByRole('switch', { name: 'Use Whombat’s alarm for Alarmo' });
    expect(panel.getAttribute('aria-checked')).toBe('false');
    await user.click(panel);
    await waitFor(() =>
      expect(
        within(sheet)
          .getByRole('switch', { name: 'Use Whombat’s alarm for Alarmo' })
          .getAttribute('aria-checked'),
      ).toBe('true'),
    );
    expect(calls['house.haAutomations.alarmPanel']).toBe(1);
  });

  it('brings one over off, turns it on and switches Home Assistant’s off', async () => {
    const user = userEvent.setup();
    const sheet = await openAutomations(user);
    await user.click(await within(sheet).findByRole('button', { name: /Lights on at sunset/ }));
    await within(sheet).findByRole('heading', { name: 'Lights on at sunset' });
    await user.click(within(sheet).getByRole('button', { name: 'Bring over' }));
    const copy = await within(sheet).findByRole('switch', { name: 'Whombat’s copy' });
    expect(copy.getAttribute('aria-checked')).toBe('false');
    await user.click(copy);
    await within(sheet).findByText(/Both are on now/);
    await user.click(within(sheet).getByRole('button', { name: 'Switch it off' }));
    await within(sheet).findByText('Home Assistant’s one is off now.');
    await waitFor(() => expect(within(sheet).queryByText(/Both are on now/)).toBeNull());
  });

  it('marks the switch an automation waits for right where the reason shows, then looks again', async () => {
    const user = userEvent.setup();
    const sheet = await openAutomations(user);
    await user.click(await within(sheet).findByRole('button', { name: /Pond pump at night/ }));
    await within(sheet).findByText('Why it stays in Home Assistant');
    await user.click(within(sheet).getByRole('button', { name: 'Everyday' }));
    await within(sheet).findByText('It can come over now.');
    expect(within(sheet).getByRole('button', { name: 'Bring over' })).toBeTruthy();
  });

  it('places a device in a room for an automation that needs it there', async () => {
    const user = userEvent.setup();
    const sheet = await openAutomations(user);
    await user.click(await within(sheet).findByRole('button', { name: /Workbench plug off at night/ }));
    const room = await within(sheet).findByRole('combobox', { name: /^Room: / });
    const first = within(room).getAllByRole('option')[1] as HTMLOptionElement;
    await user.selectOptions(room, first.value);
    await within(sheet).findByText('It can come over now.');
  });

  it('adds a brought-over scene to Whombat from the list and adopts a script on its page', async () => {
    const user = userEvent.setup();
    const sheet = await openAutomations(user);
    await user.click(within(sheet).getByRole('button', { name: 'Scenes' }));
    await within(sheet).findByText('Evening lights');
    await user.click(within(sheet).getByRole('button', { name: 'Add to Whombat' }));
    await within(sheet).findByText(/Scene · In Whombat/);

    // Bring over a script and adopt it on its detail page (never shows an automation on/off switch).
    await user.click(within(sheet).getByRole('button', { name: 'Scripts' }));
    await user.click(await within(sheet).findByRole('button', { name: /Movie time/ }));
    await user.click(within(sheet).getByRole('button', { name: 'Bring over' }));
    expect(within(sheet).queryByRole('switch')).toBeNull();
    await user.click(await within(sheet).findByRole('button', { name: 'Add to Whombat' }));
    await within(sheet).findByText('Added to Whombat for your automations.');
    expect(within(sheet).getByRole('button', { name: 'Remove' })).toBeTruthy();
  });
});

describe('the House page asks about moves', () => {
  afterEach(() => {
    clearRememberedHouseStatus();
  });

  it('shows what a move waits for and opens the move in House settings', async () => {
    const user = userEvent.setup();
    await openHouse();
    await screen.findByRole('heading', { name: 'Needs a word from you' });
    expect(screen.getByText('Check that Leeslamp answers through Whombat.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Open: Leeslamp' }));
    const sheet = await screen.findByRole('dialog', { name: 'House settings' });
    await within(sheet).findByRole('heading', { name: 'Moving Leeslamp' });
    await user.click(within(sheet).getByRole('button', { name: 'Back' }));
    await within(sheet).findByText('Sources');
  });

  it('asks nothing when the box doesn’t move devices', async () => {
    await openHouse('off');
    await screen.findByText('For you');
    expect(screen.queryByText('Needs a word from you')).toBeNull();
  });

  it('lists a UniFi Protect camera match with UniFi Protect label and opens its preview', async () => {
    const user = userEvent.setup();
    const { services: s } = servicesAnswering({
      'house.move.matches': async (pass) => {
        const res = await pass();
        const body = res.body as { houseId: string; matches: Array<Record<string, unknown>> };
        const first = body.matches[0] as Record<string, unknown>;
        return {
          ...res,
          body: {
            ...body,
            matches: [
              ...body.matches,
              {
                ...first,
                deviceId: 'hdv_protect_cam',
                deviceName: 'Front Doorbell',
                haDeviceId: 'ha_dev_prot_cam',
                haIntegrationDomain: 'unifiprotect',
                nativeSourceId: 'hsr_protect_1',
                nativeIntegration: 'unifi_protect',
                sharing: 'shared',
                scope: 'device',
                status: 'matched',
                nativeDeviceKey: 'protect:camera:cam_doorbell',
                nativeDeviceName: 'G4 Doorbell Pro',
                proofs: [{ kind: 'mac', value: '74acb9112233' }],
                candidateKeys: ['protect:camera:cam_doorbell'],
                activeMoveId: null,
              },
            ],
          },
        };
      },
      'house.move.preview': async () => ({
        status: 200,
        requestId: 'req_protect_preview',
        body: {
          houseId: 'hse_demo',
          scope: 'device',
          haSourceId: 'hsr_ha',
          nativeSourceId: 'hsr_protect_1',
          nativeIntegration: 'unifi_protect',
          sharing: 'shared',
          moveBack: 'until_confirmed',
          canProceed: true,
          blocks: [],
          devices: [
            {
              deviceId: 'hdv_protect_cam',
              deviceName: 'Front Doorbell',
              haDeviceId: 'ha_dev_prot_cam',
              haExternalId: 'dev:ha_dev_prot_cam',
              haEntityIds: ['camera.front_door', 'binary_sensor.front_door_motion'],
              nativeSourceId: 'hsr_protect_1',
              nativeIntegration: 'unifi_protect',
              nativeDeviceKey: 'protect:camera:cam_doorbell',
              nativeDeviceName: 'G4 Doorbell Pro',
              proofs: [{ kind: 'mac', value: '74acb9112233' }],
              matchedCapabilities: [
                {
                  haCapabilityId: 'hcp_cam_1',
                  haExternalId: 'reg_cam_1',
                  haEntityId: 'camera.front_door',
                  haName: 'Front Doorbell',
                  nativeCapabilityKey: 'protect:camera:cam_doorbell',
                  nativeExternalId: 'protect:camera:cam_doorbell',
                  nativeName: 'G4 Doorbell Pro',
                  kind: 'camera',
                  deviceClass: 'doorbell',
                  unit: null,
                },
              ],
              unmatchedHaCapabilities: [],
              unmatchedNativeCapabilities: [
                {
                  capabilityKey: 'protect:camera:cam_doorbell:ring',
                  name: 'Doorbell',
                  kind: 'button',
                  deviceClass: 'doorbell',
                  unit: null,
                },
              ],
              exposedToAppleHome: false,
            },
          ],
          dependants: {
            haAccessDenied: false,
            haAutomations: [],
            haScripts: [],
            haScenes: [],
            haGroups: [],
            haAreas: [],
            appleHomeBridges: [],
            whombatScenes: [],
            whombatForYouCount: 0,
            whombatScreens: [],
            whombatAutomations: [],
          },
          existingMoveId: null,
        } satisfies HouseMovePreview,
      }),
    });
    const sheet = await openMoving(user, s);
    await within(sheet).findByText('Front Doorbell');
    expect(within(sheet).getByText('Through UniFi Protect')).toBeTruthy();
    await user.click(within(sheet).getByRole('button', { name: 'Move: Front Doorbell' }));
    await within(sheet).findByRole('heading', { name: 'Move Front Doorbell to Whombat' });
    expect(within(sheet).getByText('UniFi Protect')).toBeTruthy();
    expect(sheet.querySelector('[data-mark="unifi_protect"]')).toBeTruthy();
  });
});
