/**
 * The Pixel's apps with what each uses now (memory, processor, storage), read on the phone and kept only in this
 * view. An app the owner installed can be updated from a signed APK (Repair and updates); Link Gateway is named, never
 * by its package. Unknown readings stay unknown, never zero.
 */

import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../../components/Button';
import { Icon } from '../../../components/Icon';
import { SegmentedControl } from '../../../components/SegmentedControl';
import { useWebI18n } from '../../../i18n/provider';
import { Badge, ErrorNote, Facts, PrivateTag, ToolHead, Working } from './bits';
import type { PixelAppEntry, PixelAppFilter, PixelAppInventoryResult, PixelAppSortBy } from './maintenance';
import { sizeOf } from './model';
import styles from './Pixel.module.css';
import type { ToolProps } from './toolProps';
import { useReadOnOpen } from './usePixelSession';

const SORTS = {
  memory: 'px.apps.sortMemory',
  storage: 'px.apps.sortStorage',
  cpu: 'px.apps.sortCpu',
  name: 'px.apps.sortName',
} as const satisfies Record<PixelAppSortBy, string>;

export function AppsTool({ ctl, go }: ToolProps) {
  const { t, tag } = useWebI18n();
  const [filter, setFilter] = useState<PixelAppFilter>('user');
  const [sortBy, setSortBy] = useState<PixelAppSortBy>('memory');
  const [result, setResult] = useState<PixelAppInventoryResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const busy = ctl.task?.kind === 'apps';

  const load = async (f: PixelAppFilter, s: PixelAppSortBy) => {
    setError(null);
    try {
      const r = await ctl.run('apps', (session, signal) =>
        session.maintenance.listApps({ filter: f, sortBy: s, limit: 200, includeResources: true, signal }),
      );
      setResult(r);
    } catch (e) {
      setError(e);
    }
  };

  const waiting = useReadOnOpen(ctl, 'apps', () => void load(filter, sortBy));

  const pick = (f: PixelAppFilter, s: PixelAppSortBy) => {
    setFilter(f);
    setSortBy(s);
    if (!ctl.task) void load(f, s);
  };

  const sys = result?.system ?? null;
  const pct = (v: number | null | undefined) => (typeof v === 'number' ? `${Math.round(v)} %` : null);
  const mb = (v: number | null | undefined) => (typeof v === 'number' ? sizeOf(v * 1024 * 1024, tag) : null);

  return (
    <section className={styles.tool} aria-labelledby="px-apps-title" data-private="">
      <ToolHead id="px-apps-title" title={t('px.apps.title')} meta={<PrivateTag />}>
        <Button
          size="sm"
          iconStart={<Icon icon={RefreshCw} size={14} />}
          onClick={() => void load(filter, sortBy)}
          disabled={!!ctl.task}
        >
          {t('px.readAgain')}
        </Button>
      </ToolHead>
      <div className={styles.toolbar}>
        <SegmentedControl<PixelAppFilter>
          label={t('px.apps.which')}
          size="sm"
          value={filter}
          onChange={(f) => pick(f, sortBy)}
          options={[
            { value: 'user', label: t('px.apps.user') },
            { value: 'system', label: t('px.apps.system') },
            { value: 'all', label: t('px.apps.all') },
          ]}
          disabled={!!ctl.task}
        />
        <label className={styles.selectLabel}>
          <span>{t('px.apps.sort')}</span>
          <select
            className={styles.select}
            value={sortBy}
            onChange={(e) => pick(filter, e.target.value as PixelAppSortBy)}
            disabled={!!ctl.task}
          >
            {(Object.keys(SORTS) as PixelAppSortBy[]).map((s) => (
              <option key={s} value={s}>
                {t(SORTS[s])}
              </option>
            ))}
          </select>
        </label>
      </div>
      {busy || (waiting && !result) ? <Working>{t('px.apps.reading')}</Working> : null}
      <ErrorNote error={error} />
      {result ? (
        <>
          <Facts
            label={t('px.apps.now')}
            items={[
              {
                key: 'mem',
                label: t('px.apps.memory'),
                value:
                  sys?.memoryAvailableMb != null && sys.memoryTotalMb != null
                    ? t('px.apps.freeOf', {
                        free: mb(sys.memoryAvailableMb) ?? '',
                        total: mb(sys.memoryTotalMb) ?? '',
                      })
                    : null,
              },
              {
                key: 'storage',
                label: t('px.apps.storage'),
                value:
                  sys?.storageFreeMb != null && sys.storageTotalMb != null
                    ? t('px.apps.freeOf', {
                        free: mb(sys.storageFreeMb) ?? '',
                        total: mb(sys.storageTotalMb) ?? '',
                      })
                    : null,
                tone: sys?.lowStorage ? 'warn' : undefined,
              },
              { key: 'cpu', label: t('px.apps.cpu'), value: pct(sys?.cpuUsagePercent) },
            ]}
          />
          {result.apps.length ? (
            <ul className={styles.appList}>
              <li className={styles.appHead} aria-hidden="true">
                <span>{t('px.apps.app')}</span>
                <span>{t('px.apps.memory')}</span>
                <span>{t('px.apps.cpu')}</span>
                <span>{t('px.apps.storage')}</span>
                <span />
              </li>
              {result.apps.map((a) => (
                <AppRow key={a.packageName} app={a} onUpdate={() => go('packages', a.packageName)} />
              ))}
            </ul>
          ) : (
            <p className={styles.quiet}>{t('px.apps.none')}</p>
          )}
          {result.truncated ? (
            <p className={styles.quiet}>
              {t('px.apps.shown', { shown: result.apps.length, total: result.totalMatched })}
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function AppRow({ app, onUpdate }: { app: PixelAppEntry; onUpdate: () => void }) {
  const { t, tag, locale } = useWebI18n();
  const mem = app.memoryPssKb != null ? sizeOf(app.memoryPssKb * 1024, tag) : null;
  const cpu =
    app.cpuPercent != null
      ? `${app.cpuPercent.toLocaleString(locale, { maximumFractionDigits: 1 })} %`
      : null;
  const storage = sizeOf(app.storageBytes, tag);
  const dash = <span className={styles.unknown}>—</span>;
  // Only an app the owner installed may be updated here; Link Gateway has its own repair.
  const updatable = app.category === 'user' && !app.isLinkGateway;
  return (
    <li className={styles.appRow}>
      <div className={styles.appName}>
        {app.isLinkGateway ? <b>{t('px.apps.gateway')}</b> : <b className={styles.mono}>{app.packageName}</b>}
        <small>
          {app.versionName ?? t('px.unknown')}
          {app.stopped ? <Badge tone="mut">{t('px.apps.stopped')}</Badge> : null}
          {app.enabled === false ? <Badge tone="warn">{t('px.apps.disabled')}</Badge> : null}
          {app.suspended ? <Badge tone="warn">{t('px.apps.suspended')}</Badge> : null}
        </small>
      </div>
      <span className={styles.appMetric} data-label={t('px.apps.memory')}>
        {mem ?? dash}
      </span>
      <span className={styles.appMetric} data-label={t('px.apps.cpu')}>
        {cpu ?? dash}
      </span>
      <span className={styles.appMetric} data-label={t('px.apps.storage')}>
        {storage ?? dash}
      </span>
      <span className={styles.appAct}>
        {updatable ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={onUpdate}
            aria-label={t('px.apps.updateApp', { app: app.packageName })}
          >
            {t('px.apps.update')}
          </Button>
        ) : null}
      </span>
    </li>
  );
}
