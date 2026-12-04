import type { HouseMoveMatchesResponse, HouseMovePreview } from '@whombat/core';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native-svg', () => ({
  default: ({ children, ...props }: { children?: ReactNode; [k: string]: unknown }) =>
    createElement('Svg', props, children),
  Path: (props: Record<string, unknown>) => createElement('Path', props),
}));
vi.mock('expo-document-picker', () => ({
  getDocumentAsync: async () => ({ canceled: true, assets: null }),
}));

import { renderOnPhone } from '../../test/render';
import { HouseMovePreviewPage, HouseMoveSourcePage } from './HouseMovingScreens';

const BURROW = 'thuis';

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

let unmount: (() => Promise<void> | void) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
});

describe('moving UniFi Protect devices on the phone', () => {
  it('shows matched Home Assistant Protect devices and opens their move preview', async () => {
    const matches: HouseMoveMatchesResponse = {
      houseId: 'hse_demo',
      matches: [
        {
          deviceId: 'hdv_ha_bell',
          deviceName: 'Front Doorbell',
          haSourceId: 'hsr_ha_1',
          haDeviceId: 'ha_prot_cam_1',
          haIntegrationDomain: 'unifiprotect',
          status: 'matched',
          nativeSourceId: 'hsr_protect_1',
          nativeIntegration: 'unifi_protect',
          nativeDeviceKey: 'protect:camera:cam_front_01',
          nativeDeviceName: 'G4 Doorbell Pro',
          sharing: 'shared',
          scope: 'device',
          proofs: [{ kind: 'mac', value: '74acb9112233' }],
          candidateKeys: ['protect:camera:cam_front_01'],
          activeMoveId: null,
        },
      ],
    };
    const preview: HouseMovePreview = {
      houseId: 'hse_demo',
      scope: 'device',
      haSourceId: 'hsr_ha_1',
      nativeSourceId: 'hsr_protect_1',
      nativeIntegration: 'unifi_protect',
      sharing: 'shared',
      moveBack: 'until_confirmed',
      canProceed: true,
      blocks: [],
      devices: [
        {
          deviceId: 'hdv_ha_bell',
          deviceName: 'Front Doorbell',
          haDeviceId: 'ha_prot_cam_1',
          haExternalId: 'dev:ha_prot_cam_1',
          haEntityIds: ['camera.front_doorbell', 'binary_sensor.front_doorbell_motion'],
          nativeSourceId: 'hsr_protect_1',
          nativeIntegration: 'unifi_protect',
          nativeDeviceKey: 'protect:camera:cam_front_01',
          nativeDeviceName: 'G4 Doorbell Pro',
          proofs: [{ kind: 'mac', value: '74acb9112233' }],
          matchedCapabilities: [
            {
              haCapabilityId: 'hcp_cam',
              haExternalId: 'reg_cam_1',
              haEntityId: 'camera.front_doorbell',
              haName: 'Front Doorbell',
              nativeCapabilityKey: 'protect:camera:cam_front_01',
              nativeExternalId: 'protect:camera:cam_front_01',
              nativeName: 'G4 Doorbell Pro',
              kind: 'camera',
              deviceClass: 'doorbell',
              unit: null,
            },
          ],
          unmatchedHaCapabilities: [],
          unmatchedNativeCapabilities: [
            {
              capabilityKey: 'protect:camera:cam_front_01:ring',
              name: 'Doorbell',
              kind: 'button',
              deviceClass: 'doorbell',
              unit: null,
            },
          ],
          exposedToAppleHome: false,
        },
      ],
      dependants: {
        haAccessDenied: false,
        haAutomations: [],
        haScripts: [],
        haScenes: [],
        haGroups: [],
        haAreas: [],
        appleHomeBridges: [],
        whombatScenes: [],
        whombatForYouCount: 1,
        whombatScreens: [],
        whombatAutomations: [],
      },
      existingMoveId: null,
    };

    const onPreview = vi.fn();
    const screen = await renderOnPhone(
      <HouseMoveSourcePage
        burrow={BURROW}
        haSourceId="hsr_ha_1"
        sourceName="Home Assistant"
        onPreview={onPreview}
        onOpenMove={vi.fn()}
        onOpenAutomations={vi.fn()}
      />,
      {
        reply: (url, answer) => {
          if (url.includes('/house/move/matches')) return json(matches);
          if (url.includes('/house/move/preview')) return json(preview);
          if (url.includes('/house/moves')) return json({ moves: [] });
          return answer;
        },
      },
    );
    unmount = screen.unmount;
    await screen.settle();

    const sourceText = screen.texts().join('\n');
    expect(sourceText).toContain('Front Doorbell');
    expect(sourceText).toContain('Through UniFi Protect');

    const moveButton = screen.buttons().find((b) => b.label === 'Move: Front Doorbell');
    expect(moveButton).toBeDefined();
    await moveButton?.press();
    expect(onPreview).toHaveBeenCalledWith({
      scope: 'device',
      nativeSourceId: 'hsr_protect_1',
      haSourceId: 'hsr_ha_1',
      deviceId: 'hdv_ha_bell',
    });

    await screen.rerender(
      <HouseMovePreviewPage
        burrow={BURROW}
        query={{
          scope: 'device',
          nativeSourceId: 'hsr_protect_1',
          haSourceId: 'hsr_ha_1',
          deviceId: 'hdv_ha_bell',
        }}
        onPrepared={vi.fn()}
        onOpenMove={vi.fn()}
      />,
    );
    await screen.settle();

    const previewText = screen.texts().join('\n');
    expect(previewText).toContain('Move Front Doorbell to Whombat');
    expect(previewText).toContain('UniFi Protect');
    expect(screen.all('Svg').length).toBeGreaterThan(0);
  });
});
