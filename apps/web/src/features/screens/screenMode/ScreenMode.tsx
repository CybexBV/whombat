/**
 * A tablet or a computer by a monitor as a screen (Whombat desk-display.md DK-146; desk-display-web.md AP-5960…): *Use
 * as a screen* shows six letters for ten minutes (the mockups' tablet in `f-add`) and waits for the person to type them
 * in Settings → Screens → Add a screen; then the device draws its screen full-window from `screen.state` (every 10 s,
 * sooner after a touch), with *Online* and the lock in the top bar, *Unlock* with the PIN on a PIN pad, a full screen
 * button and the screen kept awake. Its modal says to answer on the phone or at the box: a screen elsewhere never
 * answers (DK-138). Removed in Settings, it shows *Use as a screen* again.
 */
import {
  DESK_SCREEN_CODE_TTL_S,
  type DeskGrid,
  type DisplayEnrolApi,
  fillDeskWords,
  type ScreenApi,
  type ScreenLock,
  type ScreenState,
} from '@whombat/client/desk';
import { useDeskClock } from '@whombat/client/desk/react';
import { formatClock } from '@whombat/core/text';
import type {
  ScreenControlAnswer,
  ScreenControlRequest,
  ScreenSceneAnswer,
  ScreenSceneRequest,
} from '@whombat/screen';
import { ChipIcon, Screen, ScreenChip } from '@whombat/screen/react';
import { Lock, LockOpen, Maximize, Minimize } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { Modal, ModalTitle } from '../../../components/Modal';
import { useWebI18n } from '../../../i18n/provider';
import { COUNCIL_ART, NO_ATTENTION, useScreenModeImages } from '../drawing';
import { useWakeLock } from '../wakeLock';
import {
  assistantOf,
  deviceKind,
  lettersShown,
  pollDelay,
  relockDue,
  STATUS_POLL_MS,
  screenRemoved,
  showsHome,
  SCREEN_MODE_TEXT as T,
} from './model';
import m from './ScreenMode.module.css';

/** What this device keeps about being a screen, per Whombat: its screen's id and name. */
export interface ScreenRecord {
  id: string;
  name: string;
}

/** How the screen page reaches its Whombat: the six letters' session, then the screen's own. */
export interface ScreenModeDeps {
  /** An unenrolled session with this device's screen key. */
  enrol(): { api: DisplayEnrolApi; close(): void };
  /** The screen's session, once it's a screen. */
  screen(): { api: ScreenApi; close(): void };
  load(): ScreenRecord | null;
  save(record: ScreenRecord | null): void;
  /** “iPad · Safari”: how it shows in Settings → Screens. */
  label: string;
  /** Leave screen mode: the page's other ways in. */
  onLeave(): void;
  /** Removed in Settings: its key was revoked, so becoming a screen again needs a new one. */
  onRemoved?(): void;
  /** The time zone the screen draws in when its Whombat doesn't say the person's (an older box). */
  timeZone?: string;
}

export function ScreenModePage({ deps }: { deps: ScreenModeDeps }) {
  const [record, setRecord] = useState<ScreenRecord | null>(() => deps.load());
  if (!record)
    return (
      <Letters
        deps={deps}
        onAdded={(r) => {
          deps.save(r);
          setRecord(r);
        }}
      />
    );
  return (
    <LiveScreen
      deps={deps}
      onRemoved={() => {
        deps.save(null);
        setRecord(null);
        deps.onRemoved?.();
      }}
    />
  );
}

/* The six letters -------------------------------------------------------------------------------------------------- */

function Letters({ deps, onAdded }: { deps: ScreenModeDeps; onAdded: (record: ScreenRecord) => void }) {
  const [code, setCode] = useState<{ code: string; requestId: string } | null>(null);
  const [state, setState] = useState<'asking' | 'waiting' | 'expired' | 'failed'>('asking');
  const [round, setRound] = useState(0);
  const added = useRef(onAdded);
  added.current = onAdded;
  const kind = deviceKind(navigator.userAgent, navigator.maxTouchPoints > 1);

  useEffect(() => {
    void round;
    const { api, close } = deps.enrol();
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = (requestId: string) => {
      timer = setTimeout(async () => {
        if (!live) return;
        try {
          const s = await api.status(requestId);
          if (!live) return;
          if (s.state === 'added' && s.screen) return added.current({ id: s.screen.id, name: s.screen.name });
          if (s.state === 'expired') return setState('expired');
          poll(requestId);
        } catch {
          if (live) poll(requestId);
        }
      }, STATUS_POLL_MS);
    };
    (async () => {
      try {
        const r = await api.request({ label: deps.label, platform: 'web' });
        if (!live) return;
        setCode({ code: r.code, requestId: r.requestId });
        setState('waiting');
        poll(r.requestId);
      } catch {
        if (live) setState('failed');
      }
    })();
    return () => {
      live = false;
      clearTimeout(timer);
      close();
    };
  }, [deps, round]);

  return (
    <div data-theme="dark" className={m.lettersPage} data-screen-mode="letters">
      <div className={m.lettersCard}>
        <p className={m.on}>{fillDeskWords(T.on, { device: kind })}</p>
        <h1 className={m.lettersTitle}>{T.title}</h1>
        <p className={m.steps}>{T.steps}</p>
        {state === 'waiting' && code ? (
          <>
            <p className={m.code}>
              <span aria-hidden="true">{lettersShown(code.code)}</span>
              <span className={m.srOnly}>{code.code.split('').join(' ')}</span>
            </p>
            <p className={m.works}>
              {fillDeskWords(T.works, { minutes: Math.round(DESK_SCREEN_CODE_TTL_S / 60) })}
            </p>
          </>
        ) : state === 'expired' || state === 'failed' ? (
          <>
            <p className={m.works}>{state === 'expired' ? T.expired : T.failed}</p>
            <button type="button" className={m.button} onClick={() => setRound((n) => n + 1)}>
              {T.again}
            </button>
          </>
        ) : (
          <p className={m.code} aria-hidden="true">
            ···
          </p>
        )}
        <button type="button" className={m.link} onClick={deps.onLeave}>
          {T.back}
        </button>
      </div>
    </div>
  );
}

/* The screen ------------------------------------------------------------------------------------------------------- */

/** The window in logical pixels, as `screen.state` says it (200 at least, as the contract takes). */
const windowSize = () => ({
  width: Math.max(200, Math.round(window.innerWidth)),
  height: Math.max(200, Math.round(window.innerHeight)),
});

function useWindowSize() {
  const read = windowSize;
  const [size, setSize] = useState(read);
  useEffect(() => {
    const on = () => setSize(read());
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return size;
}

function LiveScreen({ deps, onRemoved }: { deps: ScreenModeDeps; onRemoved: () => void }) {
  const { tag: uiLocale } = useWebI18n();
  const size = useWindowSize();
  const [state, setState] = useState<ScreenState | null>(null);
  const [online, setOnline] = useState(true);
  const [pinPad, setPinPad] = useState(false);
  const [pageContainer, setPageContainer] = useState<HTMLDivElement | null>(null);
  const now = useDeskClock(true, 1000);
  const touchedAt = useRef<number | null>(null);
  const [kick, setKick] = useState(0);
  const apiRef = useRef<ScreenApi | null>(null);
  const removed = useRef(onRemoved);
  removed.current = onRemoved;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  useWakeLock();
  const loadImage = useScreenModeImages(useCallback(() => apiRef.current, []));

  // `screen.state` every 10 s, every 3 s for two minutes after a touch or while Home's widgets show; `known` keeps
  // unchanged answers small. A kick (a touch after a while, unlocking, a Home control's answer) asks at once on the
  // same session: the session reconnects by itself, and opening a new one would hold up a control sent meanwhile.
  const askNow = useRef<() => void>(() => {});
  useEffect(() => {
    const { api, close } = deps.screen();
    apiRef.current = api;
    let live = true;
    let etag: string | undefined;
    let home = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asking = false;
    let again = false;
    const ask = async () => {
      if (!live) return;
      if (asking) {
        again = true;
        return;
      }
      clearTimeout(timer);
      asking = true;
      try {
        const r = await api.state({ size: sizeRef.current, ...(etag ? { known: etag } : {}) });
        if (!live) return;
        setOnline(true);
        if (!('same' in r)) {
          etag = r.etag;
          home = showsHome(r.grid?.views);
          setState(r);
        }
      } catch (error) {
        if (!live) return;
        if (screenRemoved(error)) {
          asking = false;
          return removed.current();
        }
        setOnline(false);
      }
      asking = false;
      if (!live) return;
      if (again) {
        again = false;
        void ask();
        return;
      }
      timer = setTimeout(ask, pollDelay(Date.now(), touchedAt.current, home));
    };
    askNow.current = () => void ask();
    void ask();
    return () => {
      live = false;
      clearTimeout(timer);
      askNow.current = () => {};
      apiRef.current = null;
      close();
    };
  }, [deps]);
  useEffect(() => {
    if (kick > 0) askNow.current();
  }, [kick]);
  // A Home widget's control, sent as this screen; its answer reads the screen again at once.
  const control = useCallback(async (request: ScreenControlRequest): Promise<ScreenControlAnswer> => {
    const api = apiRef.current;
    if (!api?.control) return { ok: false, error: { code: 'not_linked' } };
    try {
      return await api.control(request);
    } finally {
      askNow.current();
    }
  }, []);
  // A room's scene pressed on its Scenes widget, sent as this screen the same way.
  const scene = useCallback(async (request: ScreenSceneRequest): Promise<ScreenSceneAnswer> => {
    const api = apiRef.current;
    if (!api?.scene) return { ok: false, error: { code: 'not_linked' } };
    try {
      return await api.scene(request);
    } finally {
      askNow.current();
    }
  }, []);

  const touch = useCallback(() => {
    const first = touchedAt.current === null || Date.now() - touchedAt.current > 3000;
    touchedAt.current = Date.now();
    // A touch after a while asks at once: it may be unlocked now, or someone wants to see what's new.
    if (first) setKick((n) => n + 1);
  }, []);

  // Unlocked, it locks itself two minutes after the last touch: keep unlockedAt until locked is confirmed and retry on failure.
  const unlockedAt = useRef<number | null>(null);
  const locking = useRef(false);
  const lockRetryAt = useRef(0);
  const lockFailures = useRef(0);
  const isUnlocked = state?.lock.state === 'unlocked';
  useEffect(() => {
    if (isUnlocked) {
      unlockedAt.current = unlockedAt.current ?? Date.now();
    } else {
      unlockedAt.current = null;
      lockRetryAt.current = 0;
      lockFailures.current = 0;
    }
  }, [isUnlocked]);
  useEffect(() => {
    if (!isUnlocked || locking.current) return;
    if (now < lockRetryAt.current) return;
    if (!relockDue(now, touchedAt.current, unlockedAt.current)) return;
    const api = apiRef.current;
    if (!api) return;
    locking.current = true;
    void api
      .lock()
      .then(() => {
        lockFailures.current = 0;
        // Brief pause while the immediate state poll confirms the locked state; retries if it stays unlocked.
        lockRetryAt.current = now + 5_000;
        setKick((n) => n + 1);
      })
      .catch(() => {
        const failures = lockFailures.current + 1;
        lockFailures.current = failures;
        const delay = Math.min(30_000, 5_000 * 2 ** (failures - 1));
        lockRetryAt.current = now + delay;
      })
      .finally(() => {
        locking.current = false;
      });
  }, [isUnlocked, now]);

  if (!state) return <div data-theme="dark" className={m.screenPage} data-screen-mode="screen" />;
  const lock = state.lock;
  const unlocked = lock.state === 'unlocked';
  const chips = (
    <>
      <ScreenChip icon={<ChipIcon name="online" />} {...(online ? {} : { tone: 'warn' as const })}>
        {online ? T.online : T.offline}
      </ScreenChip>
      <button
        type="button"
        className={m.chipButton}
        onClick={() => {
          if (unlocked)
            void apiRef.current
              ?.lock()
              .then(() => setKick((n) => n + 1))
              .catch(() => {});
          else setPinPad(true);
        }}
      >
        <Icon icon={unlocked ? LockOpen : Lock} size={16} />
        {unlocked ? T.unlocked : T.locked}
      </button>
      <FullscreenChip />
    </>
  );
  // *Only the time* (DK-138): the runtime sends no grid; the screen draws its clock alone.
  const grid: DeskGrid = state.grid ?? {
    screen: state.screen.id,
    layout: {
      pages: [{ id: 'p_time', name: ' ', layouts: { '1x1': [] }, last: '1x1' }],
      turn: 'touch',
      size: 'normal',
    },
    views: [],
    attention: NO_ATTENTION,
    popups: state.screen.popups,
  };
  return (
    <div ref={setPageContainer} data-theme="dark" className={m.screenPage} data-screen-mode="screen">
      <Screen
        // The clock alone is a screen of its own, so the page shown before comes back with the grid.
        key={state.grid ? 'grid' : 'time'}
        keep={state.grid ? state.screen.id : undefined}
        width={size.width}
        height={size.height}
        grid={grid}
        calm={state.calm}
        name={state.whombat}
        assistant={assistantOf(state)}
        timeZone={state.timeZone ?? deps.timeZone}
        locale={uiLocale}
        now={now}
        chips={chips}
        onlyTime={state.grid === null}
        loadImage={loadImage}
        {...COUNCIL_ART}
        onTouch={touch}
        onUnlock={() => setPinPad(true)}
        onControl={control}
        onScene={scene}
        answerElsewhere
        locked={!unlocked}
      />
      <PinPad
        open={pinPad}
        lock={lock}
        container={pageContainer}
        onClose={() => setPinPad(false)}
        onPin={async (pin) => {
          const api = apiRef.current;
          if (!api) return null;
          const next = await api.unlock(pin);
          if (next.state === 'unlocked') {
            setPinPad(false);
            setKick((n) => n + 1);
          }
          return next;
        }}
      />
    </div>
  );
}

function FullscreenChip() {
  const [full, setFull] = useState(
    () => typeof document !== 'undefined' && document.fullscreenElement !== null,
  );
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  if (typeof document === 'undefined' || !document.fullscreenEnabled) return null;
  return (
    <button
      type="button"
      className={m.chipButton}
      aria-label={full ? T.exitFullscreen : T.fullscreen}
      onClick={() =>
        void (full ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {})
      }
    >
      <Icon icon={full ? Minimize : Maximize} size={16} />
    </button>
  );
}

/** *Unlock* with the PIN: a PIN pad inside the shared Modal, staying synced with lock updates and backoff expiry. */
function PinPad({
  open,
  lock,
  container,
  onClose,
  onPin,
}: {
  open: boolean;
  lock: ScreenLock;
  container: HTMLElement | null;
  onClose: () => void;
  onPin: (pin: string) => Promise<ScreenLock | null>;
}) {
  const [pin, setPin] = useState('');
  const [answer, setAnswer] = useState<ScreenLock>(lock);
  const [busy, setBusy] = useState(false);
  const [, setNowTick] = useState(0);

  // Sync with updated lock props from state polls and clear entered digits whenever the pad opens or closes.
  useEffect(() => {
    setAnswer(lock);
  }, [lock]);
  useEffect(() => {
    if (!open) {
      setPin('');
      setAnswer(lock);
    }
  }, [open, lock]);

  const retryMs = answer.state === 'backoff' && answer.retryAt ? Date.parse(answer.retryAt) : Number.NaN;
  const backoffActive = answer.state === 'backoff' && (!Number.isFinite(retryMs) || retryMs > Date.now());

  useEffect(() => {
    if (!open || !backoffActive || !Number.isFinite(retryMs)) return;
    const wait = Math.max(0, retryMs - Date.now());
    const timer = setTimeout(() => setNowTick((n) => n + 1), wait + 1);
    return () => clearTimeout(timer);
  }, [open, backoffActive, retryMs]);

  const message = useMemo(() => {
    if (!answer.hasPin) return T.noPin;
    if (backoffActive && answer.retryAt)
      return fillDeskWords(T.pinWait, {
        time: formatClock(answer.retryAt, Intl.DateTimeFormat().resolvedOptions().timeZone),
      });
    if (answer.triesLeft !== undefined && answer.triesLeft < 5)
      return fillDeskWords(T.pinWrong, { n: answer.triesLeft });
    return null;
  }, [answer, backoffActive]);

  const send = async (value: string) => {
    setBusy(true);
    try {
      const next = await onPin(value);
      if (next) setAnswer(next);
    } finally {
      setBusy(false);
      setPin('');
    }
  };
  const press = (digit: string) => {
    if (busy || !answer.hasPin || backoffActive) return;
    const next = `${pin}${digit}`.slice(0, 6);
    setPin(next);
  };
  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      padded={false}
      className={m.pinPad}
      container={container}
    >
      <ModalTitle className={m.pinTitle}>{T.pin}</ModalTitle>
      <p className={m.pinDots}>
        <span className={m.srOnly} aria-live="polite">{`${pin.length} digits`}</span>
        {Array.from({ length: Math.max(4, pin.length) }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the dots are places
          <i key={i} className={cx(m.pinDot, i < pin.length && m.pinDotOn)} />
        ))}
      </p>
      {message ? <p className={m.pinMessage}>{message}</p> : null}
      <div className={m.keys}>
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} type="button" className={m.key} onClick={() => press(d)}>
            {d}
          </button>
        ))}
        <button type="button" className={cx(m.key, m.keyWord)} onClick={onClose}>
          {T.cancel}
        </button>
        <button type="button" className={m.key} onClick={() => press('0')}>
          0
        </button>
        {pin.length >= 4 ? (
          <button
            type="button"
            className={cx(m.key, m.keyWord, m.keyGo)}
            disabled={busy}
            onClick={() => void send(pin)}
          >
            {T.unlock}
          </button>
        ) : (
          <button
            type="button"
            className={cx(m.key, m.keyWord)}
            disabled={!pin}
            onClick={() => setPin((p) => p.slice(0, -1))}
          >
            {T.delete}
          </button>
        )}
      </div>
    </Modal>
  );
}
