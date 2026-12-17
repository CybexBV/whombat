import { type DashWidgetSection, dashLayoutWords } from '@whombat/client/home-box-app';
import { useDashboardClock } from '@whombat/client/home-box-app/react';
import { Clock } from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import s from './DashboardClock.module.css';
import d from './DashboardRooms.module.css';
import type { DashCtx } from './dashboardSections';

export function DashboardClock({
  widget,
  ctx,
}: {
  widget: Extract<DashWidgetSection, { kind: 'clock' }>;
  ctx: DashCtx;
}) {
  const { date, time, period, toggle } = useDashboardClock(ctx.o, widget.hour12);
  return (
    <button
      type="button"
      className={cx(d.scene, d.art, s.clock)}
      data-dash-widget="clock"
      data-dashboard-lights={Math.min(2, ctx.homeLights?.on ?? 0)}
      onClick={toggle}
      title={dashLayoutWords(ctx.o.locale).clock}
    >
      {widget.title ? <span>{widget.title}</span> : null}
      <time>
        {time}
        {period ? <span> {period}</span> : null}
      </time>
      <span className={s.date}>{date}</span>
      <span className={s.icon}>
        <Icon icon={Clock} size={18} />
      </span>
    </button>
  );
}
