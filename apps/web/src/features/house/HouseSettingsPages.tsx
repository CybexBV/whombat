/**
 * House settings' own pages for the house itself (web): adding a source, rooms and groups, devices to place, mark or
 * remove, the inside temperature, temperature limits and Home Assistant's people. The sheet picks which one shows.
 */
import { formatHouseName } from '@whombat/client/house';
import {
  useHouseDevicesPages,
  type useHouseDevicesSet,
  type useHouseRoomsSet,
} from '@whombat/client/house/react';
import type { HouseSettingsResponse, HouseTempUnit } from '@whombat/core';
import { formatLocaleNumber, parseLocaleNumber } from '@whombat/core/i18n';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import { HouseMarkPick, HousePlaceSelect } from './HousePlaceMark';
import { sameDraft, useUnsavedChanges } from './settingsGuard';

export function AddSourceSubView({
  settings,
  busy,
  onAdd,
}: {
  settings: HouseSettingsResponse;
  busy: boolean;
  onAdd: (connectionId: string) => Promise<void>;
}) {
  const { t } = useWebI18n();
  return (
    <>
      <h3>{t('house.settings.addSource')}</h3>
      {settings.availableSources.length === 0 ? (
        <p className={styles.hint}>{t('house.settings.addSourceEmpty')}</p>
      ) : (
        settings.availableSources.map((src) => (
          <div key={src.connectionId} className={styles.ctl}>
            <div className={styles.ctlTx}>
              <b>{src.name}</b>
              <small>{src.readOnly ? t('house.settings.sourceReadOnlyGeneric') : src.engine}</small>
            </div>
            <div className={styles.ctlEnd}>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm)}
                disabled={busy}
                onClick={() => void onAdd(src.connectionId)}
              >
                {t('house.settings.add')}
              </button>
            </div>
          </div>
        ))
      )}
    </>
  );
}

export function RoomsGroupsSubView({
  settings,
  busy,
  onSave,
}: {
  settings: HouseSettingsResponse;
  busy: boolean;
  onSave: (body: Parameters<ReturnType<typeof useHouseRoomsSet>['mutateAsync']>[0]) => Promise<void>;
}) {
  const { t } = useWebI18n();
  const [name, setName] = useState(settings.name);
  const [groups, setGroups] = useState(() =>
    settings.groups
      .filter((g) => g.kind === 'rooms')
      .map((g) => ({ id: g.id as string | undefined, name: g.name, externalFloorId: g.externalFloorId })),
  );
  const [rooms, setRooms] = useState(() =>
    settings.rooms.map((r) => ({
      id: r.id as string | undefined,
      groupId: r.groupId as string | undefined,
      groupIndex: undefined as number | undefined,
      name: r.name,
      icon: r.icon,
      externalAreaId: r.externalAreaId,
    })),
  );
  const [newGroup, setNewGroup] = useState('');
  const [newRoom, setNewRoom] = useState('');
  const [opened] = useState(() => ({ name, groups, rooms }));
  useUnsavedChanges(
    !sameDraft({ name, groups, rooms }, opened) || Boolean(newGroup.trim() || newRoom.trim()),
  );

  return (
    <>
      <h3>{t('house.settings.houseName')}</h3>
      <input
        type="text"
        className={styles.input}
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-label={t('house.settings.houseName')}
      />

      <h3>{t('house.settings.roomsAndDevices')}</h3>
      {groups.map((g, gi) => (
        <div key={g.id ?? `g-${gi}`} className={styles.ctl}>
          <input
            type="text"
            className={styles.input}
            value={g.name}
            aria-label={t('house.settings.groupLabel')}
            onChange={(e) =>
              setGroups((prev) => prev.map((x, idx) => (idx === gi ? { ...x, name: e.target.value } : x)))
            }
          />
        </div>
      ))}
      <div className={styles.fieldRow}>
        <input
          type="text"
          className={styles.input}
          value={newGroup}
          onChange={(e) => setNewGroup(e.target.value)}
          placeholder={t('house.settings.newGroupPlaceholder')}
        />
        <button
          type="button"
          className={cx(styles.btn, styles.btnSm)}
          onClick={() => {
            if (!newGroup.trim()) return;
            setGroups((prev) => [...prev, { id: undefined, name: newGroup.trim(), externalFloorId: null }]);
            setNewGroup('');
          }}
        >
          {t('house.settings.addGroup')}
        </button>
      </div>

      <h3>{t('house.rooms')}</h3>
      {rooms.map((r, ri) => (
        <div key={r.id ?? `r-${ri}`} className={styles.ctl}>
          <input
            type="text"
            className={styles.input}
            value={r.name}
            aria-label={t('house.settings.roomLabel')}
            onChange={(e) =>
              setRooms((prev) => prev.map((x, idx) => (idx === ri ? { ...x, name: e.target.value } : x)))
            }
          />
        </div>
      ))}
      <div className={styles.fieldRow}>
        <input
          type="text"
          className={styles.input}
          value={newRoom}
          onChange={(e) => setNewRoom(e.target.value)}
          placeholder={t('house.settings.newRoomPlaceholder')}
        />
        <button
          type="button"
          className={cx(styles.btn, styles.btnSm)}
          onClick={() => {
            const first = groups[0];
            if (!newRoom.trim() || !first) return;
            setRooms((prev) => [
              ...prev,
              {
                id: undefined,
                groupId: first.id,
                groupIndex: first.id ? undefined : 0,
                name: newRoom.trim(),
                icon: 'home',
                externalAreaId: null,
              },
            ]);
            setNewRoom('');
          }}
        >
          {t('house.settings.addRoom')}
        </button>
      </div>

      {settings.newAreas.length > 0 ? (
        <>
          <h3>{t('house.settings.newAreas')}</h3>
          {settings.newAreas.map((area) => (
            <div key={area.externalAreaId} className={styles.ctl}>
              <div className={styles.ctlTx}>
                <b>{area.name}</b>
                {area.floorName ? <small>{area.floorName}</small> : null}
              </div>
              <div className={styles.ctlEnd}>
                <button
                  type="button"
                  className={cx(styles.btn, styles.btnSm)}
                  onClick={() => {
                    const first = groups[0];
                    setRooms((prev) => [
                      ...prev,
                      {
                        id: undefined,
                        groupId: first?.id,
                        groupIndex: first?.id ? undefined : 0,
                        name: area.name,
                        icon: 'home',
                        externalAreaId: area.externalAreaId,
                      },
                    ]);
                  }}
                >
                  {t('house.settings.acceptArea')}
                </button>
              </div>
            </div>
          ))}
        </>
      ) : null}

      <div className={cx(styles.rowEnd, styles.fieldRow)}>
        <button
          type="button"
          className={cx(styles.btn, styles.btnPrimary)}
          disabled={busy || !name.trim()}
          onClick={() =>
            void onSave({
              revision: settings.revision,
              name: name.trim(),
              groups: groups.map((g, i) => ({
                ...(g.id ? { id: g.id } : {}),
                name: g.name.trim() || 'Rooms',
                position: i,
                externalFloorId: g.externalFloorId,
              })),
              rooms: rooms.map((r, i) => ({
                ...(r.id ? { id: r.id } : {}),
                ...(r.groupId ? { groupId: r.groupId } : { groupIndex: r.groupIndex ?? 0 }),
                name: r.name.trim() || 'Room',
                icon: r.icon,
                position: i,
                externalAreaId: r.externalAreaId,
              })),
            })
          }
        >
          {t('common.save')}
        </button>
      </div>
    </>
  );
}

export function DevicesSubView({
  burrow,
  filter,
  rooms,
  busy,
  onUpdate,
}: {
  burrow: string;
  filter: 'to_place' | 'to_mark' | 'gone';
  rooms: HouseSettingsResponse['rooms'];
  busy: boolean;
  onUpdate: (input: Parameters<ReturnType<typeof useHouseDevicesSet>['mutateAsync']>[0]) => Promise<void>;
}) {
  const { t, tag: locale } = useWebI18n();
  const [q, setQ] = useState('');
  const query = useHouseDevicesPages(burrow, filter, q);

  return (
    <>
      <input
        type="search"
        className={styles.input}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t('house.settings.searchDevices')}
        aria-label={t('house.settings.searchDevices')}
      />
      {query.isLoading ? (
        <p className={styles.hint}>{t('common.loading')}</p>
      ) : (
        query.devices.map((dev) => {
          const displayName = formatHouseName(dev.name, dev.nameKey, dev.nameNumber, null, locale);
          return (
            <div key={dev.id} className={styles.ctl}>
              <div className={styles.ctlTx}>
                <b>{displayName}</b>
                <small>{dev.primaryKinds.join(' · ')}</small>
              </div>
              <div className={styles.ctlEnd}>
                {filter === 'to_place' ? (
                  <HousePlaceSelect
                    label={displayName}
                    rooms={rooms}
                    busy={busy}
                    value={dev.placement === 'technical' ? 'technical' : (dev.roomId ?? '')}
                    onPlace={(place) => void onUpdate({ deviceId: dev.id, ...place })}
                  />
                ) : filter === 'to_mark' ? (
                  <HouseMarkPick
                    label={displayName}
                    busy={busy}
                    current={dev.ownerSetClass ? dev.deviceClass : null}
                    onMark={(cls) => void onUpdate({ deviceId: dev.id, deviceClass: cls })}
                  />
                ) : (
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm, styles.btnDanger)}
                    disabled={busy}
                    onClick={() => void onUpdate({ deviceId: dev.id, remove: true })}
                  >
                    {t('house.settings.remove')}
                  </button>
                )}
              </div>
            </div>
          );
        })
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

export function InsideTempSubView({
  settings,
  busy,
  onSave,
}: {
  settings: HouseSettingsResponse;
  busy: boolean;
  onSave: (ids: string[]) => Promise<void>;
}) {
  const { t } = useWebI18n();
  const [selected, setSelected] = useState<Set<string>>(() => new Set(settings.insideSensorIds));
  useUnsavedChanges(!sameDraft([...selected].sort(), [...settings.insideSensorIds].sort()));

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <>
      <h3>{t('house.settings.insideTemp')}</h3>
      {settings.insideSensorOptions.map((opt) => (
        <div key={opt.capabilityId} className={styles.ctl}>
          <div className={styles.ctlTx}>
            <b>{opt.roomName ?? opt.name}</b>
            {opt.roomName && opt.roomName !== opt.name ? <small>{opt.name}</small> : null}
          </div>
          <div className={styles.ctlEnd}>
            <button
              type="button"
              role="switch"
              aria-checked={selected.has(opt.capabilityId)}
              aria-label={opt.roomName ?? opt.name}
              className={styles.sw}
              onClick={() => toggle(opt.capabilityId)}
            />
          </div>
        </div>
      ))}
      <div className={cx(styles.rowEnd, styles.fieldRow)}>
        <button
          type="button"
          className={cx(styles.btn, styles.btnPrimary)}
          disabled={busy}
          onClick={() => void onSave([...selected])}
        >
          {t('common.save')}
        </button>
      </div>
    </>
  );
}

export function LimitsSubView({
  settings,
  busy,
  onSave,
}: {
  settings: HouseSettingsResponse;
  busy: boolean;
  onSave: (limits: HouseSettingsResponse['climateLimits'], unit: HouseTempUnit) => Promise<void>;
}) {
  const { t, tag: locale } = useWebI18n();
  const [unit, setUnit] = useState<HouseTempUnit>(
    settings.temperatureUnit ?? settings.climateLimits?.unit ?? 'C',
  );
  // As the person's language writes a number (“18,5” in Dutch); either mark reads back.
  const shown = (n: number | null | undefined) =>
    n != null ? formatLocaleNumber(n, locale, { maximumFractionDigits: 2, useGrouping: false }) : '';
  const [minText, setMinText] = useState(shown(settings.climateLimits?.minTemp));
  const [maxText, setMaxText] = useState(shown(settings.climateLimits?.maxTemp));
  useUnsavedChanges(
    !sameDraft(
      { unit, minText, maxText },
      {
        unit: settings.temperatureUnit ?? settings.climateLimits?.unit ?? 'C',
        minText: shown(settings.climateLimits?.minTemp),
        maxText: shown(settings.climateLimits?.maxTemp),
      },
    ),
  );

  const parseNum = (v: string) => parseLocaleNumber(v, locale);

  return (
    <>
      <h3>{t('house.settings.tempUnit')}</h3>
      <div className={styles.fieldRow}>
        <fieldset
          className={styles.pick}
          aria-label={t('house.settings.tempUnit')}
          style={{ border: 0, margin: 0 }}
        >
          {(['C', 'F'] as const).map((u) => (
            <button key={u} type="button" aria-pressed={unit === u} onClick={() => setUnit(u)}>
              °{u}
            </button>
          ))}
        </fieldset>
      </div>

      <h3>{t('house.settings.tempLimits')}</h3>
      <div className={styles.fieldCol}>
        <label className={styles.fieldLabel}>
          {t('house.settings.minTemp')} (°{unit})
          <input
            type="number"
            className={styles.input}
            value={minText}
            onChange={(e) => setMinText(e.target.value)}
          />
        </label>
        <label className={styles.fieldLabel}>
          {t('house.settings.maxTemp')} (°{unit})
          <input
            type="number"
            className={styles.input}
            value={maxText}
            onChange={(e) => setMaxText(e.target.value)}
          />
        </label>
      </div>
      <div className={cx(styles.rowEnd, styles.fieldRow)}>
        <button type="button" className={styles.btn} disabled={busy} onClick={() => void onSave(null, unit)}>
          {t('house.settings.clearLimits')}
        </button>
        <button
          type="button"
          className={cx(styles.btn, styles.btnPrimary)}
          disabled={busy}
          onClick={() => {
            const minTemp = parseNum(minText);
            const maxTemp = parseNum(maxText);
            const limits = minTemp === null && maxTemp === null ? null : { minTemp, maxTemp, unit };
            void onSave(limits, unit);
          }}
        >
          {t('common.save')}
        </button>
      </div>
    </>
  );
}

export function PeopleMappingSubView({
  settings,
  principals,
  busy,
  onSave,
}: {
  settings: HouseSettingsResponse;
  principals: readonly { id: string; name: string }[];
  busy: boolean;
  onSave: (mappings: { id: string; principalId: string | null; confirmed: boolean }[]) => Promise<void>;
}) {
  const { t } = useWebI18n();
  const [draft, setDraft] = useState(() =>
    settings.peopleMapping.map((m) => ({
      id: m.id,
      haName: m.haName,
      principalId: m.principalId,
      confirmed: m.confirmed,
    })),
  );
  const [opened] = useState(draft);
  useUnsavedChanges(!sameDraft(draft, opened));

  return (
    <>
      <h3>{t('house.settings.haUsers')}</h3>
      {draft.length === 0 ? (
        <p className={styles.hint}>{t('house.settings.haUsersNone')}</p>
      ) : (
        draft.map((row, idx) => (
          <div key={row.id} className={styles.ctl}>
            <div className={styles.ctlTx}>
              <b>{row.haName}</b>
            </div>
            <div className={styles.ctlEnd}>
              <select
                className={styles.select}
                aria-label={row.haName}
                value={row.principalId ?? ''}
                onChange={(e) => {
                  const val = e.target.value || null;
                  setDraft((prev) =>
                    prev.map((x, i) => (i === idx ? { ...x, principalId: val, confirmed: Boolean(val) } : x)),
                  );
                }}
              >
                <option value="">{t('house.settings.unmatched')}</option>
                {principals.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ))
      )}
      {draft.length > 0 ? (
        <div className={cx(styles.rowEnd, styles.fieldRow)}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnPrimary)}
            disabled={busy}
            onClick={() =>
              void onSave(
                draft.map((d) => ({
                  id: d.id,
                  principalId: d.principalId,
                  confirmed: Boolean(d.principalId && d.confirmed),
                })),
              )
            }
          >
            {t('common.save')}
          </button>
        </div>
      ) : null}
    </>
  );
}
