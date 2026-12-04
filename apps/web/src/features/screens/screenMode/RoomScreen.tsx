/**
 * A tablet or wall screen added as a room screen: one room's lights, blinds and scenes for anyone who walks by, and the
 * camera still the owner picked. Always showing, no PIN, never doors, people or messages; it reads and acts only
 * through its own room's controller. Drawn with House's tiles on the screen page's dark ground.
 */

import { useDeskClock } from '@whombat/client/desk/react';
import { formatHouseSourceNotAnswering, formatHouseStatus, formatHouseWeather } from '@whombat/client/house';
import { houseRoomScreensWords } from '@whombat/client/house-room-screens';
import type { RoomScreenController } from '@whombat/client/session';
import { interpolate } from '@whombat/core/i18n';
import { formatClock } from '@whombat/core/text';
import { type RoomScreenBlindWidget, type RoomScreenLightWidget, roomScreenWidgets } from '@whombat/screen';
import { ChipIcon, ScreenChip } from '@whombat/screen/react';
import { Blinds, Camera, Lightbulb, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { cx } from '../../../components/cx';
import { useWebI18n } from '../../../i18n/provider';
import h from '../../house/House.module.css';
import { SCREEN_MODE_TEXT as T } from './model';
import r from './RoomScreen.module.css';

export function RoomScreenView({
  controller,
  chips,
  timeZone,
  onRemoved,
}: {
  controller: RoomScreenController;
  /** The screen page's own chips after Online: full screen. */
  chips?: React.ReactNode;
  timeZone?: string | undefined;
  onRemoved: () => void;
}) {
  const { tag } = useWebI18n();
  const locale = tag ?? 'en';
  const words = houseRoomScreensWords(locale).screen;
  const snap = useSyncExternalStore(
    useCallback((change) => controller.onChange(change), [controller]),
    () => controller.snapshot(),
  );
  const now = useDeskClock(true, 1000);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const [failed, setFailed] = useState(false);
  const removed = useRef(onRemoved);
  removed.current = onRemoved;

  useEffect(() => {
    if (snap.status === 'revoked') removed.current();
  }, [snap.status]);
  useEffect(() => {
    if (!failed) return;
    const timer = setTimeout(() => setFailed(false), 6000);
    return () => clearTimeout(timer);
  }, [failed]);

  const state = snap.state;
  const zone = state?.timeZone ?? timeZone;
  const online = snap.status === 'ready' || snap.status === 'loading';

  // One tap at a time per control; the room reads again after it, so a box without live updates shows it too.
  const run = async (key: string, input: Parameters<RoomScreenController['act']>[0]) => {
    if (pending.has(key)) return;
    setFailed(false);
    setPending((cur) => new Set(cur).add(key));
    try {
      const result = await controller.act(input);
      if (result.outcome === 'failed') setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setPending((cur) => {
        const next = new Set(cur);
        next.delete(key);
        return next;
      });
      void controller.refresh();
    }
  };

  const head = (title: string, line?: string | null) => (
    <header className={r.head}>
      <div className={r.headText}>
        <h1 className={r.room}>{title}</h1>
        {line ? <p className={r.line}>{line}</p> : null}
      </div>
      <div className={r.headEnd}>
        <span className={r.clock}>
          {formatClock(now, zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)}
        </span>
        <ScreenChip icon={<ChipIcon name="online" />} {...(online ? {} : { tone: 'warn' as const })}>
          {online ? T.online : T.offline}
        </ScreenChip>
        {chips}
      </div>
    </header>
  );

  if (!state) {
    return (
      <div data-theme="dark" className={r.page} data-screen-mode="room">
        {head(words.loading)}
      </div>
    );
  }

  const model = roomScreenWidgets(state);
  const room = model.roomName ?? state.screen.name;
  const weather = model.weather ? formatHouseWeather(model.weather, locale) : null;
  const outage = model.outages[0];
  const nothing =
    model.lights.length === 0 && model.blinds.length === 0 && model.scenes.length === 0 && !model.camera;

  return (
    <div data-theme="dark" className={r.page} data-screen-mode="room">
      {head(model.unassigned ? state.screen.name : room, weather)}
      {outage ? (
        <p className={r.note} role="status">
          {formatHouseSourceNotAnswering(outage, locale, zone ? { timeZone: zone } : undefined).title}
        </p>
      ) : null}
      {failed ? (
        <p className={cx(r.note, r.noteBad)} role="alert">
          {words.didntWork}
        </p>
      ) : null}

      {model.unassigned ? (
        <p className={r.empty}>{words.noRoom}</p>
      ) : nothing ? (
        <p className={r.empty}>{interpolate(words.empty, { room })}</p>
      ) : (
        <div className={r.body}>
          {model.lights.length > 0 ? (
            <section aria-labelledby="room-lights">
              <h2 className={r.sh} id="room-lights">
                {words.lights}
              </h2>
              <div className={cx(h.tiles, r.tiles)}>
                {model.lights.map((light) => (
                  <LightTile
                    key={light.capabilityId}
                    light={light}
                    busy={pending.has(light.capabilityId)}
                    line={lightLine(light, words)}
                    onToggle={() =>
                      void run(light.capabilityId, {
                        kind: 'capability',
                        deviceId: light.deviceId,
                        capabilityId: light.capabilityId,
                        action: light.toggleAction,
                      })
                    }
                  />
                ))}
              </div>
            </section>
          ) : null}

          {model.blinds.length > 0 ? (
            <section aria-labelledby="room-blinds">
              <h2 className={r.sh} id="room-blinds">
                {words.blinds}
              </h2>
              <div className={cx(h.tiles, r.tiles)}>
                {model.blinds.map((blind) => (
                  <BlindTile
                    key={blind.capabilityId}
                    blind={blind}
                    words={words}
                    locale={locale}
                    busy={pending.has(blind.capabilityId)}
                    onAct={(action) =>
                      void run(blind.capabilityId, {
                        kind: 'capability',
                        deviceId: blind.deviceId,
                        capabilityId: blind.capabilityId,
                        action,
                      })
                    }
                  />
                ))}
              </div>
            </section>
          ) : null}

          {model.scenes.length > 0 ? (
            <section aria-labelledby="room-scenes">
              <h2 className={r.sh} id="room-scenes">
                {words.scenes}
              </h2>
              <div className={cx(h.tiles, r.tiles)}>
                {model.scenes.map((scene) => (
                  <div key={scene.id} className={cx(h.tile, r.tile)}>
                    <div className={h.tileTop}>
                      <span className={h.tileIc}>
                        <Sparkles size={18} strokeWidth={1.8} aria-hidden="true" />
                      </span>
                      <span className={h.tileNm}>{scene.name}</span>
                    </div>
                    <span className={h.tileLn}>
                      {words.steps(scene.actionCount, { count: scene.actionCount })}
                    </span>
                    <div className={r.actions}>
                      <button
                        type="button"
                        className={cx(r.button, r.buttonGo)}
                        disabled={pending.has(scene.id)}
                        aria-label={`${words.run} ${scene.name}`}
                        onClick={() => void run(scene.id, { kind: 'scene', sceneId: scene.id })}
                      >
                        {words.run}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {model.camera ? (
            <section aria-labelledby="room-camera">
              <h2 className={r.sh} id="room-camera">
                {words.camera}
              </h2>
              {/* Its own still per camera: a switch to another never shows the one before. */}
              <CameraStill
                key={model.camera.deviceId}
                controller={controller}
                name={model.camera.name}
                noStill={words.noStill}
              />
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}

type ScreenWords = ReturnType<typeof houseRoomScreensWords>['screen'];

function lightLine(light: RoomScreenLightWidget, words: ScreenWords): string {
  if (!light.available) return words.unavailable;
  if (!light.on) return words.off;
  return light.brightness !== null && light.supportsBrightness
    ? interpolate(words.onAt, { pct: light.brightness })
    : words.on;
}

function LightTile({
  light,
  line,
  busy,
  onToggle,
}: {
  light: RoomScreenLightWidget;
  line: string;
  busy: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={cx(h.tile, r.tile, light.on && h.tileLit, light.stale && h.stale)}
      aria-pressed={light.on}
      aria-busy={busy || undefined}
      disabled={!light.canAct}
      onClick={onToggle}
    >
      <span className={h.tileTop}>
        <span className={h.tileIc}>
          <Lightbulb size={18} strokeWidth={1.8} aria-hidden="true" />
        </span>
        <span className={h.tileNm}>{light.name}</span>
      </span>
      <span className={cx(h.tileLn, h.tileLnWide)}>{line}</span>
    </button>
  );
}

function BlindTile({
  blind,
  words,
  locale,
  busy,
  onAct,
}: {
  blind: RoomScreenBlindWidget;
  words: ScreenWords;
  locale: string;
  busy: boolean;
  onAct: (action: RoomScreenBlindWidget['openAction']) => void;
}) {
  // As House says a blind's state everywhere: Open, Closed, Closing, or how far open.
  const line = !blind.available
    ? words.unavailable
    : formatHouseStatus(
        {
          kind: 'cover',
          state: blind.coverState ?? 'unknown',
          ...(blind.supportsPosition && blind.position !== null ? { position: blind.position } : {}),
        },
        locale,
      );
  const can = blind.canAct && !busy;
  return (
    <div className={cx(h.tile, r.tile, blind.stale && h.stale)}>
      <div className={h.tileTop}>
        <span className={h.tileIc}>
          <Blinds size={18} strokeWidth={1.8} aria-hidden="true" />
        </span>
        <span className={h.tileNm}>{blind.name}</span>
      </div>
      <span className={cx(h.tileLn, h.tileLnWide)}>{line}</span>
      <div className={r.actions}>
        <button
          type="button"
          className={r.button}
          disabled={!can}
          aria-label={`${words.open} ${blind.name}`}
          onClick={() => onAct(blind.openAction)}
        >
          {words.open}
        </button>
        <button
          type="button"
          className={r.button}
          disabled={!can}
          aria-label={`${words.close} ${blind.name}`}
          onClick={() => onAct(blind.closeAction)}
        >
          {words.close}
        </button>
        {blind.stopAction ? (
          <button
            type="button"
            className={r.button}
            disabled={!can}
            aria-label={`${words.stop} ${blind.name}`}
            onClick={() => blind.stopAction && onAct(blind.stopAction)}
          >
            {words.stop}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The owner's camera still, read again every minute while the screen shows. A still that can't be read now goes away
 * and says so, rather than leaving an old picture up as if it were current.
 */
function CameraStill({
  controller,
  name,
  noStill,
}: {
  controller: RoomScreenController;
  name: string;
  noStill: string;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [none, setNone] = useState(false);
  useEffect(() => {
    let live = true;
    const ctrl = new AbortController();
    const load = async () => {
      try {
        const image = await controller.loadCameraImage({ signal: ctrl.signal });
        if (!live) return;
        if (image) {
          setSrc(`data:${image.type};base64,${image.data}`);
          setNone(false);
        } else {
          setSrc(null);
          setNone(true);
        }
      } catch {
        if (!live) return;
        setSrc(null);
        setNone(true);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => {
      live = false;
      ctrl.abort();
      clearInterval(timer);
    };
  }, [controller]);
  return (
    <figure className={r.camera}>
      {src ? (
        <img className={r.cameraImage} src={src} alt={name} />
      ) : (
        <div className={r.cameraNone}>
          <Camera size={22} strokeWidth={1.8} aria-hidden="true" />
          <span>{none ? noStill : name}</span>
        </div>
      )}
      <figcaption className={r.cameraName}>{name}</figcaption>
    </figure>
  );
}
