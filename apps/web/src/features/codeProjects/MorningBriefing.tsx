/**
 * The morning briefing on All projects: whether the assistant sends the person a private message in Chat each morning,
 * and at which whole hour in their time zone. It only writes when something changed or a decision waits; quiet mornings
 * are skipped. Off at 08:00 until the person turns it on. A button beside the title says how it is set and opens its
 * two settings, which save as they change. A Whombat that can't send one leaves it out, and nothing shows.
 */
import { useSaveProjectMorning } from '@whombat/client/react';
import type { ProjectMorning } from '@whombat/core';
import { ChevronDown, Sunrise } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { ToggleRow } from '../../components/Toggle';
import { hourLabel, isConflict } from './boardModel';
import s from './MorningBriefing.module.css';
import { type PlaceWords, pressFailed } from './parts';

const HOURS = Array.from({ length: 24 }, (_, h) => h);

export function useMorning(burrow: string, morning: ProjectMorning, words: PlaceWords) {
  const { t } = words;
  const toast = useToast();
  const save = useSaveProjectMorning(burrow);
  // What the person set last: shown at once, and the revision the next change names.
  const [current, setCurrent] = useState(morning);
  useEffect(() => {
    setCurrent((c) => (morning.revision >= c.revision ? morning : c));
  }, [morning]);

  const change = async (next: Pick<ProjectMorning, 'enabled' | 'hour'>) => {
    // One change at a time: each names the revision the one before it made.
    if (save.isPending) return;
    const before = current;
    setCurrent({ ...current, ...next });
    try {
      const saved = await save.mutateAsync({ revision: before.revision, ...next });
      setCurrent((c) => (c.revision > saved.revision ? c : saved));
      toast.show(
        saved.enabled ? t('cp.morning.savedOn', { time: hourLabel(saved.hour) }) : t('cp.morning.savedOff'),
      );
    } catch (err) {
      setCurrent((c) => (c.revision > before.revision ? c : before));
      toast.show(isConflict(err) ? t('cp.morning.conflict') : pressFailed(err, t('cp.failed')));
    }
  };
  return { current, change, saving: save.isPending };
}

/** The button beside the title: how the briefing is set, opening its settings. */
export function MorningButton({
  morning,
  open,
  controls,
  words,
  onToggle,
}: {
  morning: ProjectMorning;
  open: boolean;
  controls: string;
  words: PlaceWords;
  onToggle: () => void;
}) {
  const { t } = words;
  return (
    <Button
      size="sm"
      variant="ghost"
      className={cx(s.button, morning.enabled && s.on)}
      aria-expanded={open}
      aria-controls={controls}
      iconStart={<Icon icon={Sunrise} size={15} />}
      iconEnd={<Icon icon={ChevronDown} size={14} className={cx(s.chevron, open && s.chevronOpen)} />}
      onClick={onToggle}
      data-morning={morning.enabled ? 'on' : 'off'}
    >
      {morning.enabled ? t('cp.morning.on', { time: hourLabel(morning.hour) }) : t('cp.morning.off')}
    </Button>
  );
}

/** Its two settings, saved as they change. */
export function MorningPanel({
  id,
  morning,
  saving,
  timeZone,
  words,
  onChange,
  onClose,
}: {
  id: string;
  morning: ProjectMorning;
  saving: boolean;
  timeZone: string;
  words: PlaceWords;
  onChange: (next: Pick<ProjectMorning, 'enabled' | 'hour'>) => void;
  onClose: () => void;
}) {
  const { t } = words;
  const hourId = useId();
  return (
    <section id={id} className={s.panel} aria-label={t('cp.morning.legend')} data-morning-panel="">
      <ToggleRow
        className={s.toggle}
        label={t('cp.morning.enabled')}
        hint={t('cp.morning.hint')}
        checked={morning.enabled}
        onCheckedChange={(enabled) => onChange({ enabled, hour: morning.hour })}
      />
      <div className={s.hourRow}>
        <label htmlFor={hourId} className={s.hourLabel}>
          {t('cp.morning.at')}
        </label>
        <select
          id={hourId}
          className={s.select}
          value={morning.hour}
          disabled={saving}
          onChange={(e) => onChange({ enabled: morning.enabled, hour: Number(e.target.value) })}
        >
          {HOURS.map((h) => (
            <option key={h} value={h}>
              {hourLabel(h)}
            </option>
          ))}
        </select>
        <span className={s.hint}>{t('cp.morning.hoursIn', { timeZone })}</span>
        <span className={s.spacer} />
        <Button size="sm" onClick={onClose}>
          {t('cp.morning.done')}
        </Button>
      </div>
    </section>
  );
}
