import { File } from 'node:buffer';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { PixelManagement, ThingActionBody } from '@whombat/core';
import { expect, it, vi } from 'vitest';
import { loadCatalogPart } from '../../../i18n/parts';
import { createPixelMaintenanceClient } from './maintenance';
import { createMockPixelSession, HEALTHY_SAFETY_STDOUT } from './maintenance/_testHarness';
import { safetyContext } from './model';
import { pressSetting } from './ownerActions';
import { SettingsCopy } from './SettingsCopy';

const pixel: PixelManagement = {
  pairing: 'a'.repeat(64),
  manage: true,
  idle: true,
  backup: false,
  adb: { enabled: true, state: 'ready', idle: true, session: 'closed', remaining_s: 0 },
};

it('stops the remaining reviewed settings when readback comes from a different pairing', async ({
  onTestFinished,
}) => {
  await loadCatalogPart('pixel');
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const sent: ThingActionBody[] = [];
  const read = () => ({
    current: true,
    readAt: Date.now(),
    pixel: {
      ...pixel,
      pairing: sent.length ? 'b'.repeat(64) : pixel.pairing,
      settings: {
        canRestore: true,
        canSetCare: true,
        copy: { version: 1 as const, switches: { silent: !!sent.length, mute_media: false }, budget_mb: 512 },
      },
    },
  });
  render(
    <SettingsCopy
      read={read}
      refresh={async () => read()}
      sessionOpen={false}
      act={(change, pairing) =>
        pressSetting(
          async (body) => {
            sent.push(body);
            return { status: 'ok', httpStatus: 202, data: { message: 'Done', changeId: 'chg_pixel' } };
          },
          change,
          pairing,
        )
      }
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /Restore/ }));
  const copy = { version: 1, switches: { silent: true, mute_media: true }, budget_mb: 1024 };
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Choose a file'), {
      target: { files: [new File([JSON.stringify(copy)], 'settings.json')] },
    });
  });
  expect(sent).toHaveLength(0);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Change 2' }));
  });
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  expect(sent).toEqual([{ action: 'switches', target: 'silent', value: true, pixelPairing: pixel.pairing }]);
});

it('withdraws update approval when the owner page goes missing during the last Android check', async () => {
  let page: PixelManagement | null = pixel;
  let reviewed = false;
  const phone = createMockPixelSession(({ command }) => {
    if (command.includes('window policy')) {
      if (reviewed) page = null;
      return { stdout: HEALTHY_SAFETY_STDOUT };
    }
    if (command.includes('verifiedbootstate'))
      return {
        stdout:
          'hw.vb=orange\nbat.usb=true\nbat.lv=80\nbat.sc=100\nusb.conn=true\nst.df=250000000,150000000,40\n',
      };
    return { stdout: 'up.eng=IDLE\n' };
  });
  const tools = createPixelMaintenanceClient(phone.session, {
    getSafetyContext: () => safetyContext(page, Date.now()),
  });
  try {
    expect((await tools.preflightAndroidUpdate()).canOpenUpdateScreen).toBe(true);
    reviewed = true;
    await expect(
      tools.openAndroidUpdateScreen({ confirmed: true, acknowledgedRootRisk: true }),
    ).rejects.toMatchObject({
      blockReasons: expect.arrayContaining(['backup_unknown', 'gateway_status_unknown']),
    });
    expect(phone.commands.some((c) => c.command.includes('SYSTEM_UPDATE_SETTINGS'))).toBe(false);
  } finally {
    tools.dispose();
  }
});
