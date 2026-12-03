/**
 * Web unit and component tests for Finance's period package for the accountant (session minor 46):
 * - Period resolution (`packagePeriodFor`), file naming (`packageDownloadFileName`), and streaming sinks
 *   (`openPackageSink`: File System Access API picker, OPFS, Blob fallback);
 * - Reports tab `⋯` export menu: shows `Period package (<period>)` beside `Export as CSV` at
 *   `FINANCE_PERIOD_PACKAGE_MINOR`, follows the Reports period picker, stays hidden below minor 46;
 * - Streaming download through `session.openResource({ kind: 'export', op: 'finance.exportsPackage' })`,
 *   in-flight busy status + Cancel abort without error, error state on failure, and Dutch locale labels.
 */
import { waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FINANCE_ANSWERS_MINOR, FINANCE_PERIOD_PACKAGE_MINOR } from '@whombat/protocol/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { LOCALE_OVERRIDE_KEY } from '../../app/theme/noFlash';
import * as saveBlobMod from '../../lib/saveBlob';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { openPackageSink, packageDownloadFileName, packagePeriodFor } from './periodPackage';

pinMockDate();

const HOLD = 'fad_fxholding';

function withProtocolMinor(services: AppServices, minor: number): AppServices {
  const session = services.client.session;
  if (!session) return services;
  const origState = session.state.bind(session);
  let lastRaw: ReturnType<typeof origState> | null = null;
  let lastWrapped: ReturnType<typeof origState> | null = null;
  session.state = () => {
    const raw = origState();
    if (raw === lastRaw && lastWrapped) return lastWrapped;
    lastRaw = raw;
    lastWrapped =
      raw.status === 'open'
        ? { ...raw, info: { ...raw.info, protocol: { major: raw.info.protocol.major, minor } } }
        : raw;
    return lastWrapped;
  };
  return services;
}

afterEach(() => {
  sessionStorage.removeItem(LOCALE_OVERRIDE_KEY);
  vi.restoreAllMocks();
});

describe('period package helpers', () => {
  const admin = { startDate: '2025-01-01', fiscalYearStartMonth: 1 };

  it('maps Reports periods into valid quarter or year package keys', () => {
    expect(packagePeriodFor('2026-Q1', 'vat', '2026-04-15', admin)).toBe('2026-Q1');
    expect(packagePeriodFor('2026', 'profit_loss', '2026-04-15', admin)).toBe('2026');
    expect(packagePeriodFor('2026-02', 'vat', '2026-04-15', admin)).toBe('2026-Q1');
    expect(packagePeriodFor('2026-11', 'compare', '2026-12-03', admin)).toBe('2026-Q4');
    // Tabs without a quarter/year period picker default to the latest completed quarter.
    expect(packagePeriodFor('2026-04-15', 'open', '2026-04-15', admin)).toBe('2026-Q1');
    expect(packagePeriodFor('2026-02', 'bookings', '2026-04-15', admin)).toBe('2026-Q1');
  });

  it('builds safe ASCII download filenames', () => {
    expect(packageDownloadFileName('Voorbeeld Holding B.V.', '2026-Q1')).toBe(
      'finance-package-voorbeeld-holding-b-v-2026-Q1.zip',
    );
    expect(packageDownloadFileName('Café & Co', '2026')).toBe('finance-package-cafe-co-2026.zip');
    expect(packageDownloadFileName('   ', '2026-Q2')).toBe('finance-package-business-2026-Q2.zip');
  });

  it('streams chunks directly into a File System Access picker sink without buffering', async () => {
    const written: Uint8Array[] = [];
    const close = vi.fn(async () => undefined);
    const abort = vi.fn(async () => undefined);
    const showSaveFilePicker = vi.fn(async () => ({
      createWritable: async () => ({
        write: async (chunk: Uint8Array) => {
          written.push(chunk);
        },
        close,
        abort,
      }),
      getFile: async () => new File([], 'pkg.zip'),
    }));

    const fakeWin = { showSaveFilePicker } as unknown as Window;
    const sink = await openPackageSink('picker', 'pkg-2026-Q1.zip', 'Period package', fakeWin);
    await sink.write(new Uint8Array([0x50, 0x4b]));
    await sink.write(new Uint8Array([0x05, 0x06]));
    await sink.close();

    expect(showSaveFilePicker).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedName: 'pkg-2026-Q1.zip' }),
    );
    expect(written.map((c) => [...c])).toEqual([
      [0x50, 0x4b],
      [0x05, 0x06],
    ]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(abort).not.toHaveBeenCalled();
  });
});

async function findReportBody(): Promise<HTMLElement> {
  let el: HTMLElement | null = null;
  await waitFor(() => {
    el = document.querySelector<HTMLElement>('[data-finance-report]');
    expect(el).not.toBeNull();
  });
  if (!el) throw new Error('missing report body');
  return el;
}

describe('ReportsTab period package menu', () => {
  it('shows Period package beside Export as CSV at minor 46, tracks the period picker, and streams ZIP', async () => {
    const user = userEvent.setup();
    const saveSpy = vi.spyOn(saveBlobMod, 'saveBlob').mockImplementation(() => undefined);
    const services = withProtocolMinor(fixtureServices({ finance: 'seeded' }), FINANCE_PERIOD_PACKAGE_MINOR);
    const openSpy = vi.spyOn(services.client.session, 'openResource');

    renderApp(`/finance/reports?admin=${HOLD}`, services);

    // Wait for Profit and loss report to load and open the Reports `⋯` export menu.
    const reportBody = await findReportBody();
    const moreBtn = await within(reportBody).findByRole('button', { name: /more/i });
    await user.click(moreBtn);

    expect(within(reportBody).getByRole('menuitem', { name: /export as csv/i })).toBeTruthy();
    const pkgItem = within(reportBody).getByRole('menuitem', { name: /period package.*2026/i });
    expect(pkgItem.getAttribute('data-export-package')).toBe('2026');

    // Close menu, switch Reports' period picker to Q1 2026, and reopen `⋯`.
    await user.click(moreBtn);
    const periodSelect = within(reportBody).getByRole('combobox', { name: /period/i });
    await user.selectOptions(periodSelect, '2026-Q1');
    await user.click(moreBtn);

    const q1Item = within(reportBody).getByRole('menuitem', { name: /period package.*q1 2026/i });
    expect(q1Item.getAttribute('data-export-package')).toBe('2026-Q1');

    // Trigger streamed download and verify exact export stream request + saved ZIP blob.
    await user.click(q1Item);
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1));

    expect(openSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'export',
        op: 'finance.exportsPackage',
        input: {
          params: { burrow: 'burrow-hq' },
          query: { administrationId: HOLD, period: '2026-Q1' },
        },
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    const firstCall = saveSpy.mock.calls[0];
    if (!firstCall) throw new Error('expected saveBlob call');
    const [savedBlob, savedName] = firstCall;
    expect(savedName).toContain('2026-Q1.zip');
    expect(savedBlob.type).toBe('application/zip');
    expect(savedBlob.size).toBeGreaterThan(0);
  });

  it('hides Period package below minor 46 while keeping Export as CSV', async () => {
    const user = userEvent.setup();
    const services = withProtocolMinor(fixtureServices({ finance: 'seeded' }), FINANCE_ANSWERS_MINOR);
    renderApp(`/finance/reports?admin=${HOLD}`, services);

    const reportBody = await findReportBody();
    const moreBtn = await within(reportBody).findByRole('button', { name: /more/i });
    await user.click(moreBtn);

    expect(within(reportBody).getByRole('menuitem', { name: /export as csv/i })).toBeTruthy();
    expect(within(reportBody).queryByRole('menuitem', { name: /period package/i })).toBeNull();
  });

  it('shows busy status with Cancel while streaming, aborts cleanly, and shows error on failure', async () => {
    const user = userEvent.setup();
    vi.spyOn(saveBlobMod, 'saveBlob').mockImplementation(() => undefined);
    const services = withProtocolMinor(fixtureServices({ finance: 'seeded' }), FINANCE_PERIOD_PACKAGE_MINOR);

    // 1. Hold stream open so the busy status bar and Cancel button appear, then cancel.
    let cancelSignal: AbortSignal | undefined;
    const openSpy = vi
      .spyOn(services.client.session, 'openResource')
      .mockImplementationOnce(async (_ref, opts) => {
        cancelSignal = opts?.signal;
        return {
          meta: {
            contentType: 'application/zip',
            size: null,
            name: 'finance-package-holding-2026.zip',
            sha256: null,
          },
          chunks: (async function* () {
            yield new Uint8Array([0x50, 0x4b]);
            await new Promise<void>((_, reject) => {
              opts?.signal?.addEventListener('abort', () => {
                const err = new Error('aborted');
                err.name = 'AbortError';
                reject(err);
              });
            });
          })(),
          summary: () => null,
          cancel: () => undefined,
        };
      });

    renderApp(`/finance/reports?admin=${HOLD}`, services);
    const reportBody = await findReportBody();
    const moreBtn = await within(reportBody).findByRole('button', { name: /more/i });
    await user.click(moreBtn);
    await user.click(within(reportBody).getByRole('menuitem', { name: /period package/i }));

    const status = await within(reportBody).findByRole('status');
    expect(status.hasAttribute('data-package-busy')).toBe(true);
    await user.click(within(reportBody).getByRole('button', { name: /cancel/i }));

    await waitFor(() => expect(within(reportBody).queryByRole('status')).toBeNull());
    expect(cancelSignal?.aborted).toBe(true);
    expect(reportBody.querySelector('[data-package-error]')).toBeNull();

    // 2. Failing stream shows error banner without leaving busy state stuck.
    openSpy.mockRejectedValueOnce(new Error('stream_reset'));
    await user.click(moreBtn);
    await user.click(within(reportBody).getByRole('menuitem', { name: /period package/i }));

    await waitFor(() => expect(reportBody.querySelector('[data-package-error]')).not.toBeNull());
    expect(within(reportBody).queryByRole('status')).toBeNull();
  });

  it('renders Dutch copy when the locale is nl-NL', async () => {
    sessionStorage.setItem(LOCALE_OVERRIDE_KEY, 'nl-NL');
    const user = userEvent.setup();
    const services = withProtocolMinor(fixtureServices({ finance: 'seeded' }), FINANCE_PERIOD_PACKAGE_MINOR);
    renderApp(`/finance/reports?admin=${HOLD}`, services);

    const reportBody = await findReportBody();
    const moreBtn = await within(reportBody).findByRole('button', { name: /meer/i });
    await user.click(moreBtn);
    expect(within(reportBody).getByRole('menuitem', { name: /periodepakket/i })).toBeTruthy();
  });
});
