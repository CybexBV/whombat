/** Gates, garage doors and locks as rows, on a room page and on a dashboard: each says its state and has its buttons. */
import { accessNeedsLook, homeAccessWords } from '@whombat/client/home-box-app';
import { type HomeDoor, useHomeAccess, useHomeDoors } from '@whombat/client/home-box-app/react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import { HomeLink } from '../homeBox/homeParts';
import { Card } from '../homeBox/householdParts';
import { AccessActions, AccessConfirm, AccessMark, AccessNotes, useAccessPlace } from './accessParts';
import s from './HomeAccess.module.css';

/** On Home: only a door left open or in trouble, with its buttons; nothing while all is well. */
export function AccessLookHere() {
  const { tag } = useWebI18n();
  const points = useHomeAccess(useAccessPlace()).data?.points;
  const devices = points ? accessNeedsLook(points) : [];
  if (!devices.length) return null;
  return (
    <Card title={homeAccessWords(tag).look} data="access-look">
      <AccessRows devices={devices} columns />
    </Card>
  );
}

export function AccessRows({
  devices,
  names = [],
  columns = false,
}: {
  /** The ones to show, in this order; null: all of them. */
  devices: readonly string[] | null;
  /** What they are called, until Home has told how they stand. */
  names?: readonly { id: string; name: string }[];
  /** Two beside each other where there is room. */
  columns?: boolean;
}) {
  const { tag } = useWebI18n();
  const w = homeAccessWords(tag);
  const doors = useHomeDoors(useAccessPlace(), { devices });
  if (doors.failed)
    return (
      <p className={s.empty} role="alert">
        {doors.failed}{' '}
        <button type="button" className={s.link} onClick={doors.retry}>
          {w.act.again}
        </button>
      </p>
    );
  if (doors.loading)
    return (
      <div className={s.rows} aria-busy="true">
        {names.length ? (
          names.map((n) => (
            <div key={n.id} className={s.row}>
              <div className={s.text}>
                <b>{n.name}</b>
                <small>{w.line.reading}</small>
              </div>
            </div>
          ))
        ) : (
          <p className={s.empty}>{w.line.reading}</p>
        )}
      </div>
    );
  if (!doors.doors.length) return <p className={s.empty}>{w.none}</p>;
  return (
    <>
      <div className={cx(s.rows, columns && doors.doors.length > 1 && s.columns)}>
        {doors.doors.map((door) => (
          <AccessRow key={door.view.device} door={door} press={doors.press} />
        ))}
      </div>
      <AccessConfirm confirm={doors.confirm} />
    </>
  );
}

function AccessRow({ door, press }: { door: HomeDoor; press: ReturnType<typeof useHomeDoors>['press'] }) {
  const { view } = door;
  return (
    <div className={s.row} data-access={view.device} data-access-state={view.state} data-tone={view.tone}>
      <div className={s.main}>
        <AccessMark view={view} />
        <div className={s.text}>
          <HomeLink target={{ kind: 'device', device: view.device }} className={s.name}>
            <b>{view.name}</b>
          </HomeLink>
          <p className={s.state} aria-live="polite">
            <strong className={s.word}>{view.word}</strong>
            {view.line ? (
              <span
                className={cx(view.line.tone === 'warn' && s.warn, view.line.tone === 'bad' && s.bad)}
                data-access-line=""
              >
                {view.line.text}
              </span>
            ) : null}
          </p>
        </div>
        <AccessActions door={door} onPress={(action, held) => press(view.device, action, held)} />
      </div>
      <AccessNotes door={door} />
    </div>
  );
}
