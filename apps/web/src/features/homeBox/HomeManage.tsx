/**
 * Direct home management controls on the web (Home API 2.5, HOM-137): home name/time zone/location row in Settings,
 * floor & room creation on Rooms (including the warm fresh-box onboarding card), and device edit/remove on a Device
 * page so fresh homes work cleanly without Home Assistant.
 */
import { Link, useNavigate } from '@tanstack/react-router';
import { type DeviceKind, formatHomeKind } from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import { homeDiscoverySpoken, homeDiscoveryWords, homePowers } from '@whombat/client/home-box-app';
import {
  useHomeDeviceChanges,
  useHomeFloorChanges,
  useHomePlace,
  useHomePlaceSet,
  useHomeRoomChanges,
} from '@whombat/client/home-box-app/react';
import { Plus, Radar, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { type HomeBoxHere, useHomeApi, useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import hb from './HomeBox.module.css';
import ds from './HomeDiscovery.module.css';

const EDITABLE_KINDS: readonly DeviceKind[] = [
  'light',
  'power',
  'blind',
  'climate',
  'valve',
  'sensor',
  'contact',
  'button',
  'energy',
  'charger',
  'ventilation',
  'interface',
];

/** Settings row for the home's own name, time zone, and solar coordinates (Home API 2.5). */
export function PlaceSettingsRow({ here }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const dw = homeDiscoveryWords(tag).place;
  const toast = useToast();
  const spoken = here.state.phase === 'open' && homeDiscoverySpoken(here.state.api);
  const place = useHomePlace(here.app, spoken);
  const save = useHomePlaceSet(here.app);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [timeZone, setTimeZone] = useState('Europe/Amsterdam');
  const [lat, setLat] = useState('');
  const [lon, setLon] = useState('');

  if (!spoken) return null;

  const startEdit = () => {
    const p = place.data;
    setName(p?.name ?? '');
    setTimeZone(p?.timeZone ?? 'Europe/Amsterdam');
    setLat(p?.location ? String(p.location.latitude) : '');
    setLon(p?.location ? String(p.location.longitude) : '');
    setOpen(true);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const hasCoords = lat.trim() !== '' && lon.trim() !== '';
    const location = hasCoords ? { latitude: Number(lat), longitude: Number(lon) } : null;
    save.mutate(
      {
        name: name.trim() || undefined,
        timeZone: timeZone.trim() || undefined,
        location,
      },
      {
        onSuccess: () => {
          toast.show(dw.saved);
          setOpen(false);
        },
      },
    );
  };

  const p = place.data;
  const locText = p?.location
    ? `${p.location.latitude.toFixed(2)}, ${p.location.longitude.toFixed(2)}`
    : dw.notSet;

  return (
    <div className={cx(hb.row, hb.rowWithAction)} data-home-box-row="place">
      <dt className={hb.rowLabel}>{dw.rowLabel}</dt>
      <dd className={hb.rowText}>
        {p ? `${p.name} · ${p.timeZone}` : '…'}
        <small className={hb.rowSmall}>{locText}</small>
      </dd>
      <div className={hb.rowActions}>
        <button type="button" className={hb.rowAction} onClick={startEdit} data-home-place-edit="">
          {dw.change}
        </button>
      </div>
      <Modal open={open} onOpenChange={(v) => !v && setOpen(false)}>
        <ModalTitle>{dw.title}</ModalTitle>
        <p className={ds.muted}>{dw.lead}</p>
        <form onSubmit={onSubmit} className={ds.stack}>
          <label className={ds.field}>
            {dw.name}
            <input
              type="text"
              className={ds.input}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>
          <label className={ds.field}>
            {dw.timeZone}
            <input
              type="text"
              className={cx(ds.input, ds.inputMono)}
              value={timeZone}
              onChange={(e) => setTimeZone(e.target.value)}
              required
            />
            <span className={ds.muted}>{dw.timeZoneHint}</span>
          </label>
          <div className={ds.formGrid}>
            <label className={ds.field}>
              {dw.latitude}
              <input
                type="number"
                step="any"
                min={-90}
                max={90}
                className={cx(ds.input, ds.inputMono)}
                placeholder="52.37"
                value={lat}
                onChange={(e) => setLat(e.target.value)}
              />
            </label>
            <label className={ds.field}>
              {dw.longitude}
              <input
                type="number"
                step="any"
                min={-180}
                max={180}
                className={cx(ds.input, ds.inputMono)}
                placeholder="4.90"
                value={lon}
                onChange={(e) => setLon(e.target.value)}
              />
            </label>
          </div>
          <p className={ds.muted}>{dw.locationHint}</p>
          <div className={ds.rowActions}>
            <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(false)}>
              {dw.cancel}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={save.isPending}>
              {save.isPending ? dw.saving : dw.save}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

/** First-run onboarding prompt on an empty home + quick Add floor / Add room controls for admins. */
export function RoomsManageBar({
  floors,
  empty,
}: {
  floors: readonly { id: string; name: string }[];
  empty: boolean;
}) {
  const { tag } = useWebI18n();
  const dw = homeDiscoveryWords(tag);
  const here = useHomeBoxHere();
  const base = useHomeBase();
  const toast = useToast();
  const canSetUp = here ? homePowers(here.role ?? 'member').setUp : false;
  const spoken = here?.state.phase === 'open' && homeDiscoverySpoken(here.state.api);
  const floorApi = useHomeFloorChanges(here?.app ?? null);
  const roomApi = useHomeRoomChanges(here?.app ?? null);
  const [modal, setModal] = useState<'floor' | 'room' | null>(null);
  const [name, setName] = useState('');
  const [floorId, setFloorId] = useState(floors[0]?.id ?? '');
  const [outside, setOutside] = useState(false);

  if (!canSetUp || !spoken) return null;

  const submitFloor = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    floorApi.create.mutate(
      { name: name.trim() },
      {
        onSuccess: (created) => {
          toast.show(dw.manage.saved);
          setFloorId(created.floor);
          setName('');
          setModal(null);
        },
      },
    );
  };

  const submitRoom = (e: FormEvent) => {
    e.preventDefault();
    const targetFloor = floorId || floors[0]?.id;
    if (!name.trim() || !targetFloor) return;
    roomApi.create.mutate(
      { floor: targetFloor, name: name.trim(), outside },
      {
        onSuccess: () => {
          toast.show(dw.manage.saved);
          setName('');
          setOutside(false);
          setModal(null);
        },
      },
    );
  };

  return (
    <>
      {empty ? (
        <section className={cx(ds.card, ds.emptyCard)} data-home-empty-onboarding="">
          <h2>{dw.emptyHome.title}</h2>
          <p>{dw.emptyHome.body}</p>
          <div className={ds.rowActions}>
            <Link to={`${base}/discover` as never} className={ds.primaryLink}>
              <Icon icon={Radar} size={16} />
              {dw.emptyHome.scanAction}
            </Link>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setName('');
                setModal(floors.length > 0 ? 'room' : 'floor');
              }}
            >
              <Icon icon={Plus} size={15} />
              {floors.length > 0 ? dw.emptyHome.addRoomAction : dw.manage.addFloor}
            </Button>
          </div>
        </section>
      ) : (
        <div className={ds.rowActions}>
          <Link to={`${base}/discover` as never} className={hb.rowAction} data-home-rooms-discover="">
            {dw.addDevices}
          </Link>
          <button
            type="button"
            className={hb.rowAction}
            onClick={() => {
              setName('');
              setModal('floor');
            }}
          >
            {dw.manage.addFloor}
          </button>
          {floors.length > 0 ? (
            <button
              type="button"
              className={hb.rowAction}
              onClick={() => {
                setName('');
                setFloorId(floors[0]?.id ?? '');
                setModal('room');
              }}
            >
              {dw.manage.addRoom}
            </button>
          ) : null}
        </div>
      )}

      <Modal open={modal === 'floor'} onOpenChange={(v) => !v && setModal(null)}>
        <ModalTitle>{dw.manage.addFloor}</ModalTitle>
        <form onSubmit={submitFloor} className={ds.stack}>
          <label className={ds.field}>
            {dw.manage.floorName}
            <input
              type="text"
              className={ds.input}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>
          <div className={ds.rowActions}>
            <Button type="button" variant="secondary" size="sm" onClick={() => setModal(null)}>
              {dw.manage.cancel}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={floorApi.create.isPending}>
              {dw.manage.save}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal open={modal === 'room'} onOpenChange={(v) => !v && setModal(null)}>
        <ModalTitle>{dw.manage.addRoom}</ModalTitle>
        <form onSubmit={submitRoom} className={ds.stack}>
          <label className={ds.field}>
            {dw.manage.roomFloor}
            <select
              className={ds.select}
              value={floorId || floors[0]?.id || ''}
              onChange={(e) => setFloorId(e.target.value)}
            >
              {floors.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          <label className={ds.field}>
            {dw.manage.roomName}
            <input
              type="text"
              className={ds.input}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>
          <label className={ds.fieldInline}>
            <input type="checkbox" checked={outside} onChange={(e) => setOutside(e.target.checked)} />
            {dw.manage.roomOutside}
          </label>
          <div className={ds.rowActions}>
            <Button type="button" variant="secondary" size="sm" onClick={() => setModal(null)}>
              {dw.manage.cancel}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={roomApi.create.isPending}>
              {dw.manage.save}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}

/** Admin edit/delete card on a Device page (rename, change kind e.g. power → light, move room, remove). */
export function DeviceManageCard({
  deviceId,
  initialName,
  initialKind,
  initialRoom,
}: {
  deviceId: string;
  initialName: string;
  initialKind: DeviceKind;
  initialRoom: string | null;
}) {
  const { tag } = useWebI18n();
  const dw = homeDiscoveryWords(tag);
  const here = useHomeBoxHere();
  const homeBox = useHomeApi();
  const base = useHomeBase();
  const navigate = useNavigate();
  const toast = useToast();
  const overview = useHomeOverview(homeBox);
  const canSetUp = here ? homePowers(here.role ?? 'member').setUp : false;
  const spoken = here?.state.phase === 'open' && homeDiscoverySpoken(here.state.api);
  const deviceApi = useHomeDeviceChanges(here?.app ?? null);
  const [name, setName] = useState(initialName);
  const [kind, setKind] = useState<DeviceKind>(initialKind);
  const [room, setRoom] = useState(initialRoom ?? '');

  if (!canSetUp || !spoken) return null;

  const rooms = (overview.data?.floors ?? []).flatMap((f) =>
    f.rooms.map((r) => ({ id: r.id, name: r.name })),
  );

  const onSave = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    deviceApi.update.mutate(
      { device: deviceId, name: name.trim(), kind, room: room || null },
      { onSuccess: () => toast.show(dw.manage.saved) },
    );
  };

  const onDelete = () => {
    deviceApi.remove.mutate(
      { device: deviceId },
      {
        onSuccess: () => {
          toast.show(dw.manage.removed);
          void navigate({ to: `${base}/devices` as never });
        },
      },
    );
  };

  return (
    <section className={cx(ds.card, ds.cardPad)} data-home-device-manage="">
      <h3 className={ds.groupTitle}>{dw.manage.editDevice}</h3>
      <form onSubmit={onSave}>
        <div className={ds.formGrid}>
          <label className={ds.field}>
            {dw.manage.deviceName}
            <input
              type="text"
              className={ds.input}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>
          <label className={ds.field}>
            {dw.manage.deviceKind}
            <select
              className={ds.select}
              value={kind}
              onChange={(e) => setKind(e.target.value as DeviceKind)}
            >
              {EDITABLE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {formatHomeKind(k, tag)}
                </option>
              ))}
            </select>
          </label>
          <label className={ds.field}>
            {dw.manage.deviceRoom}
            <select className={ds.select} value={room} onChange={(e) => setRoom(e.target.value)}>
              <option value="">{dw.noRoomOption}</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className={ds.codeRow}>
          <Button type="submit" variant="primary" size="sm" disabled={deviceApi.update.isPending}>
            {dw.manage.save}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className={ds.dangerBtn}
            disabled={deviceApi.remove.isPending}
            onClick={onDelete}
          >
            <Icon icon={Trash2} size={14} />
            {dw.manage.deleteDevice}
          </Button>
        </div>
      </form>
    </section>
  );
}
