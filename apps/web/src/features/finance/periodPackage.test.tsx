/**
 * Web unit and component tests for Finance's period package for the accountant (`FINANCE_PERIOD_PACKAGE_MINOR`):
 * - Period resolution (`packagePeriodFor`), file naming (`packageDownloadFileName`), and streaming sinks
 *   (`openPackageSink`: File System Access API picker, OPFS with its copy removed, memory up to a limit);
 * - Reports tab `⋯` export menu: shows `Period package (<first day> – <last day>)` beside `Export as CSV` from the
 *   package's minor, follows the Reports period picker, stays hidden below it, and names a fiscal year's own days;
 * - Streaming download through `session.openResource({ kind: 'export', op: 'finance.exportsPackage' })`,
 *   in-flight busy status (naming the period being downloaded) + Cancel abort without error, one download at a time,
 *   the sink aborted and never saved when the stream can't open or ends without its summary, and Dutch labels.
 */
import { waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceAdministration } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_ANSWERS_MINOR, FINANCE_PERIOD_PACKAGE_MINOR } from '@whombat/protocol/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { LOCALE_OVERRIDE_KEY } from '../../app/theme/noFlash';
import * as saveBlobMod from '../../lib/saveBlob';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';
import * as periodPackageMod from './periodPackage';
import {
  MEMORY_PACKAGE_MAX_BYTES,
  openPackageSink,
  PackageTooLargeForBrowser,
  packageDownloadFileName,
  packagePeriodFor,
  packageRange,
  sweepPackageCopies,
} from './periodPackage';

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

  it('covers a quarter by the calendar and a year as the fiscal year', () => {
    expect(packageRange('2026-Q1', 7)).toEqual({ from: '2026-01-01', to: '2026-03-31' });
    expect(packageRange('2026', 1)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(packageRange('2026', 7)).toEqual({ from: '2026-07-01', to: '2027-06-30' });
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

  it('holds at most MEMORY_PACKAGE_MAX_BYTES in memory, with its own error past that', async () => {
    const sink = await openPackageSink('memory', 'pkg.zip', 'Period package', window);
    await sink.write(new Uint8Array([0x50, 0x4b]));
    // A chunk as large as the limit, without allocating it: only its length is counted before it is kept.
    const huge = {
      byteLength: MEMORY_PACKAGE_MAX_BYTES,
      slice: () => new Uint8Array(0),
    } as unknown as Uint8Array;
    expect(() => sink.write(huge)).toThrow(PackageTooLargeForBrowser);
  });

  it('removes the private storage copy after the save, on abort, and when an old one was left', async () => {
    vi.spyOn(saveBlobMod, 'saveBlob').mockImplementation(() => undefined);
    const files = new Map<string, Uint8Array[]>();
    const now = Date.now();
    files.set(`whombat-finance-package-${now - 2 * 3_600_000}.zip`, []);
    files.set(`whombat-finance-package-${now - 60_000}-other.zip`, []);
    files.set('someone-else.zip', []);
    const dir = {
      getFileHandle: async (name: string) => {
        files.set(name, []);
        return {
          createWritable: async () => ({
            write: async (c: Uint8Array) => void files.get(name)?.push(c),
            close: async () => undefined,
            abort: async () => undefined,
          }),
          getFile: async () => new File((files.get(name) ?? []) as BlobPart[], name),
        };
      },
      removeEntry: async (name: string) => void files.delete(name),
      keys: async function* () {
        yield* [...files.keys()];
      },
    };
    const later: (() => void)[] = [];
    const fakeWin = {
      navigator: { storage: { getDirectory: async () => dir } },
      document,
      setTimeout: (fn: () => void) => later.push(fn),
    } as unknown as Window;

    const saved = await openPackageSink('private', 'pkg.zip', 'Period package', fakeWin);
    // The copy a closed tab left an hour ago is gone; another tab's fresh one and other files stay.
    expect([...files.keys()].filter((k) => k.includes(`${now - 2 * 3_600_000}`))).toEqual([]);
    expect(files.has(`whombat-finance-package-${now - 60_000}-other.zip`)).toBe(true);
    expect(files.has('someone-else.zip')).toBe(true);
    await saved.write(new Uint8Array([1, 2]));
    const ours = [...files.keys()].filter((k) => !k.includes('other') && k !== 'someone-else.zip');
    expect(ours).toHaveLength(1);
    await saved.close();
    expect(saveBlobMod.saveBlob).toHaveBeenCalledTimes(1);
    expect(later).toHaveLength(1);
    for (const fn of later) fn();
    await waitFor(() => expect(files.has(ours[0] ?? '')).toBe(false));

    const dropped = await openPackageSink('private', 'pkg.zip', 'Period package', fakeWin);
    const before = files.size;
    await dropped.abort();
    expect(files.size).toBe(before - 1);

    await sweepPackageCopies(fakeWin, now + 2 * 3_600_000);
    expect([...files.keys()]).toEqual(['someone-else.zip']);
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
  it('shows Period package beside Export as CSV from its minor, tracks the period picker, and streams ZIP', async () => {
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
    const pkgItem = within(reportBody).getByRole('menuitem', {
      name: /period package \(1 jan – 31 dec 2026\)/i,
    });
    expect(pkgItem.getAttribute('data-export-package')).toBe('2026');

    // Close menu, switch Reports' period picker to Q1 2026, and reopen `⋯`.
    await user.click(moreBtn);
    const periodSelect = within(reportBody).getByRole('combobox', { name: /period/i });
    await user.selectOptions(periodSelect, '2026-Q1');
    await user.click(moreBtn);

    const q1Item = within(reportBody).getByRole('menuitem', {
      name: /period package \(1 jan – 31 mar 2026\)/i,
    });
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

  it('hides Period package below its minor while keeping Export as CSV', async () => {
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

  it('aborts the sink and never saves when the stream can’t open or ends without its summary', async () => {
    const user = userEvent.setup();
    const sink = { write: vi.fn(), close: vi.fn(), abort: vi.fn() };
    vi.spyOn(periodPackageMod, 'openPackageSink').mockResolvedValue(sink);
    const services = withProtocolMinor(fixtureServices({ finance: 'seeded' }), FINANCE_PERIOD_PACKAGE_MINOR);
    const openSpy = vi.spyOn(services.client.session, 'openResource');
    renderApp(`/finance/reports?admin=${HOLD}`, services);
    const reportBody = await findReportBody();
    const moreBtn = await within(reportBody).findByRole('button', { name: /more/i });

    openSpy.mockRejectedValueOnce(new Error('offline'));
    await user.click(moreBtn);
    await user.click(within(reportBody).getByRole('menuitem', { name: /period package/i }));
    await waitFor(() => expect(sink.abort).toHaveBeenCalledTimes(1));
    expect(sink.close).not.toHaveBeenCalled();
    await waitFor(() => expect(reportBody.querySelector('[data-package-error="failed"]')).not.toBeNull());

    openSpy.mockResolvedValueOnce({
      meta: { contentType: 'application/zip', size: null, name: 'pkg.zip', sha256: null },
      chunks: (async function* () {
        yield new Uint8Array([0x50, 0x4b]);
      })(),
      summary: () => null,
      cancel: () => undefined,
    });
    await user.click(moreBtn);
    await user.click(within(reportBody).getByRole('menuitem', { name: /period package/i }));
    await waitFor(() => expect(sink.abort).toHaveBeenCalledTimes(2));
    expect(sink.write).toHaveBeenCalledTimes(1);
    expect(sink.close).not.toHaveBeenCalled();
  });

  it('starts one download at a time and names the period it downloads', async () => {
    const user = userEvent.setup();
    let openSink: (s: { write: () => void; close: () => void; abort: () => void }) => void = () => {};
    const sinkSpy = vi
      .spyOn(periodPackageMod, 'openPackageSink')
      .mockImplementation(() => new Promise((resolve) => (openSink = resolve)));
    const services = withProtocolMinor(fixtureServices({ finance: 'seeded' }), FINANCE_PERIOD_PACKAGE_MINOR);
    vi.spyOn(services.client.session, 'openResource').mockImplementation(async (_ref, opts) => ({
      meta: { contentType: 'application/zip', size: null, name: 'pkg.zip', sha256: null },
      chunks: (async function* () {
        await new Promise<void>((_, reject) =>
          opts?.signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('x'), { name: 'AbortError' })),
          ),
        );
      })(),
      summary: () => null,
      cancel: () => undefined,
    }));
    renderApp(`/finance/reports?admin=${HOLD}`, services);
    const reportBody = await findReportBody();
    const moreBtn = await within(reportBody).findByRole('button', { name: /more/i });
    const periodSelect = within(reportBody).getByRole('combobox', { name: /period/i });
    await user.selectOptions(periodSelect, '2026-Q1');

    // The save dialog is still open: a second click starts nothing.
    await user.click(moreBtn);
    await user.click(within(reportBody).getByRole('menuitem', { name: /period package/i }));
    await user.click(moreBtn);
    await user.click(within(reportBody).getByRole('menuitem', { name: /period package/i }));
    expect(sinkSpy).toHaveBeenCalledTimes(1);

    openSink({ write: () => undefined, close: () => undefined, abort: () => undefined });
    const busy = () => reportBody.querySelector('[data-package-busy]');
    await waitFor(() => expect(busy()?.getAttribute('data-package-busy')).toBe('2026-Q1'));
    // Moving the picker on doesn't change what the status says is downloading.
    await user.selectOptions(periodSelect, '2026');
    expect(busy()?.getAttribute('data-package-busy')).toBe('2026-Q1');
    expect(busy()?.textContent).toMatch(/1 jan – 31 mar 2026/i);
    await user.click(within(reportBody).getByRole('button', { name: /cancel/i }));
    await waitFor(() => expect(busy()).toBeNull());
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

  it('lets an annual VAT filer pick and export a past quarter in Reports', async () => {
    const user = userEvent.setup();
    const saveSpy = vi.spyOn(saveBlobMod, 'saveBlob').mockImplementation(() => undefined);
    const services = withProtocolMinor(fixtureServices({ finance: 'seeded' }), FINANCE_PERIOD_PACKAGE_MINOR);
    const origCall = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      const res = await origCall(ep, input, options);
      if (ep.id === api.finance.administrationsList.id && res.status === 200) {
        const body = res.body as { administrations: FinanceAdministration[] };
        return {
          ...res,
          body: {
            ...body,
            administrations: body.administrations.map((a) =>
              a.id === HOLD ? { ...a, vatPeriod: 'year' as const } : a,
            ),
          },
        };
      }
      return res;
    });
    const openSpy = vi.spyOn(services.client.session, 'openResource');

    renderApp(`/finance/reports?admin=${HOLD}`, services);
    const reportBody = await findReportBody();
    const periodSelect = await within(reportBody).findByRole('combobox', { name: /period/i });
    // Even in December, an annual filer can pick an older quarter such as Q1 2026 alongside the year.
    await user.selectOptions(periodSelect, '2026-Q1');
    const moreBtn = within(reportBody).getByRole('button', { name: /more/i });
    await user.click(moreBtn);
    const q1Item = within(reportBody).getByRole('menuitem', {
      name: /period package \(1 jan – 31 mar 2026\)/i,
    });
    expect(q1Item.getAttribute('data-export-package')).toBe('2026-Q1');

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
      expect.any(Object),
    );
  });

  it('names the days a fiscal year starting in July covers, for an annual filer', async () => {
    const user = userEvent.setup();
    const services = withProtocolMinor(fixtureServices({ finance: 'seeded' }), FINANCE_PERIOD_PACKAGE_MINOR);
    const origCall = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      const res = await origCall(ep, input, options);
      if (ep.id === api.finance.administrationsList.id && res.status === 200) {
        const body = res.body as { administrations: FinanceAdministration[] };
        return {
          ...res,
          body: {
            ...body,
            administrations: body.administrations.map((a) =>
              a.id === HOLD ? { ...a, vatPeriod: 'year' as const, fiscalYearStartMonth: 7 } : a,
            ),
          },
        };
      }
      return res;
    });

    renderApp(`/finance/reports?admin=${HOLD}`, services);
    const reportBody = await findReportBody();
    const moreBtn = await within(reportBody).findByRole('button', { name: /more/i });
    await user.click(moreBtn);
    // In September 2026 this fiscal year is July 2026 to June 2027: the package says so, not “2026”.
    const yearItem = within(reportBody).getByRole('menuitem', {
      name: /period package \(1 jul 2026 – 30 jun 2027\)/i,
    });
    expect(yearItem.getAttribute('data-export-package')).toBe('2026');

    await user.click(moreBtn);
    await user.selectOptions(within(reportBody).getByRole('combobox', { name: /period/i }), '2026-Q1');
    await user.click(moreBtn);
    const q1Item = within(reportBody).getByRole('menuitem', {
      name: /period package \(1 jan – 31 mar 2026\)/i,
    });
    expect(q1Item.getAttribute('data-export-package')).toBe('2026-Q1');
  });

  it('aborts the sink and never starts the download if Reports unmounts while openPackageSink is pending', async () => {
    const user = userEvent.setup();
    let resolveSink: (s: { write: () => void; close: () => void; abort: () => void }) => void = () => {};
    vi.spyOn(periodPackageMod, 'openPackageSink').mockImplementation(
      () => new Promise((resolve) => (resolveSink = resolve)),
    );
    const services = withProtocolMinor(fixtureServices({ finance: 'seeded' }), FINANCE_PERIOD_PACKAGE_MINOR);
    const openSpy = vi.spyOn(services.client.session, 'openResource');
    const view = renderApp(`/finance/reports?admin=${HOLD}`, services);

    const reportBody = await findReportBody();
    const moreBtn = await within(reportBody).findByRole('button', { name: /more/i });
    await user.click(moreBtn);
    await user.click(within(reportBody).getByRole('menuitem', { name: /period package/i }));

    // Leave Reports before the async OPFS sink opens.
    view.unmount();
    const sink = { write: vi.fn(), close: vi.fn(), abort: vi.fn() };
    resolveSink(sink);

    await waitFor(() => expect(sink.abort).toHaveBeenCalledTimes(1));
    expect(sink.close).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });
});
