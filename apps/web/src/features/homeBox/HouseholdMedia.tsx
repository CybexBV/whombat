/**
 * Players and screens on Home on the web (Home API 2.35, `docs/contracts/home-media.md`): each player's row with its
 * state as Home last heard it, its group, and a sheet with what the person may ask of it now. Every press is one action
 * with a request id of its own, sent once: nothing is queued, retried or sent again by itself, an offline player or an
 * offline app sends nothing, and an answer that never came is said as unknown. A player set to “Ask me” asks first, and
 * only the person's yes sends it. Words and decisions come from `@whombat/client/home-box-app` (`media.ts`).
 */
import { type HomeViewOptions, homeMediaNames, homeMediaWords } from '@whombat/client/home-box';
import {
  fillWords,
  HOME_MEDIA_LOUDER_STEP,
  type HomeMediaAccess,
  type HomeMediaActState,
  type HomeMediaPlayerView,
  homeAppErrorText,
  homeMediaAskText,
  homeMediaGroupView,
  homeMediaJoinAct,
  homeMediaJoinChoices,
  homeMediaOutcome,
  homeMediaPercentOf,
  homeMediaPlayerView,
  type MediaAct,
  type MediaKind,
  type MediaPlayerRow,
} from '@whombat/client/home-box-app';
import { useHomeMedia, useHomeMediaAct, useHomeMediaVolumes } from '@whombat/client/home-box-app/react';
import {
  CircleAlert,
  Disc3,
  Link2,
  type LucideIcon,
  Presentation,
  Projector,
  Radio,
  Speaker,
  Tv,
  WifiOff,
} from 'lucide-react';
import { type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
import { HomeAddMediaRow } from '../homeBoxApp/HomeConnectRows';
import { type HomeCamerasPlace, useHomeCamerasPlace } from './HouseholdCameras';
import c from './HouseholdMedia.module.css';
import { Button, Card, MoreButton, Notice, Row, Sheet } from './householdParts';

const KIND_ICONS: Record<MediaKind, LucideIcon> = {
  media_player: Speaker,
  tv: Tv,
  projector: Projector,
  projection_screen: Presentation,
  av_receiver: Speaker,
  radio_tuner: Radio,
  media_appliance: Disc3,
};

type Words = ReturnType<typeof homeMediaWords>;
type Send = (act: MediaAct) => void;

/** Players and screens on the open Home box's Home page, from 2.35. */
export function HouseholdMediaHere({
  o,
  rooms,
}: {
  o: HomeViewOptions;
  rooms?: ReadonlyMap<string, string> | null;
}) {
  const place = useHomeCamerasPlace();
  return place ? <HouseholdMedia place={place} o={o} rooms={rooms ?? null} /> : null;
}

export function HouseholdMedia({
  place,
  o,
  rooms,
}: {
  place: HomeCamerasPlace;
  o: HomeViewOptions;
  rooms: ReadonlyMap<string, string> | null;
}) {
  const w = useMemo(() => homeMediaWords(o.locale), [o.locale]);
  const media = useHomeMedia(place.app, {
    version: place.version,
    role: place.role,
    route: place.route,
    connected: place.connected,
  });
  const action = useHomeMediaAct(place.app, { box: place.box, session: place.session });
  const [open, setOpen] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const { access, rows, groups } = media;
  const names = useMemo(
    () => homeMediaNames(rows ?? [], groups, (id) => rooms?.get(id) ?? null),
    [rows, groups, rooms],
  );
  const views = useMemo(
    () => (rows ?? []).map((row) => homeMediaPlayerView(row, { access, groups, names, now: media.now }, o)),
    [rows, access, groups, names, media.now, o],
  );
  const groupViews = useMemo(
    () => (groups ?? []).map((g) => homeMediaGroupView(g, names, o)),
    [groups, names, o],
  );
  // Another Home box: its sheet closes with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the box matters here
  useEffect(() => setOpen(null), [place.box]);
  if (access.view === 'older') return null;
  if (media.error)
    return (
      <Card title={w.title} data="media">
        <Notice
          icon={WifiOff}
          role="alert"
          data="media-failed"
          action={<Button onClick={media.readAgain}>{w.readAgain}</Button>}
        >
          {homeAppErrorText(media.error, o)}
        </Notice>
      </Card>
    );
  // Nothing to show until Home lists a player: no card for a home without any, only the owner's way to add one.
  if (!views.length) return rows && place.connected ? <HomeAddMediaRow what="players" /> : null;

  const show = (key: string) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    action.dismiss();
    setOpen(key);
  };
  const shown = open ? (views.find((v) => v.key === open) ?? null) : null;
  return (
    <>
      <Card title={w.title} data="media">
        {!place.connected ? (
          <Notice icon={WifiOff} role="status" data="media-offline">
            {w.offline}
          </Notice>
        ) : null}
        {views.map((v) => (
          <Row
            key={v.key}
            icon={KIND_ICONS[v.kind]}
            tone={v.availability !== 'online' || !v.fresh ? 'amber' : undefined}
            title={v.name}
            detail={[v.roomName, v.line, v.stale].filter(Boolean).join(' · ')}
            data={`media:${v.key}`}
            onClick={() => show(v.key)}
          />
        ))}
        {groupViews.map((g) => (
          <Row
            key={g.key}
            icon={Link2}
            tone={g.availability !== 'online' ? 'amber' : undefined}
            title={g.name}
            detail={[g.line, g.missing].filter(Boolean).join(' · ')}
            data={`media-group:${g.key}`}
          />
        ))}
        {media.hasMore ? (
          <MoreButton onClick={media.more} disabled={media.readingMore}>
            {w.more}
          </MoreButton>
        ) : null}
      </Card>
      <PlayerSheet
        view={shown}
        rows={rows ?? []}
        access={access}
        names={names}
        state={action.state}
        sending={action.sending}
        onSend={(player, act, confirmed) => void action.act(player, act, { confirmed })}
        onClose={() => setOpen(null)}
        returnTo={opener}
        o={o}
      />
    </>
  );
}

function PlayerSheet({
  view,
  rows,
  access,
  names,
  state,
  sending,
  onSend,
  onClose,
  returnTo,
  o,
}: {
  view: HomeMediaPlayerView | null;
  rows: readonly MediaPlayerRow[];
  access: HomeMediaAccess;
  names: ReturnType<typeof homeMediaNames>;
  state: HomeMediaActState;
  sending: boolean;
  onSend: (player: string, act: MediaAct, confirmed: boolean) => void;
  onClose: () => void;
  returnTo: RefObject<HTMLElement | null>;
  o: HomeViewOptions;
}) {
  const w = useMemo(() => homeMediaWords(o.locale), [o.locale]);
  const [asking, setAsking] = useState<MediaAct | null>(null);
  const answer = useRef<HTMLSpanElement>(null);
  const key = view?.key ?? null;
  // A question belongs to the player it was asked about.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the player matters here
  useEffect(() => setAsking(null), [key]);
  useEffect(() => {
    // The question takes the focus at its yes, so the person hears it and answers it first.
    if (asking) answer.current?.querySelector('button')?.focus();
  }, [asking]);
  const mine = view !== null && state.status !== 'idle' && state.player === view.key;
  const outcome = mine ? homeMediaOutcome(state, names, o) : null;
  const blocked = view?.blocked ?? null;
  const off = view === null || blocked !== null || sending || asking !== null;
  const send: Send = (act) => {
    if (!view || off) return;
    if (view.controls?.ask) setAsking(act);
    else onSend(view.key, act, false);
  };
  const sure = () => {
    if (!view || !asking || sending) return;
    const act = asking;
    setAsking(null);
    // A yes is a new press with a request of its own, sent once.
    onSend(view.key, act, true);
  };
  const status =
    mine && state.status === 'sending'
      ? fillWords(w.control.sending, { name: view.name })
      : outcome && !outcome.urgent
        ? outcome.text
        : '';
  return (
    <Sheet
      open={view !== null}
      onClose={onClose}
      title={view?.name ?? ''}
      returnTo={returnTo}
      data="media-player"
      actions={
        <Button primary onClick={onClose}>
          {w.control.close}
        </Button>
      }
    >
      {view ? (
        <>
          <p className={c.status} data-media-line="">
            {[view.kindText, view.roomName, view.line].join(' · ')}
          </p>
          {view.stale ? <p className={c.hint}>{view.stale}</p> : null}
          {view.notes.map((n) => (
            <p key={n} className={c.hint}>
              {n}
            </p>
          ))}
          {view.last ? <p className={c.hint}>{view.last}</p> : null}
          <p className={c.status} role="status" aria-atomic="true" data-media-status="">
            {status}
          </p>
          {outcome?.urgent ? (
            <Notice icon={CircleAlert} role="alert" data={`media-${state.status}`}>
              {outcome.text}
            </Notice>
          ) : null}
          {blocked === 'away' ? (
            <Notice icon={WifiOff} data="media-away">
              {w.control.away}
            </Notice>
          ) : blocked === 'offline' ? (
            <Notice icon={WifiOff} data="media-player-offline">
              {w.control.offlineOne}
            </Notice>
          ) : blocked === 'look' ? (
            <Notice icon={CircleAlert} data="media-look">
              {w.row.look}
            </Notice>
          ) : !view.fresh ? (
            <Notice icon={CircleAlert} data="media-not-fresh">
              {w.control.notFresh}
            </Notice>
          ) : null}
          {asking ? (
            <Notice
              icon={CircleAlert}
              data="media-ask"
              action={
                <span ref={answer} className={c.line} data-media-answer="">
                  <Button primary onClick={sure}>
                    {w.control.askYes}
                  </Button>
                  <Button onClick={() => setAsking(null)}>{w.control.askNo}</Button>
                </span>
              }
            >
              {homeMediaAskText(view.key, asking, names, o)}
            </Notice>
          ) : null}
          {view.controls ? (
            <Controls
              key={view.key}
              view={view}
              rows={rows}
              access={access}
              names={names}
              disabled={off}
              send={send}
              w={w}
            />
          ) : null}
          <p className={c.once}>{w.control.once}</p>
        </>
      ) : null}
    </Sheet>
  );
}

function Controls({
  view,
  rows,
  access,
  names,
  disabled,
  send: onSend,
  w,
}: {
  view: HomeMediaPlayerView;
  rows: readonly MediaPlayerRow[];
  access: HomeMediaAccess;
  names: ReturnType<typeof homeMediaNames>;
  disabled: boolean;
  send: Send;
  w: Words;
}) {
  const ctl = view.controls;
  const id = useId();
  const { volume, setVolume, groupVolume, setGroupVolume, send } = useHomeMediaVolumes(ctl, onSend);
  const [source, setSource] = useState('');
  const [preset, setPreset] = useState('');
  const [position, setPosition] = useState('');
  const [members, setMembers] = useState<readonly string[]>([]);
  const [crossRoom, setCrossRoom] = useState(false);
  if (!ctl) return null;
  const of = (text: string) => `${text} · ${view.name}`;
  const percent = ctl.volume ? homeMediaPercentOf(volume, ctl.volume.max) : null;
  const groupPercent = homeMediaPercentOf(groupVolume);
  const at = position.trim() === '' ? undefined : homeMediaPercentOf(position);
  const choices = ctl.join ? homeMediaJoinChoices(view.row, rows, access, names) : [];
  const shownChoices = choices.filter((ch) => crossRoom || !ch.otherRoom);
  const joinAct = homeMediaJoinAct(
    view.row,
    choices.filter((ch) => members.includes(ch.player) && (crossRoom || !ch.otherRoom)),
    crossRoom,
    access,
  );
  return (
    <div data-media-controls="">
      {ctl.volume ? (
        <fieldset className={c.section}>
          <legend className={c.legend}>{w.control.volume}</legend>
          {ctl.volume.set ? (
            <div className={c.line}>
              <input
                id={`${id}-volume`}
                className={c.field}
                type="number"
                inputMode="numeric"
                min={0}
                max={ctl.volume.max}
                step={1}
                value={volume}
                onChange={(e) => setVolume(e.target.value)}
                aria-label={of(w.control.volume)}
                aria-describedby={`${id}-ceiling`}
                disabled={disabled}
              />
              <Button
                onClick={() => percent !== null && send({ kind: 'set_volume', percent })}
                disabled={disabled || percent === null}
                label={of(w.control.setVolume)}
              >
                {w.control.setVolume}
              </Button>
            </div>
          ) : null}
          <p id={`${id}-ceiling`} className={c.hint}>
            {fillWords(w.control.ceiling, { max: String(ctl.volume.max) })}
          </p>
          {ctl.volume.step ? (
            <div className={c.line}>
              <Button
                onClick={() =>
                  send({ kind: 'step_volume', direction: 'down', stepPct: HOME_MEDIA_LOUDER_STEP })
                }
                disabled={disabled}
                label={of(w.control.softer)}
              >
                {w.control.softer}
              </Button>
              <Button
                onClick={() =>
                  send({ kind: 'step_volume', direction: 'up', stepPct: HOME_MEDIA_LOUDER_STEP })
                }
                disabled={disabled}
                label={of(w.control.louder)}
              >
                {w.control.louder}
              </Button>
              <span className={c.quiet}>
                {fillWords(w.control.by, { step: String(HOME_MEDIA_LOUDER_STEP) })}
              </span>
            </div>
          ) : null}
        </fieldset>
      ) : null}
      {ctl.mute ? (
        <div className={c.section}>
          <div className={c.line}>
            {ctl.mute.muted !== true ? (
              <Button
                onClick={() => send({ kind: 'set_mute', muted: true })}
                disabled={disabled}
                label={of(w.control.mute)}
              >
                {w.control.mute}
              </Button>
            ) : null}
            {ctl.mute.muted !== false ? (
              <Button
                onClick={() => send({ kind: 'set_mute', muted: false })}
                disabled={disabled}
                label={of(w.control.unmute)}
              >
                {w.control.unmute}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {ctl.sources?.length ? (
        <fieldset className={c.section}>
          <legend className={c.legend}>{w.control.input}</legend>
          <div className={c.line}>
            <select
              className={c.select}
              value={source}
              onChange={(e) => setSource(e.target.value)}
              aria-label={of(w.control.input)}
              disabled={disabled}
            >
              <option value="" disabled>
                {w.editor.pickSource}
              </option>
              {ctl.sources.map((s) => (
                <option key={s.source} value={s.source}>
                  {s.name}
                </option>
              ))}
            </select>
            <Button
              onClick={() => source && send({ kind: 'select_source', source })}
              disabled={disabled || !source}
              label={of(w.control.chooseInput)}
            >
              {w.control.chooseInput}
            </Button>
          </div>
        </fieldset>
      ) : null}
      {ctl.presets?.length ? (
        <fieldset className={c.section}>
          <legend className={c.legend}>{w.control.radio}</legend>
          <div className={c.line}>
            <select
              className={c.select}
              value={preset}
              onChange={(e) => setPreset(e.target.value)}
              aria-label={of(w.control.radio)}
              disabled={disabled}
            >
              <option value="" disabled>
                {w.editor.pickPreset}
              </option>
              {ctl.presets.map((p) => (
                <option key={p.preset} value={p.preset}>
                  {p.name}
                </option>
              ))}
            </select>
            <Button
              onClick={() => preset && send({ kind: 'tune_radio', preset })}
              disabled={disabled || !preset}
              label={of(w.control.radio)}
            >
              {w.editor.preset}
            </Button>
          </div>
        </fieldset>
      ) : null}
      {ctl.power ? (
        <fieldset className={c.section}>
          <legend className={c.legend}>{w.control.power}</legend>
          <div className={c.line}>
            <Button
              onClick={() => send({ kind: 'display_power', on: true })}
              disabled={disabled}
              label={of(w.control.on)}
            >
              {w.control.on}
            </Button>
            <Button
              onClick={() => send({ kind: 'display_power', on: false })}
              disabled={disabled}
              label={of(w.control.off)}
            >
              {w.control.off}
            </Button>
          </div>
        </fieldset>
      ) : null}
      {ctl.screen ? (
        <fieldset className={c.section}>
          <legend className={c.legend}>{w.control.screen}</legend>
          <div className={c.line}>
            <input
              className={c.field}
              type="number"
              inputMode="numeric"
              min={0}
              max={100}
              step={1}
              value={position}
              onChange={(e) => setPosition(e.target.value)}
              aria-label={of(w.control.position)}
              aria-describedby={`${id}-position`}
              disabled={disabled}
            />
          </div>
          <p id={`${id}-position`} className={c.hint}>
            {w.control.positionHint}
          </p>
          <div className={c.line}>
            {(['deploy', 'retract'] as const).map((move) => (
              <Button
                key={move}
                onClick={() =>
                  at !== null &&
                  send({ kind: 'screen_power', move, ...(at === undefined ? {} : { positionPct: at }) })
                }
                disabled={disabled || at === null}
                label={of(w.control[move])}
              >
                {w.control[move]}
              </Button>
            ))}
            <Button
              onClick={() => send({ kind: 'screen_power', move: 'stop' })}
              disabled={disabled}
              label={of(w.control.stopMove)}
            >
              {w.control.stopMove}
            </Button>
          </div>
        </fieldset>
      ) : null}
      {ctl.keys?.length ? (
        <fieldset className={c.section}>
          <legend className={c.legend}>{w.control.keys}</legend>
          <div className={c.keys}>
            {ctl.keys.map((k) => (
              <Button
                key={k}
                onClick={() => send({ kind: 'remote_action', key: k })}
                disabled={disabled}
                label={of(w.keys[k])}
              >
                {w.keys[k]}
              </Button>
            ))}
          </div>
        </fieldset>
      ) : null}
      {ctl.join && choices.length ? (
        <fieldset className={c.section} data-media-join="">
          <legend className={c.legend}>{w.control.together}</legend>
          {choices.some((ch) => ch.otherRoom) ? (
            <label className={c.option}>
              <input
                type="checkbox"
                checked={crossRoom}
                onChange={(e) => setCrossRoom(e.target.checked)}
                disabled={disabled}
              />
              <span>{w.control.otherRooms}</span>
            </label>
          ) : null}
          {shownChoices.map((ch) => (
            <label key={ch.player} className={c.option}>
              <input
                type="checkbox"
                checked={members.includes(ch.player)}
                onChange={(e) =>
                  setMembers((m) => (e.target.checked ? [...m, ch.player] : m.filter((p) => p !== ch.player)))
                }
                disabled={disabled}
              />
              <span>{ch.otherRoom ? `${ch.name} · ${ch.roomName}` : ch.name}</span>
            </label>
          ))}
          <div className={c.line}>
            <Button
              onClick={() => joinAct && send(joinAct)}
              disabled={disabled || joinAct === null}
              label={of(w.control.join)}
            >
              {w.control.join}
            </Button>
          </div>
        </fieldset>
      ) : null}
      {ctl.leave ? (
        <div className={c.section}>
          <div className={c.line}>
            <Button
              onClick={() => send({ kind: 'group_leave', members: [view.key] })}
              disabled={disabled}
              label={of(w.control.leave)}
            >
              {w.control.leave}
            </Button>
          </div>
        </div>
      ) : null}
      {ctl.groupVolume ? (
        <fieldset className={c.section}>
          <legend className={c.legend}>{`${w.control.groupVolume} · ${ctl.groupVolume.name}`}</legend>
          <div className={c.line}>
            <input
              className={c.field}
              type="number"
              inputMode="numeric"
              min={0}
              max={100}
              step={1}
              value={groupVolume}
              onChange={(e) => setGroupVolume(e.target.value)}
              aria-label={`${w.control.groupVolume} · ${ctl.groupVolume.name}`}
              disabled={disabled}
            />
            <Button
              onClick={() =>
                ctl.groupVolume &&
                groupPercent !== null &&
                send({ kind: 'group_volume', group: ctl.groupVolume.group, percent: groupPercent })
              }
              disabled={disabled || groupPercent === null}
              label={`${w.control.setGroupVolume} · ${ctl.groupVolume.name}`}
            >
              {w.control.setGroupVolume}
            </Button>
          </div>
        </fieldset>
      ) : null}
    </div>
  );
}
