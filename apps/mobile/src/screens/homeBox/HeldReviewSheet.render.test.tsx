/**
 * Home's review of a held control on the phone (Home API 2.46): its mark is the control's own, a switch's power, the
 * blind's mark for its position and Stop's square, as the web's, and its title names the exact setting, which a screen
 * reader also hears on Confirm. The review itself is invented; its words come from the shared tree, and how it is asked
 * and sent is the client's (`heldReviewReact`).
 */
import type { HeldReviewView } from '@whombat/client/home-box-app';
import { describe, expect, it, vi } from 'vitest';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { renderOnPhone } from '../../test/render';
import { HomeHeldReviewHere } from './HeldReviewSheet';

// Every icon is one stand-in in a render test; these three say which they are.
vi.mock('../../ui/icons', async (importOriginal) => {
  const icons = await importOriginal<Record<string, unknown>>();
  const { createElement } = await import('react');
  const named = (name: string) => (props: Record<string, unknown>) =>
    createElement('Icon', { ...props, testID: `mark-${name}` });
  return {
    ...icons,
    Blinds: named('blinds'),
    Power: named('power'),
    Square: named('square'),
    SlidersHorizontal: named('settings'),
  };
});
vi.mock('../../navigation/appNavigation', () => ({ useAppNavigation: () => ({}) }));
const held = vi.hoisted(() => ({
  view: null as HeldReviewView | null,
  busy: false,
  confirm: async () => 'cancelled' as const,
  cancel: () => {},
}));
vi.mock('@whombat/client/home-box-app/react', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useHeldReview: () => held,
}));

const VIEW: HeldReviewView = {
  title: 'Change · Garden blind · 80 % closed',
  sub: 'Another choice stands.',
  current: '22:15',
  proposed: '22:31',
  hint: 'Your choice pauses routines for it until 22:31.',
  confirm: 'Change',
  expired: false,
  action: 'position',
};

describe('Home’s review of a held control, on the phone', () => {
  it('shows the control’s own mark: a blind’s for its position, Stop’s square, a switch’s power', async () => {
    held.view = VIEW;
    const screen = await renderOnPhone(<HomeHeldReviewHere here={{ app: null } as unknown as HomeBoxHere} />);
    const marks = () =>
      screen
        .all('Icon')
        .map((n) => n.props.testID)
        .filter((id): id is string => typeof id === 'string' && id.startsWith('mark-'));
    expect(marks()).toEqual(['mark-blinds']);
    for (const [action, mark] of [
      ['stop', 'mark-square'],
      ['connector', 'mark-settings'],
      ['power', 'mark-power'],
      ['brightness', 'mark-power'],
    ] as const) {
      held.view = { ...VIEW, action };
      await screen.rerender(<HomeHeldReviewHere here={{ app: null } as unknown as HomeBoxHere} />);
      expect(marks(), action).toEqual([mark]);
    }
    await screen.unmount();
  });

  it('names the exact setting in its title, and Confirm keeps its own word but says the whole change', async () => {
    held.view = VIEW;
    const screen = await renderOnPhone(<HomeHeldReviewHere here={{ app: null } as unknown as HomeBoxHere} />);
    expect(screen.texts()).toContain(VIEW.title);
    expect(screen.texts()).toContain(VIEW.confirm);
    const confirm = screen.buttons().filter((b) => b.label === VIEW.title);
    expect(confirm.map((b) => b.disabled)).toEqual([false]);
    await screen.unmount();
  });

  it('names an Ask me connector setting and its exact choice in place of the ends, and Confirm says both', async () => {
    held.view = {
      ...VIEW,
      title: 'Change · Reading lamp',
      sub: 'This setting is set to Ask me.',
      current: '',
      proposed: '',
      hint: 'You allow only this setting, once.',
      action: 'connector',
      rows: [
        ['Setting', 'Colour'],
        ['Your choice', 'Hue 30° · saturation 80 %'],
      ],
    };
    const screen = await renderOnPhone(<HomeHeldReviewHere here={{ app: null } as unknown as HomeBoxHere} />);
    const texts = screen.texts();
    expect(texts).toContain('Hue 30° · saturation 80 %');
    expect(texts).toContain('Colour');
    expect(texts).not.toContain('Routines resume');
    // Confirm still shows its own word; a screen reader hears it with the device, the setting and the exact choice.
    expect(texts).toContain('Change');
    const confirm = screen.buttons().filter((b) => b.label.startsWith('Change · '));
    expect(confirm.map((b) => b.label)).toEqual([
      'Change · Reading lamp · Colour · Hue 30° · saturation 80 %',
    ]);
    await screen.unmount();
  });
});
