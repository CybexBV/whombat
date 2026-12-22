/**
 * The page of a gate, garage door or lock on the web: its state large with its drawing and buttons, what happened there,
 * and for the owner changing it, testing it and who may open it. A device that is only a part of one says so and leads
 * to it.
 */
import type { DeviceRow } from '@whombat/client/home-box';
import {
  ACCESS_SCENE,
  type AccessKind,
  accessSceneShapes,
  fillWords,
  homeAccessWords,
  isAccessKind,
} from '@whombat/client/home-box-app';
import {
  type HomeAccessPlace,
  useAccessHistory,
  useAccessSetup,
  useHomeDoors,
} from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { cx } from '../../components/cx';
import hs from '../homeBox/HomeSection.module.css';
import { HomeLink } from '../homeBox/homeParts';
import { type AccessPanel, AccessPanels, SmallButton } from './AccessSetup';
import { AccessActions, AccessConfirm, AccessMark, AccessNotes, useAccessPlace } from './accessParts';
import s from './HomeAccess.module.css';

export function AccessScene({ kind, open }: { kind: AccessKind; open: number | null }) {
  return (
    <svg
      className={s.scene}
      viewBox={`0 0 ${ACCESS_SCENE.width} ${ACCESS_SCENE.height}`}
      aria-hidden="true"
      data-access-scene={open === null ? 'unknown' : Math.round(open)}
    >
      {accessSceneShapes(kind, open).map((x) => (
        <rect
          key={x.key}
          x={x.x}
          y={x.y}
          width={x.width}
          height={x.height}
          rx={x.radius}
          data-part={x.part}
          data-unknown={x.unknown}
        />
      ))}
      {open === null ? (
        <text x={ACCESS_SCENE.width / 2} y={58} textAnchor="middle">
          ?
        </text>
      ) : null}
    </svg>
  );
}

export function AccessDevice({ device, onGone }: { device: string; onGone: () => void }) {
  const place = useAccessPlace();
  const w = homeAccessWords(place.o.locale);
  const doors = useHomeDoors(place, { devices: [device] });
  const door = doors.doors[0];
  if (doors.failed)
    return (
      <section className={cx(hs.card, s.pad)}>
        <p className={s.empty} role="alert">
          {doors.failed}{' '}
          <button type="button" className={s.link} onClick={doors.retry}>
            {w.act.again}
          </button>
        </p>
      </section>
    );
  if (!door) return doors.loading ? <p className={s.empty}>{w.line.reading}</p> : null;
  const { view } = door;
  return (
    <>
      <section
        className={cx(hs.card, s.pad, s.big)}
        data-access-device={device}
        data-access-state={view.state}
        data-tone={view.tone}
      >
        <AccessScene kind={view.kind} open={view.open} />
        <div className={s.main}>
          <AccessMark view={view} large />
          <div className={s.text} aria-live="polite">
            <p className={s.bigWord}>{view.word}</p>
            {view.line ? (
              <p
                className={cx(
                  s.bigLine,
                  view.line.tone === 'warn' && s.warn,
                  view.line.tone === 'bad' && s.bad,
                )}
              >
                {view.line.text}
              </p>
            ) : null}
          </div>
        </div>
        <AccessActions door={door} wide onPress={(action, held) => doors.press(device, action, held)} />
        <AccessNotes door={door} />
        {view.beam && view.beam.text !== view.line?.text ? (
          <p className={cx(s.note, s.warn)}>{view.beam.text}</p>
        ) : null}
        {view.last || view.battery ? (
          <p className={s.facts}>
            {view.last ? <span>{view.last}</span> : null}
            {view.battery ? <span>{view.battery}</span> : null}
          </p>
        ) : null}
      </section>
      <AccessHistory place={place} device={device} />
      {place.owner ? <OwnerCard place={place} device={device} name={view.name} onGone={onGone} /> : null}
      <AccessConfirm confirm={doors.confirm} />
    </>
  );
}

function AccessHistory({ place, device }: { place: HomeAccessPlace; device: string }) {
  const w = homeAccessWords(place.o.locale).history;
  const history = useAccessHistory(place, device);
  return (
    <section className={cx(hs.card, s.pad)} data-access-history="">
      <h3 className={s.cardTitle}>{w.title}</h3>
      {history.failed ? (
        <p className={s.empty} role="alert">
          {history.failed}
        </p>
      ) : history.rows.length === 0 ? (
        <p className={s.empty}>{history.loading ? homeAccessWords(place.o.locale).line.reading : w.empty}</p>
      ) : (
        <ol className={s.history}>
          {history.rows.map((r) => (
            <li key={r.key}>
              <span className={cx(r.tone === 'warn' && s.warn, r.tone === 'bad' && s.bad)}>
                {r.text}
                {r.why ? <small>{r.why}</small> : null}
              </span>
              <time>{r.when}</time>
            </li>
          ))}
        </ol>
      )}
      {history.more ? (
        <button type="button" className={s.link} onClick={history.more} disabled={history.reading}>
          {w.more}
        </button>
      ) : null}
    </section>
  );
}

function OwnerCard({
  place,
  device,
  name,
  onGone,
}: {
  place: HomeAccessPlace;
  device: string;
  name: string;
  onGone: () => void;
}) {
  const ws = homeAccessWords(place.o.locale).setup;
  const state = useAccessSetup(place);
  const [panel, setPanel] = useState<AccessPanel | null>(null);
  if (state.wrongRoute) return <p className={s.empty}>{ws.wrongRoute}</p>;
  if (!state.answer) return null;
  return (
    <section className={cx(hs.card, s.pad)} data-access-owner="">
      <h3 className={s.cardTitle}>{ws.title}</h3>
      <div className={s.rowActions}>
        <SmallButton label={ws.edit} name={name} onClick={() => setPanel({ kind: 'form', device })} />
        <SmallButton label={ws.test} name={name} onClick={() => setPanel({ kind: 'test', device })} />
        <SmallButton label={ws.rights} name={name} onClick={() => setPanel({ kind: 'rights', device })} />
        <SmallButton label={ws.remove} name={name} onClick={() => setPanel({ kind: 'remove', device })} />
      </div>
      <AccessPanels place={place} state={state} panel={panel} onPanel={setPanel} onGone={onGone} />
    </section>
  );
}

/** What a relay, contact or motor belongs to: that door is what moves and what tells, not this page. */
export function AccessPartOf({ device }: { device: Pick<DeviceRow, 'kind' | 'partOf'> }) {
  const place = useAccessPlace();
  const w = homeAccessWords(place.o.locale);
  const door = useHomeDoors(place, { devices: device.partOf ? [device.partOf] : [] }).doors[0];
  if (!place.spoken || !device.partOf || isAccessKind(device.kind)) return null;
  const name = door?.view.name ?? device.partOf;
  return (
    <section className={cx(hs.card, s.pad)} data-access-part-of={device.partOf}>
      <HomeLink target={{ kind: 'device', device: device.partOf }} className={s.link}>
        {fillWords(w.partOf, { name })}
      </HomeLink>
      <p className={s.para}>{fillWords(w.partOfLine, { name })}</p>
    </section>
  );
}
