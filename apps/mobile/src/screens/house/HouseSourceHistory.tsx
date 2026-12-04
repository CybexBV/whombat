import { formatHouseTime } from '@whombat/client/house';
import { houseHistoryImportsSummary } from '@whombat/client/house-history';
import type { HouseHistoryImportJobView } from '@whombat/core';
import { View } from 'react-native';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { HOUSE_HISTORY_STOP_KEY } from './HouseCapabilityHistoryChart';

function intlLocale(locale: string): string {
  return locale.startsWith('nl') ? 'nl-NL' : 'en-GB';
}

/** A count of hours with its thousands marked (`52,560`, `52.560`). */
function numberIn(value: number, locale: string): string {
  return new Intl.NumberFormat(intlLocale(locale)).format(value);
}

/** Today's clock time, else the day it finished (an import can be months old). */
function whenDone(iso: string, locale: string): string {
  const at = new Date(iso);
  if (at.toDateString() === new Date().toDateString()) return formatHouseTime(iso, { locale });
  return new Intl.DateTimeFormat(intlLocale(locale), {
    day: 'numeric',
    month: 'short',
  }).format(at);
}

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
  const { t, tp } = useMobileT();
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const summary = houseHistoryImportsSummary(jobs, sourceId);
  if (!summary) return null;
  const line =
    summary.kind === 'running'
      ? tp('houseHistory.sourceRunning', summary.sensorCount, { done: summary.sensorsDone })
      : summary.kind === 'done'
        ? tp('houseHistory.sourceDone', summary.importedHours, {
            count: numberIn(summary.importedHours, rawLocale ?? 'en'),
            when: summary.at ? whenDone(summary.at, rawLocale ?? 'en') : '',
          })
        : t(summary.reason ? HOUSE_HISTORY_STOP_KEY[summary.reason] : 'houseHistory.importFailed');
  return (
    <View style={{ paddingVertical: 10, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
      <Text size={15} weight={600}>
        {t('houseHistory.sourceRow')}
      </Text>
      <Text size={12.5} color={summary.kind === 'failed' ? theme.colors.warnText : theme.colors.mut}>
        {line}
      </Text>
    </View>
  );
}
