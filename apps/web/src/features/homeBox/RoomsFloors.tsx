/**
 * A floor on Home's Rooms: its heading folds and opens its rooms and says how many there are and how many lights are on,
 * with All off beside it; rooms without devices are one line at the end for whoever may manage them. What someone folds
 * or opens is kept in this browser for this home.
 */
import {
  type HomeFloorFolds,
  type HomeFoldFloorView,
  homeFloorFoldsText,
  readHomeFloorFolds,
} from '@whombat/client/home-box-app';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import styles from './HomeSection.module.css';
import { HomeLink } from './homeParts';
import f from './RoomsFloors.module.css';

const foldsKey = (box: string) => `whombat:home:floors:${box}`;

function keptFolds(box: string): HomeFloorFolds {
  try {
    return readHomeFloorFolds(localStorage.getItem(foldsKey(box)));
  } catch {
    return new Map();
  }
}

/** The floors this person folded or opened in this home, and how to change one. */
export function useFloorFolds(box: string, floors: readonly { id: string }[]) {
  const [kept, setKept] = useState(() => ({ box, folds: keptFolds(box) }));
  const folds = kept.box === box ? kept.folds : keptFolds(box);
  const set = (floor: string, open: boolean) => {
    const next = new Map(folds).set(floor, open);
    setKept({ box, folds: next });
    try {
      localStorage.setItem(foldsKey(box), homeFloorFoldsText(next, floors));
    } catch {
      // A browser that keeps nothing keeps it for this visit only.
    }
  };
  return { folds, set };
}

export function FloorSection({
  floor,
  onOpen,
  end,
  children,
}: {
  floor: HomeFoldFloorView;
  onOpen: (open: boolean) => void;
  /** Beside the heading: its All off. */
  end?: ReactNode;
  /** Its rooms as cards. */
  children: ReactNode;
}) {
  const rooms = useId();
  const name = `home-floor-${floor.id}`;
  const said = (
    <>
      <span id={name} className={f.name}>
        {floor.name}
      </span>
      {floor.count || floor.lights ? (
        <span className={f.said}>
          {floor.count ? <span>{floor.count}</span> : null}
          {floor.lights ? <span className={f.lights}>{floor.lights}</span> : null}
        </span>
      ) : null}
    </>
  );
  return (
    <section className={styles.stack} aria-labelledby={name} data-home-floor={floor.id}>
      <div className={f.head}>
        <h2 className={f.title}>
          {floor.folds ? (
            <button
              type="button"
              className={f.fold}
              aria-expanded={floor.open}
              aria-controls={floor.open ? rooms : undefined}
              onClick={() => onOpen(!floor.open)}
            >
              {said}
              <Icon icon={ChevronDown} size={18} className={cx(f.chevron, floor.open && f.up)} />
            </button>
          ) : (
            <span className={f.fold}>{said}</span>
          )}
        </h2>
        {end ? <span className={f.end}>{end}</span> : null}
      </div>
      {floor.open ? (
        <div id={rooms} className={styles.stack}>
          {floor.rooms.length ? <div className={styles.rooms}>{children}</div> : null}
          {floor.empty ? <EmptyRooms empty={floor.empty} /> : null}
        </div>
      ) : null}
    </section>
  );
}

/** The rooms without devices: one quiet line that shows them, each opening its own page. */
function EmptyRooms({ empty }: { empty: NonNullable<HomeFoldFloorView['empty']> }) {
  const [open, setOpen] = useState(false);
  const list = useId();
  return (
    <div className={f.empty} data-home-empty-rooms="">
      <button
        type="button"
        className={f.emptyLine}
        aria-expanded={open}
        aria-controls={open ? list : undefined}
        onClick={() => setOpen(!open)}
      >
        {empty.label}
        <Icon icon={ChevronDown} size={16} className={cx(f.chevron, open && f.up)} />
      </button>
      {open ? (
        <ul id={list} className={f.emptyRooms}>
          {empty.rooms.map((r) => (
            <li key={r.id}>
              <HomeLink target={{ kind: 'room', room: r.id }} className={f.emptyRoom}>
                {r.name}
              </HomeLink>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
