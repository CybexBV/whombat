import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { HostBackupVolume, HostServerDetail } from '@whombat/core/domain';
import { describe, expect, it, vi } from 'vitest';
import { Providers } from '../../../app/providers';
import { fixtureServices } from '../../../test/renderApp';
import { BackupsTab } from './BackupsTab';

const makeBackup = (i: number): HostBackupVolume => ({
  volume: `pbs:backup/vm/100/2026-10-${String(i).padStart(3, '0')}`,
  storage: 'pbs',
  guest: '100',
  kind: 'vm',
  format: 'pbs-vm',
  sizeBytes: 1024 * 1024 * 100,
  created: `2026-10-01T${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00Z`,
  protected: false,
});

const makeDetail = (): HostServerDetail =>
  ({
    asOf: '2026-10-25T10:00:00Z',
    server: {
      id: 'pve-01',
      name: 'pve-01',
      platform: 'proxmox',
      status: 'online',
      remoteControl: { power: true, manage: true, console: true },
    },
    guests: [],
    proxmox: {
      backups: {
        target: 'pbs',
        nextRun: '2026-10-26T02:00:00Z',
        lastJob: {
          at: '2026-10-25T02:00:00Z',
          schedule: '02:00 daily',
          result: 'warning',
          guestsOk: 10,
          guestsTotal: 11,
          warnings: 1,
          writtenGb: 12.4,
          durationMin: 8,
          avgDurationMinWeek: 7,
        },
      },
    },
  }) as unknown as HostServerDetail;

describe('BackupsTab expandable list and localization', () => {
  it('starts at 60 backups and lets the user expand past #60 with Show more', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ hosts: true });
    const items = Array.from({ length: 75 }, (_, i) => makeBackup(i + 1));
    const origCall = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (
        ep.id === 'hosts.manageRead' &&
        (input as { query?: { op?: string } })?.query?.op === 'backup.list'
      ) {
        return { status: 200, body: { op: 'backup.list', items }, requestId: 'req_bkp' };
      }
      if (
        ep.id === 'hosts.manageRead' &&
        (input as { query?: { op?: string } })?.query?.op === 'backupjob.list'
      ) {
        return { status: 200, body: { op: 'backupjob.list', items: [] }, requestId: 'req_jobs' };
      }
      return origCall(ep, input, options);
    });

    render(
      <Providers services={services}>
        <BackupsTab burrow="burrow-hq" serverId="pve-01" detail={makeDetail()} timeZone="Europe/Amsterdam" />
      </Providers>,
    );

    // Localized job summary facts (CLDR plural for 1 warning).
    expect(await screen.findByText('10 of 11')).toBeTruthy();
    expect(screen.getByText('1 warning')).toBeTruthy();
    expect(screen.getByText('usually 7 min')).toBeTruthy();

    // Initially renders 60 backup rows + 1 header row = 61 table rows.
    const table = await screen.findByRole('table');
    expect(table.querySelectorAll('tbody tr')).toHaveLength(60);
    const showMore = screen.getByRole('button', { name: 'Show more' });
    await user.click(showMore);

    // After clicking Show more, all 75 backups are reachable and Show more disappears.
    expect(table.querySelectorAll('tbody tr')).toHaveLength(75);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });
});
