/**
 * What Home API 2.59 adds to the alarm card on the web, drawn by `HomeAlarm.tsx`: the countdown and an alarm that goes
 * off, with the disarm always in reach; the pad for a personal code on a device more people use; panic, held for two
 * seconds; a person's own codes; and what happened. In a rehearsal each of them says that nothing sounds and nobody is
 * told. The digits live in the field alone: they are masked, never read back and gone as soon as they are sent.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type AlarmStatus,
  fillWords,
  HOME_ALARM_PANIC_HOLD_MS,
  type HomeAlarmPartitionView,
  homeAlarmCodeComplete,
  homeAlarmCodeProblem,
  homeAlarmCountdownText,
  homeAlarmDigits,
  homeAlarmLiveWords,
  homeAlarmPadAsks,
  homeAlarmPadText,
  homeAlarmSecondsLeft,
  homeAlarmWords,
  homeAppErrorText,
} from '@whombat/client/home-box-app';
import {
  useHold,
  type useHomeAlarmActing,
  useHomeAlarmCodes,
  useHomeAlarmLog,
  useHomeAlarmPanic,
  useHomePeople,
} from '@whombat/client/home-box-app/react';
import { CircleAlert, Delete, KeyRound, Siren, UserRound } from 'lucide-react';
import { type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import type { HomeAlarmPlace } from './HomeAlarm';
import a from './HomeAlarm.module.css';
import c from './HomeAlarmLive.module.css';
import { Button, Notice, Row, Sheet } from './householdParts';

const newId = () => `panic-${crypto.randomUUID()}`;

/* Counting down, and going off ----------------------------------------------------------------------------------- */

/**
 * A tone each second, twice as fast in the last ten, while a live alarm counts down on this page. A browser that
 * doesn't let a page sound before it was touched stays silent; the numbers are there anyway.
 */
function useTone(seconds: number | null, on: boolean) {
  const audio = useRef<AudioContext | null>(null);
  useEffect(() => {
    if (!on || seconds === null || seconds <= 0) return;
    const beep = () => {
      try {
        audio.current ??= new AudioContext();
        const ctx = audio.current;
        if (ctx.state === 'suspended') void ctx.resume();
        const tone = ctx.createOscillator();
        const gain = ctx.createGain();
        tone.frequency.value = seconds <= 10 ? 1_320 : 880;
        gain.gain.setValueAtTime(0.12, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
        tone.connect(gain).connect(ctx.destination);
        tone.start();
        tone.stop(ctx.currentTime + 0.13);
      } catch {
        // No sound here.
      }
    };
    beep();
    const again = seconds <= 10 ? setTimeout(beep, 500) : null;
    return () => {
      if (again) clearTimeout(again);
    };
  }, [seconds, on]);
  useEffect(() => () => void audio.current?.close().catch(() => undefined), []);
}

/** Keeps the screen on while `on`, where the browser can. */
function useScreenOn(on: boolean) {
  useEffect(() => {
    if (!on || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let gone = false;
    navigator.wakeLock.request('screen').then(
      (l) => {
        if (gone) void l.release();
        else lock = l;
      },
      () => undefined,
    );
    return () => {
      gone = true;
      void lock?.release().catch(() => undefined);
    };
  }, [on]);
}

/** A partition that counts down or goes off, above everything else on the card. */
export function AlarmNow({
  status,
  p,
  readAt,
  now,
  busy,
  onDisarm,
  o,
}: {
  status: AlarmStatus;
  p: HomeAlarmPartitionView;
  readAt: number;
  now: number;
  busy: boolean;
  onDisarm: () => void;
  o: HomeViewOptions;
}) {
  const w = homeAlarmLiveWords(o.locale);
  const live = status.operation === 'live';
  const off = homeAlarmPadText('disarm', live, o);
  const row = status.partitions.find((x) => x.id === p.id);
  const seconds = row ? homeAlarmSecondsLeft(row, status.checked, readAt, now) : null;
  useTone(seconds, live);
  useScreenOn(seconds !== null);
  const bad = live && p.phase !== 'exit';
  const going = p.phase === 'triggered';
  const can = p.actions.some((x) => x.kind === 'disarm');
  if (!going && seconds === null) return null;
  return (
    <section
      className={cx(c.now, bad && c.bad)}
      // Said when it starts; the seconds that follow aren't read out one by one.
      role={bad ? 'alert' : 'status'}
      aria-label={`${p.name}: ${p.phaseText}`}
      data-alarm-now={p.phase}
    >
      <div className={c.words}>
        <h3 className={c.nowTitle}>
          {p.name}: {p.phaseText}
        </h3>
        {p.alarm ? (
          <>
            {p.alarm.items.length ? <p className={c.items}>{p.alarm.items.join(' · ')}</p> : null}
            <p className={c.line}>{p.alarm.text}</p>
          </>
        ) : null}
        {going && !live ? <p className={c.line}>{p.detail}</p> : null}
        {seconds !== null && (p.phase === 'exit' || p.phase === 'entry') ? (
          <p className={c.line} aria-hidden="true">
            {homeAlarmCountdownText(p.phase, seconds, live, o)}
          </p>
        ) : null}
        {live ? null : <p className={c.line}>{w.rehearse.note}</p>}
      </div>
      {seconds !== null ? (
        <span className={c.seconds} aria-hidden="true">
          {seconds}
        </span>
      ) : null}
      {can ? (
        <button type="button" className={c.big} disabled={busy} onClick={onDisarm}>
          {off}
        </button>
      ) : null}
    </section>
  );
}

/* The pad -------------------------------------------------------------------------------------------------------- */

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

/** On a device more people use: first who, then their code. A wrong one never says which of the two it was. */
export function CodePad({
  place,
  acting,
  status,
  sending,
  returnTo,
  o,
}: {
  place: HomeAlarmPlace;
  acting: ReturnType<typeof useHomeAlarmActing>;
  /** Whether the alarm is real, and what the lock or gate the code opens is called. */
  status: AlarmStatus;
  sending: boolean;
  returnTo: RefObject<HTMLElement | null>;
  o: HomeViewOptions;
}) {
  const w = homeAlarmLiveWords(o.locale);
  const open = acting.pad !== null;
  const people = useHomePeople(place.app, open);
  const [who, setWho] = useState<{ person: string; name: string } | null>(null);
  const [code, setCode] = useState('');
  useEffect(() => {
    if (open) return;
    setWho(null);
    setCode('');
  }, [open]);
  const send = async () => {
    if (!who || !homeAlarmCodeComplete(code)) return;
    const typed = code;
    // Gone from the page before it is on its way.
    setCode('');
    await acting.submit(who.person, typed);
  };
  const asks = acting.pad ? homeAlarmPadAsks(acting.pad, status, o) : null;
  return (
    <Sheet
      open={open}
      onClose={acting.close}
      title={who ? w.proof.code : w.proof.who}
      step={who ? 'code' : 'who'}
      returnTo={returnTo}
      data="alarm-code"
      actions={
        <>
          <Button onClick={who ? () => setWho(null) : acting.close}>
            {who ? w.steps.back : homeAlarmWords(o.locale).arm.cancel}
          </Button>
          {who ? (
            <Button primary disabled={sending || !homeAlarmCodeComplete(code)} onClick={() => void send()}>
              {sending ? w.codes.sending : asks?.go}
            </Button>
          ) : null}
        </>
      }
    >
      {!who ? (
        people.data ? (
          people.data.people.map((p) => (
            <Row
              key={p.person}
              icon={UserRound}
              title={p.name}
              onClick={() => setWho({ person: p.person, name: p.name })}
              data={`alarm-who:${p.person}`}
            />
          ))
        ) : (
          <p className={a.note}>{people.error ? homeAppErrorText(people.error, o) : w.log.loading}</p>
        )
      ) : (
        <form
          className={c.pad}
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          {asks?.line ? (
            <p className={a.note} data-alarm-pad-line="">
              {asks.line}
            </p>
          ) : null}
          <CodeField label={`${who.name} · ${w.proof.code}`} value={code} onValue={setCode} />
          {acting.problem ? (
            <p className={a.problem} role="alert">
              {acting.problem}
            </p>
          ) : null}
          <div className={c.keys}>
            {[...KEYS, '', '0'].map((k) =>
              k ? (
                <button
                  key={k}
                  type="button"
                  className={c.key}
                  onClick={() => setCode((t) => homeAlarmDigits(t + k))}
                >
                  {k}
                </button>
              ) : (
                <span key="none" />
              ),
            )}
            <button
              type="button"
              className={c.key}
              aria-label={w.proof.delete}
              disabled={!code}
              onClick={() => setCode((t) => t.slice(0, -1))}
            >
              <Icon icon={Delete} size={22} />
            </button>
          </div>
        </form>
      )}
    </Sheet>
  );
}

/** A masked field for digits, kept out of the browser's own memory. */
function CodeField({
  label,
  value,
  onValue,
}: {
  label: string;
  value: string;
  onValue: (code: string) => void;
}) {
  return (
    <label className={a.field}>
      {label}
      <input
        type="password"
        inputMode="numeric"
        autoComplete="off"
        name="home-alarm-digits"
        data-1p-ignore=""
        data-lpignore="true"
        value={value}
        onChange={(e) => onValue(homeAlarmDigits(e.currentTarget.value))}
      />
    </label>
  );
}

/* Panic ---------------------------------------------------------------------------------------------------------- */

export function PanicSheet({
  place,
  p,
  returnTo,
  onClose,
  o,
}: {
  place: HomeAlarmPlace;
  p: HomeAlarmPartitionView | null;
  returnTo: RefObject<HTMLElement | null>;
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const w = homeAlarmLiveWords(o.locale);
  const panic = useHomeAlarmPanic(place.app, o, newId);
  const close = () => {
    panic.dismiss();
    onClose();
  };
  const { state } = panic;
  return (
    <Sheet
      open={p !== null}
      onClose={close}
      title={fillWords(w.panic.title, { name: p?.name ?? '' })}
      returnTo={returnTo}
      data="alarm-panic"
      actions={<Button onClick={close}>{w.panic.close}</Button>}
    >
      {state.status === 'said' ? (
        <div role="alert" data-alarm-panic-said={state.bad ? 'bad' : 'sent'}>
          <Notice icon={CircleAlert} tone={state.bad ? 'bad' : 'warn'}>
            <strong>{state.text}</strong>
          </Notice>
        </div>
      ) : null}
      {p ? (
        <div className={c.panics}>
          <HoldButton
            label={w.panic.silent}
            line={w.panic.silentLine}
            hold={w.panic.hold}
            busy={state.status === 'sending'}
            onDone={() => void panic.raise(p.id, true)}
          />
          {p.panic === 'audible' ? (
            <HoldButton
              label={w.panic.audible}
              line={w.panic.audibleLine}
              hold={w.panic.hold}
              busy={state.status === 'sending'}
              onDone={() => void panic.raise(p.id, false)}
            />
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}

/** Held for two seconds by a finger, a mouse, or Space and Enter, so a brush against it does nothing. */
function HoldButton({
  label,
  line,
  hold,
  busy,
  onDone,
}: {
  label: string;
  /** What it does; null in a rehearsal, where it does nothing. */
  line: string | null;
  hold: string;
  busy: boolean;
  onDone: () => void;
}) {
  const { held, start, stop } = useHold(HOME_ALARM_PANIC_HOLD_MS, onDone);
  const under = useId();
  return (
    <div>
      <button
        type="button"
        className={cx(c.hold, held && c.held)}
        style={{ '--hold': `${HOME_ALARM_PANIC_HOLD_MS}ms` } as React.CSSProperties}
        disabled={busy}
        aria-describedby={line ? under : undefined}
        onPointerDown={start}
        onPointerUp={stop}
        onPointerLeave={stop}
        onPointerCancel={stop}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) start();
        }}
        onKeyUp={stop}
        onBlur={stop}
      >
        <Icon icon={Siren} size={20} />
        <span>
          {label}
          <small className={c.holdHint}>{hold}</small>
        </span>
      </button>
      {line ? (
        <p id={under} className={a.note}>
          {line}
        </p>
      ) : null}
    </div>
  );
}

/* A person's own codes ------------------------------------------------------------------------------------------- */

export function CodesSheet({
  place,
  open,
  returnTo,
  onClose,
  o,
}: {
  place: HomeAlarmPlace;
  open: boolean;
  returnTo: RefObject<HTMLElement | null>;
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const w = homeAlarmLiveWords(o.locale).codes;
  const codes = useHomeAlarmCodes(place.app, open, o.locale);
  const [edit, setEdit] = useState<'mine' | 'duress' | null>(null);
  useEffect(() => {
    if (!open) setEdit(null);
  }, [open]);
  const { state } = codes;
  const sending = state.status === 'sending';
  const close = () => {
    codes.dismiss();
    onClose();
  };
  const set = async (what: 'mine' | 'duress', code: string | null) => {
    if (await codes.set({ do: what, code } as Parameters<typeof codes.set>[0])) setEdit(null);
  };
  return (
    <Sheet
      open={open}
      onClose={close}
      title={edit === 'duress' ? w.duress : w.title}
      step={edit ?? 'all'}
      returnTo={returnTo}
      data="alarm-codes"
      actions={edit ? undefined : <Button onClick={close}>{w.close}</Button>}
    >
      {state.status === 'done' || state.status === 'problem' ? (
        <div role={state.status === 'problem' ? 'alert' : 'status'} data-alarm-codes={state.status}>
          <Notice
            icon={state.status === 'problem' ? CircleAlert : KeyRound}
            tone={state.status === 'problem' ? 'warn' : 'plain'}
          >
            {state.text}
          </Notice>
        </div>
      ) : null}
      {edit ? (
        <NewCode
          key={edit}
          line={edit === 'mine' ? w.line : fillWords(w.duressLine, { names: w.someone })}
          sending={sending}
          onSave={(code) => void set(edit, code)}
          onBack={() => {
            codes.dismiss();
            setEdit(null);
          }}
          o={o}
        />
      ) : !codes.codes ? (
        <p className={a.note}>{codes.error ? homeAppErrorText(codes.error, o) : w.sending}</p>
      ) : (
        <>
          <p className={a.note}>{w.line}</p>
          <p className={a.note}>{codes.codes.code ? w.have : w.none}</p>
          <div className={a.actions}>
            <Button primary={!codes.codes.code} disabled={sending} onClick={() => setEdit('mine')}>
              {codes.codes.code ? w.change : w.set}
            </Button>
            {codes.codes.code ? (
              <Button disabled={sending} onClick={() => void set('mine', null)}>
                {w.remove}
              </Button>
            ) : null}
          </div>
          {codes.codes.code ? (
            <>
              <h3 className={a.label}>{w.duress}</h3>
              <p className={a.note}>{fillWords(w.duressLine, { names: w.someone })}</p>
              {codes.codes.duress ? <p className={a.note}>{w.duressOn}</p> : null}
              <div className={a.actions}>
                <Button disabled={sending} onClick={() => setEdit('duress')}>
                  {codes.codes.duress ? w.duressChange : w.duressSet}
                </Button>
                {codes.codes.duress ? (
                  <Button disabled={sending} onClick={() => void set('duress', null)}>
                    {w.duressRemove}
                  </Button>
                ) : null}
              </div>
            </>
          ) : null}
        </>
      )}
    </Sheet>
  );
}

function NewCode({
  line,
  sending,
  onSave,
  onBack,
  o,
}: {
  line: string;
  sending: boolean;
  onSave: (code: string) => void;
  onBack: () => void;
  o: HomeViewOptions;
}) {
  const w = homeAlarmLiveWords(o.locale);
  const [code, setCode] = useState('');
  const [again, setAgain] = useState('');
  const [tried, setTried] = useState(false);
  const problem = homeAlarmCodeProblem(code, again, o);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (problem) return;
        const typed = code;
        setCode('');
        setAgain('');
        setTried(false);
        onSave(typed);
      }}
    >
      <p className={a.note}>{line}</p>
      <CodeField label={w.codes.field} value={code} onValue={setCode} />
      <CodeField label={w.codes.again} value={again} onValue={setAgain} />
      {tried && problem ? (
        <p className={a.problem} role="alert">
          {problem}
        </p>
      ) : null}
      <div className={a.actions}>
        <button type="submit" className={c.submit} disabled={sending}>
          {sending ? w.codes.sending : w.codes.save}
        </button>
        <Button onClick={onBack} disabled={sending}>
          {w.steps.back}
        </Button>
      </div>
    </form>
  );
}

/* What happened -------------------------------------------------------------------------------------------------- */

export function LogSheet({
  place,
  status,
  open,
  returnTo,
  onClose,
  o,
}: {
  place: HomeAlarmPlace;
  status: AlarmStatus;
  open: boolean;
  returnTo: RefObject<HTMLElement | null>;
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const w = homeAlarmLiveWords(o.locale).log;
  const people = useHomePeople(place.app, open);
  const named = people.data?.people;
  const names = useMemo(
    () => ({
      item: (_kind: string, id: string) =>
        [...status.partitions, ...status.zones, ...status.sirens, ...status.access].find((x) => x.id === id)
          ?.name,
      person: (id: string) => named?.find((p) => p.person === id)?.name,
    }),
    [status, named],
  );
  const log = useHomeAlarmLog(place.app, open, o, names, status.mine?.shared === true);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={w.title}
      returnTo={returnTo}
      data="alarm-log"
      actions={
        <>
          {log.more ? (
            <Button disabled={log.readingMore} onClick={log.more}>
              {w.more}
            </Button>
          ) : null}
          <Button primary onClick={onClose}>
            {w.close}
          </Button>
        </>
      }
    >
      {!log.lines ? (
        <p className={a.note}>{log.error ? homeAppErrorText(log.error, o) : w.loading}</p>
      ) : log.lines.length === 0 ? (
        <p className={a.note}>{w.empty}</p>
      ) : (
        <ol className={a.list} data-alarm-log="">
          {log.lines.map((l) => (
            <li key={l.key} className={c.logLine}>
              <time className={cx(a.note, a.muted)}>{l.time}</time>
              <span className={cx(a.note, l.loud && c.loud)}>
                {l.text}
                {l.detail ? <span className={a.muted}>{` · ${l.detail}`}</span> : null}
              </span>
            </li>
          ))}
        </ol>
      )}
    </Sheet>
  );
}
