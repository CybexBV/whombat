/**
 * Cameras on the phone (Home API 2.31), drawn in the light and the dark theme over a stand-in Home box for a made-up
 * home, Hearth Court, whose picture is a few invented bytes: the card shows only from 2.31 and only with cameras;
 * Snapshot only where the person's own grant opens it; the picture shows once checked, from an inline address the
 * picture view never caches, and goes when the sheet closes; a spoiled one never shows. The owner's camera access lists
 * grants by person with Revoke naming camera and person, gives nothing chosen for them and sends once at the revision
 * seen; nobody else sees it or asks for it. Dutch too.
 */
import { createHash } from 'node:crypto';
import { QueryClientProvider } from '@tanstack/react-query';
import { base64 } from '@whombat/client';
import {
  type CameraGrantRow,
  type CameraRow,
  type HomeAppApi,
  homeCamerasWords,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { HomeCameraAccessPart } from '../../homeBoxApp/CameraAccessPart';
import type { HomeCamerasPlace } from '../../homeBoxApp/camerasHere';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { memoryStore, STORAGE_KEYS } from '../../lib/kv';
import { renderOnPhone } from '../../test/render';
import { ThemeProvider, useTheme } from '../../theme/theme';
import { HouseholdCameras } from './HouseholdCameras';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// The shared choice pills live with the move's parts, which draw marks and pick files a test doesn't load.
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/place', () => ({ PlaceState: () => null }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../../managed/expoFiles', () => ({ expoFileApi: {} }));
vi.mock('../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: vi.fn(), goBack: vi.fn(), push: vi.fn(), canGoBack: () => true }),
}));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
vi.mock('../../i18n', async (original) => ({
  ...(await original<typeof import('../../i18n')>()),
  useI18n: () => ({ rawLocale: locale.current }),
}));
vi.mock('../../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    Card: ({ label, children }: { label?: string; children: ReactNode }) =>
      createElement(View, null, label ? createElement(Text, null, label) : null, children),
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
  };
});

const locale = vi.hoisted(() => ({ current: 'en' }));
const W = homeCamerasWords('en');
const NW = homeCamerasWords('nl');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';
type Input = Record<string, unknown>;

const GATE: CameraRow = {
  source: 'yard',
  camera: 'gate-bell',
  name: 'Gate bell',
  live: true,
  connected: true,
  active: ['doorbell'],
  last: { kind: 'doorbell', at: new Date(Date.now() - 60_000).toISOString() },
  media: ['snapshot'],
  snapshot: ['standard', 'high'],
  stream: [],
};
const SHED: CameraRow = {
  ...GATE,
  camera: 'shed',
  name: 'Shed',
  active: [],
  last: null,
  media: [],
  snapshot: [],
};
const ILSE: CameraGrantRow = {
  grant: 'cg_aaaaaaaaaaaaaaaa',
  person: 'hp_ilsevandenbergaa',
  name: 'Ilse',
  role: 'member',
  roleNow: 'member',
  source: 'yard',
  camera: 'gate-bell',
  ops: ['snapshot'],
  from: '2027-03-01T10:00:00+01:00',
  until: '2099-03-31T10:00:00+02:00',
};
const PEOPLE = {
  you: 'hp_wilhearthcourtaa',
  people: [
    { person: 'hp_wilhearthcourtaa', name: 'Wil', role: 'owner', since: '2026-01-01T00:00:00Z', ways: null },
    {
      person: 'hp_ilsevandenbergaa',
      name: 'Ilse',
      role: 'member',
      since: '2026-01-01T00:00:00Z',
      ways: null,
    },
  ],
};

/** Invented bytes that start as a JPEG does: no real picture anywhere in this test. */
function jpeg(size: number): Uint8Array {
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) b[i] = (i * 7 + 3) & 255;
  b.set([0xff, 0xd8, 0xff], 0);
  return b;
}
const PICTURE = jpeg(900);

function homeBox({ spoil = false, revision = 4 } = {}) {
  const sent: { call: string; input: Input }[] = [];
  let rev = revision;
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      sent.push({ call, input });
      if (call === 'cameras') return { cameras: [GATE, SHED], next: null };
      if (call === 'people') return PEOPLE;
      if (call === 'cameras.access') return { status: 'grants', revision: rev, grants: [ILSE], next: null };
      if (call === 'cameras.access.set') {
        if (input.revision !== rev) return { status: 'refused', why: 'stale', revision: rev };
        rev += 1;
        const grant = { ...ILSE, grant: 'cg_bbbbbbbbbbbbbbbb', camera: 'shed', ops: input.ops };
        return { status: 'granted', revision: rev, grant };
      }
      if (call === 'cameras.snapshot') {
        const at = Date.now();
        return {
          status: 'piece',
          snapshot: 'sn_aGVhcnRoLWNvdXJ0LWdhdA',
          source: input.source ?? 'yard',
          camera: input.camera ?? 'gate-bell',
          quality: input.quality ?? 'standard',
          contentType: 'image/jpeg',
          taken: new Date(at).toISOString(),
          holds: new Date(at + 30_000).toISOString(),
          bytes: PICTURE.length,
          sha256: spoil ? '0'.repeat(64) : createHash('sha256').update(PICTURE).digest('hex'),
          count: 1,
          index: 0,
          data: base64(PICTURE),
        };
      }
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  return { app, sent };
}

function placeOf(
  app: HomeAppApi,
  { minor = 31, role = 'member', route = 'home_network', connected = true } = {},
) {
  return {
    app,
    box: 'hb_hearth',
    version: { major: 2, minor },
    role,
    route: connected ? route : null,
    connected,
    session: connected ? `hp_ilse|${role}|${route}` : null,
  } as HomeCamerasPlace;
}

function hereOf(app: HomeAppApi, { role = 'owner', route = 'home_network', minor = 31 } = {}): HomeBoxHere {
  const version = { major: 2, minor };
  return {
    box: 'hb_hearth',
    name: 'Hearth Court',
    role,
    version,
    app,
    state: { phase: 'open', route, api: version, you: { person: 'hp_wilhearthcourtaa', role }, reach: null },
  } as unknown as HomeBoxHere;
}

const drawnIn: { dark: boolean | null } = { dark: null };
function ThemeProbe() {
  drawnIn.dark = useTheme().dark;
  return null;
}

async function draw(theme: Theme, page: ReactNode) {
  drawnIn.dark = null;
  const screen = await renderOnPhone(
    <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: theme })}>
      <ThemeProbe />
      <QueryClientProvider client={makeHomeBoxQueryClient()}>{page}</QueryClientProvider>
    </ThemeProvider>,
  );
  await until(screen, () => drawnIn.dark === (theme === 'dark'));
  return screen;
}

async function until(screen: Drawn, check: () => boolean, ms = 4000) {
  for (let waited = 0; waited < ms && !check(); waited += 25) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await screen.settle();
  }
  if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
}

const ids = (screen: Drawn) =>
  ['View', 'Pressable', 'Text'].flatMap((type) => screen.all(type).map((n) => String(n.props.testID ?? '')));
const hasId = (screen: Drawn, id: string) => ids(screen).includes(id);
const roles = (screen: Drawn, role: string) =>
  screen.all('Pressable').filter((n) => n.props.accessibilityRole === role);
const pressable = (screen: Drawn, role: string, label: string) =>
  roles(screen, role).find((n) => n.props.accessibilityLabel === label);

async function press(screen: Drawn, role: string, label: string) {
  const node = pressable(screen, role, label);
  if (!node || node.props.disabled)
    throw new Error(
      `no ${role} ${label}: ${roles(screen, role)
        .map((n) => `${n.props.accessibilityLabel}${n.props.disabled ? ' (off)' : ''}`)
        .join(' | ')}`,
    );
  await act(async () => {
    node.props.onPress?.({});
  });
  await screen.settle();
}
const pictures = (screen: Drawn) => screen.all('ExpoImage');
const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');

describe.each<Theme>(['light', 'dark'])('cameras on Home on the phone, %s', (theme) => {
  it('offers Snapshot only where the grant opens it, and shows the checked picture uncached until Close', async () => {
    locale.current = 'en';
    const { app, sent } = homeBox();
    const screen = await draw(theme, <HouseholdCameras place={placeOf(app)} o={{ locale: 'en' }} />);
    try {
      await until(screen, () => hasId(screen, 'camera-yard/gate-bell'));
      expect(hasId(screen, 'camera-yard/shed')).toBe(true);
      expect(screen.texts()).toContain(W.title);
      const takeGate = fill(W.snapshot.takeOf, { name: 'Gate bell' });
      expect(pressable(screen, 'button', takeGate)).toBeDefined();
      expect(pressable(screen, 'button', fill(W.snapshot.takeOf, { name: 'Shed' }))).toBeUndefined();
      await press(screen, 'button', takeGate);
      await until(screen, () => pictures(screen).length === 1);
      const picture = pictures(screen)[0]?.props ?? {};
      expect(picture.cachePolicy).toBe('none');
      expect(String((picture.source as { uri?: string } | undefined)?.uri)).toMatch(
        /^data:image\/jpeg;base64,/,
      );
      expect(String(picture.accessibilityLabel)).toContain('Gate bell');
      expect(sent.filter((s) => s.call === 'cameras.snapshot')).toEqual([
        {
          call: 'cameras.snapshot',
          input: { action: 'take', source: 'yard', camera: 'gate-bell', quality: 'standard' },
        },
      ]);
      // Both qualities the grant opens are offered; the standard one is chosen.
      expect(pressable(screen, 'radio', W.snapshot.standard)?.props.accessibilityState?.checked).toBe(true);
      await press(screen, 'button', W.snapshot.close);
      expect(pictures(screen)).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it('never shows a picture whose fingerprint differs, and says why', async () => {
    locale.current = 'en';
    const { app } = homeBox({ spoil: true });
    const screen = await draw(theme, <HouseholdCameras place={placeOf(app)} o={{ locale: 'en' }} />);
    try {
      await until(screen, () => hasId(screen, 'camera-yard/gate-bell'));
      await press(screen, 'button', fill(W.snapshot.takeOf, { name: 'Gate bell' }));
      await until(screen, () => hasId(screen, 'camera-spoiled'));
      expect(pictures(screen)).toHaveLength(0);
      expect(screen.texts()).toContain(W.snapshot.spoiled.digest);
    } finally {
      await screen.unmount();
    }
  });

  it('gives camera access for exactly what the owner chose, once, at the revision seen', async () => {
    locale.current = 'en';
    const { app, sent } = homeBox();
    const screen = await draw(theme, <HomeCameraAccessPart here={hereOf(app)} />);
    try {
      await until(screen, () => hasId(screen, `camera-grant-${ILSE.grant}`));
      expect(hasId(screen, `camera-person-${ILSE.person}`)).toBe(true);
      expect(
        pressable(screen, 'button', fill(W.access.revokeOf, { camera: 'Gate bell', name: 'Ilse' })),
      ).toBeDefined();
      await press(screen, 'button', W.access.give);
      await until(screen, () => hasId(screen, `camera-grant-person-${ILSE.person}`));
      expect(roles(screen, 'radio').every((n) => !n.props.accessibilityState?.checked)).toBe(true);
      expect(roles(screen, 'checkbox').every((n) => !n.props.accessibilityState?.checked)).toBe(true);
      await press(screen, 'button', W.access.give);
      expect(sent.filter((s) => s.call === 'cameras.access.set')).toHaveLength(0);
      await press(screen, 'radio', 'Ilse');
      await press(screen, 'radio', 'Shed');
      await press(screen, 'checkbox', W.access.what.snapshot);
      await press(screen, 'radio', W.access.form.d7);
      await press(screen, 'button', W.access.give);
      await until(screen, () => hasId(screen, 'camera-access-given'));
      expect(sent.filter((s) => s.call === 'cameras.access.set')).toEqual([
        {
          call: 'cameras.access.set',
          input: {
            revision: 4,
            person: ILSE.person,
            source: 'yard',
            camera: 'shed',
            ops: ['snapshot'],
            days: 7,
          },
        },
      ]);
    } finally {
      await screen.unmount();
    }
  });
});

describe('who sees cameras on the phone', () => {
  it('shows nothing and asks nothing below 2.31', async () => {
    const { app, sent } = homeBox();
    const screen = await draw(
      'light',
      <HouseholdCameras place={placeOf(app, { minor: 30 })} o={{ locale: 'en' }} />,
    );
    try {
      await screen.settle();
      expect(screen.texts()).not.toContain(W.title);
      expect(sent).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it('through a Whombat lists cameras but offers no Snapshot, and says why', async () => {
    const { app } = homeBox();
    const screen = await draw(
      'dark',
      <HouseholdCameras place={placeOf(app, { route: 'whombat' })} o={{ locale: 'en' }} />,
    );
    try {
      await until(screen, () => hasId(screen, 'camera-yard/gate-bell'));
      expect(pressable(screen, 'button', fill(W.snapshot.takeOf, { name: 'Gate bell' }))).toBeUndefined();
      expect(screen.texts()).toContain(W.snapshot.route);
    } finally {
      await screen.unmount();
    }
  });

  it('keeps camera access to the owner: a member sees none and asks nothing', async () => {
    locale.current = 'en';
    const { app, sent } = homeBox();
    const screen = await draw('light', <HomeCameraAccessPart here={hereOf(app, { role: 'member' })} />);
    try {
      await screen.settle();
      expect(screen.texts()).not.toContain(W.access.title);
      expect(sent).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it('speaks Dutch', async () => {
    locale.current = 'nl';
    const { app } = homeBox();
    const screen = await draw('light', <HouseholdCameras place={placeOf(app)} o={{ locale: 'nl' }} />);
    const access = await draw('dark', <HomeCameraAccessPart here={hereOf(app)} />);
    try {
      await until(screen, () => hasId(screen, 'camera-yard/gate-bell'));
      expect(screen.texts()).toContain(NW.title);
      expect(pressable(screen, 'button', fill(NW.snapshot.takeOf, { name: 'Gate bell' }))).toBeDefined();
      await until(access, () => hasId(access, `camera-grant-${ILSE.grant}`));
      expect(access.texts()).toContain(NW.access.title);
      expect(pressable(access, 'button', NW.access.give)).toBeDefined();
    } finally {
      await screen.unmount();
      await access.unmount();
    }
  });
});
