import { initialsFor, toneFor } from '@whombat/avatars';
import { HumanAvatar } from '@whombat/avatars/react';
import {
  MAP_CREDIT,
  MAP_HEIGHT,
  MAP_LICENSE,
  MAP_MAX_ZOOM,
  type PeopleMapPin,
  peopleMapKey,
  peopleMapOffset,
  peopleMapPins,
  peopleMapRadius,
} from '@whombat/client/home-box-app';
import { type DashPeople, usePeopleMap } from '@whombat/client/home-box-app/react';
import { Map as MapIcon, MapPin, Minus, Plus } from 'lucide-react';
import { useId, useLayoutEffect, useRef } from 'react';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import s from './DashboardPeopleMap.module.css';
import type { DashCtx } from './dashboardSections';

type Words = DashCtx['w']['people'];
type Coordinates = { latitude: number; longitude: number };
const preference = {
  get: async (key: string) => localStorage.getItem(key),
  set: async (key: string, value: string) => localStorage.setItem(key, value),
};

export function PeopleMap({
  box,
  data,
  w,
  person,
  photo,
}: {
  box: string;
  data: DashPeople;
  w: Words;
  person: string;
  photo?: string | null | undefined;
}) {
  const pin = peopleMapPins(data, w.you).find((p) => p.person === person);
  if (!data.person || !pin) return null;
  const scope = peopleMapKey(box, data.person);
  return <MapPanel key={scope} scope={scope} pin={pin} w={w} photo={photo} />;
}

export function PlaceMap({
  box,
  person,
  w,
  center,
  radius,
  move,
}: {
  box: string;
  person: string;
  w: Words;
  center: Coordinates;
  radius: number;
  move?: ((p: Coordinates) => void) | undefined;
}) {
  const scope = `${peopleMapKey(box, person)}.places`;
  // A local draft, never added to the household's live pins.
  const pin = {
    person: 'draft',
    name: '',
    label: '',
    point: { ...center, accuracyM: radius },
    at: '',
    ageMinutes: 0,
  };
  return <MapPanel key={scope} scope={scope} pin={pin} w={w} move={move} />;
}

function MapPanel({
  scope,
  pin,
  w,
  photo,
  move,
}: {
  scope: string;
  pin: PeopleMapPin;
  w: Words;
  photo?: string | null | undefined;
  move?: ((p: Coordinates) => void) | undefined;
}) {
  const { t } = useWebI18n();
  const map = usePeopleMap([pin], scope, preference);
  const { shown, view, setWidth } = map;
  const viewport = useRef<HTMLDivElement>(null);
  const note = useId();
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!shown || !el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [shown, setWidth]);
  if (shown === null) return null;
  if (!shown)
    return (
      <div className={s.invite}>
        <Icon icon={MapIcon} size={19} />
        <p id={note}>{w.mapConsent}</p>
        <Button aria-describedby={note} onClick={() => map.display(true)}>
          {w.mapShow}
        </Button>
      </div>
    );
  const marker = view?.markers[0];
  const diameter = view ? 2 * peopleMapRadius(pin.point, view.zoom, pin.point.accuracyM) : 0;
  return (
    <section className={s.panel} aria-label={move ? t('peopleWeb.pin') : w.mapTitle}>
      <div ref={viewport} className={s.view} style={{ height: MAP_HEIGHT }} data-people-map="">
        {view?.tiles.map((tile) => (
          <img
            key={tile.key}
            className={s.tile}
            src={tile.url}
            alt=""
            draggable={false}
            referrerPolicy="origin"
            crossOrigin="anonymous"
            width={view.tileSize}
            height={view.tileSize}
            style={{ left: tile.left, top: tile.top }}
            onError={map.fail}
          />
        ))}
        {marker && view ? (
          <>
            <span
              className={s.radius}
              style={{ left: marker.x, top: marker.y, width: diameter, height: diameter }}
            />
            <span className={s.marker} style={{ left: marker.x, top: marker.y }}>
              {pin.person === 'draft' ? (
                <Icon icon={MapPin} size={22} />
              ) : photo ? (
                <img src={photo} alt="" />
              ) : (
                <HumanAvatar initials={initialsFor(pin.name)} tone={toneFor(pin.person)} size={40} />
              )}
            </span>
            {move ? (
              <button
                type="button"
                className={s.drop}
                aria-label={t('peopleWeb.move')}
                onClick={(e) => {
                  if (!e.detail) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  move(
                    peopleMapOffset(
                      pin.point,
                      view.zoom,
                      e.clientX - rect.left - marker.x,
                      e.clientY - rect.top - marker.y,
                    ),
                  );
                }}
                onKeyDown={(e) => {
                  const offset = new Map([
                    ['ArrowUp', [0, -12]],
                    ['ArrowDown', [0, 12]],
                    ['ArrowLeft', [-12, 0]],
                    ['ArrowRight', [12, 0]],
                  ]).get(e.key);
                  if (!offset) return;
                  e.preventDefault();
                  move(peopleMapOffset(pin.point, view.zoom, offset[0] ?? 0, offset[1] ?? 0));
                }}
              />
            ) : null}
          </>
        ) : null}
        {map.failed ? (
          <div className={s.error} role="status">
            <span>{w.mapFailed}</span>
            <Button onClick={map.retry}>{w.retry}</Button>
          </div>
        ) : null}
        {view ? (
          <div className={s.controls}>
            <button
              type="button"
              aria-label={w.mapIn}
              title={w.mapIn}
              disabled={view.zoom >= MAP_MAX_ZOOM}
              onClick={() => map.zoomBy(1)}
            >
              <Icon icon={Plus} />
            </button>
            <button
              type="button"
              aria-label={w.mapOut}
              title={w.mapOut}
              disabled={!view.zoom}
              onClick={() => map.zoomBy(-1)}
            >
              <Icon icon={Minus} />
            </button>
          </div>
        ) : null}
        <a className={s.credit} target="_blank" rel="noopener noreferrer" href={MAP_LICENSE}>
          {MAP_CREDIT}
        </a>
      </div>
      <div className={s.bar}>
        {move ? <span>{t('peopleWeb.move')}</span> : null}
        <button className={s.hide} type="button" onClick={() => map.display(false)}>
          {w.mapHide}
        </button>
      </div>
    </section>
  );
}
