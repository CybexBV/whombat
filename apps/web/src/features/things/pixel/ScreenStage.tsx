/**
 * The Pixel's screen in the browser. Showing it is the owner's choice; controlling it is a second one, and input
 * reaches Android only while Android itself says the Pixel is unlocked, the line is idle and the box isn't using it for
 * internet, read every few seconds, with the page's facts current. Anything else, or a reading that is too old, takes
 * the input away at once: taps stop, held keys are let go and the keyboard is given back. The lock screen and Android's
 * secure windows stay as Android draws them; nothing here unlocks, types a PIN, reads the clipboard or records.
 */
import {
  ArrowLeft,
  BellDot,
  Circle,
  Keyboard,
  MonitorOff,
  MonitorSmartphone,
  Send,
  Settings2,
  Square,
} from 'lucide-react';
import {
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '../../../components/Button';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { Toggle } from '../../../components/Toggle';
import { useWebI18n } from '../../../i18n/provider';
import { Note, Working } from './bits';
import type { PixelEngineSession, PixelScreen, PixelVideoSize } from './engine';
import type { PixelSafetySnapshot } from './maintenance';
import { CONTEXT_MAX_AGE_MS, SAFETY_POLL_MS, SAFETY_VALID_MS, safetyContext } from './model';
import styles from './Pixel.module.css';
import type { PixelPageRead } from './usePixelSession';
import { blockKey, errorKey } from './words';

/** What may keep the owner from seeing the screen: none of these. The lock screen itself may be seen. */
const VIEW_OK = new Set(['keyguard_locked', 'keyguard_unknown', 'keyguard_ambiguous', 'user_locked']);

type Status = 'off' | 'checking' | 'starting' | 'streaming';

interface Gate {
  allowed: boolean;
  /** The first reason it isn't, as Android or the page gave it. */
  reason: string | null;
  at: number;
}

const NO_GATE: Gate = { allowed: false, reason: null, at: 0 };

/** Whether the page itself still allows input, before Android is asked. */
function pageAllows(read: PixelPageRead): string | null {
  const p = read.pixel;
  const age = Date.now() - read.readAt;
  if (!read.current || !p?.manage || !(age >= 0 && age <= CONTEXT_MAX_AGE_MS)) return 'context_stale';
  if (p.backup) return 'backup_active';
  if (!p.idle) return 'gateway_busy';
  return null;
}

export function ScreenStage({
  session,
  read,
  pageStamp,
  showAsked,
}: {
  session: PixelEngineSession;
  read: () => PixelPageRead;
  /** Changes with every page read, so the input gate looks again at once. */
  pageStamp: number;
  /** Goes up when a tool asks to show the screen (after it opened something on the Pixel). */
  showAsked: number;
}) {
  const { t } = useWebI18n();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const screenRef = useRef<PixelScreen | null>(null);
  const startAbort = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<Status>('off');
  const [error, setError] = useState<{ key: ReturnType<typeof errorKey> } | null>(null);
  const [size, setSize] = useState<PixelVideoSize | null>(null);
  const [control, setControl] = useState(false);
  const [gate, setGate] = useState<Gate>(NO_GATE);
  const gateRef = useRef(gate);
  gateRef.current = gate;
  const [keys, setKeys] = useState(false);
  const [text, setText] = useState('');
  const detachRef = useRef<(() => void) | null>(null);
  const readRef = useRef(read);
  readRef.current = read;

  const allowedNow = useCallback(() => {
    const g = gateRef.current;
    const age = Date.now() - g.at;
    return g.allowed && age >= 0 && age <= SAFETY_VALID_MS && pageAllows(readRef.current()) === null;
  }, []);

  const detach = useCallback(() => {
    detachRef.current?.();
    detachRef.current = null;
    screenRef.current?.releaseAll();
  }, []);

  const stop = useCallback(async () => {
    startAbort.current?.abort();
    startAbort.current = null;
    detach();
    setKeys(false);
    setControl(false);
    setGate(NO_GATE);
    const screen = screenRef.current;
    screenRef.current = null;
    setStatus('off');
    setSize(null);
    await screen?.close().catch(() => undefined);
  }, [detach]);

  const start = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas || status !== 'off') return;
    setError(null);
    setStatus('checking');
    const ac = new AbortController();
    startAbort.current = ac;
    try {
      // Android first: the line must be idle and the box not using the Pixel; the lock screen may show.
      const r = readRef.current();
      const probe = await session.maintenance.readSafetyState({
        signal: ac.signal,
        context: safetyContext(r.current ? r.pixel : null, r.readAt),
      });
      if (ac.signal.aborted) return;
      const blocker = probe.blockReasons.find((b) => !VIEW_OK.has(b));
      if (blocker) {
        setError({ key: blockKey(blocker) ?? 'px.err.generic' });
        setStatus('off');
        return;
      }
      setStatus('starting');
      const screen = await session.startScreen(
        canvas,
        {
          onSize: (s) => setSize({ width: s.width, height: s.height }),
          onEnded: (code) => {
            detachRef.current?.();
            detachRef.current = null;
            screenRef.current = null;
            setKeys(false);
            setControl(false);
            setStatus('off');
            setSize(null);
            if (code)
              setError({
                key: errorKey(Object.assign(new Error(code), { name: 'PixelTransportError', code })),
              });
          },
        },
        ac.signal,
      );
      if (ac.signal.aborted) {
        await screen.close();
        return;
      }
      screenRef.current = screen;
      setSize(screen.size);
      setStatus('streaming');
    } catch (e) {
      if (ac.signal.aborted) return;
      setError({ key: errorKey(e) });
      setStatus('off');
    } finally {
      if (startAbort.current === ac) startAbort.current = null;
    }
  }, [session, status]);

  // A tool asked to see what it opened: show the screen (control stays the owner's own choice).
  const asked = useRef(showAsked);
  useEffect(() => {
    if (showAsked === asked.current) return;
    asked.current = showAsked;
    if (status === 'off') void start();
  }, [showAsked, status, start]);

  // Read Android's lock and line while the owner has control, and drop the gate when a reading is too old.
  useEffect(() => {
    if (!control || status !== 'streaming') {
      setGate(NO_GATE);
      return;
    }
    let stopped = false;
    const ac = new AbortController();
    const probe = async () => {
      const r = readRef.current();
      try {
        const s: PixelSafetySnapshot = await session.maintenance.readSafetyState({
          signal: ac.signal,
          context: safetyContext(r.current ? r.pixel : null, r.readAt),
        });
        if (stopped) return;
        const page = pageAllows(readRef.current());
        setGate({
          allowed: s.interactionAllowed && page === null,
          reason: s.blockReasons[0] ?? page,
          at: s.checkedAtMs,
        });
      } catch {
        if (!stopped) setGate({ allowed: false, reason: null, at: Date.now() });
      }
    };
    void probe();
    const poll = setInterval(() => void probe(), SAFETY_POLL_MS);
    // A reading that doesn't come back in time is no reading.
    const watch = setInterval(() => {
      const expired = gateRef.current;
      if (expired.allowed && !allowedNow()) {
        if (detachRef.current) detach();
        setKeys(false);
        // Keep the controls in sync even when no key has focus. A newer probe wins.
        const reason = pageAllows(readRef.current()) ?? 'context_stale';
        setGate((current) => (current === expired ? { allowed: false, reason, at: expired.at } : current));
      }
    }, 500);
    return () => {
      stopped = true;
      ac.abort();
      clearInterval(poll);
      clearInterval(watch);
    };
  }, [control, status, session, allowedNow, detach]);

  // Attach taps only while everything allows them; a newer page that doesn't detaches at once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page read is a reason to look again
  useEffect(() => {
    const screen = screenRef.current;
    const ok = control && status === 'streaming' && allowedNow();
    if (ok && screen && !detachRef.current) detachRef.current = screen.attachPointer(allowedNow);
    if (!ok) {
      if (detachRef.current) detach();
      setKeys(false);
    }
  }, [control, status, gate, pageStamp, allowedNow, detach]);

  // Leaving the screen ends the stream and clears its picture.
  useEffect(
    () => () => {
      startAbort.current?.abort();
      detachRef.current?.();
      void screenRef.current?.close().catch(() => undefined);
      screenRef.current = null;
    },
    [],
  );

  const onKeyDown = (e: KeyboardEvent<HTMLCanvasElement>) => {
    // Nothing is read from a key unless the Pixel allows input now (never on the lock screen).
    if (!allowedNow()) {
      if (keys) setKeys(false);
      return;
    }
    if (!keys) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setKeys(true);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      screenRef.current?.releaseAll();
      setKeys(false);
      return;
    }
    screenRef.current?.keyDown(e.nativeEvent);
  };
  const onKeyUp = (e: KeyboardEvent<HTMLCanvasElement>) => {
    if (keys && allowedNow()) screenRef.current?.keyUp(e.nativeEvent);
  };
  const onSend = (e: FormEvent) => {
    e.preventDefault();
    if (!allowedNow() || !text) return;
    if (screenRef.current?.sendText(text)) setText('');
  };

  const streaming = status === 'streaming';
  const allowed = streaming && control && gate.allowed && allowedNow();
  const why = streaming && control && !allowed ? blockKey(gate.reason) : null;
  const ratio = size && size.width > 0 && size.height > 0 ? `${size.width} / ${size.height}` : '9 / 20';
  const nav = (label: string, icon: typeof ArrowLeft, act: (s: PixelScreen) => void) => (
    <button
      type="button"
      className={styles.navBtn}
      onClick={() => {
        if (allowedNow() && screenRef.current) act(screenRef.current);
      }}
      disabled={!allowed}
      aria-label={label}
      title={label}
    >
      <Icon icon={icon} size={18} />
    </button>
  );

  return (
    <div className={styles.stage} data-private="">
      <div
        className={cx(styles.phone, allowed && styles.phoneLive, keys && styles.phoneKeys)}
        style={{ '--ratio': ratio } as CSSProperties}
      >
        <canvas
          ref={canvasRef}
          className={cx(styles.canvas, !streaming && styles.canvasOff)}
          tabIndex={streaming ? 0 : -1}
          aria-label={t('px.screen.canvas')}
          aria-describedby="px-screen-state"
          onKeyDown={onKeyDown}
          onKeyUp={onKeyUp}
          onPointerDown={() => {
            if (allowedNow()) setKeys(true);
          }}
          onBlur={() => {
            screenRef.current?.releaseAll();
            setKeys(false);
          }}
        />
        {streaming ? null : (
          <div className={styles.phoneCover}>
            {status === 'checking' ? (
              <Working>{t('px.screen.checking')}</Working>
            ) : status === 'starting' ? (
              <Working>{t('px.screen.starting')}</Working>
            ) : (
              <>
                <Icon icon={MonitorSmartphone} size={28} className={styles.coverIcon} />
                <p className={styles.coverText}>{t('px.screen.offLead')}</p>
                <Button variant="primary" onClick={() => void start()}>
                  {t('px.screen.show')}
                </Button>
              </>
            )}
          </div>
        )}
        {keys ? <span className={styles.keysBadge}>{t('px.screen.keysOn')}</span> : null}
      </div>

      {error ? <Note tone="bad">{t(error.key)}</Note> : null}

      {streaming ? (
        <>
          <div className={styles.controlRow}>
            <div className={styles.controlLabel}>
              <Toggle
                id="px-control"
                checked={control}
                onCheckedChange={setControl}
                aria-describedby="px-screen-state"
              />
              <label htmlFor="px-control">{t('px.screen.control')}</label>
            </div>
            <Button
              size="sm"
              variant="ghost"
              iconStart={<Icon icon={MonitorOff} size={15} />}
              onClick={() => void stop()}
            >
              {t('px.screen.hide')}
            </Button>
          </div>
          <p id="px-screen-state" className={cx(styles.gateLine, allowed && styles.gateLive)} role="status">
            {!control
              ? t('px.screen.viewOnly')
              : allowed
                ? keys
                  ? t('px.screen.inControlKeys')
                  : t('px.screen.inControl')
                : why
                  ? t('px.screen.blocked', { why: t(why) })
                  : t('px.screen.checkingLock')}
          </p>
          <fieldset className={styles.navRow}>
            <legend className={styles.srOnly}>{t('px.screen.navLabel')}</legend>
            {nav(t('px.screen.back'), ArrowLeft, (s) => s.back())}
            {nav(t('px.screen.home'), Circle, (s) => s.home())}
            {nav(t('px.screen.recents'), Square, (s) => s.recents())}
            {nav(t('px.screen.notifications'), BellDot, (s) => s.notifications())}
            {nav(t('px.screen.quickSettings'), Settings2, (s) => s.quickSettings())}
          </fieldset>
          {allowed ? (
            <form className={styles.typeRow} onSubmit={onSend}>
              <label className={styles.srOnly} htmlFor="px-type">
                {t('px.screen.typeLabel')}
              </label>
              <Icon icon={Keyboard} size={16} className={styles.typeIcon} />
              <input
                id="px-type"
                className={styles.typeInput}
                value={text}
                maxLength={64}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder={t('px.screen.typePlaceholder')}
                onChange={(e) => setText(e.target.value)}
              />
              <Button size="sm" type="submit" iconStart={<Icon icon={Send} size={14} />} disabled={!text}>
                {t('px.screen.send')}
              </Button>
            </form>
          ) : null}
        </>
      ) : null}
      <p className={styles.stageNote}>{t('px.screen.secureNote')}</p>
    </div>
  );
}
