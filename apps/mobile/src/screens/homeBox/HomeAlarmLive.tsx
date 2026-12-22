/**
 * What Home API 2.59 adds to the alarm card on the phone, drawn by `HomeAlarm.tsx`: the countdown and an alarm that goes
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
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import type { HomeAlarmPlace } from '../../homeBoxApp/alarmHere';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField } from '../../ui/formField';
import { tint } from '../../ui/glanceColors';
import { haptic } from '../../ui/haptics';
import { Clock3, KeyRound, Siren, UserRound } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { HouseholdButton, HouseholdSheet, useShownSheet } from './householdParts';

let panics = 0;
/** An id of its own for one panic; Home takes a repeat of it as the same call. */
const newId = () => `panic-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${++panics}`;

function Said({ text, bad, testID }: { text: string; bad: boolean; testID: string }) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      style={{
        padding: 14,
        borderRadius: theme.radii.button,
        borderWidth: 1,
        borderColor: bad ? theme.colors.bad : theme.colors.line2,
        backgroundColor: bad ? tint(theme.colors.bad, 0.1) : theme.colors.sf2,
      }}
    >
      <Text size={15} weight={700} lh={1.45}>
        {text}
      </Text>
    </View>
  );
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
  const theme = useTheme();
  const w = homeAlarmLiveWords(o.locale);
  const live = status.operation === 'live';
  const off = homeAlarmPadText('disarm', live, o);
  const row = status.partitions.find((x) => x.id === p.id);
  const seconds = row ? homeAlarmSecondsLeft(row, status.checked, readAt, now) : null;
  // Each second is felt while a live alarm counts down on this page.
  useEffect(() => {
    if (live && seconds !== null && seconds > 0) haptic('threshold');
  }, [live, seconds]);
  const going = p.phase === 'triggered';
  if (!going && seconds === null) return null;
  const bad = live && p.phase !== 'exit';
  const ink = bad ? theme.colors.bg : theme.colors.ink;
  const can = p.actions.some((x) => x.kind === 'disarm');
  const line = (text: string) => (
    <Text size={14.5} lh={1.45} color={ink} style={{ marginTop: 6 }}>
      {text}
    </Text>
  );
  return (
    <View
      testID={`alarm-now-${p.phase}`}
      style={{
        gap: 12,
        padding: 16,
        borderRadius: theme.radii.card,
        borderWidth: 1,
        borderColor: bad ? theme.colors.bad : theme.colors.line2,
        backgroundColor: bad ? theme.colors.bad : theme.colors.sf2,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View
          style={{ flex: 1, minWidth: 0 }}
          accessibilityRole={bad ? 'alert' : 'none'}
          accessibilityLiveRegion={bad ? 'assertive' : 'polite'}
        >
          <Text size={21} weight={700} lh={1.2} color={ink} accessibilityRole="header">
            {`${p.name}: ${p.phaseText}`}
          </Text>
          {p.alarm?.items.length ? (
            <Text size={17} weight={600} lh={1.35} color={ink} style={{ marginTop: 6 }}>
              {p.alarm.items.join(' · ')}
            </Text>
          ) : null}
          {p.alarm ? line(p.alarm.text) : going ? line(p.detail) : null}
          {live ? null : line(w.rehearse.note)}
        </View>
        {seconds !== null && (p.phase === 'exit' || p.phase === 'entry') ? (
          <View accessible accessibilityLabel={homeAlarmCountdownText(p.phase, seconds, live, o)}>
            <Text size={46} weight={700} lh={1} color={ink}>
              {String(seconds)}
            </Text>
          </View>
        ) : null}
      </View>
      {can ? (
        <Touchable
          accessibilityRole="button"
          accessibilityLabel={`${off} · ${p.name}`}
          accessibilityState={{ disabled: busy, busy }}
          disabled={busy}
          onPress={onDisarm}
          feedback="wash"
          ringRadius={theme.radii.button}
          testID={`alarm-now-disarm-${p.id}`}
          style={{
            minHeight: 56,
            alignItems: 'center',
            justifyContent: 'center',
            paddingHorizontal: 16,
            borderRadius: theme.radii.button,
            backgroundColor: bad ? theme.colors.bg : theme.colors.btn,
            opacity: busy ? 0.6 : 1,
          }}
        >
          <Text size={17} weight={700} color={bad ? theme.colors.ink : theme.colors.btnfg}>
            {off}
          </Text>
        </Touchable>
      ) : null}
    </View>
  );
}

/** On a device more people use: first who, then their code. A wrong one never says which of the two it was. */
export function CodePad({
  place,
  acting,
  status,
  sending,
  o,
}: {
  place: HomeAlarmPlace;
  acting: ReturnType<typeof useHomeAlarmActing>;
  /** Whether the alarm is real, and what the lock or gate the code opens is called. */
  status: AlarmStatus;
  sending: boolean;
  o: HomeViewOptions;
}) {
  const w = homeAlarmLiveWords(o.locale);
  const theme = useTheme();
  const open = acting.pad !== null;
  const people = useHomePeople(place.app, open);
  const [who, setWho] = useState<{ person: string; name: string } | null>(null);
  const [code, setCode] = useState('');
  useEffect(() => {
    if (open) return;
    setWho(null);
    setCode('');
  }, [open]);
  const cancel = homeAlarmWords(o.locale).arm.cancel;
  const asks = acting.pad ? homeAlarmPadAsks(acting.pad, status, o) : null;
  const send = async () => {
    if (!who || !homeAlarmCodeComplete(code)) return;
    const typed = code;
    // Gone from the page before it is on its way.
    setCode('');
    await acting.submit(who.person, typed);
  };
  return (
    <HouseholdSheet
      visible={open}
      icon={KeyRound}
      title={who ? w.proof.code : w.proof.who}
      sub={who?.name ?? null}
      close={cancel}
      onClose={acting.close}
      actions={
        <>
          <HouseholdButton
            label={who ? w.steps.back : cancel}
            grow
            onPress={() => (who ? setWho(null) : acting.close())}
          />
          {who ? (
            <HouseholdButton
              label={sending ? w.codes.sending : (asks?.go ?? '')}
              kind="primary"
              grow
              busy={sending}
              disabled={!homeAlarmCodeComplete(code)}
              onPress={() => void send()}
            />
          ) : null}
        </>
      }
    >
      <View style={{ gap: 8 }} testID="alarm-code">
        {!who ? (
          people.data ? (
            people.data.people.map((p) => (
              <Touchable
                key={p.person}
                accessibilityRole="button"
                accessibilityLabel={p.name}
                onPress={() => setWho({ person: p.person, name: p.name })}
                feedback="wash"
                ringRadius={theme.radii.button}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 }}
              >
                <UserRound size={20} color={theme.colors.mut} strokeWidth={1.75} />
                <Text size={16} weight={600} style={{ flex: 1 }}>
                  {p.name}
                </Text>
              </Touchable>
            ))
          ) : (
            <Text size={14} color={theme.colors.mut}>
              {people.error ? homeAppErrorText(people.error, o) : w.log.loading}
            </Text>
          )
        ) : (
          <>
            {asks?.line ? (
              <Text size={14.5} lh={1.45} color={theme.colors.ink2} testID="alarm-pad-line">
                {asks.line}
              </Text>
            ) : null}
            <FormField
              label={w.proof.code}
              value={code}
              secret
              keyboardType="number-pad"
              autoFocus
              error={acting.problem}
              onChangeText={(t) => setCode(homeAlarmDigits(t))}
              onSubmitEditing={() => void send()}
            />
          </>
        )}
      </View>
    </HouseholdSheet>
  );
}

/* Panic ---------------------------------------------------------------------------------------------------------- */

export function PanicSheet({
  place,
  p,
  onClose,
  o,
}: {
  place: HomeAlarmPlace;
  p: HomeAlarmPartitionView | null;
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const w = homeAlarmLiveWords(o.locale).panic;
  const shown = useShownSheet(p);
  const panic = useHomeAlarmPanic(place.app, o, newId);
  const { state } = panic;
  const close = () => {
    panic.dismiss();
    onClose();
  };
  return (
    <HouseholdSheet
      visible={p !== null}
      icon={Siren}
      title={fillWords(w.title, { name: shown?.name ?? '' })}
      close={w.close}
      onClose={close}
      actions={<HouseholdButton label={w.close} grow onPress={close} />}
    >
      <View style={{ gap: 12 }} testID="alarm-panic">
        {state.status === 'said' ? (
          <Said text={state.text} bad={state.bad} testID={`alarm-panic-${state.bad ? 'bad' : 'sent'}`} />
        ) : null}
        {shown ? (
          <>
            <HoldButton
              label={w.silent}
              line={w.silentLine}
              hold={w.hold}
              busy={state.status === 'sending'}
              onDone={() => void panic.raise(shown.id, true)}
            />
            {shown.panic === 'audible' ? (
              <HoldButton
                label={w.audible}
                line={w.audibleLine}
                hold={w.hold}
                busy={state.status === 'sending'}
                onDone={() => void panic.raise(shown.id, false)}
              />
            ) : null}
          </>
        ) : null}
      </View>
    </HouseholdSheet>
  );
}

/**
 * Held for two seconds, so a brush against it in a pocket does nothing. A screen reader's double tap can't hold, so it
 * is a deliberate act already and counts.
 */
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
  const theme = useTheme();
  const { held, start, stop } = useHold(HOME_ALARM_PANIC_HOLD_MS, () => {
    haptic('approve');
    onDone();
  });
  return (
    <View style={{ gap: 6 }}>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={[hold, line].filter(Boolean).join('. ')}
        accessibilityActions={[{ name: 'activate' }]}
        onAccessibilityAction={onDone}
        disabled={busy}
        onPressIn={start}
        onPressOut={stop}
        onPress={() => undefined}
        feedback="wash"
        ringRadius={theme.radii.card}
        testID={`alarm-hold-${label}`}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          minHeight: 72,
          paddingHorizontal: 18,
          paddingVertical: 12,
          borderRadius: theme.radii.card,
          borderWidth: 2,
          borderColor: theme.colors.bad,
          backgroundColor: held ? tint(theme.colors.bad, 0.24) : theme.colors.sf,
          opacity: busy ? 0.6 : 1,
        }}
      >
        <Siren size={22} color={theme.colors.bad} strokeWidth={2} />
        <View style={{ flex: 1 }}>
          <Text size={17} weight={700}>
            {label}
          </Text>
          <Text size={14} color={theme.colors.ink2}>
            {hold}
          </Text>
        </View>
      </Touchable>
      {line ? (
        <Text size={14} lh={1.45} color={theme.colors.ink2}>
          {line}
        </Text>
      ) : null}
    </View>
  );
}

/* A person's own codes ------------------------------------------------------------------------------------------- */

export function CodesSheet({
  place,
  open,
  onClose,
  o,
}: {
  place: HomeAlarmPlace;
  open: boolean;
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const w = homeAlarmLiveWords(o.locale).codes;
  const back = homeAlarmLiveWords(o.locale).steps.back;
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
  const text = (t: string) => (
    <Text size={14} lh={1.45} color={theme.colors.ink2}>
      {t}
    </Text>
  );
  const has = codes.codes;
  return (
    <HouseholdSheet
      visible={open}
      icon={KeyRound}
      title={edit === 'duress' ? w.duress : w.title}
      close={w.close}
      onClose={close}
      actions={edit ? undefined : <HouseholdButton label={w.close} grow onPress={close} />}
    >
      <View style={{ gap: 10 }} testID="alarm-codes">
        {state.status === 'done' || state.status === 'problem' ? (
          <Said text={state.text} bad={state.status === 'problem'} testID={`alarm-codes-${state.status}`} />
        ) : null}
        {edit ? (
          <NewCode
            key={edit}
            line={edit === 'mine' ? w.line : fillWords(w.duressLine, { names: w.someone })}
            back={back}
            sending={sending}
            onSave={(code) => void set(edit, code)}
            onBack={() => {
              codes.dismiss();
              setEdit(null);
            }}
            o={o}
          />
        ) : !has ? (
          text(codes.error ? homeAppErrorText(codes.error, o) : w.sending)
        ) : (
          <>
            {text(w.line)}
            {text(has.code ? w.have : w.none)}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <HouseholdButton
                label={has.code ? w.change : w.set}
                kind={has.code ? 'plain' : 'primary'}
                disabled={sending}
                onPress={() => setEdit('mine')}
              />
              {has.code ? (
                <HouseholdButton label={w.remove} disabled={sending} onPress={() => void set('mine', null)} />
              ) : null}
            </View>
            {has.code ? (
              <>
                <Text size={14} weight={600} accessibilityRole="header" style={{ marginTop: 8 }}>
                  {w.duress}
                </Text>
                {text(fillWords(w.duressLine, { names: w.someone }))}
                {has.duress ? text(w.duressOn) : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <HouseholdButton
                    label={has.duress ? w.duressChange : w.duressSet}
                    disabled={sending}
                    onPress={() => setEdit('duress')}
                  />
                  {has.duress ? (
                    <HouseholdButton
                      label={w.duressRemove}
                      disabled={sending}
                      onPress={() => void set('duress', null)}
                    />
                  ) : null}
                </View>
              </>
            ) : null}
          </>
        )}
      </View>
    </HouseholdSheet>
  );
}

function NewCode({
  line,
  back,
  sending,
  onSave,
  onBack,
  o,
}: {
  line: string;
  back: string;
  sending: boolean;
  onSave: (code: string) => void;
  onBack: () => void;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const w = homeAlarmLiveWords(o.locale).codes;
  const [code, setCode] = useState('');
  const [again, setAgain] = useState('');
  const [tried, setTried] = useState(false);
  const problem = homeAlarmCodeProblem(code, again, o);
  const save = () => {
    setTried(true);
    if (problem) return;
    const typed = code;
    setCode('');
    setAgain('');
    setTried(false);
    onSave(typed);
  };
  return (
    <>
      <Text size={14} lh={1.45} color={theme.colors.ink2}>
        {line}
      </Text>
      <FormField
        label={w.field}
        value={code}
        secret
        keyboardType="number-pad"
        onChangeText={(t) => setCode(homeAlarmDigits(t))}
      />
      <FormField
        label={w.again}
        value={again}
        secret
        keyboardType="number-pad"
        error={tried ? problem : null}
        onChangeText={(t) => setAgain(homeAlarmDigits(t))}
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <HouseholdButton label={sending ? w.sending : w.save} kind="primary" busy={sending} onPress={save} />
        <HouseholdButton label={back} disabled={sending} onPress={onBack} />
      </View>
    </>
  );
}

/* What happened -------------------------------------------------------------------------------------------------- */

export function LogSheet({
  place,
  status,
  open,
  onClose,
  o,
}: {
  place: HomeAlarmPlace;
  status: AlarmStatus;
  open: boolean;
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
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
  const quiet = (t: string) => (
    <Text size={14} color={theme.colors.mut}>
      {t}
    </Text>
  );
  return (
    <HouseholdSheet
      visible={open}
      icon={Clock3}
      title={w.title}
      close={w.close}
      onClose={onClose}
      actions={
        <>
          {log.more ? (
            <HouseholdButton label={w.more} grow disabled={log.readingMore} onPress={log.more} />
          ) : null}
          <HouseholdButton label={w.close} kind="primary" grow onPress={onClose} />
        </>
      }
    >
      <View style={{ gap: 10 }} testID="alarm-log">
        {!log.lines
          ? quiet(log.error ? homeAppErrorText(log.error, o) : w.loading)
          : log.lines.length === 0
            ? quiet(w.empty)
            : log.lines.map((l) => (
                <View key={l.key} accessible style={{ gap: 2 }}>
                  <Text size={13} color={theme.colors.mut}>
                    {l.time}
                  </Text>
                  <Text size={14.5} weight={l.loud ? 700 : 400} lh={1.4}>
                    {[l.text, l.detail].filter(Boolean).join(' · ')}
                  </Text>
                </View>
              ))}
      </View>
    </HouseholdSheet>
  );
}
