/**
 * Chart swatch colour resolver shared by server charts (`managed/HostCharts.tsx`) and Home charts
 * (`screens/homeBox/HomeChart.tsx`, `EnergyPeriod.tsx`).
 */
import type { HostSwatch } from '../data/hostStatus';
import type { useTheme } from '../theme/theme';

type Theme = ReturnType<typeof useTheme>;

/** A swatch's colour in this theme: a chart colour, or the warning, serious or muted ink; none is muted. */
export function swatchColor(theme: Theme, swatch: HostSwatch): string {
  switch (swatch) {
    case 'warn':
      return theme.colors.warn;
    case 'bad':
      return theme.colors.bad;
    case 'mut':
    case null:
      return theme.colors.mut;
    default:
      return theme.chart[swatch];
  }
}
