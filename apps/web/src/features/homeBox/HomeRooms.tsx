/**
 * Home's Rooms tab and a room's page (docs/decisions/home.md): tiles, each floor's rooms as cards, a room's devices. On
 * a shared Home box at Home API 2.1 also the scenes (the whole home's on Rooms, a room's on its page) and, closing a
 * room's page, its automations. A room on the room-first pilot (Home API 2.13) leads with its lights instead
 * (`HomeRoomPilot`).
 */

import {
  type HealthCounts,
  type HomeDeviceRowView,
  type HomeFactIcon,
  type HomeGroupView,
  type HomeViewOptions,
  homeBoxWords,
  homeFloorsView,
  homeNoRoomView,
  homeRoomPageView,
  homeSectionNote,
  overviewTiles,
  type PairedBox,
} from '@whombat/client/home-box';
import { type useHomeOverview, useHomeRoom } from '@whombat/client/home-box/react';
import type { HomeOverview } from '@whombat/client/home-box-app';
import { useHomeMoveReadsNote, useRoomPilotChoice } from '@whombat/client/home-box-app/react';
import {
  Activity,
  Blinds,
  ChevronRight,
  DoorOpen,
  Droplet,
  Eye,
  Gauge,
  Info,
  Layers,
  Lightbulb,
  type LucideIcon,
  Plug,
  Thermometer,
} from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeApi, useHomeBoxHere } from '../homeBoxApp/context';
import c from './HomeControls.module.css';
import { HealthMark, HomeHealthCard, healthRooms, RoomHealthMark, useHomeHealthHere } from './HomeHealth';
import { RoomsManageBar } from './HomeManage';
import { FavouritesCard, PlaceLightsOff, useHomeQuickHere } from './HomeQuick';
import { RoomPilotPage, useRoomPilotHere } from './HomeRoomPilot';
import {
  HomeScenesCard,
  RoomRules,
  ScenesCard,
  useHomeRulesHere,
  useHomeSectionNoteRules,
} from './HomeRules';
import styles from './HomeSection.module.css';
import {
  ControlColour,
  ControlLineText,
  ControlNoteText,
  ControlSlider,
  ControlStepper,
  ControlStop,
  ControlSwitch,
  useHomeControls,
} from './homeControls';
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
}: {
  overview: NonNullable<ReturnType<typeof useHomeOverview>['data']>;
  o: HomeViewOptions;
}) {
  const floors = homeFloorsView(overview, o);
  const noRoom = homeNoRoomView(overview, o);
  const { ctx } = useHomeControls();
  // While Home only reads until Take over (Home API 2.23), the move's line closes Rooms instead.
  const here = useHomeBoxHere();
  const reads = useHomeMoveReadsNote(
    here?.app ?? null,
    here?.version,
    here?.role,
    (overview as HomeOverview).migration?.state,
    o,
  );
  const note = homeSectionNote(ctx.switching, { ...o, rules: useHomeSectionNoteRules(), reads });
  const quick = useHomeQuickHere();
  const roomNames = useMemo(
    () => new Map(overview.floors.flatMap((f) => f.rooms.map((r) => [r.id, r.name] as const))),
    [overview.floors],
  );
  // A floor's “All off” only where it has lights.
  const lit = new Set(
    overview.floors
      .filter((f) => f.rooms.some((r) => r.facts.some((fact) => fact.fact === 'lights')))
      .map((f) => f.id),
  );
  // From 2.8 the overview counts the devices needing a look.
  const counts = (overview as { health?: HealthCounts }).health;
  const health = useHomeHealthHere(counts);
  const lookRooms = healthRooms(health);
  return (
    <>
      <FavouritesCard roomNames={roomNames} />
      <RoomsManageBar floors={floors} empty={overview.devices === 0 && floors.length === 0} />
      <Tiles tiles={overviewTiles(overview, o)} />
      <HomeHealthCard counts={counts} health={health} o={o} />
      <HomeScenesCard />
      {floors.map((f) => (
        <section key={f.id} className={styles.stack} aria-labelledby={`home-floor-${f.id}`}>
          <div className={styles.floor}>
            <h2 id={`home-floor-${f.id}`}>{f.name}</h2>
            <span>{f.count}</span>
            {quick && lit.has(f.id) ? (
              <span className={styles.floorEnd}>
                <PlaceLightsOff where={{ floor: f.id }} name={f.name} />
              </span>
            ) : null}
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
                  <RoomHealthMark count={lookRooms.get(r.id)} o={o} />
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
      {note ? <ShadowLine text={note} icon={reads ? Eye : ctx.switching ? Info : undefined} /> : null}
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

/**
 * A room's device rows. The name and its where-from line open the device; the value and its control sit beside it, so
 * a tap on a switch, a slider or Stop never opens the device.
 */
export function DeviceRows({ rows, o }: { rows: readonly HomeDeviceRowView[]; o: HomeViewOptions }) {
  const w = homeBoxWords(o.locale);
  return (
    <>
      {rows.map((row, i) => {
        const ctl = row.controls;
        return (
          <div key={row.id} className={cx(styles.lr, c.dev, i === 0 && styles.first)} data-home-row={row.id}>
            <HomeLink target={{ kind: 'device', device: row.id }} className={c.name}>
              <b>{row.name}</b>
              <HealthMark mark={row.health} />
              <small>{row.where}</small>
            </HomeLink>
            <div className={cx(styles.val, c.val, row.off && styles.off)} data-home-value={row.id}>
              {row.value}
              {ctl ? (
                <ControlLineText
                  line={ctl.line}
                  fallback={
                    row.differs ? <span className={styles.warnText}>{w.compareStates.differs}</span> : row.sub
                  }
                />
              ) : row.differs ? (
                <small className={styles.warnText}>{w.compareStates.differs}</small>
              ) : row.sub ? (
                <small>{row.sub}</small>
              ) : null}
            </div>
            {ctl?.slot ? (
              <div className={cx(c.slot, ctl.slot.kind === 'stepper' && c.inline)}>
                {ctl.slot.kind === 'slider' ? (
                  <ControlSlider view={ctl.slot} />
                ) : (
                  <ControlStepper view={ctl.slot} />
                )}
              </div>
            ) : null}
            {ctl?.toggle || ctl?.stop || ctl?.colour || ctl?.warmth ? (
              <div className={cx(c.tg, (ctl.colour || ctl.warmth) && c.tgColour)}>
                {ctl.colour || ctl.warmth ? <ControlColour view={ctl.colour} warmth={ctl.warmth} /> : null}
                {ctl.toggle ? <ControlSwitch view={ctl.toggle} /> : null}
                {ctl.stop ? <ControlStop view={ctl.stop} /> : null}
              </div>
            ) : null}
            {ctl?.note ? <ControlNoteText note={ctl.note} /> : null}
          </div>
        );
      })}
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
  const homeBox = useHomeApi();
  const q = useHomeRoom(homeBox, room);
  const { ctx } = useHomeControls();
  const view = q.data ? homeRoomPageView(q.data, o, ctx) : null;
  const rules = useHomeRulesHere();
  const quick = useHomeQuickHere();
  const note = homeSectionNote(ctx.switching, { ...o, rules: useHomeSectionNoteRules() });
  const pilotHere = useRoomPilotHere();
  const pilot = useRoomPilotChoice(pilotHere, room) === 'pilot';
  const groups = (column: readonly HomeGroupView[]) =>
    column.map((g) => (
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
    ));

  // The room-first pilot leads with the room's lights; its other rows, scenes and automations stay as they are.
  if (pilot) {
    const others = view ? view.columns.map((column) => column.filter((g) => g.group !== 'lights')) : [];
    const two = others.length > 1 && others.every((column) => column.length > 0);
    return (
      <RoomPilotPage
        here={pilotHere}
        room={room}
        name={view?.name ?? null}
        floor={view?.floor ?? null}
        o={o}
        banner={banner}
        rest={
          view && q.data ? (
            <>
              {view.tiles.some((t) => t.id !== 'lights') ? (
                <Tiles tiles={view.tiles.filter((t) => t.id !== 'lights')} />
              ) : null}
              {rules ? <ScenesCard room={room} roomName={view.name} scenes={q.data.scenes ?? []} /> : null}
              {others.some((column) => column.length) ? (
                <div className={two ? styles.two : styles.stack}>
                  {others.map((column, c) =>
                    column.length ? (
                      // biome-ignore lint/suspicious/noArrayIndexKey: the two columns are fixed
                      <div key={c} className={styles.stack}>
                        {groups(column)}
                      </div>
                    ) : null,
                  )}
                </div>
              ) : null}
              <RoomRules room={room} />
              {note ? <ShadowLine text={note} icon={ctx.switching ? Info : undefined} /> : null}
            </>
          ) : null
        }
      />
    );
  }
  return (
    <>
      <BackLink target={{ kind: 'tab', tab: 'rooms' }} label={w.section.backToRooms} />
      <div className={styles.top}>
        <h1 className={cx(styles.title, styles.titleSmall)}>{view?.name ?? ' '}</h1>
        {quick && view && q.data?.tiles.lights ? (
          <div className={styles.acts}>
            <PlaceLightsOff where={{ room }} name={view.name} />
          </div>
        ) : null}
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
            {rules && q.data ? (
              <ScenesCard room={room} roomName={view.name} scenes={q.data.scenes ?? []} />
            ) : null}
            <div className={view.columns[1].length ? styles.two : styles.stack}>
              {view.columns.map((column, c) =>
                column.length ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the two columns are fixed
                  <div key={c} className={styles.stack}>
                    {groups(column)}
                  </div>
                ) : null,
              )}
            </div>
            <RoomRules room={room} />
            {note ? <ShadowLine text={note} icon={ctx.switching ? Info : undefined} /> : null}
          </>
        ) : null}
      </div>
    </>
  );
}
