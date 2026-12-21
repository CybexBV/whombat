import { initialsFor, toneFor } from '@whombat/avatars';
import { HumanAvatar } from '@whombat/avatars/react';
import {
  fillWords,
  MAP_CREDIT,
  MAP_HEIGHT,
  MAP_LICENSE,
  MAP_MAX_ZOOM,
  type PeopleMapPin,
  peopleMapKey,
  peopleMapPins,
} from '@whombat/client/home-box-app';
import { type DashPeople, usePeopleMap } from '@whombat/client/home-box-app/react';
import { LocateFixed, Map as MapIcon, Minus, Plus } from 'lucide-react';
import { useId, useLayoutEffect, useRef } from 'react';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import s from './DashboardPeopleMap.module.css';
import type { DashCtx } from './dashboardSections';

type Words = DashCtx['w']['people'];
const preference = {
  get: async (key: string) => localStorage.getItem(key),
  set: async (key: string, value: string) => localStorage.setItem(key, value),
};

export function PeopleMap({ box, data, w }: { box: string; data: DashPeople; w: Words }) {
  const pins = peopleMapPins(data, w.you);
  if (!data.person || !pins.length) return null;
  const scope = peopleMapKey(box, data.person);
  return <MapPanel key={scope} scope={scope} pins={pins} w={w} />;
}

function MapPanel({ scope, pins, w }: { scope: string; pins: PeopleMapPin[]; w: Words }) {
  const map = usePeopleMap(pins, scope, preference);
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
  const when = (p: PeopleMapPin) =>
    p.ageMinutes ? fillWords(w.liveAge, { n: String(p.ageMinutes) }) : w.liveNow;
  return (
    <section className={s.panel} aria-label={w.mapTitle}>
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
        {view?.markers.map(({ pin, group, x, y }) => {
          const label = group.map((p) => p.label).join(', ');
          return (
            <button
              key={pin.person}
              type="button"
              className={s.marker}
              style={{ left: x, top: y }}
              title={label}
              aria-label={fillWords(w.mapFocus, { name: label })}
              aria-pressed={map.selected === pin.person}
              onClick={() => map.select(pin.person)}
            >
              <HumanAvatar initials={initialsFor(pin.name)} tone={toneFor(pin.person)} size={34} />
              {group.length > 1 ? <b>+{group.length - 1}</b> : null}
            </button>
          );
        })}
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
            <button type="button" aria-label={w.mapAll} title={w.mapAll} onClick={map.fit}>
              <Icon icon={LocateFixed} />
            </button>
          </div>
        ) : null}
        <a className={s.credit} target="_blank" rel="noopener noreferrer" href={MAP_LICENSE}>
          {MAP_CREDIT}
        </a>
      </div>
      <div className={s.bar}>
        <div className={s.pins}>
          {pins.map((pin) => (
            <button
              type="button"
              key={pin.person}
              aria-pressed={map.selected === pin.person}
              onClick={() => map.select(pin.person)}
              disabled={!view}
            >
              <HumanAvatar initials={initialsFor(pin.name)} tone={toneFor(pin.person)} size={24} />
              <bdi>{pin.label}</bdi>
              <span>{when(pin)}</span>
            </button>
          ))}
        </div>
        <button className={s.hide} type="button" onClick={() => map.display(false)}>
          {w.mapHide}
        </button>
      </div>
    </section>
  );
}
