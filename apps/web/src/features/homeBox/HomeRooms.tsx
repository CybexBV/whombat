/** Home's Rooms tab and a room's page (docs/decisions/home.md): tiles, each floor's rooms as cards, a room's devices. */

import {
  type HomeDeviceRowView,
  type HomeFactIcon,
  type HomeViewOptions,
  homeBoxWords,
  homeFloorsView,
  homeNoRoomView,
  homeRoomPageView,
  overviewTiles,
  type PairedBox,
} from '@whombat/client/home-box';
import { type useHomeOverview, useHomeRoom } from '@whombat/client/home-box/react';
import {
  Activity,
  Blinds,
  ChevronRight,
  DoorOpen,
  Droplet,
  Gauge,
  Layers,
  Lightbulb,
  type LucideIcon,
  Plug,
  Thermometer,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useAppServices } from '../../app/providers';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import styles from './HomeSection.module.css';
import {
  BackLink,
  HomeLink,
  LiveMark,
  Problem,
  problemText,
  ShadowLine,
  Tiles,
  type Words,
} from './homeParts';

/* Rooms -------------------------------------------------------------------------------------------------------- */

export const FACT_ICONS: Record<HomeFactIcon, LucideIcon> = {
  lights: Lightbulb,
  blinds: Blinds,
  humidity: Droplet,
  someone: Activity,
  power: Plug,
  contact: DoorOpen,
  value: Gauge,
};

export function RoomsTab({
  overview,
  o,
  w,
}: {
  overview: NonNullable<ReturnType<typeof useHomeOverview>['data']>;
  o: HomeViewOptions;
  w: Words;
}) {
  const floors = homeFloorsView(overview, o);
  const noRoom = homeNoRoomView(overview, o);
  return (
    <>
      <Tiles tiles={overviewTiles(overview, o)} />
      {floors.map((f) => (
        <section key={f.id} className={styles.stack} aria-labelledby={`home-floor-${f.id}`}>
          <div className={styles.floor}>
            <h2 id={`home-floor-${f.id}`}>{f.name}</h2>
            <span>{f.count}</span>
          </div>
          <div className={styles.rooms}>
            {f.rooms.map((r) => (
              <HomeLink
                key={r.id}
                target={{ kind: 'room', room: r.id }}
                className={cx(styles.card, styles.room)}
              >
                <div className={styles.roomTop}>
                  <h3>{r.name}</h3>
                  <span className={styles.temp}>{r.temperature ?? ''}</span>
                </div>
                <div className={styles.facts}>
                  {r.facts.map((f) => (
                    <span
                      key={f.key}
                      className={cx(
                        styles.fact,
                        f.tone === 'on' && styles.factOn,
                        f.tone === 'em' && styles.factEm,
                        f.tone === 'warn' && styles.factWarn,
                      )}
                    >
                      <Icon icon={FACT_ICONS[f.icon]} size={15} />
                      {f.text}
                    </span>
                  ))}
                </div>
              </HomeLink>
            ))}
          </div>
        </section>
      ))}
      {noRoom ? (
        <>
          <div className={styles.floor}>
            <h2>{noRoom.title}</h2>
            <span>{noRoom.count}</span>
          </div>
          <HomeLink
            target={{ kind: 'tab', tab: 'devices' }}
            className={cx(styles.card, styles.lr, styles.first)}
          >
            <span className={styles.ic} aria-hidden="true">
              <Icon icon={Layers} size={18} />
            </span>
            <div className={styles.tx}>
              <b>{noRoom.row}</b>
              {noRoom.line ? <small>{noRoom.line}</small> : null}
            </div>
            <Icon icon={ChevronRight} size={18} />
          </HomeLink>
        </>
      ) : null}
      <ShadowLine text={w.section.shadowNote} />
    </>
  );
}

/* A room ------------------------------------------------------------------------------------------------------- */

export const GROUP_ICONS: Record<string, LucideIcon> = {
  lights: Lightbulb,
  blinds: Blinds,
  climate: Thermometer,
  sensors: Activity,
  power: Plug,
};

export function DeviceRows({ rows, o }: { rows: readonly HomeDeviceRowView[]; o: HomeViewOptions }) {
  const w = homeBoxWords(o.locale);
  return (
    <>
      {rows.map((row, i) => (
        <HomeLink
          key={row.id}
          target={{ kind: 'device', device: row.id }}
          className={cx(styles.lr, i === 0 && styles.first)}
        >
          <div className={styles.tx}>
            <b>{row.name}</b>
            <small className={styles.where}>{row.where}</small>
          </div>
          <div className={cx(styles.val, row.off && styles.off)} data-home-value={row.id}>
            {row.value}
            {row.differs ? (
              <small className={styles.warnText}>{w.compareStates.differs}</small>
            ) : row.sub ? (
              <small>{row.sub}</small>
            ) : null}
          </div>
        </HomeLink>
      ))}
    </>
  );
}

export function RoomPageView({
  room,
  box,
  o,
  w,
  banner,
}: {
  room: string;
  box: PairedBox;
  o: HomeViewOptions;
  w: Words;
  banner: ReactNode;
}) {
  const { homeBox } = useAppServices();
  const q = useHomeRoom(homeBox, room);
  const view = q.data ? homeRoomPageView(q.data, o) : null;
  return (
    <>
      <BackLink target={{ kind: 'tab', tab: 'rooms' }} label={w.section.backToRooms} />
      <div className={styles.top}>
        <h1 className={cx(styles.title, styles.titleSmall)}>{view?.name ?? ' '}</h1>
      </div>
      <p className={styles.sub}>
        {view ? (
          <>
            <span>{view.floor}</span>
            <span>{view.devices}</span>
          </>
        ) : null}
        <LiveMark box={box} w={w} o={o} />
      </p>
      <div className={styles.body}>
        {banner}
        {q.isError ? (
          <Problem w={w} text={problemText(q.error, w, o)} onRetry={() => void q.refetch()} />
        ) : view ? (
          <>
            {view.tiles.length ? <Tiles tiles={view.tiles} /> : null}
            <div className={view.columns[1].length ? styles.two : styles.stack}>
              {view.columns.map((column, c) =>
                column.length ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the two columns are fixed
                  <div key={c} className={styles.stack}>
                    {column.map((g) => (
                      <section key={g.group} className={styles.card}>
                        <div className={styles.ch}>
                          <span className={cx(styles.ic, g.lit && styles.lit)} aria-hidden="true">
                            <Icon icon={GROUP_ICONS[g.group] ?? Gauge} size={18} />
                          </span>
                          <div className={styles.chText}>
                            <h3>{g.title}</h3>
                            {g.sub ? <small>{g.sub}</small> : null}
                          </div>
                        </div>
                        <DeviceRows rows={g.rows} o={o} />
                      </section>
                    ))}
                  </div>
                ) : null,
              )}
            </div>
            <ShadowLine text={w.section.shadowNote} />
          </>
        ) : null}
      </div>
    </>
  );
}
