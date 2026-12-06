/**
 * Shared streaming download hook for the accountant's period package (Overview, VAT return and Reports). Opens the
 * browser save dialog straight from the user click, streams chunks without buffering the ZIP in memory, and cleans up
 * stale browser copies.
 */
import { useFinancePeriodPackage } from '@whombat/client/finance/react';
import type { FinanceAdministration, PackagePeriodKey } from '@whombat/core';
import { useEffect, useRef, useState } from 'react';
import type { FinanceFormat } from './format';
import {
  openPackageSink,
  PackageTooLargeForBrowser,
  packageDownloadFileName,
  packageRange,
  packageSaveMethod,
  sweepPackageCopies,
} from './periodPackage';

export interface PackageDownloadState {
  busy: PackagePeriodKey | null;
  failed: 'failed' | 'too_large' | null;
  download: (period: PackagePeriodKey) => Promise<void>;
  abort: () => void;
  datesOf: (period: PackagePeriodKey) => string;
}

export function usePackageDownload(
  burrow: string,
  admin: Pick<FinanceAdministration, 'id' | 'name' | 'fiscalYearStartMonth'> | null,
  fmt: FinanceFormat,
): PackageDownloadState {
  const { t } = fmt;
  const downloadPackage = useFinancePeriodPackage(burrow);
  const [busy, setBusy] = useState<PackagePeriodKey | null>(null);
  const [failed, setFailed] = useState<'failed' | 'too_large' | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const startedRef = useRef(false);

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => void sweepPackageCopies(), []);

  const datesOf = (p: PackagePeriodKey) => {
    const r = packageRange(p, admin?.fiscalYearStartMonth ?? 1);
    const from = r.from.slice(0, 4) === r.to.slice(0, 4) ? fmt.dayShort(r.from) : fmt.day(r.from);
    return `${from} – ${fmt.day(r.to)}`;
  };

  const download = async (target: PackagePeriodKey) => {
    if (!admin || startedRef.current) return;
    startedRef.current = true;
    setFailed(null);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      // The save dialog opens first, straight from the click, as the browser asks.
      let sink: Awaited<ReturnType<typeof openPackageSink>>;
      try {
        sink = await openPackageSink(
          packageSaveMethod(),
          packageDownloadFileName(admin.name, target),
          t('fin.rep.packageFileDescription'),
        );
      } catch (err) {
        if (!ac.signal.aborted && (err as { name?: string })?.name !== 'AbortError') setFailed('failed');
        return;
      }
      if (ac.signal.aborted) {
        await Promise.resolve(sink.abort()).catch(() => {});
        return;
      }
      setBusy(target);
      await downloadPackage({ administrationId: admin.id, period: target }, sink, { signal: ac.signal });
    } catch (err) {
      if (err instanceof PackageTooLargeForBrowser) setFailed('too_large');
      else if (!ac.signal.aborted && (err as { name?: string })?.name !== 'AbortError') setFailed('failed');
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
      startedRef.current = false;
      setBusy(null);
    }
  };

  return {
    busy,
    failed,
    download,
    abort: () => abortRef.current?.abort(),
    datesOf,
  };
}
