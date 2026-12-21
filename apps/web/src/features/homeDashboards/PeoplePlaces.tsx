import type { HomeViewOptions } from '@whombat/client/home-box';
import { homeAlarmClock, searchPlaceAddress } from '@whombat/client/home-box-app';
import type { DashPeople } from '@whombat/client/home-box-app/react';
import {
  ArrowLeft,
  BriefcaseBusiness,
  ChevronRight,
  Dumbbell,
  GraduationCap,
  Heart,
  House,
  LocateFixed,
  MapPin,
  MapPinned,
  Navigation,
  Plus,
  Search,
  ShoppingBag,
  X,
} from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useAppServicesOrNull } from '../../app/appServicesContext';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { Input } from '../../components/Input';
import { Modal, ModalTitle } from '../../components/Modal';
import { useWebI18n } from '../../i18n/provider';
import { useHomeBoxHere } from '../homeBoxApp/context';
import s from './DashboardPeople.module.css';
import { PlaceMap } from './DashboardPeopleMap';
import type { DashCtx } from './dashboardSections';

type Data = NonNullable<DashPeople['places']>;
type Place = Data['places'][number];
type Props = { read: DashPeople; box: string; w: DashCtx['w']['people'] };
export const PlaceIcons = {
  home: House,
  office: BriefcaseBusiness,
  school: GraduationCap,
  gym: Dumbbell,
  shop: ShoppingBag,
  heart: Heart,
  pin: MapPin,
};
const icons = Object.keys(PlaceIcons) as Place['icon'][];
type Coordinate = Pick<Place, 'latitude' | 'longitude'>;

export function Visits({ data, o, w }: { data: Data; o: HomeViewOptions; w: Props['w'] }) {
  const { t, locale } = useWebI18n();
  const date = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    timeZone: o.timeZone ?? undefined,
  });
  const today = date.format(new Date(data.now));
  const stamp = (time: string) => {
    const day = date.format(new Date(time));
    return (day === today ? '' : `${day} · `) + homeAlarmClock(time, o);
  };
  return (
    <div className={s.visits}>
      <div className={s.header}>
        <strong>{t('peopleWeb.visits')}</strong>
        <span className={s.spacer} />
        <small>{w.livePrivate}</small>
      </div>
      {data.visits
        .slice()
        .sort((a, b) => Date.parse(b.since) - Date.parse(a.since))
        .map((visit) => {
          const place = data.places.find((p) => p.id === visit.place);
          return (
            <div key={visit.since + visit.place} className={s.event}>
              <span className={s.badge}>
                <Icon icon={place ? PlaceIcons[place.icon] : Navigation} size={16} />
              </span>
              <bdi>
                {place?.id === 'home'
                  ? w.home
                  : (place?.name ?? (visit.place === 'away' ? w.away : w.unknown))}
              </bdi>
              <span className={s.spacer} />
              <small>
                {stamp(visit.since)} – {visit.until ? stamp(visit.until) : t('peopleWeb.now')}
              </small>
            </div>
          );
        })}
    </div>
  );
}

export function PeoplePlaces(props: Props) {
  const { t } = useWebI18n();
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState<Place | 'new' | null>(null);
  const { read, w } = props;
  const data = read.places;
  if (!data || !read.person) return null;
  return (
    <>
      <button
        type="button"
        className={s.round}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
          setEdit(null);
        }}
      >
        <Icon icon={MapPinned} size={16} />
        {t('peopleWeb.places')}
      </button>
      {open ? (
        <Modal open onOpenChange={setOpen} className={s.dialog}>
          <div className={s.header}>
            {edit ? (
              <button
                className={s.round}
                type="button"
                onClick={() => setEdit(null)}
                aria-label={t('peopleWeb.back')}
              >
                <Icon icon={ArrowLeft} />
              </button>
            ) : null}
            <ModalTitle className={s.title}>
              {edit ? (edit === 'new' ? t('peopleWeb.add') : edit.name) : t('peopleWeb.places')}
            </ModalTitle>
            <span className={s.spacer} />
            <button type="button" className={s.round} aria-label={w.close} onClick={() => setOpen(false)}>
              <Icon icon={X} />
            </button>
          </div>
          {edit && data.canEdit ? (
            <PlaceEditor
              {...props}
              data={data}
              person={read.person}
              initial={edit === 'new' ? null : edit}
              done={() => setEdit(null)}
            />
          ) : (
            <>
              <p>{t('peopleWeb.placesHint')}</p>
              <div>
                {data.places.map((place) => (
                  <button
                    type="button"
                    className={s.setting}
                    key={place.id}
                    disabled={!data.canEdit}
                    onClick={() => setEdit(place)}
                  >
                    <span className={s.badge}>
                      <Icon icon={PlaceIcons[place.icon]} />
                    </span>
                    <span>
                      <b>{place.name}</b>
                      <small>{t('peopleWeb.range', { n: place.radiusM })}</small>
                    </span>
                    <span className={s.spacer} />
                    {data.canEdit ? <Icon icon={ChevronRight} /> : null}
                  </button>
                ))}
                {!data.places.some((p) => p.id === 'home') ? (
                  <p className={s.line}>{t('peopleWeb.homeHint')}</p>
                ) : null}
              </div>
              {data.canEdit ? (
                <Button
                  disabled={data.places.length >= 32}
                  iconStart={<Icon icon={Plus} />}
                  onClick={() => setEdit('new')}
                >
                  {t('peopleWeb.add')}
                </Button>
              ) : null}
            </>
          )}
        </Modal>
      ) : null}
    </>
  );
}

function PlaceEditor({
  read,
  w,
  box,
  person,
  data,
  initial,
  done,
}: Props & { data: Data; initial: Place | null; person: string; done: () => void }) {
  const { t } = useWebI18n();
  const nameId = useId();
  const services = useAppServicesOrNull();
  const here = useHomeBoxHere();
  const canLocate = !!here && !here.hub.handover && !services?.fixtures && !services?.demo;
  const [revision] = useState(data.revision);
  const [center, setCenter] = useState<Coordinate | null>(initial);
  const [name, setName] = useState(initial?.name ?? '');
  const [icon, setIcon] = useState<Place['icon']>(initial?.icon ?? 'pin');
  const [radiusM, setRadius] = useState(initial?.radiusM ?? 150);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Awaited<ReturnType<typeof searchPlaceAddress>>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [remove, setRemove] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const home = initial?.id === 'home';
  const stale = data.revision !== revision;
  const locked = read.pending || busy || stale;
  const current = () => root.current?.isConnected && document.visibilityState === 'visible';
  async function search() {
    if (locked || !query.trim() || !current()) return;
    setMatches([]);
    setError('');
    setBusy(true);
    try {
      const results = await searchPlaceAddress(query.trim());
      if (!current()) return;
      setMatches(results);
      if (!results.length) setError(t('peopleWeb.notFound'));
    } catch {
      setError(t('peopleWeb.searchError'));
    } finally {
      setBusy(false);
    }
  }
  function locate() {
    if (!current() || locked || !canLocate) return;
    setError('');
    setBusy(true);
    const fail = () => {
      setBusy(false);
      setError(w.failedPin);
    };
    try {
      navigator.geolocation.getCurrentPosition(
        ({ coords: { latitude, longitude } }) => {
          if (!current()) return;
          if (
            !Number.isFinite(latitude) ||
            !Number.isFinite(longitude) ||
            Math.abs(latitude) > 90 ||
            Math.abs(longitude) > 180
          )
            return fail();
          setCenter({ latitude, longitude });
          setMatches([]);
          setQuery('');
          setBusy(false);
        },
        fail,
        { maximumAge: 0, timeout: 12000, enableHighAccuracy: true },
      );
    } catch {
      fail();
    }
  }
  async function save() {
    if (locked || !current() || !center || !name.trim()) return;
    const ok = await read.changePlaces?.(
      remove && initial && !home
        ? { action: 'delete', revision, id: initial.id }
        : {
            action: 'save',
            revision,
            place: {
              ...(initial ? { id: initial.id } : {}),
              name: name.trim(),
              icon,
              radiusM,
              latitude: center.latitude,
              longitude: center.longitude,
            },
          },
    );
    if (ok) done();
    else setError(w.failed);
  }
  const anchor = center ?? data.places.find((p) => p.id === 'home');
  return (
    <div className={s.stack} ref={root}>
      {!home ? (
        <>
          <label className={s.setting} htmlFor={nameId}>
            {t('peopleWeb.name')}
            <Input id={nameId} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
          </label>
          <div className={s.icons}>
            {icons.map((value) => (
              <button
                key={value}
                type="button"
                className={s.round}
                aria-label={t(`peopleWeb.icon.${value}`)}
                aria-pressed={icon === value}
                onClick={() => setIcon(value)}
              >
                <Icon icon={PlaceIcons[value]} />
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void search();
            }}
            className={s.header}
          >
            <Input
              value={query}
              aria-label={t('peopleWeb.address')}
              placeholder={t('peopleWeb.address')}
              disabled={busy}
              maxLength={200}
              autoComplete="off"
              onChange={(e) => {
                setMatches([]);
                setQuery(e.target.value);
              }}
            />
            <Button type="submit" disabled={!query.trim() || locked} aria-label={t('peopleWeb.search')}>
              <Icon icon={Search} />
            </Button>
          </form>
          <small>{t('peopleWeb.searchHint')}</small>
          {matches.map((result) => (
            <button
              type="button"
              className={s.setting}
              key={JSON.stringify(result)}
              onClick={() => {
                setCenter(result);
                setQuery(result.name);
                setMatches([]);
                setError('');
              }}
            >
              {result.name}
            </button>
          ))}
          {canLocate ? (
            <Button disabled={locked} onClick={locate} iconStart={<Icon icon={LocateFixed} />}>
              {t('peopleWeb.locate')}
            </Button>
          ) : null}
          {anchor ? (
            <>
              <PlaceMap
                box={box}
                person={person}
                center={anchor}
                move={(next) => {
                  if (!locked) {
                    setCenter(next);
                    setQuery('');
                    setMatches([]);
                  }
                }}
                radius={radiusM}
                w={w}
              />
              {!center ? (
                <small>{t('peopleWeb.choose')}</small>
              ) : (
                <small>
                  {center.latitude.toFixed(5)}, {center.longitude.toFixed(5)}
                </small>
              )}
            </>
          ) : null}
        </>
      ) : (
        <p>{t('peopleWeb.homeHint')}</p>
      )}
      <label className={s.slider}>
        {t('peopleWeb.range', { n: radiusM })}
        <input
          type="range"
          min={100}
          max={2000}
          step={25}
          value={radiusM}
          aria-label={t('peopleWeb.radius')}
          onChange={(e) => setRadius(Number(e.target.value))}
        />
      </label>
      {error || stale ? <p role="alert">{stale ? t('peopleWeb.stale') : error}</p> : null}
      {remove ? <p>{t('peopleWeb.confirm', { name: initial?.name ?? '' })}</p> : null}
      <div className={s.actions}>
        {initial && !home ? (
          <Button disabled={locked} onClick={() => setRemove(!remove)}>
            {remove ? w.cancel : t('peopleWeb.remove')}
          </Button>
        ) : null}
        <Button variant="primary" disabled={locked || !center || !name.trim()} onClick={() => void save()}>
          {remove ? t('peopleWeb.remove') : t('peopleWeb.save')}
        </Button>
      </div>
    </div>
  );
}
