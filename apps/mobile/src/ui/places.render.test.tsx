/**
 * The Places sheet in Whombat (docs/decisions/product-apps.md): Whombat's own places, and no Whombat Home among them,
 * even where the demo world's made-up Home box is paired; a place chosen opens Whombat's own page.
 */
import { homeBoxWords } from '@whombat/client/home-box';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { placesCopy, placeWords } from '../data/places';
import { demoHomeBox } from '../fixtures/homeBox';
import { renderOnPhone } from '../test/render';
import { PlacesButton } from './places';

const nav = vi.hoisted(() => ({ navigate: vi.fn(), dispatch: vi.fn() }));
vi.mock('@react-navigation/native', () => ({
  StackActions: { popTo: (name: string, params?: object) => ({ type: 'POP_TO', payload: { name, params } }) },
}));
vi.mock('../navigation/hooks', () => ({ useAppNavigation: () => nav }));
vi.mock('../navigation/TabBar', () => ({ useBadges: () => ({}) }));
vi.mock('./haptics', () => ({ haptic: vi.fn() }));
// The place a list was left at is kept in the phone's key store, which a test has none of.
vi.mock('../lib/storage', async () => ({ secureStore: (await import('../lib/kv')).memoryStore() }));
// The platform's sheet, drawn plainly: its rows while it is up, and what was chosen opens at once.
vi.mock('./sheet', () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: ReactNode }) => (visible ? children : null),
  useAfterSheet: () => ({ later: (run: () => void) => run(), onDismissed: () => {} }),
  whenSheetDown: (run: () => void) => {
    run();
    return () => {};
  },
}));

describe('Places in Whombat', () => {
  it('lists Whombat’s places and no Whombat Home, even with the demo’s Home box paired', async () => {
    demoHomeBox({ owner: 'Mara' }).reset('paired');
    const phone = await renderOnPhone(
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
        <PlacesButton current={null} here="Chat" iconOnly />
      </BurrowProvider>,
      { inner: createFixtureFetch(), open: true },
    );
    for (let i = 0; i < 4; i++) await phone.settle();
    await phone
      .buttons()
      .find((b) => b.label === placesCopy('en').open)
      ?.press();
    for (let i = 0; i < 4; i++) await phone.settle();
    const words = placeWords('en');
    const home = homeBoxWords('en').section.placeName;
    const labels = phone.buttons().map((b) => b.label);
    expect(labels).toEqual(expect.arrayContaining([words.automations, words.files, words.vault]));
    expect(labels.some((l) => l === home || l.startsWith(`${home},`))).toBe(false);

    await phone
      .buttons()
      .find((b) => b.label === words.files)
      ?.press();
    expect(nav.navigate).toHaveBeenCalledWith('Files', { back: 'Chat' });
    await phone.unmount();
  });
});
