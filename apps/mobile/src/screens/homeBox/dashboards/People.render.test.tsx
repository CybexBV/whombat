/** The People card and its sheets around the shared hook. No real permission, position or map. */
import {
  type DashPeopleRow,
  fillWords,
  homeDashboardWords,
  peopleCardWords,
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
const c = peopleCardWords('en');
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
const at = '2026-12-19T13:45:00Z';
const now = Date.parse('2026-12-19T14:00:00Z');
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
    sensorError: false,
    pending: false,
    failure: null,
    rows: [me, other],
    now,
    refresh: vi.fn(),
    setSharing: vi.fn(async () => true),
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
  minor = 47,
  title = null as string | null,
} = {}) {
  const here = {
    box: 'home',
    app,
    view: { notYours: false },
    state: {
      phase: offline ? 'connecting' : 'open',
      you: { person, name: me.name, role: 'member' },
      route: 'home_network',
      api: { major: 2, minor },
    },
  } as unknown as HomeBoxHere;
  const ctx = {
    app,
    o: { locale, timeZone: 'UTC' },
    w: homeDashboardWords(locale),
    peopleActive: !preview,
  } as unknown as DashCtx;
  return (
    <HomeDeviceContext.Provider
      value={{ demo: demo ? {} : null, own: { list: () => [] } } as unknown as HomeDevice}
    >
      <HomeBoxHereProvider value={here}>
        <People title={title} ctx={ctx} />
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
/** Opens the sheet of the person whose tile or row starts with their name. */
async function openPerson(screen: Screen, name: string) {
  await press(screen, screen.buttons().find((b) => b.label.startsWith(name))?.label ?? name);
}
function radio(screen: Screen, title: string) {
  const node = screen
    .all('Pressable')
    .find((n) => n.props.accessibilityRole === 'radio' && n.props.accessibilityLabel.startsWith(title));
  if (!node) throw new Error(`Missing ${title}`);
  return node;
}
async function choose(screen: Screen, title: string) {
  const node = radio(screen, title);
  expect(node.props.disabled).not.toBe(true);
  await act(async () => node.props.onPress({}));
}
async function enter(screen: Screen, label: string, text: string) {
  const input = screen.all('TextInput').find((n) => n.props.accessibilityLabel === label);
  if (!input) throw new Error(`Missing ${label}`);
  await act(async () => input.props.onChangeText(text));
}

describe('The People card on the phone', () => {
  const school = {
    id: 'pl_abcdefghijklmnop',
    name: 'School',
    icon: 'school' as const,
    latitude: 51,
    longitude: 1,
    radiusM: 200,
  };
  const elise: DashPeopleRow = {
    ...other,
    person: 'hp_cccccccccccccccc',
    name: 'Elise Vos',
    label: 'Elise',
    state: 'away',
    since: '2026-12-19T13:32:00Z',
  };

  it('answers who’s home first and speaks one label per person', async () => {
    data.rows = [
      { ...me, state: 'away', place: { ...school, name: 'Office' }, placeSince: '2026-12-19T09:42:00Z' },
      { ...other, state: 'home', since: '2026-12-19T13:10:00Z' },
      { ...elise, left: school, leftAt: '2026-12-19T13:32:00Z', expected: '2026-12-19T14:20:00Z' },
    ];
    const screen = await renderOnPhone(page());
    expect(screen.texts()).toEqual(
      expect.arrayContaining(['Ines is home', 'Elise is almost home', c.almost, c.about, '14:20']),
    );
    expect(screen.buttons().map((b) => b.label)).toEqual([
      c.settings.title,
      'Ines Rahman, Home since 13:10',
      'Elise Vos, Almost home, about 14:20',
      'Mara Okafor, Office since 09:42',
    ]);
    expect(screen.texts()).toContain(`Mara · ${c.you}`);
    // Only one of them is on the way.
    expect(screen.all('Svg')).toHaveLength(1);
    await openPerson(screen, elise.name);
    expect(screen.texts()).toEqual(
      expect.arrayContaining(['Almost home, about 14:20', 'Left School at 13:32', 'about 14:20']),
    );
    await screen.unmount();
  });

  it('shows who’s home side by side and keeps since when for the label and the details', async () => {
    data.rows = [
      { ...me, since: '2026-12-19T13:00:00Z' },
      { ...other, state: 'home', since: '2026-12-19T13:10:00Z' },
      { ...elise, state: 'home', since: '2026-12-19T13:20:00Z' },
    ];
    const screen = await renderOnPhone(page());
    // You come last.
    expect(screen.buttons().map((b) => b.label)).toEqual([
      c.settings.title,
      'Ines Rahman, Home since 13:10',
      'Elise Vos, Home since 13:20',
      'Mara Okafor, Home since 13:00',
    ]);
    expect(screen.texts().join(' ')).not.toMatch(/13:[012]0/);
    // Without photos everybody has an initial of their own.
    expect(screen.texts()).toEqual(expect.arrayContaining(['M', 'I', 'E', 'Ines', 'Elise']));
    await openPerson(screen, other.name);
    expect(screen.texts()).toContain('Home since 13:10');
    await screen.unmount();
  });

  it('puts a title of the home’s own above the answer, never one that only says what the card is', async () => {
    const screen = await renderOnPhone(page({ title: 'The Okafors' }));
    expect(screen.texts()).toEqual(expect.arrayContaining(['The Okafors', c.isHome.you]));
    await screen.rerender(page({ title: 'Who’s home' }));
    expect(screen.texts()).toContain(c.isHome.you);
    expect(screen.texts()).not.toContain('Who’s home');
    await screen.unmount();
  });

  it('gives every person a target of at least 44', async () => {
    data.rows = [me, { ...other, state: 'home' }, elise];
    const screen = await renderOnPhone(page());
    for (const name of [me.name, other.name]) {
      const label = screen.buttons().find((b) => b.label.startsWith(name))?.label ?? name;
      const style = Object.assign({}, ...[pressable(screen, label).props.style].flat());
      expect(Math.min(style.minHeight, style.minWidth)).toBeGreaterThanOrEqual(44);
    }
    await screen.unmount();
  });

  it('shows a low battery on the card only while it matters', async () => {
    const row: DashPeopleRow = { ...elise, battery: 14, charging: false };
    data.rows = [row];
    const screen = await renderOnPhone(page());
    expect(screen.texts()).toContain('14 %');
    data.rows = [{ ...row, charging: true }];
    await screen.rerender(page());
    expect(screen.texts()).not.toContain('14 %');
    data.rows = [{ ...row, battery: 25 }];
    await screen.rerender(page());
    expect(screen.texts()).not.toContain('25 %');
    await screen.unmount();
  });

  it('distinguishes unknown from away, without a time or an empty location box', async () => {
    data.rows = [me, { ...other, since: '2026-12-19T13:10:00Z' }];
    const screen = await renderOnPhone(page());
    const label = screen.buttons().find((b) => b.label.startsWith(other.name))?.label ?? '';
    expect(label).toBe(`${other.name}, ${c.unknown}`);
    expect(screen.texts().join(' ')).not.toContain('13:10');
    await press(screen, label);
    await press(screen, w.close);
    await openPerson(screen, me.name);
    expect(screen.texts()).toContain('0 %');
    await screen.unmount();
  });

  it('says when a time will appear, and only calls someone elsewhere when their phone said so', async () => {
    const places = (place?: string) => ({
      now: at,
      revision: 1,
      canEdit: false,
      places: [school],
      settings: { sharing: true, history: false, device: false },
      source: 'none' as const,
      people: [{ person: elise.person, ...(place && { place }) }],
      visits: [],
    });
    data.places = places('away');
    data.rows = [{ ...elise, left: school, leftAt: at }];
    const screen = await renderOnPhone(page());
    await openPerson(screen, elise.name);
    const waiting = fillWords(c.detail.waiting, { name: 'Elise' });
    expect(screen.texts()).toContain(waiting);
    data.rows = [elise];
    await screen.rerender(page());
    expect(screen.texts()).not.toContain(waiting);
    expect(screen.texts()).toContain(c.detail.noPlace);
    data.places = places();
    await screen.rerender(page());
    expect(screen.texts()).not.toContain(c.detail.noPlace);
    await screen.unmount();
  });

  it('shows charging even when the phone shares no percentage', async () => {
    data.rows = [{ ...other, charging: true }];
    const screen = await renderOnPhone(page());
    expect(screen.texts()).not.toContain(w.charging);
    await openPerson(screen, other.name);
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
    data.rows = [];
    await screen.rerender(draw());
    expect(screen.texts()).toEqual(expect.arrayContaining([peopleMobileWords('nl').people, nl.older]));
    expect(screen.buttons()).toHaveLength(0);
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

  it('keeps the settings open while the box refreshes presence after opting in', async () => {
    const real = await vi.importActual<typeof import('@whombat/client/home-box-app/react')>(
      '@whombat/client/home-box-app/react',
    );
    vi.mocked(useDashPeople).mockImplementation(real.useDashPeople);
    const refresh = deferred<unknown>();
    let sharing = false;
    const call = vi.fn(async (name: string) => {
      if (name === 'presence') return sharing ? refresh.promise : { sharing: false, people: [] };
      if (name === 'presence.share.set') {
        sharing = true;
        return { sharing: true, state: 'unknown', since: null };
      }
      if (name === 'app.sensors') return { status: 'household', phones: [], more: 0 };
      throw new Error(name);
    });
    const screen = await renderOnPhone(page({ app: { call, onLive: () => () => {} } }));
    expect(screen.texts()).toContain(w.empty);
    await press(screen, c.settings.title);
    expect(screen.texts()).toContain(c.settings.hidden);
    expect(radio(screen, c.settings.nothing).props.accessibilityState.checked).toBe(true);
    await choose(screen, c.settings.home);
    expect(screen.all('Modal')).toHaveLength(1);
    expect(radio(screen, c.settings.home).props.accessibilityState.checked).toBe(true);
    expect(radio(screen, c.settings.home).props.disabled).toBe(true);
    await act(async () =>
      refresh.resolve({
        sharing: true,
        people: [me, other].map(({ person, name, state, since }) => ({ person, name, state, since })),
      }),
    );
    expect(screen.all('Modal')).toHaveLength(1);
    expect(radio(screen, c.settings.home).props.accessibilityState.checked).toBe(true);
    expect(radio(screen, c.settings.home).props.disabled).toBe(false);
    expect(screen.texts()).not.toContain(c.settings.hidden);
    expect(call).not.toHaveBeenCalledWith('presence.location', expect.anything());
    await screen.unmount();
  });

  it('explains presence before opt-in and never asks a phone where it is', async () => {
    data.sharing = false;
    data.status = 'empty';
    data.rows = [];
    const screen = await renderOnPhone(page());
    expect(screen.texts()).toContain(w.empty);
    await press(screen, c.settings.title);
    expect(screen.texts().join(' ')).toContain(w.presenceNote);
    expect(data.setSharing).not.toHaveBeenCalled();
    await choose(screen, c.settings.home);
    expect(data.setSharing).toHaveBeenCalledExactlyOnceWith(true, false);
    expect(phone.permission).not.toHaveBeenCalled();
    await screen.unmount();
  });
});

describe('Live location on a personal Home phone', () => {
  const fix = { person: me.person, at, point, ageMinutes: 2 };
  beforeEach(() => {
    phone.map.clear();
    data.liveSupported = true;
    data.live = { locations: [], recipients: [] };
  });

  const openLive = async (screen: Screen, label = w.liveStart) => {
    await press(screen, c.settings.title);
    await press(screen, label);
  };

  it('lets the first person track privately without opting into Home and Away', async () => {
    data.sharing = false;
    data.status = 'empty';
    data.rows = [];
    const screen = await renderOnPhone(page());
    await openLive(screen);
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
    phone.stop.mockResolvedValueOnce(false);
    await press(screen, w.liveStop);
    expect(phone.stop).toHaveBeenCalledExactlyOnceWith('home', me.person);
    expect(screen.texts()).toContain(w.liveStopFailed);
    await screen.unmount();
  });

  it('keeps the phone idle in previews and demos and shows how to recover from denial', async () => {
    phone.start.mockResolvedValueOnce('denied');
    const screen = await renderOnPhone(page({ preview: true }));
    expect(useDashPeople).not.toHaveBeenCalled();
    await screen.rerender(page({ demo: true }));
    expect(vi.mocked(useDashPeople).mock.lastCall?.[4]).toBe(false);
    await press(screen, c.settings.title);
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
    await openLive(screen, w.liveTitle);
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
    await openLive(screen, w.liveTitle);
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
    const openMine = () => openPerson(screen, me.name);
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
    expect(screen.texts()).toContain(w.liveLabel);
    expect(screen.buttons().map((button) => button.label)).not.toContain('Open map');
    data.live = {
      locations: [{ ...fix, point: { ...point, longitude: 0.1, accuracyM: 5 }, ageMinutes: 0 }],
      recipients: [],
    };
    await screen.rerender(page());
    expect(screen.all('ExpoImage')[0]?.props.source.uri).not.toBe(tile?.source.uri);
    expect(screen.texts()).toContain([w.liveNow, fillWords(w.accuracy, { n: '5' })].join(' · '));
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

  it('keeps the age and accuracy while hidden and removes the map when the fix expires', async () => {
    const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    data.live = { locations: [{ ...fix, person: other.person }], recipients: [] };
    const screen = await renderOnPhone(page());
    await openPerson(screen, other.name);
    expect(screen.texts().join(' ')).toContain(fillWords(w.liveAge, { n: '2' }));
    expect(screen.texts().join(' ')).toContain(fillWords(w.accuracy, { n: '12' }));
    expect(screen.texts()).toContain(w.mapConsent);
    await press(screen, w.mapShow);
    expect(screen.texts()).toContain(w.mapHide);
    expect(screen.texts().filter((text) => text === w.liveLabel)).toHaveLength(1);
    expect(screen.buttons().map((button) => button.label)).not.toContain('Open map');
    expect(open).not.toHaveBeenCalled();
    data.live = { locations: [], recipients: [] };
    await screen.rerender(page());
    expect(screen.texts()).not.toContain(w.liveLabel);
    expect(screen.texts()).not.toContain(w.mapHide);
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
      now: at,
      revision: 7,
      canEdit: true,
      places: [office],
      settings,
      source: 'this',
      people: [],
      visits: [{ place: office.id, since: at, until: null }],
    };
    data.rows = [
      {
        ...me,
        state: 'away',
        photo: 'data:image/jpeg;base64,/9j/AAAA',
        device: 'Example phone',
        place: office,
        placeSince: at,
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
    await openPerson(screen, other.name);
    expect(screen.texts()).not.toContain(m.visits);
    await press(screen, w.close);
    await openPerson(screen, me.name);
    expect(screen.texts()).toEqual(
      expect.arrayContaining([m.visits, 'Example phone', '0 %', c.settings.title]),
    );
    await press(screen, c.settings.title);
    expect(screen.all('Modal')).toHaveLength(1);
    await choose(screen, c.settings.home);
    expect(data.changePlaces).toHaveBeenCalledExactlyOnceWith({
      action: 'settings',
      settings: { sharing: false, device: false, history: false },
    });
    await screen.unmount();
  });
  it('opens the photo editor from my details and also when I am off the roster', async () => {
    const screen = await renderOnPhone(page());
    await openPerson(screen, me.name);
    await press(screen, m.changePhoto);
    expect(screen.texts()).toContain(m.choose);
    await screen.unmount();
    data.sharing = false;
    data.rows = [];
    data.status = 'empty';
    const empty = await renderOnPhone(page());
    await press(empty, c.settings.title);
    await press(empty, c.settings.more);
    await press(empty, m.photo);
    expect(empty.texts()).toContain(m.choose);
    await empty.unmount();
  });
  it('shows a crop for review and only sends it after save', async () => {
    const screen = await renderOnPhone(page());
    await press(screen, c.settings.title);
    await press(screen, c.settings.more);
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
    await press(screen, c.settings.title);
    await press(screen, `${c.settings.places}, 1`);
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
  it('says how to go on after a refusal and drops a position that comes after leaving', async () => {
    phone.permission.mockResolvedValueOnce({ status: 'denied' });
    const screen = await renderOnPhone(page());
    const add = async () => {
      await press(screen, c.settings.title);
      await press(screen, `${c.settings.places}, 1`);
      await press(screen, m.add);
      await enter(screen, m.name, 'Library');
      await press(screen, m.use);
      await screen.settle();
    };
    await add();
    expect(screen.texts()).toContain(w.failedPin);
    expect(phone.fix).not.toHaveBeenCalled();
    await press(screen, m.back);
    await press(screen, m.done);
    await press(screen, m.done);
    expect(screen.all('Modal')).toHaveLength(0);
    const fix = deferred<unknown>();
    phone.fix.mockReturnValueOnce(fix.promise);
    await add();
    expect(phone.fix).toHaveBeenCalledOnce();
    phone.focused = false;
    await screen.rerender(page());
    expect(vi.mocked(useDashPeople).mock.lastCall?.[2]).toBe(false);
    expect(screen.texts()).toHaveLength(0);
    phone.focused = true;
    await screen.rerender(page());
    await act(async () => fix.resolve({ coords: { ...point, accuracy: 12 } }));
    expect(screen.all('Modal')).toHaveLength(0);
    expect(data.changePlaces).not.toHaveBeenCalled();
    await screen.unmount();
  });
  it('allows pinning near Home without picking Home for the resident or reading their location', async () => {
    phone.map.clear();
    if (data.places)
      data.places = { ...data.places, places: [{ ...office, id: 'home', name: w.home, icon: 'home' }] };
    const screen = await renderOnPhone(page());
    await press(screen, c.settings.title);
    await press(screen, `${c.settings.places}, 1`);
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
  it('offers a place only where the box has them and keeps almost home a choice of its own', async () => {
    const box = data.places;
    if (!box) throw new Error('Missing places');
    const screen = await renderOnPhone(page());
    await press(screen, c.settings.title);
    expect(radio(screen, c.settings.place).props.accessibilityState.checked).toBe(true);
    // An older Home box leaves it out.
    expect(screen.all('Switch')).toHaveLength(0);
    data.places = { ...box, settings: { ...settings, arrival: false } };
    await screen.rerender(page());
    const almost = () => {
      const [node] = screen.all('Switch');
      expect(node?.props.accessibilityLabel).toBe(c.settings.almost);
      return node?.props;
    };
    expect(almost()).toMatchObject({ value: false, disabled: false });
    await act(async () => almost()?.onValueChange(true));
    expect(data.changePlaces).toHaveBeenLastCalledWith({
      action: 'settings',
      settings: { ...settings, arrival: true },
    });
    data.places = { ...box, settings: { ...settings, arrival: true } };
    await screen.rerender(page());
    expect(almost()).toMatchObject({ value: true });
    await choose(screen, c.settings.home);
    expect(data.changePlaces).toHaveBeenLastCalledWith({
      action: 'settings',
      settings: { sharing: false, history: false, device: false, arrival: false },
    });
    data.places = {
      ...box,
      settings: { sharing: false, history: false, device: false, arrival: false },
    };
    await screen.rerender(page());
    expect(almost()).toMatchObject({ value: false, disabled: true });
    await choose(screen, c.settings.place);
    expect(data.changePlaces).toHaveBeenLastCalledWith({
      action: 'settings',
      settings: { sharing: true, history: false, device: false, arrival: false },
    });
    await choose(screen, c.settings.nothing);
    expect(data.setSharing).toHaveBeenLastCalledWith(false);
    data.sharing = false;
    data.rows = [];
    data.status = 'empty';
    await screen.rerender(page());
    expect(screen.texts()).toContain(c.settings.hidden);
    await choose(screen, c.settings.place);
    expect(data.setSharing).toHaveBeenLastCalledWith(true, true);
    await screen.unmount();
  });
  it('never guesses what is shared when the places can’t be read, and still lets you stop', async () => {
    data.places = null;
    const screen = await renderOnPhone(page({ minor: 49 }));
    await press(screen, c.settings.title);
    expect(screen.texts()).toContain(w.unavailable);
    const radios = screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'radio');
    expect(radios).toHaveLength(1);
    expect(radios[0]?.props.accessibilityState.checked).toBe(false);
    await choose(screen, c.settings.nothing);
    expect(data.setSharing).toHaveBeenCalledExactlyOnceWith(false);
    await screen.unmount();
  });
  it('does not expose editing for a read-only resident', async () => {
    if (data.places) data.places = { ...data.places, canEdit: false };
    const screen = await renderOnPhone(page());
    await press(screen, c.settings.title);
    await press(screen, `${c.settings.places}, 1`);
    expect(pressable(screen, office.name).props.disabled).toBe(true);
    expect(screen.texts()).not.toContain(m.add);
    await screen.unmount();
  });
});
