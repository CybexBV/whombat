/**
 * A person's own quiet hours on a Home box, on the web (Home API 2.30): a daily window in their own time zone during
 * which ordinary incident alerts wait. Turning it on offers ten at night until seven in this browser's time zone; the
 * times are saved when the person leaves a field, once both make a window, and a time zone the Home box doesn't know
 * is named plainly. Only the person reads or sets it.
 */
import {
  fillWords,
  HOME_QUIET_START,
  homeAlertsWords,
  homeDeviceTimeZone,
  homeQuietFailedText,
  homeQuietInput,
  homeQuietLine,
  homeQuietProblem,
  type NotifyQuietHours,
} from '@whombat/client/home-box-app';
import { useHomeNotifySettingsSet } from '@whombat/client/home-box-app/react';
import { useEffect, useId, useMemo, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Input } from '../../components/Input';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { useWebI18n } from '../../i18n/provider';
import hb from '../homeBox/HomeBox.module.css';
import type { HomeBoxHere } from './context';
import q from './HomeQuietHours.module.css';

export function HomeQuietHoursRows({
  here,
  home,
  quiet,
}: {
  here: HomeBoxHere;
  home: string;
  quiet: NotifyQuietHours | null;
}) {
  const { tag } = useWebI18n();
  const w = useMemo(() => homeAlertsWords(tag).quiet, [tag]);
  const toast = useToast();
  const ids = useId();
  const set = useHomeNotifySettingsSet(here.app);
  const [draft, setDraft] = useState({ from: quiet?.from ?? '', to: quiet?.to ?? '' });
  useEffect(() => setDraft({ from: quiet?.from ?? '', to: quiet?.to ?? '' }), [quiet?.from, quiet?.to]);
  const deviceZone = useMemo(() => homeDeviceTimeZone(), []);
  const connected = here.state.phase === 'open';
  const problem = quiet ? homeQuietProblem(draft) : null;

  const save = (next: NotifyQuietHours | null) =>
    set.mutate(
      { quiet: next },
      {
        onError: (error) =>
          toast.show(homeQuietFailedText(error, { home, timeZone: next?.timeZone ?? null }, { locale: tag })),
      },
    );
  const saveDraft = () => {
    if (!quiet) return;
    const next = homeQuietInput({ ...draft, timeZone: quiet.timeZone });
    if (next && (next.from !== quiet.from || next.to !== quiet.to)) save(next);
  };

  return (
    <>
      <div className={cx(hb.row, hb.switchRow)} data-home-notify-row="quiet">
        <dt id={`${ids}-quiet`} className={hb.rowLabel}>
          {w.title}
        </dt>
        <dd className={hb.rowText}>
          {w.line} <span data-home-quiet-line="">{homeQuietLine(quiet, { locale: tag })}</span>
        </dd>
        <Toggle
          checked={quiet !== null}
          disabled={!connected || set.isPending}
          aria-labelledby={`${ids}-quiet`}
          onCheckedChange={(on) => save(on ? { ...HOME_QUIET_START, timeZone: deviceZone } : null)}
          data-home-notify-setting="quiet"
        />
      </div>
      {quiet ? (
        <div className={hb.row} data-home-notify-row="quiet-window">
          <dt className={hb.rowLabel}>
            <span className={q.hidden}>{w.title}</span>
          </dt>
          <dd className={cx(hb.rowText, q.window)}>
            <span className={q.times}>
              <span className={q.field}>
                <label htmlFor={`${ids}-from`}>{w.from}</label>
                <Input
                  id={`${ids}-from`}
                  type="time"
                  value={draft.from}
                  invalid={problem !== null}
                  disabled={!connected}
                  onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))}
                  onBlur={saveDraft}
                  aria-describedby={problem ? `${ids}-problem` : undefined}
                  data-home-quiet-from=""
                />
              </span>
              <span className={q.field}>
                <label htmlFor={`${ids}-to`}>{w.to}</label>
                <Input
                  id={`${ids}-to`}
                  type="time"
                  value={draft.to}
                  invalid={problem !== null}
                  disabled={!connected}
                  onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))}
                  onBlur={saveDraft}
                  aria-describedby={problem ? `${ids}-problem` : undefined}
                  data-home-quiet-to=""
                />
              </span>
            </span>
            {problem ? (
              <span
                id={`${ids}-problem`}
                className={q.problem}
                role="alert"
                data-home-quiet-problem={problem}
              >
                {problem === 'same' ? w.same : w.badTime}
              </span>
            ) : null}
            <span className={q.zone} data-home-quiet-zone="">
              {fillWords(w.zone, { zone: quiet.timeZone })}
              {deviceZone !== quiet.timeZone ? (
                <Button
                  size="sm"
                  disabled={!connected || set.isPending}
                  onClick={() => save({ ...quiet, timeZone: deviceZone })}
                  data-home-quiet-use-here=""
                >
                  {w.useHere}
                </Button>
              ) : null}
            </span>
          </dd>
        </div>
      ) : null}
    </>
  );
}
