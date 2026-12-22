/** The web controls own consent, device access and navigation. The shared hook owns box reads and expiry. */
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type DashPeopleRow, homeDashboardWords, peopleCardWords } from '@whombat/client/home-box-app';
import { useDashPeople } from '@whombat/client/home-box-app/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

const call = vi.fn();
const ctx = {
  peopleActive: true,
  o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
  w: homeDashboardWords('en'),
  app: { call },
} as unknown as DashCtx;
const w = ctx.w.people;
const words = peopleCardWords('en');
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
};
const point = { latitude: 52.125, longitude: 5.125, accuracyM: 8.5 };
const at = '2026-12-21T09:00:00Z';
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
};
const home = {
  app: ctx.app,
  box: 'linden',
  version: { major: 2, minor: 51 },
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
type Read = ReturnType<typeof useDashPeople>;
let read: Read;

function update(next: Partial<Read>) {
  read = { ...read, ...next };
  vi.mocked(useDashPeople).mockReturnValue(read);
}

beforeEach(() => {
  // The card shows the weekday for older arrivals. Its clock and the sample readings share the same day.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(at));
  vi.clearAllMocks();
  localStorage.clear();
  // Your own portrait when you aren't on the card.
  call.mockResolvedValue({ jpeg: null });
  Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition: fix }, configurable: true });
  vi.mocked(useHomeAlarmPlace).mockReturnValue(home);
  vi.mocked(useHomeBoxHere, { partial: true }).mockReturnValue({ hub: {} as never });
  update({
    status: 'ready',
    rows: [me, other],
    person: me.person,
    sharing: true,
    now: Date.parse(at),
    places: null,
    liveSupported: false,
    live: null,
    liveError: false,
    sensorError: false,
    pending: false,
    failure: null,
    refresh: vi.fn(),
    setSharing: vi.fn(async () => true),
  });
});

afterEach(() => {
  vi.useRealTimers();
  if (geo) Object.defineProperty(navigator, 'geolocation', geo);
  else Reflect.deleteProperty(navigator, 'geolocation');
  vi.restoreAllMocks();
});

const settings = () => button(words.settings.title);
const again = (view: ReturnType<typeof render>) => view.rerender(<People title="Family" ctx={ctx} />);
const school = {
  id: 'pl_aaaaaaaaaaaaaaaa',
  name: 'School',
  icon: 'school' as const,
  latitude: 52,
  longitude: 5,
  radiusM: 150,
};

describe('who is home', () => {
  it('answers first, keeps the person’s own title and separates unknown from away', () => {
    render(card);
    expect(screen.getByRole('region', { name: 'Family' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'You’re home' })).toBeTruthy();
    expect(screen.getByText('Family')).toBeTruthy();
    const row = button(/Ines/);
    expect(row.dataset.dashPerson).toBe(other.person);
    expect(row.textContent).toContain(words.unknown);
    expect(row.textContent).not.toContain(words.away);
    expect(button(/^Mara Okafor, Home since 09:00$/).textContent).toContain('Mara · You');
    expect(fix).not.toHaveBeenCalled();
  });

  it('leaves out a title that only says what the card is', () => {
    render(<People title="Who’s home" ctx={ctx} />);
    expect(screen.getByRole('region', { name: 'Who’s home' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'You’re home' })).toBeTruthy();
    expect(screen.queryByText('Who’s home')).toBeNull();
  });

  it('says since when someone is home in their label and details, not on the card', async () => {
    const user = userEvent.setup();
    update({ rows: [me, { ...other, state: 'home', since: '2026-12-21T07:30:00Z' }] });
    render(card);
    const ines = button('Ines Rahman, Home since 08:30');
    expect(ines.textContent).toContain('Ines');
    expect(screen.getByRole('region', { name: 'Family' }).textContent).not.toMatch(/08:30|09:00/);
    await user.click(ines);
    expect(within(screen.getByRole('dialog')).getByText('Home since 08:30')).toBeTruthy();
  });

  it('says who left where, then from halfway about when they’ll be home', async () => {
    const user = userEvent.setup();
    const away = { ...other, state: 'away' as const, since: at, left: school, leftAt: at };
    update({ rows: [me, away] });
    const view = render(card);
    expect(screen.getByText('1 out')).toBeTruthy();
    const row = button('Ines Rahman, Left School at 10:00');
    await user.click(row);
    const details = within(screen.getByRole('dialog', { name: other.name }));
    expect(details.getByText('A time appears once Ines is halfway home.')).toBeTruthy();
    expect(details.queryByRole('img', { name: words.detail.way })).toBeNull();
    update({ rows: [me, { ...away, expected: '2026-12-21T09:18:00Z' }], now: Date.parse(at) + 9 * 60_000 });
    again(view);
    expect(screen.getByText('Ines is almost home')).toBeTruthy();
    expect(row.getAttribute('aria-label')).toBe('Ines Rahman, Almost home, about 10:18');
    expect(row.textContent).toContain('about10:18');
    expect(details.getByRole('img', { name: words.detail.way })).toBeTruthy();
    expect(details.getByText('Left School at 10:00')).toBeTruthy();
    expect(details.getByText('about 10:18')).toBeTruthy();
    update({ rows: [me, { ...away, state: 'home', left: undefined, since: at }] });
    again(view);
    expect(screen.getByRole('heading', { name: 'You and Ines are home', hidden: true })).toBeTruthy();
    expect(details.queryByText('about 10:18')).toBeNull();
  });

  it('warns about a phone that is nearly empty, and has the rest in the details', async () => {
    const user = userEvent.setup();
    update({ rows: [me, { ...other, state: 'away', since: at, battery: 14, charging: false }] });
    const view = render(card);
    const low = button(/Ines.*Battery at 14%/);
    expect(low.textContent).toContain('14 %');
    expect(button(/Mara/).textContent).not.toContain('%');
    await user.click(low);
    expect(screen.getByRole('img', { name: 'Battery at 14%' })).toBeTruthy();
    update({ rows: [me, { ...other, battery: null, charging: true }] });
    again(view);
    expect(low.textContent).not.toContain('%');
    expect(screen.getByRole('img', { name: w.charging }).textContent).toBe(w.charging);
  });

  it('has no way to type where you are or that you’re on your way', async () => {
    const user = userEvent.setup();
    render(card);
    await user.click(button(/Mara/));
    expect(within(screen.getByRole('dialog')).queryByRole('textbox')).toBeNull();
    expect(screen.queryByText(/Share my location|Minutes until home/)).toBeNull();
    expect(fix).not.toHaveBeenCalled();
  });

  it('opens what the household sees from your own row, and says what each choice does', async () => {
    const user = userEvent.setup();
    update({ rows: [other], sharing: false });
    const view = render(card);
    await user.click(settings());
    const dialog = within(screen.getByRole('dialog', { name: words.settings.title }));
    expect(dialog.getByText(words.settings.hidden)).toBeTruthy();
    expect((dialog.getByRole('radio', { name: /Nothing/ }) as HTMLInputElement).checked).toBe(true);
    expect(dialog.getByText(w.presenceNote)).toBeTruthy();
    // This Home box has no places.
    expect(dialog.queryByRole('radio', { name: /place I’m at/ })).toBeNull();
    expect(dialog.queryByRole('switch')).toBeNull();
    expect(read.setSharing).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('radio', { name: /Only home or away/ }));
    expect(read.setSharing).toHaveBeenCalledExactlyOnceWith(true, false);
    update({ status: 'loading', rows: [] });
    again(view);
    expect(screen.getByRole('dialog')).toBeTruthy();
    update({ status: 'ready', rows: [me, other], sharing: true });
    again(view);
    expect((dialog.getByRole('radio', { name: /Only home/ }) as HTMLInputElement).checked).toBe(true);
    expect(dialog.queryByText(words.settings.hidden)).toBeNull();
    await user.click(button(w.close));
    await user.click(button(/Mara/));
    expect(screen.getByRole('dialog', { name: words.settings.title })).toBeTruthy();
  });

  it('goes back to what is true when a choice fails', async () => {
    const user = userEvent.setup();
    update({ setSharing: vi.fn(async () => false) });
    render(card);
    await user.click(settings());
    await user.click(screen.getByRole('radio', { name: /Nothing/ }));
    expect(await screen.findByText(w.failed)).toBeTruthy();
    expect((screen.getByRole('radio', { name: /Only home/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('never reads in a preview, and closes on a hidden page or another person', async () => {
    const user = userEvent.setup();
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const view = render(<People title={null} ctx={{ ...ctx, peopleActive: false }} />);
    expect(useDashPeople).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).toBeNull();
    view.rerender(card);
    expect(useDashPeople).toHaveBeenLastCalledWith(home, ctx.o, true, ctx.app);
    await user.click(settings());
    visible.mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    expect(useDashPeople).toHaveBeenLastCalledWith(home, ctx.o, false, ctx.app);
    expect(screen.queryByRole('dialog')).toBeNull();
    visible.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    for (const next of [null, { ...home, session: 'other' }]) {
      if (!screen.queryByRole('dialog')) await user.click(settings());
      vi.mocked(useHomeAlarmPlace).mockReturnValue(next);
      again(view);
      expect(screen.queryByRole('dialog')).toBeNull();
      vi.mocked(useHomeAlarmPlace).mockReturnValue(home);
      again(view);
    }
  });

  it('shows offline status without an unusable retry', () => {
    update({ status: 'offline', rows: [], person: null });
    render(card);
    expect(screen.getByText(w.unavailable)).toBeTruthy();
    expect(screen.queryByText(w.retry)).toBeNull();
  });

  it('says so on an older box and offers retry after a failed read', async () => {
    const user = userEvent.setup();
    update({ status: 'older', rows: [] });
    const view = render(card);
    expect(screen.getByText(w.older)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    update({ status: 'error' });
    again(view);
    await user.click(button(w.retry));
    expect(read.refresh).toHaveBeenCalledOnce();
  });
});

describe('live phone location', () => {
  const liveFix = { person: me.person, at, point, ageMinutes: 3 };
  it('loads tiles only on request, focuses one person and forgets the map on loss of access', async () => {
    const user = userEvent.setup();
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(360);
    const live = { locations: [liveFix, { ...liveFix, person: other.person }], recipients: [] };
    update({ liveSupported: true, live });
    const view = render(card);
    const tiles = () => document.querySelectorAll<HTMLImageElement>('[data-people-map] img');
    expect(screen.queryByText(w.mapConsent)).toBeNull();
    await user.click(button(/Mara/));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(await screen.findByText(w.mapConsent)).toBeTruthy();
    expect(tiles()).toHaveLength(0);
    await user.click(button(w.mapShow));
    expect(tiles().length).toBeGreaterThan(0);
    expect(tiles()[0]?.src).toMatch(/^https:\/\/tile\.openstreetmap\.org\/15\/\d+\/\d+\.png$/);
    expect(document.body.innerHTML).not.toContain(String(point.latitude));
    const map = within(screen.getByRole('region', { name: w.mapTitle }));
    await user.click(button(/My live location/));
    expect(screen.getAllByRole('region', { name: w.mapTitle })).toHaveLength(1);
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
    again(view);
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
    await user.click(settings());
    expect(button(/My live location/).textContent).toContain(w.livePrivate);
    await user.click(button(/My live location/));
    expect(screen.getByText(w.liveInvite)).toBeTruthy();
    expect(await screen.findByText(w.liveLabel)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(document.body.innerHTML).not.toContain(String(point.latitude));
    expect(fix).not.toHaveBeenCalled();
    update({ live: { locations: [], recipients: [] } });
    again(view);
    expect(screen.queryByText(w.liveLabel)).toBeNull();
    expect(screen.getByText(w.liveWeb)).toBeTruthy();
  });
  it('replaces the one-off dead end with phone setup in a one-person home', () => {
    update({ rows: [me], liveSupported: true, live: { locations: [], recipients: [] } });
    render(card);
    fireEvent.click(settings());
    expect(screen.getByText(w.liveWeb)).toBeTruthy();
  });
  it('requires explicit recipients and can make a shared location private', async () => {
    const user = userEvent.setup();
    const setLiveRecipients = vi.fn(async () => true);
    update({ liveSupported: true, live: { locations: [liveFix], recipients: [] }, setLiveRecipients });
    const view = render(card);
    await user.click(settings());
    await user.click(button(/My live location/));
    expect(button(w.liveSave).disabled).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: other.name }));
    expect(setLiveRecipients).not.toHaveBeenCalled();
    await user.click(button(w.liveSave));
    expect(setLiveRecipients).toHaveBeenCalledWith([other.person]);
    update({ live: { locations: [liveFix], recipients: [other.person] } });
    again(view);
    await user.click(settings());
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
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await user.click(button(/Ines/));
    expect(await screen.findByText(w.liveLabel)).toBeTruthy();
    expect(screen.queryByText(w.liveAudience)).toBeNull();
    expect(document.body.innerHTML).not.toContain(String(point.latitude));
    expect(open).not.toHaveBeenCalled();
    await user.click(button(w.mapShow));
    const map = screen.getByRole('region', { name: w.mapTitle });
    expect(within(map).getByText(w.liveLabel)).toBeTruthy();
    expect(map.textContent).toContain('3 min ago');
    expect(map.textContent).toContain('9 m');
    expect(screen.queryByRole('button', { name: 'Open map' })).toBeNull();
    update({
      live: { locations: [{ ...liveFix, person: other.person, ageMinutes: 0 }], recipients: [] },
    });
    again(view);
    expect(map.textContent).toContain(w.liveNow);
    expect(open).not.toHaveBeenCalled();
    update({ liveError: true, live: null });
    again(view);
    expect(screen.queryByText(w.liveLabel)).toBeNull();
    expect(screen.getByText(w.liveError)).toBeTruthy();
  });
});

describe('Places and portraits', () => {
  const house = { id: 'home', name: 'Home', icon: 'home' as const, latitude: 52, longitude: 5, radiusM: 150 };
  const office = { ...house, id: 'pl_aaaaaaaaaaaaaaaa', name: 'Office', icon: 'office' as const };
  const places: NonNullable<Read['places']> = {
    revision: 3,
    now: at,
    canEdit: true,
    places: [house, office],
    source: 'other',
    settings: { sharing: true, history: true, device: true, arrival: false },
    people: [{ person: me.person, photo: 'version1' }],
    visits: [{ place: office.id, since: at, until: null }],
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
          placeSince: at,
        },
        other,
      ],
      changePlaces: vi.fn(async () => true),
      setPhoto: vi.fn(async () => true),
    }),
  );
  it('keeps my visits to me, under my own settings, and clears them with consent', async () => {
    const user = userEvent.setup();
    update({ rows: [read.rows[0] as DashPeopleRow, { ...other, device: 'Their phone' }] });
    const view = render(card);
    const portrait = button(/Mara/);
    expect(portrait.querySelector('img')?.src).toMatch(/^data:image\/jpeg/);
    expect(screen.queryByText('Their phone')).toBeNull();
    await user.click(button(/Ines/));
    expect(screen.getByText('Their phone')).toBeTruthy();
    expect(screen.queryByText('Recent visits')).toBeNull();
    await user.click(button(w.close));
    await user.click(portrait);
    expect(screen.queryByText('Recent visits')).toBeNull();
    await user.click(button(words.settings.more));
    expect(screen.getByText('Recent visits')).toBeTruthy();
    update({ places: null, rows: [me, other] });
    again(view);
    expect(screen.queryByText('Recent visits')).toBeNull();
    expect(portrait.querySelector('img')).toBeNull();
  });
  it('shows a saved place on a map only when asked, and says when someone is at none', async () => {
    const user = userEvent.setup();
    update({ rows: [me, { ...other, state: 'away', since: at, place: office, placeSince: at }] });
    const view = render(card);
    await user.click(button('Ines Rahman, Office since 10:00'));
    expect(await screen.findByText(w.mapConsent)).toBeTruthy();
    expect(document.querySelectorAll('[data-people-map] img')).toHaveLength(0);
    expect(screen.queryByText(words.detail.noPlace)).toBeNull();
    // Home or away alone doesn't rule out that they're at one of the places.
    const away = { ...other, state: 'away' as const, since: at };
    update({ rows: [me, away] });
    again(view);
    expect(screen.queryByText(w.mapConsent)).toBeNull();
    expect(screen.queryByText(words.detail.noPlace)).toBeNull();
    update({ rows: [me, away], places: { ...places, people: [{ person: other.person, place: 'away' }] } });
    again(view);
    expect(screen.getByText(words.detail.noPlace)).toBeTruthy();
  });
  it('turns almost home on and off on its own, and only next to a shared place', async () => {
    const user = userEvent.setup();
    const view = render(card);
    await user.click(settings());
    const almost = () => screen.getByRole('switch', { name: words.settings.almost }) as HTMLButtonElement;
    expect(almost().getAttribute('aria-checked')).toBe('false');
    await user.click(almost());
    expect(read.changePlaces).toHaveBeenCalledExactlyOnceWith({
      action: 'settings',
      settings: { sharing: true, history: true, device: true, arrival: true },
    });
    update({
      places: { ...places, settings: { sharing: false, history: false, device: false, arrival: false } },
    });
    again(view);
    expect(almost().disabled).toBe(true);
    // A Home box from before 2.51 doesn’t say whether it is on.
    update({ places: { ...places, settings: { sharing: true, history: true, device: true } } });
    again(view);
    expect(screen.queryByRole('switch', { name: words.settings.almost })).toBeNull();
  });
  it('offers an editor even when no one shares their location', async () => {
    const user = userEvent.setup();
    update({ rows: [], sharing: false, status: 'empty', places: { ...places, people: [] } });
    render(card);
    await user.click(settings());
    await user.click(button(words.settings.more));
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
      await user.click(button(words.settings.more));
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
      await user.click(button(words.settings.more));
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
    await user.click(settings());
    await user.click(button(/Household places/));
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
    again(view);
    expect(button('Save place').disabled).toBe(true);
    update({ places: { ...places, canEdit: false } });
    again(view);
    expect(screen.queryByText('Add place')).toBeNull();
    expect(button(/Office/).disabled).toBe(true);
  });
  it('requires an explicit search before disclosing the address and selection before saving', async () => {
    const user = userEvent.setup();
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json([{ display_name: 'Library Road', lat: '51', lon: '5' }]));
    render(card);
    await user.click(settings());
    await user.click(button(/Household places/));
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
  it('separates place, home/away and nothing, and goes from nothing to a place in one step', async () => {
    const user = userEvent.setup();
    const view = render(card);
    await user.click(settings());
    const pick = (name: RegExp) => user.click(screen.getByRole('radio', { name }));
    await pick(/Only home or away/);
    expect(read.changePlaces).toHaveBeenCalledExactlyOnceWith({
      action: 'settings',
      settings: { sharing: false, device: false, history: false },
    });
    expect(read.setSharing).not.toHaveBeenCalled();
    const off = { ...places, settings: { sharing: false, history: false, device: false, arrival: false } };
    update({ places: off });
    again(view);
    await pick(/Nothing/);
    expect(read.setSharing).toHaveBeenLastCalledWith(false, false);
    update({ places: off, sharing: false, rows: [other] });
    again(view);
    await pick(/place I’m at/);
    expect(read.setSharing).toHaveBeenLastCalledWith(true, true);
    expect(read.changePlaces).toHaveBeenCalledOnce();
  });
});
