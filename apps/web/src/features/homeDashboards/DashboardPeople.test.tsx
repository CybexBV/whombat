/** The web controls own consent, device access and navigation. The shared hook owns box reads and expiry. */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type DashPeopleRow, fillWords, homeDashboardWords } from '@whombat/client/home-box-app';
import { useDashPeople } from '@whombat/client/home-box-app/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppServicesContext } from '../../app/appServicesContext';
import type { AppServices } from '../../app/services';
import { useHomeAlarmPlace } from '../homeBox/HomeAlarm';
import { useHomeBoxHere } from '../homeBoxApp/context';
import { People } from './DashboardPeople';
import type { DashCtx } from './dashboardSections';

vi.mock('@whombat/client/home-box-app/react', async (load) => ({
  ...(await load<typeof import('@whombat/client/home-box-app/react')>()),
  useDashPeople: vi.fn(),
}));
vi.mock('../homeBox/HomeAlarm', () => ({ useHomeAlarmPlace: vi.fn() }));
vi.mock('../homeBoxApp/context', () => ({ useHomeBoxHere: vi.fn() }));

const ctx = {
  peopleActive: true,
  o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
  w: homeDashboardWords('en'),
  app: { call: vi.fn() },
} as unknown as DashCtx;
const w = ctx.w.people;
const me: DashPeopleRow = {
  person: 'hp_maraokaforaaaaaa',
  name: 'Mara Okafor',
  label: 'Mara Okafor',
  you: true,
  state: 'home',
  line: 'Home since 09:00',
  since: '2026-12-21T08:00:00Z',
  battery: 62,
  charging: true,
  location: null,
};
const point = { latitude: 52.125, longitude: 5.125, accuracyM: 8.5 };
const pin = {
  at: '2026-12-21T09:00:00Z',
  expiresAt: '2026-12-21T09:15:00Z',
  remainingMinutes: 12,
  etaMinutes: 10,
  etaRemainingMinutes: 7,
  point,
};
const other: DashPeopleRow = {
  person: 'hp_inesrahmanaaaaaa',
  name: 'Ines Rahman',
  label: 'Ines Rahman',
  you: false,
  state: 'unknown',
  line: w.unknown,
  since: null,
  battery: null,
  charging: null,
  location: null,
};
const home = {
  app: ctx.app,
  box: 'linden',
  version: { major: 2, minor: 47 },
  role: 'member' as const,
  connected: true,
  person: me.person,
  session: 'session',
  route: null,
};
const card = <People title="Family" ctx={ctx} />;
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const fix = vi.fn<Geolocation['getCurrentPosition']>();
const geo = Object.getOwnPropertyDescriptor(navigator, 'geolocation');
const position = {
  coords: { latitude: point.latitude, longitude: point.longitude, accuracy: point.accuracyM },
} as GeolocationPosition;
type Read = ReturnType<typeof useDashPeople>;
let read: Read;

function update(next: Partial<Read>) {
  read = { ...read, ...next };
  vi.mocked(useDashPeople).mockReturnValue(read);
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition: fix }, configurable: true });
  vi.mocked(useHomeAlarmPlace).mockReturnValue(home);
  vi.mocked(useHomeBoxHere, { partial: true }).mockReturnValue({ hub: {} as never });
  update({
    status: 'ready',
    rows: [me, other],
    person: me.person,
    sharing: true,
    locationSupported: true,
    liveSupported: false,
    live: null,
    liveError: false,
    locationError: false,
    sensorError: false,
    pending: false,
    failure: null,
    refresh: vi.fn(),
    setSharing: vi.fn(async () => true),
    setLocation: vi.fn(async () => true),
    clearLocation: vi.fn(async () => true),
  });
});

afterEach(() => {
  if (geo) Object.defineProperty(navigator, 'geolocation', geo);
  else Reflect.deleteProperty(navigator, 'geolocation');
  vi.restoreAllMocks();
});

describe('People & locations', () => {
  it('keeps the custom title, separates unknown from away and reads the battery aloud', () => {
    render(card);
    expect(screen.getByRole('region', { name: 'Family' })).toBeTruthy();
    expect(screen.getByText('1 home')).toBeTruthy();
    const row = button(/Ines/);
    expect(row.dataset.dashPerson).toBe(other.person);
    expect(row.textContent).toContain(w.unknown);
    expect(row.textContent).not.toContain(w.away);
    expect(button(/Mara/).textContent).toContain(w.home);
    expect(screen.queryByRole('img', { name: /62%/ })).toBeNull();
    fireEvent.click(button(/Mara/));
    expect(screen.getByText(me.line)).toBeTruthy();
    expect(screen.getByRole('img', { name: /62%.*Charging/ })).toBeTruthy();
    expect(fix).not.toHaveBeenCalled();
  });

  it('shows charging even when the phone shares no percentage', () => {
    update({ rows: [{ ...other, charging: true }] });
    render(card);
    expect(button(/Ines/).textContent).not.toContain('%');
    fireEvent.click(button(/Ines/));
    expect(screen.getByRole('img', { name: w.charging }).textContent).toBe(w.charging);
  });

  it('only opens a map on request, with a provider notice, and drops a pin while details are open', async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    update({
      rows: [
        me,
        {
          ...other,
          state: 'away',
          line: w.away,
          location: { ...pin, person: other.person, place: 'Office' },
        },
      ],
    });
    const view = render(card);
    expect(button(/Ines/).textContent).toContain(fillWords(w.eta, { n: '7' }));
    await user.click(button(/Ines/));
    const details = screen.getByRole('dialog', { name: other.label });
    expect(within(details).getByText('Office')).toBeTruthy();
    expect(within(details).getByText(/OpenStreetMap/)).toBeTruthy();
    expect(document.body.innerHTML).not.toContain(String(point.latitude));
    expect(open).not.toHaveBeenCalled();
    await user.click(button(w.map));
    expect(open).toHaveBeenCalledWith(
      expect.stringMatching(/^https:\/\/www\.openstreetmap\.org\/\?mlat=52\.125&mlon=5\.125/),
      '_blank',
      'noopener,noreferrer',
    );
    update({ rows: [me, other] });
    view.rerender(<People title="Family" ctx={ctx} />);
    expect(within(details).queryByText(w.map)).toBeNull();
    expect(within(details).getByText(w.noLocation)).toBeTruthy();
    expect(fix).not.toHaveBeenCalled();
  });

  it('explains presence before opting in, then requires a location and an explicit audience', async () => {
    const user = userEvent.setup();
    update({ rows: [other], sharing: false });
    const view = render(card);
    await user.click(button(w.share));
    expect(screen.getByText(w.presenceNote)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(read.setSharing).not.toHaveBeenCalled();
    await user.click(button(w.sharePresence));
    expect(read.setSharing).toHaveBeenCalledWith(true);
    update({ status: 'loading', rows: [], locationSupported: false });
    view.rerender(<People title="Family" ctx={ctx} />);
    expect(screen.getByRole('dialog')).toBeTruthy();
    update({ status: 'ready', locationSupported: true, rows: [me, other], sharing: true });
    view.rerender(<People title="Family" ctx={ctx} />);
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    const recipient = screen.getByRole('checkbox', { name: other.name }) as HTMLInputElement;
    expect(recipient.checked).toBe(false);
    await user.type(screen.getByLabelText(w.place), '  Kitchen  ');
    expect(button(w.send).disabled).toBe(true);
    await user.click(recipient);
    await user.click(screen.getByRole('radio', { name: w.long }));
    const eta = screen.getByLabelText(w.etaLabel);
    await user.type(eta, '1441');
    expect(button(w.send).disabled).toBe(true);
    await user.clear(eta);
    await user.type(eta, '20');
    expect(read.setLocation).not.toHaveBeenCalled();
    await user.click(button(w.send));
    expect(read.setLocation).toHaveBeenCalledExactlyOnceWith({
      place: 'Kitchen',
      recipients: [other.person],
      durationMinutes: 60,
      etaMinutes: 20,
    });
    expect(fix).not.toHaveBeenCalled();
  });

  it('takes one fresh fix only on click and sends it only after review', async () => {
    const user = userEvent.setup();
    render(card);
    await user.click(button(w.share));
    await user.click(screen.getByRole('checkbox'));
    expect(fix).not.toHaveBeenCalled();
    await user.click(button(w.pin));
    expect(fix).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      expect.any(Function),
      expect.objectContaining({ maximumAge: 0 }),
    );
    expect(button(w.send).disabled).toBe(true);
    act(() => fix.mock.calls[0]?.[0](position));
    expect(screen.getByText(fillWords(w.accuracy, { n: '9' }))).toBeTruthy();
    expect(read.setLocation).not.toHaveBeenCalled();
    await user.click(button(w.removePin));
    expect(button(w.send).disabled).toBe(true);
    await user.click(button(w.pin));
    act(() => fix.mock.calls[1]?.[0](position));
    await user.click(button(w.send));
    expect(read.setLocation).toHaveBeenCalledExactlyOnceWith({
      recipients: [other.person],
      durationMinutes: 15,
      point,
    });
  });

  it.each(['fixtures', 'demo', 'standalone'])(
    'allows a named place and details without device access in %s',
    async (mode) => {
      const user = userEvent.setup();
      const services = mode === 'standalone' ? null : ({ [mode]: true } as unknown as AppServices);
      if (mode === 'standalone')
        vi.mocked(useHomeBoxHere, { partial: true }).mockReturnValue({
          hub: { handover: () => null } as never,
        });
      update({
        rows: [
          me,
          { ...other, location: { ...pin, person: other.person, point: undefined, place: 'Garden' } },
        ],
      });
      render(<AppServicesContext.Provider value={services}>{card}</AppServicesContext.Provider>);
      await user.click(button(/Ines/));
      expect(within(screen.getByRole('dialog')).getByText('Garden')).toBeTruthy();
      expect(screen.queryByText(w.map)).toBeNull();
      await user.click(button(w.close));
      await user.click(button(w.share));
      expect(screen.queryByText(w.pin)).toBeNull();
      await user.click(screen.getByRole('checkbox'));
      await user.type(screen.getByLabelText(w.place), 'Kitchen');
      await user.click(button(w.send));
      expect(read.setLocation).toHaveBeenCalledExactlyOnceWith({
        recipients: [other.person],
        durationMinutes: 15,
        place: 'Kitchen',
      });
      expect(fix).not.toHaveBeenCalled();
    },
  );

  it('does not reselect past recipients on update and can end a share without submitting a draft', async () => {
    const user = userEvent.setup();
    update({ rows: [{ ...me, location: { ...pin, person: me.person, recipients: [other.person] } }, other] });
    render(card);
    await user.click(button(/Update/));
    expect(screen.getByText(fillWords(w.sharedWith, { names: other.name }))).toBeTruthy();
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    expect(button(w.send).disabled).toBe(true);
    await user.click(button(w.stop));
    expect(read.clearLocation).toHaveBeenCalledOnce();
    expect(read.setLocation).not.toHaveBeenCalled();
  });

  it('never reads in a preview, drops a late fix while hidden and forgets the draft on identity loss', async () => {
    const user = userEvent.setup();
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const view = render(<People title={null} ctx={{ ...ctx, peopleActive: false }} />);
    expect(useDashPeople).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).toBeNull();
    view.rerender(card);
    expect(useDashPeople).toHaveBeenLastCalledWith(home, ctx.o, true, ctx.app);
    await user.click(button(w.share));
    await user.click(button(w.pin));
    visible.mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    expect(useDashPeople).toHaveBeenLastCalledWith(home, ctx.o, false, ctx.app);
    expect(screen.queryByRole('dialog')).toBeNull();
    visible.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    await user.click(button(w.share));
    act(() => fix.mock.calls[0]?.[0](position));
    expect(screen.queryByText(w.removePin)).toBeNull();
    await user.type(screen.getByLabelText(w.place), 'Kitchen');
    vi.mocked(useHomeAlarmPlace).mockReturnValue(null);
    view.rerender(<People title="Family" ctx={ctx} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    vi.mocked(useHomeAlarmPlace).mockReturnValue(home);
    view.rerender(card);
    await user.click(button(w.share));
    expect((screen.getByLabelText(w.place) as HTMLInputElement).value).toBe('');
    expect(read.setLocation).not.toHaveBeenCalled();
  });

  it('offers typed sharing after a denied fix and keeps a refused draft for correction', async () => {
    const user = userEvent.setup();
    update({ setLocation: vi.fn(async () => false) });
    const view = render(card);
    await user.click(button(w.share));
    await user.click(button(w.pin));
    act(() => fix.mock.calls[0]?.[1]?.({ code: 1 } as GeolocationPositionError));
    expect(screen.getByRole('alert').textContent).toBe(w.failedPin);
    await user.type(screen.getByLabelText(w.place), 'Kitchen');
    await user.click(screen.getByRole('checkbox'));
    await user.click(button(w.send));
    update({ failure: 'not_allowed' });
    view.rerender(<People title="Family" ctx={ctx} />);
    expect(screen.getByText(w.notAllowed)).toBeTruthy();
    expect((screen.getByLabelText(w.place) as HTMLInputElement).value).toBe('Kitchen');
    expect(read.setLocation).toHaveBeenCalledExactlyOnceWith({
      place: 'Kitchen',
      recipients: [other.person],
      durationMinutes: 15,
    });
  });

  it('retains the place and selection while checking a presence change', async () => {
    const user = userEvent.setup();
    const view = render(card);
    await user.click(button(w.share));
    await user.click(screen.getByRole('checkbox'));
    await user.type(screen.getByLabelText(w.place), 'Kitchen');
    update({ pending: true });
    view.rerender(<People title="Family" ctx={ctx} />);
    expect(button(w.send).disabled).toBe(true);
    update({ pending: false, rows: [me, { ...other, state: 'away', line: w.away }] });
    view.rerender(card);
    expect((screen.getByLabelText(w.place) as HTMLInputElement).value).toBe('Kitchen');
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect(button(w.send).disabled).toBe(false);
  });

  it('drops a recipient who stops sharing and does not restore the selection on return', async () => {
    const user = userEvent.setup();
    const third = { ...other, person: 'hp_teolindqvistaaaa', name: 'Teo Lindqvist' };
    update({ rows: [me, other, third] });
    const view = render(card);
    await user.click(button(w.share));
    await user.click(screen.getByRole('checkbox', { name: other.name }));
    await user.type(screen.getByLabelText(w.place), 'Kitchen');
    update({ rows: [me, third] });
    view.rerender(<People title="Family" ctx={ctx} />);
    expect(button(w.send).disabled).toBe(true);
    update({ rows: [me, other, third] });
    view.rerender(card);
    expect((screen.getByRole('checkbox', { name: other.name }) as HTMLInputElement).checked).toBe(false);
    expect(read.setLocation).not.toHaveBeenCalled();
  });

  it('lets the sender retry a failed stop from their own details while a read is pending', async () => {
    const user = userEvent.setup();
    const clear = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    update({
      clearLocation: clear,
      rows: [{ ...me, location: { ...pin, person: me.person, recipients: [other.person] } }, other],
    });
    const view = render(card);
    await user.click(button(/Mara/));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: w.change }));
    await user.click(button(w.stop));
    update({ rows: [me, other], failure: 'failed' });
    view.rerender(<People title="Family" ctx={ctx} />);
    expect(screen.getByRole('alert').textContent).toBe(w.failed);
    await user.click(button(w.stop));
    expect(clear).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('rejects a pin without a numeric accuracy', async () => {
    const user = userEvent.setup();
    render(card);
    await user.click(button(w.share));
    await user.click(button(w.pin));
    act(() =>
      fix.mock.calls[0]?.[0]({
        coords: { ...position.coords, accuracy: null },
      } as unknown as GeolocationPosition),
    );
    expect(screen.getByRole('alert').textContent).toBe(w.failedPin);
    expect(screen.queryByText(w.removePin)).toBeNull();
  });

  it('shows offline status without an unusable retry', () => {
    update({ status: 'offline', rows: [], person: null });
    render(card);
    expect(screen.getByText(w.unavailable)).toBeTruthy();
    expect(screen.queryByText(w.retry)).toBeNull();
  });

  it('keeps presence available on an older box and offers retry after a failed read', async () => {
    const user = userEvent.setup();
    update({ locationSupported: false });
    const view = render(card);
    expect(button(/Mara/)).toBeTruthy();
    expect(screen.getByText(w.older)).toBeTruthy();
    expect(screen.queryByText(w.share)).toBeNull();
    update({ status: 'error' });
    view.rerender(<People title="Family" ctx={ctx} />);
    expect(screen.queryByText('Mara')).toBeNull();
    await user.click(button(w.retry));
    expect(read.refresh).toHaveBeenCalledOnce();
  });
});

describe('live phone location', () => {
  const liveFix = { person: me.person, at: pin.at, point, ageMinutes: 3 };
  it('loads tiles only on request, focuses one person and forgets the map on loss of access', async () => {
    const user = userEvent.setup();
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(360);
    const live = { locations: [liveFix, { ...liveFix, person: other.person }], recipients: [] };
    update({ liveSupported: true, live });
    const view = render(card);
    const tiles = () => document.querySelectorAll<HTMLImageElement>('[data-people-map] img');
    expect(screen.queryByText(w.mapConsent)).toBeNull();
    await user.click(button(/Mara/));
    expect(await screen.findByText(w.mapConsent)).toBeTruthy();
    expect(tiles()).toHaveLength(0);
    await user.click(button(w.mapShow));
    expect(tiles().length).toBeGreaterThan(0);
    expect(tiles()[0]?.src).toMatch(/^https:\/\/tile\.openstreetmap\.org\/15\/\d+\/\d+\.png$/);
    expect(document.body.innerHTML).not.toContain(String(point.latitude));
    const map = within(screen.getByRole('region', { name: w.mapTitle }));
    expect(map.queryByText('+1')).toBeNull();
    expect(map.queryByText(/Ines/)).toBeNull();
    await user.click(map.getByRole('button', { name: w.mapIn }));
    expect(tiles()[0]?.src).toContain('/16/');
    await user.click(button(w.mapOut));
    fireEvent.error(tiles()[0] as HTMLImageElement);
    expect(tiles()).toHaveLength(0);
    expect(screen.getByText(w.mapFailed)).toBeTruthy();
    await user.click(button(w.retry));
    expect(tiles().length).toBeGreaterThan(0);
    update({ liveError: true, live: null });
    view.rerender(<People title="Family" ctx={ctx} />);
    expect(tiles()).toHaveLength(0);
    update({ liveError: false, live });
    view.rerender(card);
    await screen.findByText(w.mapHide);
    expect(tiles().length).toBeGreaterThan(0);
    await user.click(button(w.mapHide));
    expect(tiles()).toHaveLength(0);
    expect(fix).not.toHaveBeenCalled();
  });

  it('shows a private pin without Home/Away or anyone to share with', async () => {
    const user = userEvent.setup();
    update({
      rows: [],
      sharing: false,
      status: 'empty',
      liveSupported: true,
      live: { locations: [liveFix], recipients: [] },
    });
    const view = render(card);
    expect(screen.queryByText(w.share)).toBeNull();
    await user.click(button('Location sharing settings'));
    expect(button(/My live location/).textContent).toContain(w.livePrivate);
    await user.click(button(/My live location/));
    expect(screen.getByText(w.liveInvite)).toBeTruthy();
    expect(screen.getByText(w.mapNote)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(document.body.innerHTML).not.toContain(String(point.latitude));
    expect(fix).not.toHaveBeenCalled();
    update({ live: { locations: [], recipients: [] } });
    view.rerender(<People title="Family" ctx={ctx} />);
    expect(screen.queryByText(w.mapNote)).toBeNull();
    expect(screen.getByText(w.liveWeb)).toBeTruthy();
  });
  it('replaces the one-off dead end with phone setup in a one-person home', () => {
    update({ rows: [me], liveSupported: true, live: { locations: [], recipients: [] } });
    render(card);
    expect(screen.queryByText(w.share)).toBeNull();
    fireEvent.click(button('Location sharing settings'));
    expect(screen.getByText(w.liveWeb)).toBeTruthy();
  });
  it('requires explicit recipients and can make a shared location private', async () => {
    const user = userEvent.setup();
    const setLiveRecipients = vi.fn(async () => true);
    update({ liveSupported: true, live: { locations: [liveFix], recipients: [] }, setLiveRecipients });
    const view = render(card);
    await user.click(button('Location sharing settings'));
    await user.click(button(/My live location/));
    expect(button(w.liveSave).disabled).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: other.name }));
    expect(setLiveRecipients).not.toHaveBeenCalled();
    await user.click(button(w.liveSave));
    expect(setLiveRecipients).toHaveBeenCalledWith([other.person]);
    update({ live: { locations: [liveFix], recipients: [other.person] } });
    view.rerender(<People title="Family" ctx={ctx} />);
    await user.click(button('Location sharing settings'));
    await user.click(button(/My live location/));
    await user.click(button(w.liveClear));
    expect(setLiveRecipients).toHaveBeenLastCalledWith([]);
  });
  it('shows a received pin in that person’s details and drops it on failed read', async () => {
    const user = userEvent.setup();
    update({
      liveSupported: true,
      live: { locations: [{ ...liveFix, person: other.person }], recipients: [] },
    });
    const view = render(card);
    expect(button(/Ines/).textContent).not.toContain(w.liveLabel);
    await user.click(button(/Ines/));
    expect(screen.getByText(w.mapNote)).toBeTruthy();
    expect(screen.queryByText(w.liveAudience)).toBeNull();
    update({ liveError: true, live: null });
    view.rerender(<People title="Family" ctx={ctx} />);
    expect(screen.queryByText(w.mapNote)).toBeNull();
    expect(screen.getByText(w.liveError)).toBeTruthy();
  });
});

describe('Places and portraits', () => {
  const house = { id: 'home', name: 'Home', icon: 'home' as const, latitude: 52, longitude: 5, radiusM: 150 };
  const office = { ...house, id: 'pl_aaaaaaaaaaaaaaaa', name: 'Office', icon: 'office' as const };
  const places: NonNullable<Read['places']> = {
    revision: 3,
    now: pin.at,
    canEdit: true,
    places: [house, office],
    source: 'other',
    settings: { sharing: true, history: true, device: true },
    people: [{ person: me.person, photo: 'version1' }],
    visits: [{ place: office.id, since: pin.at, until: null }],
  };
  beforeEach(() =>
    update({
      places,
      rows: [
        {
          ...me,
          photo: 'data:image/jpeg;base64,/9j/AAAA',
          device: 'My phone',
          place: office,
          placeSince: pin.at,
        },
        other,
      ],
      changePlaces: vi.fn(async () => true),
      setPhoto: vi.fn(async () => true),
    }),
  );
  it('keeps phone data and personal visits in my details, and clears them with consent', async () => {
    const user = userEvent.setup();
    const view = render(card);
    const portrait = button(/Mara/);
    expect(portrait.querySelector('img')?.src).toMatch(/^data:image\/jpeg/);
    expect(portrait.textContent).toContain(office.name);
    expect(screen.queryByText('My phone')).toBeNull();
    await user.click(button(/Ines/));
    expect(screen.queryByText('Recent visits')).toBeNull();
    await user.click(button(w.close));
    await user.click(portrait);
    expect(screen.getByText('Recent visits')).toBeTruthy();
    expect(screen.getByText('My phone')).toBeTruthy();
    update({ places: null, rows: [me, other] });
    view.rerender(<People title="Family" ctx={ctx} />);
    expect(screen.queryByText('Recent visits')).toBeNull();
    expect(screen.queryByText('My phone')).toBeNull();
    expect(portrait.querySelector('img')).toBeNull();
  });
  it('offers an editor even when no one shares their location', async () => {
    const user = userEvent.setup();
    update({ rows: [], sharing: false, status: 'empty', places: { ...places, people: [] } });
    render(card);
    await user.click(button('Location sharing settings'));
    await user.click(button('Add photo'));
    expect(screen.getByLabelText('Choose a photo')).toBeTruthy();
    expect(read.setSharing).not.toHaveBeenCalled();
  });
  it('offers separate camera and photo library inputs on touch devices', async () => {
    const user = userEvent.setup();
    const previous = Object.getOwnPropertyDescriptor(navigator, 'maxTouchPoints');
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true });
    try {
      render(card);
      await user.click(button(/Mara/));
      await user.click(button('Change photo'));
      expect(button('Take photo')).toBeTruthy();
      expect(button('Choose from gallery')).toBeTruthy();
      expect(document.querySelector('input[type=file][capture=user]')?.getAttribute('accept')).toBe(
        'image/*',
      );
      expect(document.querySelector('input[type=file]:not([capture])')?.getAttribute('accept')).toBe(
        'image/*',
      );
    } finally {
      if (previous) Object.defineProperty(navigator, 'maxTouchPoints', previous);
      else Reflect.deleteProperty(navigator, 'maxTouchPoints');
    }
  });
  it('encodes the approved crop only, downsizing oversized JPEGs', async () => {
    const user = userEvent.setup();
    const bitmap = { width: 800, height: 400, close: vi.fn() };
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => bitmap),
    );
    try {
      const drawImage = vi.fn();
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        drawImage,
        fillRect: vi.fn(),
      } as unknown as CanvasRenderingContext2D);
      vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL')
        .mockReturnValueOnce(`data:image/jpeg;base64,${'A'.repeat(48001)}`)
        .mockReturnValue('data:image/jpeg;base64,/9j/BBBB');
      render(card);
      await user.click(button(/Mara/));
      await user.click(button('Change photo'));
      await user.upload(
        screen.getByLabelText('Choose a photo'),
        new File(['original'], 'portrait.jpg', { type: 'image/jpeg' }),
      );
      fireEvent.change(await screen.findByLabelText('Zoom'), { target: { value: '2' } });
      fireEvent.change(screen.getByLabelText('Horizontal position'), { target: { value: '25' } });
      expect(drawImage).toHaveBeenLastCalledWith(bitmap, 150, 100, 200, 200, 0, 0, 480, 480);
      expect(read.setPhoto).not.toHaveBeenCalled();
      await user.click(button('Save photo'));
      expect(read.setPhoto).toHaveBeenCalledExactlyOnceWith('/9j/BBBB');
      expect(bitmap.close).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('only lets an editor change the home radius and checks the original revision', async () => {
    const user = userEvent.setup();
    const view = render(card);
    await user.click(button('Places'));
    await user.click(button(/Home/));
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(screen.queryByText('Remove place')).toBeNull();
    fireEvent.change(screen.getByRole('slider'), { target: { value: '250' } });
    await user.click(button('Save place'));
    expect(read.changePlaces).toHaveBeenCalledExactlyOnceWith({
      action: 'save',
      revision: 3,
      place: { ...house, radiusM: 250 },
    });
    await user.click(button(/Office/));
    update({ places: { ...places, revision: 4 } });
    view.rerender(<People title="Family" ctx={ctx} />);
    expect(button('Save place').disabled).toBe(true);
    update({ places: { ...places, canEdit: false } });
    view.rerender(<People title="Family" ctx={ctx} />);
    expect(screen.queryByText('Add place')).toBeNull();
    expect(button(/Office/).disabled).toBe(true);
  });
  it('requires an explicit search before disclosing the address and selection before saving', async () => {
    const user = userEvent.setup();
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json([{ display_name: 'Library Road', lat: '51', lon: '5' }]));
    render(card);
    await user.click(button('Places'));
    await user.click(button('Add place'));
    await user.type(screen.getByLabelText('Name'), 'Library');
    await user.click(button('School'));
    await user.type(screen.getByLabelText('Search for an address'), 'Library');
    expect(fetch).not.toHaveBeenCalled();
    expect(fix).not.toHaveBeenCalled();
    await user.click(button('Search'));
    expect(fetch).toHaveBeenCalledOnce();
    expect(button('Save place').disabled).toBe(true);
    await user.click(button('Library Road'));
    await user.click(button('Save place'));
    expect(read.changePlaces).toHaveBeenCalledExactlyOnceWith({
      action: 'save',
      revision: 3,
      place: { name: 'Library', icon: 'school', radiusM: 150, latitude: 51, longitude: 5 },
    });
  });
  it('separates place, home/away and private pin sharing', async () => {
    const user = userEvent.setup();
    render(card);
    await user.click(button('Location sharing settings'));
    await user.selectOptions(screen.getByRole('combobox'), 'presence');
    expect(read.changePlaces).toHaveBeenCalledExactlyOnceWith({
      action: 'settings',
      settings: { sharing: false, device: false, history: false },
    });
    expect(read.setSharing).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByRole('combobox'), 'off');
    expect(read.setSharing).toHaveBeenCalledExactlyOnceWith(false);
  });
});
