import { homeV2Lang } from '@whombat/client/home-box/v2';
import { checkLocalSpeech, localSpeechAllowed, transcribeLocalSpeech } from '@whombat/client/home-box-app';
import { createTranslator } from '@whombat/core/i18n';
import { ChevronDown, Mic, MicOff } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { EN_HOME_ROOM_MIC } from '../../i18n/en-home-room-mic';
import { NL_HOME_ROOM_MIC } from '../../i18n/nl-home-room-mic';
import { useWebI18n } from '../../i18n/provider';
import type { HomeBoxHere } from './context';
import s from './HomeRoomMic.module.css';
import { captureRoomSpeech, roomMicSupported, roomRequest } from './HomeRoomMicCapture';

interface Props {
  here: HomeBoxHere;
  locale?: string | null;
  disabled: boolean;
  onActiveChange: (active: boolean) => void;
  /** Only put these words in the editable input. The person sends them separately. */
  onText: (text: string) => void;
}

type End = 'expired' | 'stopped' | 'long' | 'denied' | 'failed';
type Phase = 'starting' | 'listening' | 'checking' | 'pause' | End;
const DURATION = 60;
const CHECK_INTERVAL_MS = 6_000;

/** Only inside a resident's own speech dialog, never on a shared wall. No consent survives closing it. */
export function HomeRoomMic({ here, locale, disabled, onActiveChange, onText }: Props) {
  const { tag } = useWebI18n();
  const language = locale ?? tag;
  const { t } = createTranslator({ en: EN_HOME_ROOM_MIC, nl: NL_HOME_ROOM_MIC }, language);
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [seconds, setSeconds] = useState(DURATION);
  const active = useRef<AbortController | null>(null);
  const { app, connection, state } = here;
  const allowed = !disabled && roomMicSupported() && localSpeechAllowed(state) && !!app.reviewSession;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a change to any part of the accepted session ends consent before the next paint.
  useLayoutEffect(() => {
    return () => active.current?.abort();
  }, [allowed, here.box, app, connection, state, language]);

  if (!allowed) return null;
  const start = async () => {
    if (active.current) return;
    const current = app.reviewSession?.();
    const visible = () => document.visibilityState === 'visible';
    if (!current?.() || !visible() || connection.state() !== state) {
      setPhase('stopped');
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    const deadline = Date.now() + DURATION * 1000;
    const stop = (end: End = 'stopped') => {
      if (signal.aborted) return;
      controller.abort();
      setPhase(end);
    };
    const valid = () => {
      if (signal.aborted) return false;
      if (!visible() || connection.state() !== state || !current()) stop();
      else if (Date.now() >= deadline) stop('expired');
      return !signal.aborted;
    };
    const off = connection.subscribe(valid);
    document.addEventListener('visibilitychange', valid, { signal });
    window.addEventListener('pagehide', () => stop(), { signal });
    const timeout = setTimeout(() => stop('expired'), DURATION * 1000);
    const timer = setInterval(() => {
      if (valid()) setSeconds(Math.ceil((deadline - Date.now()) / 1000));
    }, 1000);
    signal.addEventListener(
      'abort',
      () => {
        active.current = null;
        clearTimeout(timeout);
        clearInterval(timer);
        off();
        setPhase('stopped');
        onActiveChange(false);
      },
      { once: true },
    );
    setSeconds(DURATION);
    setPhase('starting');
    onActiveChange(true);
    try {
      await checkLocalSpeech({ api: app, state, current });
    } catch {
      return stop('failed');
    }
    if (!valid()) return;
    void captureRoomSpeech({
      valid,
      signal,
      stop,
      ready() {
        if (!valid()) return;
        // A permission prompt can briefly take focus before the stream is ready.
        window.addEventListener('blur', () => stop(), { signal });
        setPhase('listening');
      },
      async check(wav) {
        if (!valid()) return;
        const resumeAt = Date.now() + CHECK_INTERVAL_MS;
        setPhase('checking');
        const request = roomRequest(
          await transcribeLocalSpeech({
            api: app,
            state,
            current,
            locale: language,
            signal,
            wav,
          }),
          homeV2Lang(language),
        );
        if (!valid()) return;
        if (request) {
          stop();
          setExpanded(false);
          setPhase(null);
          onText(request);
          return;
        }
        // One clip at a time. Drop everything spoken during a check and its cooldown.
        if (Date.now() < resumeAt) {
          setPhase('pause');
          await new Promise<void>((resolve) => {
            const wait = setTimeout(resolve, resumeAt - Date.now());
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(wait);
                resolve();
              },
              { once: true },
            );
          });
        }
        if (valid()) setPhase('listening');
      },
    });
  };

  const listening =
    phase === 'starting' || phase === 'listening' || phase === 'checking' || phase === 'pause';
  return (
    <div className={s.wrap}>
      {listening ? null : (
        <Button
          className={s.toggle}
          variant="ghost"
          iconStart={<Icon icon={MicOff} />}
          iconEnd={<Icon icon={ChevronDown} />}
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
        >
          {t('roomMic.title')}
        </Button>
      )}
      <div id={id} hidden={!expanded}>
        <div className={s.panel}>
          {listening ? null : <p id={`${id}-consent`}>{t('roomMic.consent')}</p>}
          <p>{t('roomMic.hint')}</p>
          {phase ? (
            <div className={s.row}>
              <span className={s.status} role="status">
                {listening ? <Icon icon={Mic} /> : null}
                {t(`roomMic.${phase}`)}
              </span>
              {listening ? (
                <span role="timer" className={s.time}>
                  {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
                </span>
              ) : null}
            </div>
          ) : null}
          {listening ? (
            <Button
              className={s.action}
              iconStart={<Icon icon={MicOff} />}
              onClick={() => active.current?.abort()}
            >
              {t('roomMic.stop')}
            </Button>
          ) : (
            <Button className={s.action} aria-describedby={`${id}-consent`} onClick={start}>
              {t('roomMic.start')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
