/**
 * House settings' Doors and gates and Technical: which devices show in those parts of the House page, changed one
 * device at a time with `house.devices.set`. Doors and gates lists what shows there, a switch each (a lock or the alarm
 * always shows), then the switches, buttons and covers the owner may mark as a door. Technical lists its devices in
 * the page's order, each to take out (it then waits to be placed), then the devices that may go in.
 */
import { formatHouseName, houseMoveInList } from '@whombat/client/house';
import { useHouseDevicesPages, type useHouseDevicesSet } from '@whombat/client/house/react';
import { houseTechnicalGroupName } from '@whombat/core';
import type {
  HouseDevicesFilter,
  HouseSettingsDeviceItem,
  HouseSettingsResponse,
} from '@whombat/core/contracts';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';

type DeviceUpdate = Parameters<ReturnType<typeof useHouseDevicesSet>['mutateAsync']>[0];

/** Where a row sits in its list: its place, the rows loaded, and whether that is the whole list. */
interface RowPlace {
  index: number;
  devices: readonly HouseSettingsDeviceItem[];
  complete: boolean;
}

/** The Technical part's name: the house's own for it, else “Technical”. */
export function useTechnicalName(groups: HouseSettingsResponse['groups'] | undefined): string {
  const { t } = useWebI18n();
  return houseTechnicalGroupName(groups ?? []) ?? t('house.technical');
}

/** “3 devices”, “1 device”, “None yet”: how many show in one part of the page. */
export function useShownCount(): (n: number) => string {
  const { t } = useWebI18n();
  return (n) =>
    n === 0
      ? t('house.settings.shownNone')
      : n === 1
        ? t('house.settings.shownOne')
        : t('house.settings.shownCount', { count: n });
}

/** Where a device is: its room, Technical, or not in a room yet. */
function useWhereOf(settings: HouseSettingsResponse): (dev: HouseSettingsDeviceItem) => string {
  const { t } = useWebI18n();
  const technical = useTechnicalName(settings.groups);
  return (dev) =>
    dev.placement === 'technical'
      ? technical
      : ((dev.roomId ? settings.rooms.find((r) => r.id === dev.roomId)?.name : null) ??
        t('house.settings.notInRoom'));
}

/** One paged list of devices with its rows, a line when it is empty, and Show more. */
function DeviceList({
  burrow,
  filter,
  q,
  empty,
  row,
}: {
  burrow: string;
  filter: HouseDevicesFilter;
  q?: string;
  empty: string;
  row: (dev: HouseSettingsDeviceItem, name: string, at: RowPlace) => ReactNode;
}) {
  const { t, tag } = useWebI18n();
  const query = useHouseDevicesPages(burrow, filter, q);
  if (query.isLoading) return <p className={styles.hint}>{t('common.loading')}</p>;
  return (
    <>
      {query.devices.length === 0 ? <p className={styles.hint}>{empty}</p> : null}
      {query.devices.map((dev, index) =>
        row(dev, formatHouseName(dev.name, dev.nameKey, dev.nameNumber, null, tag), {
          index,
          devices: query.devices,
          complete: !query.hasMore,
        }),
      )}
      {query.hasMore ? (
        <div className={styles.fieldRow}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            onClick={query.more}
            disabled={query.isFetching}
          >
            {t('house.showMore')}
          </button>
        </div>
      ) : null}
    </>
  );
}

function DeviceRow({ name, line, end }: { name: string; line: string; end?: ReactNode }) {
  return (
    <div className={styles.ctl}>
      <div className={styles.ctlTx}>
        <b>{name}</b>
        <small>{line}</small>
      </div>
      {end ? <div className={styles.ctlEnd}>{end}</div> : null}
    </div>
  );
}

/** Doors and gates: what shows there, and what else the owner may mark as a door. */
export function DoorsSubView({
  burrow,
  settings,
  busy,
  onUpdate,
}: {
  burrow: string;
  settings: HouseSettingsResponse;
  busy: boolean;
  /** Saves one change; false when it was refused (the sheet says why). */
  onUpdate: (input: DeviceUpdate) => Promise<boolean>;
}) {
  const { t } = useWebI18n();
  const whereOf = useWhereOf(settings);
  const [q, setQ] = useState('');
  // Marked everyday it leaves Doors and gates; marked a door it joins them. “Only you” would keep a door a door.
  const doorSwitch = (dev: HouseSettingsDeviceItem, name: string, on: boolean) => (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={t('house.settings.doorSwitch', { name })}
      className={styles.sw}
      disabled={busy}
      onClick={() => void onUpdate({ deviceId: dev.id, deviceClass: on ? 'everyday' : 'door' })}
    />
  );
  return (
    <>
      <h3>{t('house.doors')}</h3>
      <p className={styles.hint}>{t('house.settings.doorsHint')}</p>
      <DeviceList
        burrow={burrow}
        filter="doors"
        empty={t('house.settings.shownNone')}
        row={(dev, name) => (
          <DeviceRow
            key={dev.id}
            name={name}
            line={dev.doorChoice ? whereOf(dev) : `${whereOf(dev)} · ${t('house.settings.doorAlways')}`}
            end={dev.doorChoice ? doorSwitch(dev, name, true) : null}
          />
        )}
      />
      <h3>{t('house.settings.addDoor')}</h3>
      <input
        type="search"
        className={styles.input}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t('house.settings.findDevice')}
        aria-label={t('house.settings.findDevice')}
      />
      <DeviceList
        burrow={burrow}
        filter="door_choices"
        q={q}
        empty={t('house.settings.nothingToAdd')}
        row={(dev, name) => (
          <DeviceRow key={dev.id} name={name} line={whereOf(dev)} end={doorSwitch(dev, name, false)} />
        )}
      />
    </>
  );
}

/** Technical: its devices in the page's order, and the devices the owner may put there. */
export function TechnicalSubView({
  burrow,
  settings,
  busy,
  onUpdate,
}: {
  burrow: string;
  settings: HouseSettingsResponse;
  busy: boolean;
  /** Saves one change; false when it was refused (the sheet says why). */
  onUpdate: (input: DeviceUpdate) => Promise<boolean>;
}) {
  const { t } = useWebI18n();
  const technical = useTechnicalName(settings.groups);
  const whereOf = useWhereOf(settings);
  const [q, setQ] = useState('');
  const sourceOf = (dev: HouseSettingsDeviceItem) =>
    settings.sources.find((s) => s.id === dev.sourceId)?.name ?? whereOf(dev);
  // A move saves the new place of every device it shifts, one after another, as House orders Technical by them.
  const move = async (devices: readonly HouseSettingsDeviceItem[], id: string, step: -1 | 1) => {
    for (const change of houseMoveInList(devices, id, step)) if (!(await onUpdate(change))) return;
  };
  const moveButton = (dev: HouseSettingsDeviceItem, name: string, at: RowPlace, step: -1 | 1) => (
    <button
      type="button"
      className={cx(styles.btn, styles.btnSm, styles.btnSq)}
      disabled={busy || (step < 0 ? at.index === 0 : at.index === at.devices.length - 1)}
      aria-label={t(step < 0 ? 'house.settings.moveUp' : 'house.settings.moveDown', { name })}
      onClick={() => void move(at.devices, dev.id, step)}
    >
      {step < 0 ? <ChevronUp size={16} strokeWidth={1.8} /> : <ChevronDown size={16} strokeWidth={1.8} />}
    </button>
  );
  return (
    <>
      <h3>{technical}</h3>
      <p className={styles.hint}>{t('house.settings.technicalHint')}</p>
      <DeviceList
        burrow={burrow}
        filter="technical"
        empty={t('house.settings.shownNone')}
        row={(dev, name, at) => (
          <DeviceRow
            key={dev.id}
            name={name}
            line={sourceOf(dev)}
            end={
              <>
                {/* Moving needs the whole list: a device on a later page would keep a place among these. */}
                {at.complete && at.devices.length > 1 ? (
                  <>
                    {moveButton(dev, name, at, -1)}
                    {moveButton(dev, name, at, 1)}
                  </>
                ) : null}
                {/* Taken out, it waits under devices to place, where the owner picks its room. */}
                <button
                  type="button"
                  className={cx(styles.btn, styles.btnSm)}
                  disabled={busy}
                  aria-label={`${t('house.settings.takeOut')}: ${name}`}
                  onClick={() => void onUpdate({ deviceId: dev.id, placement: 'unplaced', roomId: null })}
                >
                  {t('house.settings.takeOut')}
                </button>
              </>
            }
          />
        )}
      />
      <p className={styles.hint}>{t('house.settings.takeOutHint')}</p>
      <h3>{t('house.settings.addTechnical')}</h3>
      <input
        type="search"
        className={styles.input}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t('house.settings.findDevice')}
        aria-label={t('house.settings.findDevice')}
      />
      <DeviceList
        burrow={burrow}
        filter="technical_choices"
        q={q}
        empty={t('house.settings.nothingToAdd')}
        row={(dev, name) => (
          <DeviceRow
            key={dev.id}
            name={name}
            line={whereOf(dev)}
            end={
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm)}
                disabled={busy}
                aria-label={`${t('house.settings.add')}: ${name}`}
                onClick={() => void onUpdate({ deviceId: dev.id, placement: 'technical', roomId: null })}
              >
                {t('house.settings.add')}
              </button>
            }
          />
        )}
      />
    </>
  );
}
