import { houseHaAutomationsText } from '@whombat/client/house-ha-automations';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('react-native-svg', async () => {
  const React = await import('react');
  const stub = (name: string) => (props: Record<string, unknown>) => React.createElement(name, props);
  return {
    __esModule: true,
    default: stub('Svg'),
    Svg: stub('Svg'),
    Path: stub('Path'),
    Circle: stub('Circle'),
    Rect: stub('Rect'),
    Line: stub('Line'),
    Polyline: stub('Polyline'),
    Polygon: stub('Polygon'),
    G: stub('G'),
  };
});

import { renderOnPhone } from '../../test/render';
import { HouseHaAutomationPage, HouseHaAutomationsPage } from './HouseHaAutomationsScreens';

const BURROW = 'thuis';
const w = houseHaAutomationsText('en');

let unmount: (() => Promise<void> | void) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
});

describe('Home Assistant automations standalone adoption on the phone', () => {
  it('offers Add to Whombat directly on a brought-over scene row in the list and updates to In Whombat', async () => {
    const onOpen = vi.fn();
    const screen = await renderOnPhone(
      <HouseHaAutomationsPage burrow={BURROW} sourceId={null} onOpen={onOpen} />,
      { houseMoving: 'seeded' },
    );
    unmount = screen.unmount;

    await screen.settle();
    expect(screen.texts()).toContain('Evening lights');

    const adoptBtn = screen.buttons().find((b) => b.label === `${w.adopt}: Evening lights`);
    expect(adoptBtn).toBeTruthy();
    await adoptBtn?.press();
    await screen.settle();

    expect(screen.texts().some((t) => t.includes(w.inWhombat))).toBe(true);
    expect(screen.buttons().find((b) => b.label === `${w.adopt}: Evening lights`)).toBeUndefined();
  });

  it('adds a brought-over scene on its detail page without showing an automation toggle switch', async () => {
    const screen = await renderOnPhone(
      <HouseHaAutomationPage
        burrow={BURROW}
        target={{ kind: 'scene', haEntityId: 'scene.evening_lights' }}
        rooms={[]}
      />,
      { houseMoving: 'seeded' },
    );
    unmount = screen.unmount;

    await screen.settle();
    expect(screen.texts()).toContain('Evening lights');
    expect(screen.all('Switch')).toHaveLength(0);
    const adoptBtn = screen.buttons().find((b) => b.label === w.adopt);
    expect(adoptBtn).toBeTruthy();
    await adoptBtn?.press();
    await screen.settle();

    expect(screen.texts()).toContain(w.adoptedLine.scene);
    expect(screen.buttons().find((b) => b.label === w.remove)).toBeTruthy();
  });
});
