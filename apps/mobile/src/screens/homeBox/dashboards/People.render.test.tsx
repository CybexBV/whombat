/** Phone interactions around the shared presence and check-in hook. No real permission, position or map. */
import {
  type DashPeopleRow,
  fillWords,
  homeDashboardWords,
  peopleMobileWords,
} from '@whombat/client/home-box-app';
import { useDashPeople } from '@whombat/client/home-box-app/react';
import { Linking } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type HomeDevice, HomeDeviceContext } from '../../../homeBoxApp/device';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../../homeBoxApp/here';
import { memoryStore, STORAGE_KEYS } from '../../../lib/kv';
import { renderOnPhone } from '../../../test/render';
import { ThemeProvider } from '../../../theme/theme';
import { People } from './People';
import type { DashCtx } from './sections';

const phone = vi.hoisted(() => ({
  map: new Map<string, string>(),
  active: true,
  focused: true,
  enabled: vi.fn<() => boolean>(),
  start: vi.fn<() => Promise<string>>(),
  stop: vi.fn<() => Promise<boolean>>(),
  permission: vi.fn<() => Promise<{ status: string }>>(),
  fix: vi.fn(),
}));
vi.mock('./peoplePhoto', () => ({
  pickPortrait: async () => ({
    uri: 'file:///preview.jpg',
    width: 1200,
    height: 800,
    release: vi.fn(),
    encode: async () => '/9j/BBBB',
  }),
}));
vi.mock('../../../lib/storage', () => ({
  secureStore: {
    get: async (key: string) => phone.map.get(key) ?? null,
    set: async (key: string, value: string) => {
      phone.map.set(key, value);
    },
  },
}));
vi.mock('../../../product', () => ({ IS_HOME: true, PRODUCT: 'home', APP_ID: 'com.whombat.home' }));
vi.mock('../../../homePresence/live', () => ({
  liveEnabled: phone.enabled,
  subscribeLive: () => () => {},
  startLive: phone.start,
  stopLive: phone.stop,
}));
vi.mock('../../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ isFocused: () => phone.focused }),
}));
vi.mock('../../../push/active', () => ({ useAppActive: () => phone.active }));
vi.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  requestForegroundPermissionsAsync: phone.permission,
  getCurrentPositionAsync: phone.fix,
}));
vi.mock('@whombat/client/home-box-app/react', async (load) => ({
  ...(await load<typeof import('@whombat/client/home-box-app/react')>()),
  useDashPeople: vi.fn(),
}));

type Data = ReturnType<typeof useDashPeople>;
type Screen = Awaited<ReturnType<typeof renderOnPhone>>;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
const w = homeDashboardWords('en').people;
const me: DashPeopleRow = {
  person: 'hp_aaaaaaaaaaaaaaaa',
  name: 'Mara Okafor',
  label: 'Mara',
  you: true,
  state: 'home',
  since: null,
  line: w.home,
  battery: 0,
  charging: true,
  location: null,
};
const other: DashPeopleRow = {
  ...me,
  person: 'hp_bbbbbbbbbbbbbbbb',
  name: 'Ines Rahman',
  label: 'Ines',
  you: false,
  state: 'unknown',
  line: w.unknown,
  battery: null,
  charging: null,
};
const point = { latitude: 51.5, longitude: -0.1, accuracyM: 12 };
const location = {
  person: other.person,
  at: '2026-12-19T13:45:00Z',
  expiresAt: '2026-12-19T14:00:00Z',
  point,
  place: 'Office',
  remainingMinutes: 12,
  etaMinutes: 20,
  etaRemainingMinutes: 17,
};
let data: { -readonly [Key in keyof Data]: Data[Key] };
beforeEach(() => {
  vi.clearAllMocks();
  phone.active = true;
  phone.focused = true;
  phone.enabled.mockReturnValue(false);
  phone.start.mockResolvedValue('started');
  phone.stop.mockResolvedValue(true);
  phone.permission.mockResolvedValue({ status: 'granted' });
  phone.fix.mockResolvedValue({
    coords: { latitude: point.latitude, longitude: point.longitude, accuracy: point.accuracyM },
  });
  data = {
    setLiveRecipients: vi.fn(async () => true),
    person: me.person,
    status: 'ready',
    sharing: true,
    locationSupported: true,
    locationError: false,
    sensorError: false,
    pending: false,
    failure: null,
    rows: [me, other],
    refresh: vi.fn(),
    setSharing: vi.fn(async () => true),
    setLocation: vi.fn(async () => true),
    clearLocation: vi.fn(async () => true),
  };
  vi.mocked(useDashPeople).mockImplementation(() => data);
});
afterEach(() => vi.restoreAllMocks());

function page({
  preview = false,
  demo = false,
  offline = false,
  person = me.person,
  locale = 'en',
  app = {},
} = {}) {
  const here = {
    box: 'home',
    app,
    view: { notYours: false },
    state: {
      phase: offline ? 'connecting' : 'open',
      you: { person, role: 'member' },
      route: 'home_network',
      api: { major: 2, minor: 47 },
    },
  } as unknown as HomeBoxHere;
  const ctx = {
    app,
    o: { locale, timeZone: 'UTC' },
    w: homeDashboardWords(locale),
    peopleActive: !preview,
  } as unknown as DashCtx;
  return (
    <HomeDeviceContext.Provider value={{ demo: demo ? {} : null } as HomeDevice}>
      <HomeBoxHereProvider value={here}>
        <People title={null} ctx={ctx} />
      </HomeBoxHereProvider>
    </HomeDeviceContext.Provider>
  );
}

function pressable(screen: Screen, label: string) {
  const node = screen.all('Pressable').findLast((n) => n.props.accessibilityLabel === label);
  if (!node) throw new Error(`Missing ${label}`);
  return node;
}
async function press(screen: Screen, label: string) {
  const node = pressable(screen, label);
  expect(node.props.disabled).not.toBe(true);
  await act(async () => node.props.onPress({}));
}
async function enter(screen: Screen, label: string, text: string) {
  const input = screen.all('TextInput').find((n) => n.props.accessibilityLabel === label);
  if (!input) throw new Error(`Missing ${label}`);
  await act(async () => input.props.onChangeText(text));
}

describe('People & locations on the phone', () => {
  it('distinguishes unknown from away and opens a disclosed map only after a second tap', async () => {
    data.rows = [me, { ...other, location }];
    const open = vi.spyOn(Linking, 'openURL').mockRejectedValueOnce(new Error());
    const screen = await renderOnPhone(page());
    expect(screen.texts()).not.toContain('0 %');
    await press(screen, screen.buttons().find((b) => b.label.startsWith(me.name))?.label ?? '');
    expect(screen.texts()).toContain('0 %');
    await press(screen, w.close);
    const label = screen.buttons().find((b) => b.label.startsWith(other.name))?.label ?? '';
    expect(label).toContain(w.unknown);
    expect(label).not.toContain(w.away);
    expect(label).toContain(fillWords(w.eta, { n: '17' }));
    await press(screen, label);
    expect(screen.texts()).toContain(w.mapNote);
    expect(open).not.toHaveBeenCalled();
    await press(screen, w.map);
    expect(open).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^https:\/\/www\.openstreetmap\.org\/\?mlat=51\.5&mlon=-0\.1#/),
    );
    expect(screen.texts()).toContain(w.mapError);
    data.rows = [me, other];
    await screen.rerender(page());
    expect(screen.texts()).toContain(w.noLocation);
    expect(screen.texts()).not.toContain(w.map);
    await screen.unmount();
  });

  it('shows charging even when the phone shares no percentage', async () => {
    data.rows = [{ ...other, charging: true }];
    const screen = await renderOnPhone(page());
    expect(screen.texts()).not.toContain(w.charging);
    await press(screen, screen.buttons().find((b) => b.label.startsWith(other.name))?.label ?? '');
    expect(screen.texts()).toContain(w.charging);
    expect(screen.texts().join(' ')).not.toContain('%');
    await screen.unmount();
  });

  it('keeps the editor inert, the older box readable and errors recoverable in Dutch and dark mode', async () => {
    const nl = homeDashboardWords('nl').people;
    const store = memoryStore({ [STORAGE_KEYS.theme]: 'dark' });
    const draw = (preview = false) => (
      <ThemeProvider store={store}>{page({ preview, locale: 'nl' })}</ThemeProvider>
    );
    const screen = await renderOnPhone(draw(true));
    expect(vi.mocked(useDashPeople)).not.toHaveBeenCalled();
    expect(screen.buttons()).toHaveLength(0);
    data.status = 'loading';
    await screen.rerender(draw());
    expect(screen.texts()).toContain(nl.loading);
    data.status = 'older';
    data.locationSupported = false;
    await screen.rerender(draw());
    expect(screen.texts()).toEqual(expect.arrayContaining(['Mara', nl.older]));
    expect(screen.texts()).not.toContain(nl.share);
    data.status = 'offline';
    await screen.rerender(draw());
    expect(screen.texts()).toContain(nl.unavailable);
    expect(screen.texts()).not.toContain(nl.retry);
    data.status = 'error';
    await screen.rerender(draw());
    await press(screen, nl.retry);
    expect(data.refresh).toHaveBeenCalledOnce();
    await screen.unmount();
  });

  it('keeps the opt-in sheet open while the box refreshes presence', async () => {
    const real = await vi.importActual<typeof import('@whombat/client/home-box-app/react')>(
      '@whombat/client/home-box-app/react',
    );
    vi.mocked(useDashPeople).mockImplementation(real.useDashPeople);
    const refresh = deferred<unknown>();
    let sharing = false;
    const call = vi.fn(async (name: string) => {
      if (name === 'presence')
        return sharing ? refresh.promise : { sharing: false, location: true, people: [] };
      if (name === 'presence.share.set') {
        sharing = true;
        return { sharing: true, state: 'unknown', since: null };
      }
      if (name === 'app.sensors') return { status: 'household', phones: [], more: 0 };
      if (name === 'presence.location') return { now: location.at, locations: [] };
      throw new Error(name);
    });
    let changed!: () => void;
    const onLive = (notify: (event: unknown) => void) => {
      changed = () => notify({ type: 'message', seq: 1, message: { kind: 'changed', what: ['presence'] } });
      return () => {};
    };
    const screen = await renderOnPhone(page({ app: { call, onLive } }));
    await press(screen, w.sharePresence);
    await press(screen, w.sharePresence);
    expect(screen.all('Modal')).toHaveLength(1);
    expect(screen.texts()).toContain(w.loading);
    await act(async () =>
      refresh.resolve({
        sharing: true,
        location: true,
        people: [me, other].map(({ person, name, state, since }) => ({ person, name, state, since })),
      }),
    );
    expect(pressable(screen, other.name).props.accessibilityState.checked).toBe(false);
    expect(pressable(screen, w.send).props.disabled).toBe(true);
    await press(screen, other.name);
    await enter(screen, w.place, 'Office');
    await act(async () => changed());
    expect(screen.all('Modal')).toHaveLength(1);
    expect(pressable(screen, other.name).props.accessibilityState.checked).toBe(true);
    expect(pressable(screen, w.send).props.disabled).toBe(false);
    expect(screen.all('TextInput').some((input) => input.props.value === 'Office')).toBe(true);
    await screen.unmount();
  });

  it('explains presence before opt-in and never assumes an audience or uses a demo phone’s GPS', async () => {
    data.sharing = false;
    data.status = 'empty';
    data.rows = [];
    const screen = await renderOnPhone(page({ demo: true }));
    expect(screen.texts()).toContain(w.empty);
    await press(screen, w.sharePresence);
    expect(screen.texts()).toContain(w.presenceNote);
    expect(data.setSharing).not.toHaveBeenCalled();
    await press(screen, w.sharePresence);
    expect(data.setSharing).toHaveBeenCalledWith(true);
    data.sharing = true;
    data.status = 'ready';
    data.rows = [me, other];
    await screen.rerender(page({ demo: true }));
    expect(screen.texts()).not.toContain(w.pin);
    expect(phone.permission).not.toHaveBeenCalled();
    expect(pressable(screen, other.name).props.accessibilityState.checked).toBe(false);
    await enter(screen, w.place, ' Office ');
    expect(pressable(screen, w.send).props.disabled).toBe(true);
    await press(screen, other.name);
    await enter(screen, w.place, 'Bad\nplace');
    expect(screen.texts()).toContain(w.invalid);
    expect(pressable(screen, w.send).props.disabled).toBe(true);
    await enter(screen, w.place, ' Office ');
    await press(screen, w.long);
    await enter(screen, w.etaLabel, '1441');
    expect(pressable(screen, w.send).props.disabled).toBe(true);
    await enter(screen, w.etaLabel, '25');
    await press(screen, w.send);
    expect(data.setLocation).toHaveBeenCalledExactlyOnceWith({
      place: 'Office',
      recipients: [other.person],
      durationMinutes: 60,
      etaMinutes: 25,
    });
    await screen.unmount();
  });

  it('keeps an update independent of the existing audience and lets the sender stop immediately', async () => {
    data.rows = [{ ...me, location: { ...location, person: me.person, recipients: [other.person] } }, other];
    const screen = await renderOnPhone(page());
    await press(screen, screen.buttons().find((b) => b.label.startsWith(me.name))?.label ?? '');
    expect(screen.texts()).toContain(w.stop);
    await press(screen, w.change);
    expect(screen.all('Modal')).toHaveLength(1);
    expect(screen.texts()).toContain(fillWords(w.sharedWith, { names: other.name }));
    expect(pressable(screen, other.name).props.accessibilityState.checked).toBe(false);
    expect(pressable(screen, w.send).props.disabled).toBe(true);
    await press(screen, w.stop);
    expect(data.clearLocation).toHaveBeenCalledOnce();
    expect(data.setLocation).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('waits out a permission prompt, shows accuracy and sends one pin only on Share', async () => {
    const permission = deferred<{ status: string }>();
    phone.permission.mockReturnValueOnce(permission.promise);
    const screen = await renderOnPhone(page());
    await press(screen, w.share);
    await press(screen, other.name);
    expect(phone.permission).not.toHaveBeenCalled();
    await press(screen, w.pin);
    await screen.settle();
    expect(phone.permission).toHaveBeenCalledOnce();
    phone.active = false;
    await screen.rerender(page());
    await act(async () => permission.resolve({ status: 'granted' }));
    expect(phone.fix).not.toHaveBeenCalled();
    expect(screen.all('Modal')).toHaveLength(0);
    phone.active = true;
    await screen.rerender(page());
    await screen.settle();
    expect(phone.fix).toHaveBeenCalledOnce();
    expect(screen.texts()).toContain(fillWords(w.accuracy, { n: '12' }));
    expect(data.setLocation).not.toHaveBeenCalled();
    await press(screen, w.send);
    expect(data.setLocation).toHaveBeenCalledExactlyOnceWith({
      point,
      recipients: [other.person],
      durationMinutes: 15,
    });
    await screen.unmount();
  });

  it('leaves a place-only update possible after denial and never retries a refused send', async () => {
    phone.permission.mockResolvedValueOnce({ status: 'denied' });
    vi.mocked(data.setLocation).mockResolvedValueOnce(false);
    const screen = await renderOnPhone(page());
    await press(screen, w.share);
    await press(screen, w.pin);
    await screen.settle();
    expect(screen.texts()).toContain(w.failedPin);
    expect(phone.fix).not.toHaveBeenCalled();
    await press(screen, other.name);
    await enter(screen, w.place, 'Library');
    await press(screen, w.send);
    data.failure = 'not_allowed';
    data.rows = [me];
    await screen.rerender(page());
    expect(screen.texts()).toContain(w.noRecipients);
    data.rows = [me, other];
    await screen.rerender(page());
    expect(screen.texts()).toContain(w.notAllowed);
    expect(pressable(screen, other.name).props.accessibilityState.checked).toBe(false);
    expect(data.setLocation).toHaveBeenCalledExactlyOnceWith({
      place: 'Library',
      recipients: [other.person],
      durationMinutes: 15,
    });
    await screen.unmount();
  });

  it('drops the draft on losing focus or changing identity, including a delayed position', async () => {
    const fix = deferred<unknown>();
    phone.fix.mockReturnValueOnce(fix.promise);
    const screen = await renderOnPhone(page());
    await press(screen, w.share);
    await press(screen, other.name);
    await enter(screen, w.place, 'Office');
    await press(screen, w.pin);
    await screen.settle();
    expect(phone.fix).toHaveBeenCalledOnce();
    phone.focused = false;
    await screen.rerender(page());
    expect(vi.mocked(useDashPeople).mock.lastCall?.[2]).toBe(false);
    expect(screen.texts()).toHaveLength(0);
    phone.focused = true;
    await screen.rerender(page());
    await press(screen, w.share);
    await act(async () => fix.resolve({ coords: { ...point, accuracy: 12 } }));
    expect(screen.texts()).not.toContain(w.removePin);
    expect(pressable(screen, other.name).props.accessibilityState.checked).toBe(false);
    await enter(screen, w.place, 'Office');
    data.person = other.person;
    await screen.rerender(page({ person: other.person }));
    expect(screen.all('Modal')).toHaveLength(0);
    expect(data.setLocation).not.toHaveBeenCalled();
    await screen.unmount();
  });
});

describe('Live location on a personal Home phone', () => {
  const fix = { person: me.person, at: location.at, point, ageMinutes: 2 };
  beforeEach(() => {
    phone.map.clear();
    data.liveSupported = true;
    data.live = { locations: [], recipients: [] };
  });

  it('lets the first person track privately without opting into Home and Away', async () => {
    data.sharing = false;
    data.status = 'empty';
    data.rows = [];
    const screen = await renderOnPhone(page());
    expect(screen.texts()).not.toContain(w.share);
    expect(pressable(screen, w.sharePresence)).toBeTruthy();
    await press(screen, w.liveStart);
    expect(screen.texts()).toContain(w.liveInfo);
    expect(phone.start).not.toHaveBeenCalled();
    const permission = deferred<string>();
    phone.start.mockReturnValueOnce(permission.promise);
    await press(screen, w.liveStart);
    expect(phone.start).toHaveBeenCalledExactlyOnceWith('home', me.person, {
      title: w.liveNoticeTitle,
      body: w.liveNoticeBody,
    });
    phone.active = false;
    await screen.rerender(page());
    expect(screen.all('Modal')).toHaveLength(0);
    await act(async () => permission.resolve('started'));
    phone.enabled.mockReturnValue(true);
    phone.active = true;
    await screen.rerender(page());
    expect(screen.texts()).toContain(w.liveWaiting);
    data.live = { locations: [fix], recipients: [] };
    await screen.rerender(page());
    expect(screen.texts()).toContain(w.liveInvite);
    expect(screen.texts().join(' ')).toContain(w.livePrivate);
    expect(screen.texts()).not.toContain(w.liveSave);
    expect(data.setSharing).not.toHaveBeenCalled();
    expect(data.setLiveRecipients).not.toHaveBeenCalled();
    expect(data.setLocation).not.toHaveBeenCalled();
    phone.stop.mockResolvedValueOnce(false);
    await press(screen, w.liveStop);
    expect(phone.stop).toHaveBeenCalledExactlyOnceWith('home', me.person);
    expect(screen.texts()).toContain(w.liveStopFailed);
    await screen.unmount();
  });

  it('hides the check-in action on both the card and the only resident’s details', async () => {
    data.rows = [me];
    const screen = await renderOnPhone(page());
    expect(screen.texts()).not.toContain(w.share);
    expect(pressable(screen, w.liveStart)).toBeTruthy();
    await press(screen, screen.buttons().find((b) => b.label.startsWith(me.name))?.label ?? '');
    expect(screen.texts()).not.toContain(w.share);
    await screen.unmount();
  });

  it('keeps the phone idle in previews and demos and shows how to recover from denial', async () => {
    phone.start.mockResolvedValueOnce('denied');
    const screen = await renderOnPhone(page({ preview: true }));
    expect(useDashPeople).not.toHaveBeenCalled();
    await screen.rerender(page({ demo: true }));
    expect(vi.mocked(useDashPeople).mock.lastCall?.[4]).toBe(false);
    expect(screen.texts()).not.toContain(w.liveStart);
    expect(phone.enabled).not.toHaveBeenCalled();
    await screen.rerender(page());
    await press(screen, w.liveStart);
    await press(screen, w.liveStart);
    expect(screen.texts()).toEqual(expect.arrayContaining([w.liveDenied, w.liveSettings]));
    expect(screen.texts()).not.toContain(w.liveStop);
    expect(data.setLiveRecipients).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('requires explicit consent for presence and a new selection, and can clear sharing from another phone', async () => {
    data.live = { locations: [fix], recipients: [] };
    data.sharing = false;
    data.rows = [other];
    const screen = await renderOnPhone(page());
    await press(screen, w.liveTitle);
    expect(screen.texts()).toContain(w.presenceNote);
    expect(screen.texts()).not.toContain(w.liveSave);
    await press(screen, w.sharePresence);
    expect(data.setSharing).toHaveBeenCalledExactlyOnceWith(true);
    expect(data.setLiveRecipients).not.toHaveBeenCalled();
    data.sharing = true;
    data.rows = [me, other];
    await screen.rerender(page());
    expect(pressable(screen, other.name).props.accessibilityState.checked).toBe(false);
    expect(pressable(screen, w.liveSave).props.disabled).toBe(true);
    await press(screen, other.name);
    await press(screen, w.liveSave);
    expect(data.setLiveRecipients).toHaveBeenCalledExactlyOnceWith([other.person]);
    data.live = { locations: [fix], recipients: [other.person] };
    await screen.rerender(page());
    expect(screen.texts()).toContain(fillWords(w.sharedWith, { names: other.name }));
    expect(pressable(screen, other.name).props.accessibilityState.checked).toBe(false);
    await press(screen, w.liveClear);
    expect(data.setLiveRecipients).toHaveBeenLastCalledWith([]);
    expect(phone.start).not.toHaveBeenCalled();
    expect(phone.stop).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('drops a draft when the audience changes, preserves errors and never retries a write', async () => {
    phone.enabled.mockReturnValue(true);
    data.live = { locations: [fix], recipients: [] };
    const screen = await renderOnPhone(page());
    await press(screen, w.liveTitle);
    await press(screen, other.name);
    data.rows = [me];
    await screen.rerender(page());
    data.rows = [me, other];
    await screen.rerender(page());
    expect(pressable(screen, other.name).props.accessibilityState.checked).toBe(false);
    await press(screen, other.name);
    data.setLiveRecipients = vi.fn(async () => false);
    await press(screen, w.liveSave);
    data.failure = 'not_allowed';
    data.live = null;
    data.liveError = true;
    await screen.rerender(page());
    expect(screen.texts()).toEqual(expect.arrayContaining([w.notAllowed, w.liveError, w.liveStop]));
    await press(screen, w.retry);
    expect(data.refresh).toHaveBeenCalledOnce();
    expect(data.setLiveRecipients).toHaveBeenCalledOnce();
    await screen.unmount();
  });

  it('can stop locally with the box offline, without exposing anyone’s location', async () => {
    phone.enabled.mockReturnValue(true);
    phone.stop.mockImplementationOnce(async () => {
      phone.enabled.mockReturnValue(false);
      return false;
    });
    data.live = { locations: [fix], recipients: [other.person] };
    const screen = await renderOnPhone(page({ offline: true }));
    expect(screen.texts()).not.toContain(w.liveStart);
    expect(screen.texts().join(' ')).not.toContain(other.name);
    await press(screen, w.liveStop);
    expect(phone.stop).toHaveBeenCalledExactlyOnceWith('home', undefined);
    expect(screen.texts()).toContain(w.liveStopFailed);
    expect(screen.texts()).not.toContain(w.liveStop);
    await screen.unmount();
  });

  it('draws the latest pins only after consent, remembers the choice and drops hidden maps', async () => {
    data.live = { locations: [fix, { ...fix, person: other.person }], recipients: [] };
    const screen = await renderOnPhone(page());
    await screen.settle();
    expect(screen.texts()).not.toContain(w.mapConsent);
    const openMine = async () =>
      press(screen, screen.buttons().find((b) => b.label.startsWith(me.name))?.label ?? '');
    await openMine();
    await screen.settle();
    expect(screen.texts()).toContain(w.mapConsent);
    expect(screen.all('ExpoImage')).toHaveLength(0);
    await press(screen, w.mapShow);
    const layout = async () => {
      const viewport = screen.all('View').find((n) => n.props.testID === 'people-map');
      expect(viewport).toBeTruthy();
      await act(async () => viewport?.props.onLayout({ nativeEvent: { layout: { width: 340 } } }));
    };
    await layout();
    expect(screen.all('ExpoImage').length).toBeGreaterThan(0);
    const tile = screen.all('ExpoImage')[0]?.props;
    expect(tile?.source.uri).toMatch(/^https:\/\/tile\.openstreetmap\.org\/15\//);
    expect(tile?.source.headers['User-Agent']).toContain('WhombatHome');
    expect([...phone.map.values()]).toEqual(['on']);
    await press(screen, w.mapIn);
    expect(screen.all('ExpoImage')[0]?.props.source.uri).toContain('/16/');
    await press(screen, peopleMobileWords('en').centre);
    await act(async () => screen.all('ExpoImage')[0]?.props.onError());
    expect(screen.texts()).toContain(w.mapFailed);
    await press(screen, w.retry);
    expect(screen.all('ExpoImage').length).toBeGreaterThan(0);
    phone.active = false;
    await screen.rerender(page());
    expect(screen.all('ExpoImage')).toHaveLength(0);
    phone.active = true;
    await screen.rerender(page());
    await openMine();
    await screen.settle();
    await layout();
    await press(screen, w.mapHide);
    expect(screen.all('ExpoImage')).toHaveLength(0);
    expect([...phone.map.values()]).toEqual(['off']);
    expect(phone.start).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('discloses a live map only on tap and removes it when the fix expires', async () => {
    const open = vi.spyOn(Linking, 'openURL');
    data.live = { locations: [{ ...fix, person: other.person }], recipients: [] };
    const screen = await renderOnPhone(page());
    const label = screen.buttons().find((b) => b.label.startsWith(other.name))?.label ?? '';
    expect(label).toContain(fillWords(w.liveAge, { n: '2' }));
    await press(screen, label);
    expect(screen.texts().join(' ')).toContain(fillWords(w.accuracy, { n: '12' }));
    expect(screen.texts()).toContain(w.mapNote);
    expect(screen.texts()).not.toContain(w.noLocation);
    expect(open).not.toHaveBeenCalled();
    await press(screen, w.map);
    expect(open).toHaveBeenCalledOnce();
    data.live = { locations: [], recipients: [] };
    await screen.rerender(page());
    expect(screen.texts()).not.toContain(w.map);
    expect(screen.texts()).toContain(w.noLocation);
    await screen.unmount();
  });
});

describe('Places and portraits', () => {
  const m = peopleMobileWords('en');
  const office = {
    id: 'pl_abcdefghijklmnop',
    name: 'Office',
    icon: 'office' as const,
    latitude: 51,
    longitude: 1,
    radiusM: 225,
  };
  const settings = { sharing: true, history: true, device: true };
  beforeEach(() => {
    data.changePlaces = vi.fn(async () => true);
    data.setPhoto = vi.fn(async () => true);
    data.places = {
      now: location.at,
      revision: 7,
      canEdit: true,
      places: [office],
      settings,
      source: 'this',
      people: [],
      visits: [{ place: office.id, since: location.at, until: null }],
    };
    data.rows = [
      {
        ...me,
        photo: 'data:image/jpeg;base64,/9j/AAAA',
        device: 'Example phone',
        place: office,
        placeSince: location.at,
      },
      other,
    ];
  });
  it('keeps phone, battery and visits in the private sheet and location controls behind settings', async () => {
    const screen = await renderOnPhone(page());
    expect(screen.texts()).toContain(office.name);
    expect(screen.texts()).not.toContain(m.visits);
    expect(screen.texts()).not.toContain('Example phone');
    expect(screen.all('ExpoImage')[0]?.props.cachePolicy).toBe('none');
    await press(screen, screen.buttons().find((b) => b.label.startsWith(other.name))?.label ?? '');
    expect(screen.texts()).not.toContain(m.visits);
    await press(screen, w.close);
    await press(screen, screen.buttons().find((b) => b.label.startsWith(me.name))?.label ?? '');
    expect(screen.texts()).toEqual(expect.arrayContaining([m.visits, 'Example phone', '0 %', m.open]));
    await press(screen, m.open);
    expect(screen.all('Modal')).toHaveLength(1);
    await press(screen, m.presence);
    expect(data.changePlaces).toHaveBeenCalledExactlyOnceWith({
      action: 'settings',
      settings: { sharing: false, device: false, history: false },
    });
    await screen.unmount();
  });
  it('opens the photo editor from my details and also when I am off the roster', async () => {
    const screen = await renderOnPhone(page());
    await press(screen, screen.buttons().find((b) => b.label.startsWith(me.name))?.label ?? '');
    await press(screen, m.changePhoto);
    expect(screen.texts()).toContain(m.choose);
    await screen.unmount();
    data.sharing = false;
    data.rows = [];
    data.status = 'empty';
    const empty = await renderOnPhone(page());
    await press(empty, m.settings);
    await press(empty, m.photo);
    expect(empty.texts()).toContain(m.choose);
    await empty.unmount();
  });
  it('shows a crop for review and only sends it after save', async () => {
    const screen = await renderOnPhone(page());
    await press(screen, m.settings);
    await press(screen, m.photo);
    await press(screen, m.takePhoto);
    await screen.settle();
    await press(screen, m.zoomIn);
    expect(screen.texts()).toContain('125%');
    await press(screen, m.resetCrop);
    expect(screen.texts()).toContain('100%');
    const frame = screen.all('View').find((n) => n.props.testID === 'portrait-frame');
    if (!frame) throw new Error('Missing frame');
    const touches = (...points: number[]) => ({
      nativeEvent: { touches: points.map((locationX) => ({ locationX, locationY: 145 })) },
    });
    await act(async () => {
      frame.props.onResponderGrant(touches(76, 156));
      frame.props.onResponderMove(touches(36, 196));
      frame.props.onResponderRelease();
    });
    expect(screen.texts()).toContain('200%');
    await press(screen, m.chooseAgain);
    await press(screen, m.choose);
    await screen.settle();
    expect(data.setPhoto).not.toHaveBeenCalled();
    await press(screen, m.upload);
    expect(data.setPhoto).toHaveBeenCalledExactlyOnceWith('/9j/BBBB');
    await screen.unmount();
  });
  it('keeps a place draft through the OS prompt and saves only the chosen fields and revision', async () => {
    const permission = deferred<{ status: string }>();
    phone.permission.mockReturnValueOnce(permission.promise);
    const screen = await renderOnPhone(page());
    await press(screen, m.places);
    await press(screen, m.add);
    await enter(screen, m.name, 'Library');
    await press(screen, m.icons.school);
    expect(pressable(screen, m.save).props.disabled).toBe(true);
    await press(screen, m.use);
    phone.active = false;
    await screen.rerender(page());
    await act(async () => permission.resolve({ status: 'granted' }));
    expect(phone.fix).not.toHaveBeenCalled();
    phone.active = true;
    await screen.rerender(page());
    await screen.settle();
    expect(data.changePlaces).not.toHaveBeenCalled();
    await press(screen, m.save);
    expect(data.changePlaces).toHaveBeenCalledExactlyOnceWith({
      action: 'save',
      revision: 7,
      place: {
        name: 'Library',
        icon: 'school',
        latitude: point.latitude,
        longitude: point.longitude,
        radiusM: 150,
      },
    });
    await screen.unmount();
  });
  it('allows pinning near Home without picking Home for the resident or reading their location', async () => {
    phone.map.clear();
    if (data.places)
      data.places = { ...data.places, places: [{ ...office, id: 'home', name: w.home, icon: 'home' }] };
    const screen = await renderOnPhone(page());
    await press(screen, m.places);
    await press(screen, m.add);
    await enter(screen, m.name, 'Library');
    await screen.settle();
    await press(screen, w.mapShow);
    const viewport = screen.all('View').find((n) => n.props.testID === 'people-map');
    await act(async () => viewport?.props.onLayout({ nativeEvent: { layout: { width: 340 } } }));
    expect(pressable(screen, m.save).props.disabled).toBe(true);
    await act(async () =>
      pressable(screen, fillWords(w.mapFocus, { name: 'Library' })).props.onPress({
        nativeEvent: { locationX: 180, locationY: 124 },
      }),
    );
    await press(screen, m.save);
    expect(data.changePlaces).toHaveBeenCalledWith(
      expect.objectContaining({
        place: expect.objectContaining({
          name: 'Library',
          longitude: expect.not.closeTo(office.longitude, 6),
        }),
      }),
    );
    expect(phone.permission).not.toHaveBeenCalled();
    await screen.unmount();
  });
  it('does not expose editing for a read-only resident', async () => {
    if (data.places) data.places = { ...data.places, canEdit: false };
    const screen = await renderOnPhone(page());
    await press(screen, m.places);
    expect(pressable(screen, office.name).props.disabled).toBe(true);
    expect(screen.texts()).not.toContain(m.add);
    await screen.unmount();
  });
});
