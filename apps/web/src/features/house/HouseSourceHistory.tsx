import {
  formatHistoryCount,
  formatImportedAt,
  houseHistoryImportsSummary,
} from '@whombat/client/house-history';
import type { HouseHistoryImportJobView } from '@whombat/core';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import { HOUSE_HISTORY_STOP_KEY } from './HouseCapabilityHistoryChart';

/**
 * The history a Home Assistant source has brought over, as a row under that source in House settings: how far a
 * running import is, why the last one stopped, or how many hours came over. Nothing before the first import.
 */
export function HouseSourceHistoryRow({
  sourceId,
  jobs,
}: {
  sourceId: string;
  jobs: readonly HouseHistoryImportJobView[];
}) {
  const { t, tp, tag } = useWebI18n();
  const summary = houseHistoryImportsSummary(jobs, sourceId);
  if (!summary) return null;
  const locale = tag ?? 'en';
  const hours = (n: number, at: string | null) =>
    tp('houseHistory.sourceDone', n, {
      count: formatHistoryCount(n, locale),
      when: at ? formatImportedAt(at, locale) : '',
    });
  const line =
    summary.kind === 'running'
      ? tp('houseHistory.sourceRunning', summary.sensorCount, { done: summary.sensorsDone })
      : summary.kind === 'done'
        ? hours(summary.importedHours, summary.at)
        : summary.kind === 'partial'
          ? `${hours(summary.importedHours, summary.at)} · ${tp('houseHistory.importMissed', summary.missedSensors)}`
          : summary.kind === 'nothing'
            ? t('houseHistory.sourceNothing')
            : summary.kind === 'upToDate'
              ? t('houseHistory.importUpToDate')
              : t(summary.reason ? HOUSE_HISTORY_STOP_KEY[summary.reason] : 'houseHistory.importFailed');
  return (
    <div className={styles.ctl} data-house-source-history={sourceId}>
      <div className={styles.ctlTx}>
        <b>{t('houseHistory.sourceRow')}</b>
        <small>{line}</small>
      </div>
    </div>
  );
}
