/**
 * Device health on the web (Home API 2.8; docs/decisions/home.md): the small mark on a device's row, the line on its
 * page, the Needs a look card on Rooms and the mark on a room's card. Only a Home box that speaks 2.8 is asked; a
 * Whombat's own Home and an older Home box show none of it.
 */

import {
  type DeviceHealth,
  type HealthCounts,
  type HomeHealthMark,
  type HomeViewOptions,
  homeHealthCardView,
  homeHealthLine,
  homeHealthNeedsLook,
  homeHealthRoomLabel,
  homeHealthRooms,
  homeHealthSpoken,
  homeHealthWords,
} from '@whombat/client/home-box';
import { useHomeHealth } from '@whombat/client/home-box-app/react';
import { BatteryLow, ChevronRight, CircleAlert, WifiOff } from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeBoxHere } from '../homeBoxApp/context';
import { HomeDoctor } from './HomeDoctor';
import h from './HomeHealth.module.css';
import styles from './HomeSection.module.css';
import { HomeLink } from './homeParts';

const glyph = (state: HomeHealthMark['state']) => (state === 'not_responding' ? WifiOff : BatteryLow);

/** The devices needing a look in the Home box open now, read only while it speaks 2.8 and its counts say so. */
export function useHomeHealthHere(counts: HealthCounts | null | undefined) {
  const here = useHomeBoxHere();
  const spoken = !!here && homeHealthSpoken(here.version);
  const health = useHomeHealth(here?.app ?? null, spoken && homeHealthNeedsLook(counts));
  return spoken ? health : null;
}

/** A device row's mark: “Not responding”, “Battery 12 %”. */
export function HealthMark({
  mark,
  place = 'after',
}: {
  mark: HomeHealthMark | null;
  /** Beside the name, or under the value. */
  place?: 'after' | 'under';
}) {
  if (!mark) return null;
  return (
    <span className={cx(h.mark, place === 'after' ? h.after : h.under)} data-home-health={mark.state}>
      <Icon icon={glyph(mark.state)} size={13} />
      {mark.label}
    </span>
  );
}

/** The line on a device's page while it needs a look. */
export function HealthLine({ health, o }: { health: DeviceHealth | null | undefined; o: HomeViewOptions }) {
  const line = homeHealthLine(health, o);
  if (!line) return null;
  return (
    <p className={h.line} data-home-health-line={line.state}>
      <Icon icon={glyph(line.state)} size={16} />
      <span>
        {line.text}
        {line.reason ? <small> {line.reason}</small> : null}
      </span>
    </p>
  );
}

/** Home Doctor opens independently of the device list, even if every device answers. */
export function HomeHealthCard(props: Parameters<typeof DeviceHealthCard>[0]) {
  return (
    <>
      <HomeDoctor o={props.o} />
      <DeviceHealthCard {...props} />
    </>
  );
}

/** Needs a look on Rooms: the devices not responding, then those with a low battery, each opening its page. */
function DeviceHealthCard({
  counts,
  health,
  o,
}: {
  counts: HealthCounts | null | undefined;
  health: ReturnType<typeof useHomeHealthHere>;
  o: HomeViewOptions;
}) {
  if (!health) return null;
  const view = homeHealthCardView(counts, health.list, o);
  if (!view) return null;
  const w = homeHealthWords(o.locale).card;
  return (
    <section className={styles.card} data-home-health-card="" aria-labelledby="home-health-title">
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={CircleAlert} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id="home-health-title">{view.title}</h3>
          <small>{view.sub}</small>
        </div>
      </div>
      {health.isError ? (
        <div className={cx(styles.lr, styles.first)}>
          <div className={styles.tx}>
            <small>{w.loadError}</small>
          </div>
          <button type="button" className={cx(styles.btn, styles.small)} onClick={health.refetch}>
            {w.retry}
          </button>
        </div>
      ) : (
        view.rows.map((r, i) => (
          <HomeLink
            key={r.device}
            target={{ kind: 'device', device: r.device }}
            className={cx(styles.lr, i === 0 && styles.first)}
          >
            <div className={h.row}>
              <div className={styles.tx}>
                <b>{r.name}</b>
                <small>{r.place}</small>
              </div>
              <span className={h.mark} data-home-health={r.state}>
                <Icon icon={glyph(r.state)} size={13} />
                {r.detail}
              </span>
            </div>
            <Icon icon={ChevronRight} size={18} />
          </HomeLink>
        ))
      )}
      {health.more ? (
        <div className={h.more}>
          <button
            type="button"
            className={cx(styles.btn, styles.small)}
            disabled={health.loadingMore}
            onClick={health.more}
          >
            {w.more}
          </button>
        </div>
      ) : null}
    </section>
  );
}

/** How many devices need a look in each room, from what the card read. */
export function healthRooms(health: ReturnType<typeof useHomeHealthHere>): ReadonlyMap<string, number> {
  return homeHealthRooms(health?.list?.rows ?? []);
}

/** The mark on a room's card. */
export function RoomHealthMark({ count, o }: { count: number | undefined; o: HomeViewOptions }) {
  if (!count) return null;
  return (
    <span className={cx(styles.fact, styles.factWarn)} data-home-room-health="">
      <Icon icon={CircleAlert} size={15} />
      {homeHealthRoomLabel(count, o)}
    </span>
  );
}
