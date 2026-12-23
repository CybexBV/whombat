/**
 * Home's Rooms tab and a room's page (docs/decisions/home.md): tiles, each floor's rooms as cards, a room's devices. On
 * a shared Home box at Home API 2.1 also the scenes (the whole home's on Rooms, a room's on its page) and, closing a
 * room's page, its automations. From Home API 2.13 the rooms come before scenes, favourites and managing the home; a floor
 * folds by its heading (`RoomsFloors`). A room on the room-first pilot (Home API 2.13) leads with its lights instead
 * (`HomeRoomPilot`).
 */

import {
  type HealthCounts,
  type HomeDeviceRowView,
  type HomeFactIcon,
  type HomeViewOptions,
  homeBoxWords,
  homeNoRoomView,
  homeRoomPageView,
  homeRoomPreviewView,
  homeSectionNote,
  overviewTiles,
  type PairedBox,
} from '@whombat/client/home-box';
import { useHomeOverview, useHomeRoom } from '@whombat/client/home-box/react';
import {
  type HomeOverview,
  homeDiscoverySpoken,
  homeFoldFloorsView,
  homeHouseholdWords,
  homePowers,
  householdSpoken,
} from '@whombat/client/home-box-app';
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
import { RoomOffHere } from './HomeRuleEditorButtons';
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
import { TapTarget } from './householdParts';
import { RoomCards, RoomHeader } from './RoomCards';
import rc from './RoomCards.module.css';
import { FloorSection, useFloorFolds } from './RoomsFloors';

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
  const noRoom = homeNoRoomView(overview, o);
  const { ctx } = useHomeControls();
  // While Home only reads until Take over (Home API 2.23), the move's line closes Rooms instead.
  const here = useHomeBoxHere();
  const { folds, set: setFold } = useFloorFolds(here?.box ?? 'own', overview.floors);
  const manage = !!here && homePowers(here.role ?? 'member').setUp && homeDiscoverySpoken(here.version);
  const floors = homeFoldFloorsView(overview, { manage, folds }, o);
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
  // From 2.8 the overview counts the devices needing a look.
  const counts = (overview as { health?: HealthCounts }).health;
  const health = useHomeHealthHere(counts);
  const lookRooms = healthRooms(health);
  const favourites = <FavouritesCard roomNames={roomNames} />;
  // A suggestion after connecting something leads straight here.
  const scenes = (
    <TapTarget id="home-scenes">
      <HomeScenesCard />
    </TapTarget>
  );
  // Every floor with a room can take another, also one that shows no rooms here.
  const withRooms = overview.floors.filter((f) => f.rooms.length > 0);
  const manageBar = (
    <RoomsManageBar floors={withRooms} empty={overview.devices === 0 && withRooms.length === 0} />
  );
  // Where Home has its own start, Rooms is for the rooms: they come before the rest. A home without devices keeps its
  // first steps on top.
  const roomsFirst =
    householdSpoken(here?.version?.major === 2 ? here.version.minor : null) && overview.devices > 0;
  return (
    <>
      {roomsFirst ? null : favourites}
      {roomsFirst ? null : manageBar}
      <Tiles tiles={overviewTiles(overview, o)} />
      <HomeHealthCard counts={counts} health={health} o={o} />
      {roomsFirst ? null : scenes}
      {floors.map((f) => (
        <FloorSection
          key={f.id}
          floor={f}
          onOpen={(open) => setFold(f.id, open)}
          end={quick && f.hasLights ? <PlaceLightsOff where={{ floor: f.id }} name={f.name} /> : null}
        >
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
        </FloorSection>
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
      {roomsFirst ? scenes : null}
      {roomsFirst ? favourites : null}
      {roomsFirst ? manageBar : null}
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
  // The overview names the box's other rooms for the picker; Home's header reads it already.
  const overview = useHomeOverview(homeBox);
  const { ctx } = useHomeControls();
  const view = q.data ? homeRoomPageView(q.data, o, ctx) : null;
  const rules = useHomeRulesHere();
  const note = homeSectionNote(ctx.switching, { ...o, rules: useHomeSectionNoteRules() });
  const pilotHere = useRoomPilotHere();
  const pilot = useRoomPilotChoice(pilotHere, room) === 'pilot';
  const floors = useMemo(
    () =>
      (overview.data?.floors ?? []).map((f) => ({
        id: f.id,
        name: f.name,
        rooms: f.rooms.map((r) => ({ id: r.id, name: r.name })),
      })),
    [overview.data?.floors],
  );

  // The room-first pilot leads with the room's lights; its other cards, scenes and automations stay under them.
  if (pilot) {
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
              {rules ? <ScenesCard room={room} roomName={view.name} scenes={q.data.scenes ?? []} /> : null}
              <RoomCards
                cards={view.cards.filter((card) => card.kind !== 'lights')}
                room={room}
                roomName={view.name}
                o={o}
              />
              <RoomRules room={room} />
              <RoomOffHere room={room} roomName={view.name} />
              {note ? <ShadowLine text={note} icon={ctx.switching ? Info : undefined} /> : null}
            </>
          ) : null
        }
      />
    );
  }
  const preview = q.isPending ? homeRoomPreviewView(overview.data, room, o) : null;
  const heading = view ?? preview;
  return (
    <div className={rc.page}>
      <BackLink target={{ kind: 'tab', tab: 'rooms' }} label={w.section.backToRooms} />
      <RoomHeader
        room={room}
        name={heading?.name ?? null}
        art={heading?.art ?? null}
        floors={preview ? [] : floors}
        o={o}
        meta={
          <>
            {heading ? (
              <>
                <span>{heading.floor}</span>
                <span className={rc.deviceCount}>{heading.devices}</span>
              </>
            ) : null}
            {preview ? (
              <span role="status">{homeHouseholdWords(o.locale).state.loading}</span>
            ) : (
              <LiveMark box={box} w={w} o={o} />
            )}
          </>
        }
        scenes={
          rules && view && q.data ? (
            <ScenesCard room={room} roomName={view.name} scenes={q.data.scenes ?? []} dusk />
          ) : null
        }
      />
      {banner}
      {q.isError ? (
        <Problem w={w} text={problemText(q.error, w, o)} onRetry={() => void q.refetch()} />
      ) : preview?.tiles.length ? (
        <Tiles tiles={preview.tiles} />
      ) : view ? (
        <>
          <RoomCards cards={view.cards} room={room} roomName={view.name} o={o} />
          <RoomRules room={room} />
          <RoomOffHere room={room} roomName={view.name} />
          {note ? <ShadowLine text={note} icon={ctx.switching ? Info : undefined} /> : null}
        </>
      ) : null}
    </div>
  );
}
