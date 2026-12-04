import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearRememberedHouseStatus } from '@whombat/client/house/status';
import { afterEach, describe, expect, it } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { mockedServices, renderApp } from '../../test/renderApp';

function trackedLaterHouse(locale?: 'en' | 'nl') {
  const fixture = createWebFixtureFetch({
    house: 'later',
    ...(locale ? { preferences: { locale } } : {}),
  });
  const sent: { path: string; body: unknown }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = new Request(url, init);
    if (req.method !== 'GET') {
      const text = await req.clone().text();
      sent.push({ path: url.pathname, body: text ? JSON.parse(text) : null });
    }
    return fixture(req, init);
  };
  return { fetch, sent };
}

describe('Whombat House: helpers and sequences screens on the web', () => {
  afterEach(() => {
    clearRememberedHouseStatus();
  });

  it('lists helpers, changes values across helper kinds, and shows sequence steps', async () => {
    const user = userEvent.setup();
    const house = trackedLaterHouse();
    renderApp('/house', mockedServices(house.fetch));
    await screen.findByRole('heading', { name: 'House', level: 1 });

    await user.click(screen.getByRole('button', { name: 'House settings' }));
    const settings = await screen.findByRole('dialog', { name: 'House settings' });

    // Settings rows show live counts for helpers and sequences.
    expect(await within(settings).findByText('7 helpers')).toBeTruthy();
    expect(await within(settings).findByText('2 sequences')).toBeTruthy();

    // Open Helpers screen.
    await user.click(within(settings).getByRole('button', { name: 'Open: Helpers' }));
    expect(await within(settings).findByRole('heading', { name: 'Helpers' })).toBeTruthy();
    expect(within(settings).getByText('Guests')).toBeTruthy();
    expect(within(settings).getByText('House mode')).toBeTruthy();
    expect(within(settings).getByText('Front door opens today')).toBeTruthy();
    expect(within(settings).getByText('Hallway light timer')).toBeTruthy();
    expect(within(settings).getByText('Front door note')).toBeTruthy();
    expect(within(settings).getByText('Morning wake time')).toBeTruthy();
    expect(within(settings).getByText('Morning heating')).toBeTruthy();

    // Toggle a mode helper.
    const guestSwitch = within(settings).getByRole('switch', { name: 'Guests' });
    expect(guestSwitch.getAttribute('aria-checked')).toBe('false');
    await user.click(guestSwitch);
    await waitFor(() => expect(guestSwitch.getAttribute('aria-checked')).toBe('true'));

    // Pick a different select option.
    await user.click(within(settings).getByRole('button', { name: 'Night' }));
    await waitFor(() =>
      expect(within(settings).getByRole('button', { name: 'Night' }).getAttribute('aria-pressed')).toBe(
        'true',
      ),
    );

    // Reset a counter helper back to its initial value (0).
    await user.click(within(settings).getByRole('button', { name: 'Reset' }));
    await waitFor(() =>
      expect(
        house.sent.some(
          (s) =>
            s.path.endsWith('/house/automations/helpers') &&
            (s.body as { operation?: { op?: string; value?: number } })?.operation?.op === 'number_set' &&
            (s.body as { operation?: { op?: string; value?: number } })?.operation?.value === 0,
        ),
      ).toBe(true),
    );

    // Update a text helper and save it.
    const noteInput = within(settings).getByRole('textbox', { name: 'Front door note' });
    await user.clear(noteInput);
    await user.type(noteInput, 'Parcel in shed');
    const noteRow = noteInput.closest('[data-helper-id="hhp_daily_note"]') as HTMLElement;
    await user.click(within(noteRow).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(
        house.sent.some(
          (s) =>
            s.path.endsWith('/house/automations/helpers') &&
            (s.body as { operation?: { value?: string } })?.operation?.value === 'Parcel in shed',
        ),
      ).toBe(true),
    );

    // Back to settings, then open Sequences and inspect Bedtime's indented steps.
    await user.click(within(settings).getByRole('button', { name: 'Back' }));
    await user.click(within(settings).getByRole('button', { name: 'Open: Sequences' }));
    expect(await within(settings).findByRole('heading', { name: 'Sequences' })).toBeTruthy();
    expect(within(settings).getByText('Bedtime')).toBeTruthy();
    expect(within(settings).getByText('Morning coffee')).toBeTruthy();

    await user.click(within(settings).getByRole('button', { name: 'View: Bedtime' }));
    expect(await within(settings).findByRole('heading', { name: 'Bedtime' })).toBeTruthy();
    expect(within(settings).getByText(/Gordijnen/)).toBeTruthy();
    expect(within(settings).getByText(/Hanglamp/)).toBeTruthy();
    expect(within(settings).getByText(/House mode/)).toBeTruthy();

    // Back from sequence detail returns to the Sequences list.
    await user.click(within(settings).getByRole('button', { name: 'Back' }));
    expect(await within(settings).findByRole('heading', { name: 'Sequences' })).toBeTruthy();
  });

  it('renders helpers and sequences screens in Dutch', async () => {
    const user = userEvent.setup();
    const house = trackedLaterHouse('nl');
    renderApp('/house', mockedServices(house.fetch));
    await screen.findByRole('heading', { name: 'Huis', level: 1 });

    await user.click(screen.getByRole('button', { name: 'Huisinstellingen' }));
    const settings = await screen.findByRole('dialog', { name: 'Huisinstellingen' });

    expect(await within(settings).findByText('Automatiseringen')).toBeTruthy();
    expect(await within(settings).findByText('2 reeksen')).toBeTruthy();

    await user.click(within(settings).getByRole('button', { name: 'Openen: Reeksen' }));
    expect(await within(settings).findByRole('heading', { name: 'Reeksen' })).toBeTruthy();
    await user.click(within(settings).getByRole('button', { name: 'Bekijken: Bedtime' }));
    expect(await within(settings).findByRole('heading', { name: 'Stappen' })).toBeTruthy();
  });
});
