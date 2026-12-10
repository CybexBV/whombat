/**
 * Settings → Voice and devices → BATTERY (Whombat battery-care.md): on a Whombat whose machine has a battery, the
 * level it stops charging at while plugged in — 60 %, 80 % (the box's own) or 100 % — with what that level means under
 * it, and under the card a note when the battery is above the level now (the machine doesn't drain it while plugged in)
 * or stops at another level than the one picked. A machine with only its own battery care has a switch; one with
 * nothing the box can set says so. Nothing on a machine without a battery or a box that keeps no choice.
 *
 * The client's `batteryView` decides what shows and every word is its `BATTERY_TEXT`.
 */
import { type BatteryView, batteryText } from '@whombat/client';
import { useBattery } from '@whombat/client/react';
import { useId } from 'react';
import { useAppServices } from '../../app/providers';
import { SectionLabel } from '../../components/SectionLabel';
import { SegmentedControl } from '../../components/SegmentedControl';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { currentLocale } from '../../i18n/provider';
import styles from '../settings/SettingsScreen.module.css';

export function BatterySection() {
  const { battery } = useAppServices();
  const locale = currentLocale();
  const { view, saving, choose } = useBattery(battery, locale);
  const toast = useToast();
  if (!view) return null;
  const pick = async (level: number) => {
    if (level === view.choice || saving !== null) return;
    if (!(await choose(level))) toast.show(batteryText(locale).failed);
  };
  return <Battery view={view} saving={saving} onPick={(level) => void pick(level)} />;
}

function Battery({
  view,
  saving,
  onPick,
}: {
  view: BatteryView;
  saving: number | null;
  onPick: (level: number) => void;
}) {
  const ids = useId();
  const w = batteryText(currentLocale());
  const shown = saving ?? view.choice;
  const hint = saving === null ? view.hint : w.hint(saving);
  return (
    <section className={styles.section} aria-labelledby={`${ids}-label`} data-section="battery">
      <SectionLabel as="h2" id={`${ids}-label`}>
        {w.section}
      </SectionLabel>
      <div className={styles.card}>
        <div
          className={`${styles.row} ${styles.lastRow}`}
          data-battery-mode={view.mode}
          aria-busy={saving !== null ? true : undefined}
        >
          <span className={styles.rowMain}>
            <span className={styles.rowTitle} id={`${ids}-title`}>
              {view.title}
            </span>
            <span className={styles.rowMeta} id={`${ids}-hint`}>
              {view.mode === 'own' && saving !== null ? (saving < 100 ? w.careOn : w.careOff) : hint}
            </span>
          </span>
          {view.mode === 'level' ? (
            <SegmentedControl
              label={view.title}
              role="radiogroup"
              size="sm"
              describedBy={`${ids}-hint`}
              options={view.levels.map((l) => ({ value: String(l.value), label: l.label }))}
              value={String(shown)}
              onChange={(v) => onPick(Number(v))}
            />
          ) : view.mode === 'own' ? (
            <Toggle
              size="sm"
              aria-labelledby={`${ids}-title`}
              aria-describedby={`${ids}-hint`}
              checked={shown < 100}
              disabled={saving !== null}
              onCheckedChange={(on) => onPick(on ? 80 : 100)}
            />
          ) : null}
        </div>
      </div>
      {view.note ? (
        <p className={styles.sectionNote} role="status" data-battery-note="">
          {view.note}
        </p>
      ) : null}
    </section>
  );
}
