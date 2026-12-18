/**
 * The owner's equipment review on the phone (Home API 2.37), drawn in the light and the dark theme over the made-up
 * Home box answering `equipment.review` for invented equipment: an older Home box, an admin, a member and any route
 * but the home network are never asked; nothing is chosen for the owner and a form with problems sends nothing; the
 * preview shows the serial masked and Confirm waits until every part is ticked, then is sent once; a refusal says why
 * and keeps the form; a lost answer reads the list again and sends nothing again. Dutch too. The words and the steps
 * themselves are the client's (`equipmentReview*.test.ts*`).
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { fillWords, type HomeAppApi, homeEquipmentReviewWords } from '@whombat/client/home-box-app';
import { createDemoEquipment } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { memoryStore, STORAGE_KEYS } from '../../lib/kv';
import { renderOnPhone } from '../../test/render';
import { ThemeProvider, useTheme } from '../../theme/theme';
import { EquipmentReview } from './EquipmentReview';

vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// Marks are drawn with react-native-svg, which a test doesn't load.
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/place', () => ({ PlaceState: () => null }));
vi.mock('../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({
    navigate: vi.fn(),
    goBack: vi.fn(),
    push: vi.fn(),
    setParams: vi.fn(),
    canGoBack: () => true,
  }),
}));

const W = homeEquipmentReviewWords('en');
const NL = homeEquipmentReviewWords('nl');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';
type Input = { action: string } & Record<string, unknown>;

/** What the owner reads off the made-up car charger. */
const CHARGER = {
  profile: 'victron-evcs-32a-v2',
  model: '49187',
  serial: 'HQ2231XYZ7Q',
  firmware: '1.27',
} as const;

function homeBox(lose = () => false) {
  const box = createDemoEquipment({ now: () => Date.now() });
  const sent: Input[] = [];
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call !== 'equipment.review') throw new Error(`unexpected ${call}`);
      sent.push(input);
      if (input.action === 'confirm' && lose()) throw new Error('the answer was lost on the way');
      return box.answer(input, { person: 'hp_ownerexampleaaaa', role: 'owner', route: 'home_network' });
    }) as HomeAppApi['call'],
  };
  const count = (action: string) => sent.filter((i) => i.action === action).length;
  return { box, app, sent, count };
}

function hereOf(
  app: HomeAppApi,
  {
    role = 'owner',
    route = 'home_network',
    minor = 37,
  }: {
    role?: 'owner' | 'admin' | 'member';
    route?: 'home_network' | 'whombat' | 'own_link';
    minor?: number;
  } = {},
): HomeBoxHere {
  const version = { major: 2, minor };
  return {
    box: 'box-equipment',
    name: 'Birch Row',
    role,
    powers: { setUp: role !== 'member', decide: role !== 'member' },
    version,
    app,
    connection: { onLive: () => () => {} },
    state: { phase: 'open', route, api: version, you: null, reach: null },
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

const byId = (screen: Drawn, id: string) =>
  ['View', 'Pressable', 'Text', 'TextInput']
    .flatMap((type) => screen.all(type))
    .find((n) => n.props.testID === id) ?? null;
const hasId = (screen: Drawn, id: string) => byId(screen, id) !== null;
const button = (screen: Drawn, label: string) => screen.buttons().find((b) => b.label === label) ?? null;

async function tap(screen: Drawn, id: string) {
  const node = byId(screen, id);
  if (!node) throw new Error(`no ${id}: ${screen.texts().join(' | ')}`);
  await act(async () => {
    node.props.onPress?.({});
  });
  await screen.settle();
}
async function press(screen: Drawn, label: string) {
  const found = button(screen, label);
  if (!found || found.disabled) throw new Error(`no ${label} to press`);
  await found.press();
  await screen.settle();
}
async function type(screen: Drawn, field: string, text: string) {
  const node = byId(screen, `home-equipment-input-${field}`);
  if (!node) throw new Error(`no ${field} field`);
  await act(async () => {
    node.props.onChangeText?.(text);
  });
}

const reviewCharger = fillWords(W.act.reviewOf, { device: W.devices.carCharger });
const ready = (screen: Drawn) => until(screen, () => !!button(screen, reviewCharger));

async function fill(screen: Drawn, firmware: string = CHARGER.firmware) {
  await press(screen, reviewCharger);
  await tap(screen, `home-equipment-profile-${CHARGER.profile}`);
  await type(screen, 'model', CHARGER.model);
  await type(screen, 'serial', CHARGER.serial);
  await type(screen, 'firmware', firmware);
  await tap(screen, 'home-equipment-mark-charging-allow');
  await tap(screen, 'home-equipment-mark-current-allow');
}

describe('who sees the equipment review on the phone', () => {
  it.each([
    ['an older Home box', { minor: 36 }],
    ['an admin', { role: 'admin' as const }],
    ['a member', { role: 'member' as const }],
    ['the owner through a Whombat', { route: 'whombat' as const }],
    ['the owner over their own link', { route: 'own_link' as const }],
  ])('never asks for %s', async (_, over) => {
    const { app, sent } = homeBox();
    const screen = await draw('light', <EquipmentReview here={hereOf(app, over)} o={{ locale: 'en' }} />);
    try {
      await screen.settle();
      expect(screen.texts()).toEqual([]);
      expect(sent).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });
});

describe.each<Theme>(['light', 'dark'])('the equipment review on the phone, %s', (theme) => {
  it('chooses nothing for the owner, and confirms once only after every part is ticked', async () => {
    const page = homeBox();
    const screen = await draw(theme, <EquipmentReview here={hereOf(page.app)} o={{ locale: 'en' }} />);
    try {
      await ready(screen);
      expect(hasId(screen, 'home-equipment-status-victron-gx-pinned')).toBe(true);
      expect(hasId(screen, 'home-equipment-status-ventilation-preserved')).toBe(true);
      await press(screen, reviewCharger);
      expect(hasId(screen, 'home-equipment-panel-form-car-charger')).toBe(true);
      const checked = screen
        .all('Pressable')
        .filter((n) => n.props.accessibilityRole === 'radio' && n.props.accessibilityState?.checked);
      expect(checked).toHaveLength(0);
      // Nothing is sent while the form has problems; it says what to fix.
      await press(screen, W.act.preview);
      expect(hasId(screen, 'home-equipment-fix')).toBe(true);
      expect(page.count('preview')).toBe(0);

      await tap(screen, `home-equipment-profile-${CHARGER.profile}`);
      await type(screen, 'model', CHARGER.model);
      await type(screen, 'serial', CHARGER.serial);
      await type(screen, 'firmware', CHARGER.firmware);
      await tap(screen, 'home-equipment-mark-charging-off');
      await tap(screen, 'home-equipment-mark-current-off');
      await press(screen, W.act.preview);
      expect(hasId(screen, 'home-equipment-issue-writes')).toBe(true);
      expect(page.count('preview')).toBe(0);
      await tap(screen, 'home-equipment-mark-charging-allow');
      await tap(screen, 'home-equipment-mark-current-allow');
      await press(screen, W.act.preview);
      await until(screen, () => hasId(screen, 'home-equipment-panel-preview-car-charger'));
      expect(page.sent.find((i) => i.action === 'preview')).toEqual({
        action: 'preview',
        device: 'car-charger',
        revision: 41,
        profile: CHARGER.profile,
        identity: { model: CHARGER.model, serial: CHARGER.serial, firmware: CHARGER.firmware },
        writes: ['charging', 'current'],
      });
      // The serial never shows in full once it is sent.
      expect(screen.texts().join(' ')).not.toContain(CHARGER.serial);
      expect(screen.all('TextInput')).toHaveLength(0);

      expect(button(screen, W.act.confirm)?.disabled).toBe(true);
      await tap(screen, 'home-equipment-tick-write:charging');
      expect(button(screen, W.act.confirm)?.disabled).toBe(true);
      await tap(screen, 'home-equipment-tick-write:current');
      expect(button(screen, W.act.confirm)?.disabled).toBe(false);
      await press(screen, W.act.confirm);
      await until(screen, () => hasId(screen, 'home-equipment-status-car-charger-pinned'));
      expect(hasId(screen, 'home-equipment-said-saved')).toBe(true);
      expect(page.count('confirm')).toBe(1);
    } finally {
      await screen.unmount();
    }
  });

  it('says why a preview was refused and keeps the form', async () => {
    const page = homeBox();
    const screen = await draw(theme, <EquipmentReview here={hereOf(page.app)} o={{ locale: 'en' }} />);
    try {
      await ready(screen);
      await fill(screen, '1.10');
      await press(screen, W.act.preview);
      await until(screen, () => hasId(screen, 'home-equipment-said-refused'));
      expect(screen.texts()).toContain(W.refused.firmware_unsupported);
      expect(hasId(screen, 'home-equipment-panel-form-car-charger')).toBe(true);
      expect(page.count('confirm')).toBe(0);
    } finally {
      await screen.unmount();
    }
  });

  it('reads again after a lost answer and never sends the confirmation again', async () => {
    let lose = true;
    const page = homeBox(() => lose);
    const screen = await draw(theme, <EquipmentReview here={hereOf(page.app)} o={{ locale: 'en' }} />);
    try {
      await ready(screen);
      await fill(screen);
      await press(screen, W.act.preview);
      await until(screen, () => hasId(screen, 'home-equipment-panel-preview-car-charger'));
      await tap(screen, 'home-equipment-tick-write:charging');
      await tap(screen, 'home-equipment-tick-write:current');
      const reads = page.count('list');
      await press(screen, W.act.confirm);
      await until(screen, () => hasId(screen, 'home-equipment-said-lost'));
      lose = false;
      await until(screen, () => page.count('list') > reads);
      expect(page.count('confirm')).toBe(1);
      expect(button(screen, W.act.confirm)).toBeNull();
    } finally {
      await screen.unmount();
    }
  });
});

describe('in Dutch', () => {
  it('speaks Dutch throughout the card', async () => {
    const page = homeBox();
    const screen = await draw('light', <EquipmentReview here={hereOf(page.app)} o={{ locale: 'nl' }} />);
    try {
      const review = fillWords(NL.act.reviewOf, { device: NL.devices.carCharger });
      await until(screen, () => !!button(screen, review));
      expect(screen.texts()).toContain(NL.title);
      expect(screen.texts()).toContain(NL.devices.carCharger);
    } finally {
      await screen.unmount();
    }
  });
});
