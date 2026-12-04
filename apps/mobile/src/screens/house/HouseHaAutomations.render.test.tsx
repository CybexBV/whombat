import { houseHaAutomationsText } from '@whombat/client/house-ha-automations';
import type { HouseHaAlarmPanel } from '@whombat/core';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { HouseHaAutomationsPage } from './HouseHaAutomationsScreens';

// The makers' marks draw with SVG, which this test world doesn't have; the list's words are what it checks.
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
// Setting up a native device (its file picker and scrolling choices) is never reached from this list.
vi.mock('./HouseNativeSetup', () => ({
  IntegrationMarkTile: () => null,
  MarkTile: () => null,
  MoreDetail: () => null,
}));

const BURROW = 'thuis';
const words = houseHaAutomationsText('en');

/** A read Home Assistant source with one alarm panel, answered for the brought-over list. */
function haList(panels: HouseHaAlarmPanel[]) {
  return {
    houseId: 'hse_thuis',
    sources: [
      {
        sourceId: 'hsr_ha',
        name: 'Home Assistant',
        connectionId: 'con_ha',
        haWritable: true,
        readAt: '2026-12-04T09:00:00.000Z',
        hasAdminToken: false,
        adminTokenExpiresAt: null,
      },
    ],
    sourceId: 'hsr_ha',
    hasRead: true,
    readAt: '2026-12-04T09:00:00.000Z',
    haVersion: '2026.11.3',
    readWithAdminToken: true,
    hasAdminToken: false,
    adminTokenExpiresAt: null,
    missingParts: [],
    alarmPanels: panels,
    whombatAlarmOn: true,
    counts: null,
    items: [],
    nextCursor: null,
    total: 0,
  };
}

let unmount: (() => Promise<void> | void) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
});

describe('Home Assistant’s alarm panel on the phone’s brought-over list', () => {
  it('says the panel is Whombat’s alarm with its switch', async () => {
    const panel: HouseHaAlarmPanel = {
      entityId: 'alarm_control_panel.alarmo',
      name: 'Alarmo',
      usesWhombatAlarm: false,
    };
    const sent: unknown[] = [];
    const screen = await renderOnPhone(null, {
      reply: async (url) => {
        if (url.includes('/house/ha-automations/alarm-panel')) {
          panel.usesWhombatAlarm = true;
          sent.push(url);
          return Response.json({ sourceId: 'hsr_ha', alarmPanels: [panel], updated: 1 });
        }
        if (url.includes('/house/ha-automations')) return Response.json(haList([{ ...panel }]));
        return new Response(null, { status: 404 });
      },
    });
    unmount = screen.unmount;
    await screen.rerender(
      <HouseHaAutomationsPage burrow={BURROW} sourceId={null} onOpen={() => undefined} />,
    );
    const label = words.alarmPanelLabel('Alarmo');
    const toggle = () =>
      screen.all('Switch').find((n: ReactTestInstance) => n.props.accessibilityLabel === label);
    for (let i = 0; i < 10 && !toggle(); i++) await screen.settle();
    expect(toggle()?.props.value).toBe(false);
    expect(screen.texts()).toContain(words.alarmPanel.off);

    await act(async () => {
      toggle()?.props.onValueChange?.(true);
    });
    for (let i = 0; i < 10 && toggle()?.props.value !== true; i++) await screen.settle();
    expect(sent).toHaveLength(1);
    expect(toggle()?.props.value).toBe(true);
    expect(screen.texts()).toContain(words.alarmPanel.on);
  });
});
