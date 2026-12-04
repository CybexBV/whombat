/**
 * The two controls that settle a device in House settings: where it is (a room, Technical, or not placed yet) and
 * who may use it (Everyday, Door, Only me). Devices to place or mark use them, and so does a Home Assistant
 * automation that stays only because of how one of its devices is set up.
 */
import type { HouseDeviceClass, HouseSettingsResponse } from '@whombat/core';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';

export type HousePlacement = { placement: 'room'; roomId: string } | { placement: 'technical'; roomId: null };

export function HousePlaceSelect({
  label,
  rooms,
  value,
  busy,
  technical = true,
  onPlace,
}: {
  label: string;
  rooms: HouseSettingsResponse['rooms'];
  /** The room's id, `technical`, or '' while it isn't placed. */
  value: string;
  busy: boolean;
  /** False where Technical wouldn't help, such as an automation that needs the device in a room. */
  technical?: boolean;
  onPlace: (place: HousePlacement) => void;
}) {
  const { t } = useWebI18n();
  return (
    <select
      className={styles.select}
      aria-label={label}
      disabled={busy}
      value={value === 'technical' ? '__technical__' : value}
      onChange={(e) => {
        const val = e.target.value;
        if (!val) return;
        // Never pass `name` when only changing placement so localized `nameKey` is never pinned.
        onPlace(
          val === '__technical__'
            ? { placement: 'technical', roomId: null }
            : { placement: 'room', roomId: val },
        );
      }}
    >
      <option value="">{t('house.settings.unplaced')}</option>
      {technical ? <option value="__technical__">{t('house.settings.technicalPlacement')}</option> : null}
      {rooms.map((r) => (
        <option key={r.id} value={r.id}>
          {r.name}
        </option>
      ))}
    </select>
  );
}

export function HouseMarkPick({
  label,
  current,
  busy,
  onMark,
}: {
  label: string;
  /** The class it works as now (everyday until the owner chooses otherwise), or null when unknown. */
  current: HouseDeviceClass | null;
  busy: boolean;
  onMark: (deviceClass: HouseDeviceClass) => void;
}) {
  const { t } = useWebI18n();
  const classes: readonly [HouseDeviceClass, string][] = [
    ['everyday', t('house.setup.classEveryday')],
    ['door', t('house.setup.classDoor')],
    ['owner', t('house.setup.classOwner')],
  ];
  return (
    <fieldset className={styles.pick} aria-label={label} style={{ border: 0, margin: 0 }}>
      {classes.map(([cls, text]) => (
        <button
          key={cls}
          type="button"
          disabled={busy}
          aria-pressed={current === cls}
          onClick={() => onMark(cls)}
        >
          {text}
        </button>
      ))}
    </fieldset>
  );
}
