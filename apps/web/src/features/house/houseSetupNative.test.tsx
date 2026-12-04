import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearRememberedHouseStatus } from '@whombat/client/house/status';
import { houseMovingWords } from '@whombat/client/house-moving';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

afterEach(() => {
  clearRememberedHouseStatus();
  try {
    localStorage.removeItem('whombat:house-status:v1');
  } catch {
    // ignore
  }
});

describe('Native-first House setup (web)', () => {
  it('leads with Whombat integrations and found hubs, sets up a found Hue bridge inline, and submits nativeInstanceIds with optional HA off', async () => {
    const user = userEvent.setup();
    const s = fixtureServices({ house: 'setup', houseNative: 'seeded', houseNativeWaitMs: 0 });
    let submittedBody: unknown = null;
    const origCall = s.client.session.call.bind(s.client.session);
    vi.spyOn(s.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === 'house.setup') submittedBody = (input as { body?: unknown })?.body;
      return origCall(ep, input, options);
    });

    renderApp('/house/setup', s);

    await screen.findByRole('heading', { name: 'Directly on Whombat' });
    expect(screen.getByText('Whombat runs these itself, without Home Assistant.')).toBeTruthy();
    // Catalog connections are optional imports and start OFF.
    const haSwitch = await screen.findByRole('switch', { name: 'Import from Home Assistant · Thuis' });
    expect(haSwitch.getAttribute('aria-checked')).toBe('false');

    // Found on network shows Hue Bridge (192.0.2.21) with Set up button.
    const setUpHue = await screen.findByRole('button', { name: 'Set up: Hue Bridge' });
    await user.click(setUpHue);

    // Inline setup dialog runs the existing native step renderer (host form -> press link button).
    const dialog = await screen.findByRole('dialog', { name: 'Set up Hue Bridge' });
    await user.click(await within(dialog).findByRole('button', { name: 'Continue' }));
    await within(dialog).findByText(/Press the round link button/i);
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));

    // Completing setup closes the dialog, refreshes preview, and selects the new Hue instance.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Hue's rooms appear in the preview while Home Assistant stays off.
    expect(await screen.findByText('Woonkamer')).toBeTruthy();
    expect(screen.getByText('Keuken')).toBeTruthy();
    expect(
      screen.getByRole('switch', { name: 'Import from Home Assistant · Thuis' }).getAttribute('aria-checked'),
    ).toBe('false');

    // Submit House setup: sends nativeInstanceIds and zero catalog connectionIds.
    await user.click(screen.getByRole('button', { name: 'Set up House' }));
    await waitFor(() => expect(submittedBody).not.toBeNull());
    expect(submittedBody).toMatchObject({
      connectionIds: [],
      nativeInstanceIds: expect.arrayContaining(['hin_fx_hue', expect.stringMatching(/^hin_fx_new_/)]),
    });
  });

  it('keeps catalog-only setup layout when native setup preview is absent', async () => {
    const s = fixtureServices({ house: 'setup', houseNative: 'off' });
    renderApp('/house/setup', s);

    expect(await screen.findByRole('heading', { name: 'Sources' })).toBeTruthy();
    const haSwitch = await screen.findByRole('switch', { name: 'Home Assistant · Thuis' });
    expect(haSwitch.getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('heading', { name: 'Directly on Whombat' })).toBeNull();
  });

  it('renders native-first setup in Dutch', async () => {
    const s = fixtureServices({
      house: 'setup',
      houseNative: 'seeded',
      houseNativeWaitMs: 0,
      preferences: { locale: 'nl' },
    });
    renderApp('/house/setup', s);

    expect(await screen.findByRole('heading', { name: 'Direct op Whombat' })).toBeTruthy();
    expect(screen.getByText('Whombat regelt deze zelf, zonder Home Assistant.')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Importeren uit andere verbindingen' })).toBeTruthy();
    expect(await screen.findByRole('switch', { name: 'Importeren uit Home Assistant · Thuis' })).toBeTruthy();
  });
});

describe('Let Whombat take over card and guided flow (web)', () => {
  it('suppresses a second Hue Bridge once one runs and groups offers under their integration', async () => {
    const s = fixtureServices({
      house: 'seeded',
      houseNative: 'seeded',
      houseNativeWaitMs: 0,
      houseMoving: 'seeded',
    });

    renderApp('/house', s);

    const heading = await screen.findByRole('heading', { name: 'Let Whombat take over' });
    const section = heading.closest('section') as HTMLElement;

    // Offers only the running Hue bridge (`Review and move`); never a second found Hue Bridge, Zigbee, or down Shelly.
    expect(await within(section).findByRole('button', { name: 'Review and move: Hue Bridge' })).toBeTruthy();
    expect(within(section).getByText('Philips Hue')).toBeTruthy();
    expect(within(section).queryByRole('button', { name: 'Take over: Hue Bridge' })).toBeNull();
    expect(within(section).queryByText(/Zigbee/i)).toBeNull();
    expect(within(section).queryByText(/Shelly/i)).toBeNull();
  });

  it('guides setup of a found Hue bridge (when none runs yet) straight into Move all matched', async () => {
    const user = userEvent.setup();
    const s = fixtureServices({
      house: 'seeded',
      houseNative: 'seeded',
      houseNativeWaitMs: 0,
      houseMoving: 'seeded',
    });
    const origCall = s.client.session.call.bind(s.client.session);
    vi.spyOn(s.client.session, 'call').mockImplementation(async (ep, input, options) => {
      const res = await origCall(ep, input, options);
      // Simulate a house with no running Hue bridge yet so the found Hue Bridge is offered for 2-step take-over.
      if (ep.id === 'house.native.instances' && res.body && typeof res.body === 'object') {
        const body = res.body as { instances: { id: string }[] };
        return { ...res, body: { ...body, instances: body.instances.filter((i) => i.id !== 'hin_fx_hue') } };
      }
      return res;
    });

    renderApp('/house', s);

    const heading = await screen.findByRole('heading', { name: 'Let Whombat take over' });
    const section = heading.closest('section') as HTMLElement;
    const takeOverFound = await within(section).findByRole('button', { name: 'Take over: Hue Bridge' });

    // Start the 2-step take-over on the found Hue bridge.
    await user.click(takeOverFound);
    const sheet = await screen.findByRole('dialog', { name: 'House settings' });
    expect(await within(sheet).findByText('Step 1 of 2 · Connect Hue Bridge')).toBeTruthy();

    // Complete Hue bridge setup (host -> press link button).
    await user.click(await within(sheet).findByRole('button', { name: 'Continue' }));
    await within(sheet).findByText(/Press the round link button/i);
    await user.click(within(sheet).getByRole('button', { name: 'Continue' }));

    // Automatically hands into Step 2: Move all matched preview (`scope: 'matched'`) showing Zolder lamp moving.
    expect(await within(sheet).findByText('Step 2 of 2 · Move matched devices')).toBeTruthy();
    expect(await within(sheet).findByText('Zolder lamp')).toBeTruthy();

    // Nothing moves without the owner's yes: proceed through Get it ready -> Switch -> Check -> It works.
    await user.click(await within(sheet).findByRole('button', { name: 'Get it ready' }));
    await user.click(await within(sheet).findByRole('button', { name: 'Switch to Whombat' }));
    await user.click(await within(sheet).findByRole('button', { name: 'Check it' }));
    await user.click(await within(sheet).findByRole('button', { name: 'It works' }));
    const doneStatus = await within(sheet).findByRole('status');
    expect(doneStatus.textContent).toMatch(/Moved/i);
  });

  it('shows the calm Connected to Whombat state when step 1 finishes with zero matched devices', async () => {
    const user = userEvent.setup();
    const s = fixtureServices({
      house: 'seeded',
      houseNative: 'seeded',
      houseNativeWaitMs: 0,
      houseMoving: 'seeded',
    });
    const origCall = s.client.session.call.bind(s.client.session);
    vi.spyOn(s.client.session, 'call').mockImplementation(async (ep, input, options) => {
      const res = await origCall(ep, input, options);
      if (ep.id === 'house.native.instances' && res.body && typeof res.body === 'object') {
        const body = res.body as { instances: { id: string }[] };
        return { ...res, body: { ...body, instances: body.instances.filter((i) => i.id !== 'hin_fx_hue') } };
      }
      if (ep.id === 'house.move.preview' && res.body && typeof res.body === 'object') {
        const preview = res.body as Record<string, unknown>;
        return {
          ...res,
          body: {
            ...preview,
            devices: [],
            stayingDevices: [],
            blocks: [{ code: 'no_devices_to_move' }],
            canProceed: false,
          },
        };
      }
      return res;
    });

    renderApp('/house', s);

    const takeOverFound = await screen.findByRole('button', { name: 'Take over: Hue Bridge' });
    await user.click(takeOverFound);
    const sheet = await screen.findByRole('dialog', { name: 'House settings' });
    await user.click(await within(sheet).findByRole('button', { name: 'Continue' }));
    await within(sheet).findByText(/Press the round link button/i);
    await user.click(within(sheet).getByRole('button', { name: 'Continue' }));

    const w = houseMovingWords('en').takeover;
    expect(await within(sheet).findByText(w.noMatchesTitle)).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: w.close })).toBeTruthy();
  });

  it('opens Move all matched directly for an already connected Hue bridge with staying devices explained', async () => {
    const user = userEvent.setup();
    const s = fixtureServices({
      house: 'seeded',
      houseNative: 'seeded',
      houseNativeWaitMs: 0,
      houseMoving: 'seeded',
    });

    renderApp('/house', s);

    const reviewBtn = await screen.findByRole('button', { name: 'Review and move: Hue Bridge' });
    await user.click(reviewBtn);

    const sheet = await screen.findByRole('dialog', { name: 'House settings' });
    expect(await within(sheet).findByText('Eettafel')).toBeTruthy();
    expect(within(sheet).getByText('Keuken spots')).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: 'Get it ready' })).toBeTruthy();
  });

  it('shows a needs_attention staying device in the take-over preview while keeping the rest ready to move', async () => {
    const user = userEvent.setup();
    const s = fixtureServices({
      house: 'seeded',
      houseNative: 'seeded',
      houseNativeWaitMs: 0,
      houseMoving: 'seeded',
    });
    const origCall = s.client.session.call.bind(s.client.session);
    vi.spyOn(s.client.session, 'call').mockImplementation(async (ep, input, options) => {
      const res = await origCall(ep, input, options);
      if (ep.id === 'house.move.preview' && res.body && typeof res.body === 'object') {
        const preview = res.body as {
          stayingDevices?: { deviceId: string; deviceName: string; reason: string }[];
        };
        return {
          ...res,
          body: {
            ...preview,
            stayingDevices: [
              { deviceId: 'hdv_hall_chandelier', deviceName: 'Hall chandelier', reason: 'needs_attention' },
              ...(preview.stayingDevices ?? []),
            ],
          },
        };
      }
      return res;
    });

    renderApp('/house', s);

    const reviewBtn = await screen.findByRole('button', { name: 'Review and move: Hue Bridge' });
    await user.click(reviewBtn);

    const sheet = await screen.findByRole('dialog', { name: 'House settings' });
    expect(await within(sheet).findByText('Eettafel')).toBeTruthy();
    expect(within(sheet).getByText('Hall chandelier')).toBeTruthy();
    expect(
      within(sheet).getByText(houseMovingWords('en').preview.stayingDeviceReason.needs_attention),
    ).toBeTruthy();
    const ready = within(sheet).getByRole('button', { name: 'Get it ready' });
    expect((ready as HTMLButtonElement).disabled).toBe(false);
  });

  it('never calls house.move.matches on a fully native house without Home Assistant', async () => {
    const s = fixtureServices({
      house: 'seeded',
      houseNative: 'seeded',
      houseNativeWaitMs: 0,
      houseMoving: 'seeded',
    });
    const calledOps: string[] = [];
    const origCall = s.client.session.call.bind(s.client.session);
    vi.spyOn(s.client.session, 'call').mockImplementation(async (ep, input, options) => {
      calledOps.push(ep.id);
      const res = await origCall(ep, input, options);
      if (ep.id === 'house.settings' && res.body && typeof res.body === 'object') {
        const body = res.body as { sources: { engine: string }[] };
        return {
          ...res,
          body: { ...body, sources: body.sources.filter((src) => src.engine !== 'homeassistant') },
        };
      }
      return res;
    });

    renderApp('/house', s);
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await waitFor(() => expect(calledOps).toContain('house.settings'));
    await new Promise((r) => setTimeout(r, 50));

    expect(calledOps).not.toContain('house.move.matches');
    expect(calledOps).not.toContain('house.native.found');
    expect(calledOps).not.toContain('house.native.instances');
    expect(screen.queryByRole('heading', { name: 'Let Whombat take over' })).toBeNull();
  });

  it('hides the take-over card and never calls owner-only move/settings ops for members', async () => {
    const s = fixtureServices({
      house: 'seeded',
      houseNative: 'seeded',
      houseMoving: 'seeded',
      channels: 'member',
    });
    const calledOps: string[] = [];
    const origCall = s.client.session.call.bind(s.client.session);
    vi.spyOn(s.client.session, 'call').mockImplementation(async (ep, input, options) => {
      calledOps.push(ep.id);
      return origCall(ep, input, options);
    });

    renderApp('/house', s);
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await new Promise((r) => setTimeout(r, 50));

    expect(screen.queryByRole('heading', { name: 'Let Whombat take over' })).toBeNull();
    expect(calledOps).not.toContain('house.move.matches');
    expect(calledOps).not.toContain('house.settings');
    expect(calledOps).not.toContain('house.native.found');
    expect(calledOps).not.toContain('house.native.instances');
  });

  it('renders the take-over card in Dutch', async () => {
    const s = fixtureServices({
      house: 'seeded',
      houseNative: 'seeded',
      houseMoving: 'seeded',
      preferences: { locale: 'nl' },
    });

    renderApp('/house', s);
    expect(await screen.findByRole('heading', { name: 'Laat Whombat het overnemen' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Bekijken en verhuizen: Hue Bridge' })).toBeTruthy();
  });
});
