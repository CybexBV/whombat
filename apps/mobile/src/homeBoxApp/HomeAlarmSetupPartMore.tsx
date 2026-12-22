/**
 * The parts of the alarm's setup that came with Home API 2.59, on the phone (`HomeAlarmSetupPart.tsx` shows them): the
 * home's own locks and gates the alarm looks at but never moves, buzzers for leaving and coming in, devices more people
 * use, who hears of a duress code, what turning a partition off takes, panic, and the modes an automation may turn it on
 * in. Each change goes into the owner's draft; Home reviews it like the rest.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  ALARM_SOUNDS,
  fillWords,
  HOME_ALARM_MORE_BOUNDS,
  type HomeAlarmDraft,
  homeAlarmDoorRows,
  homeAlarmDoorSet,
  homeAlarmDoorsMove,
  homeAlarmDuressSet,
  homeAlarmLiveWords,
  homeAlarmPartitionMore,
  homeAlarmSharedSet,
  homeAlarmSounderRemove,
  homeAlarmSounderSet,
  homeAlarmSounderText,
  homeAlarmWayRows,
  homeAlarmWords,
} from '@whombat/client/home-box-app';
import {
  useHomeAlarmCodes,
  useHomeAlarmDevices,
  useHomeMe,
  useHomePeople,
} from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import type { HomeAlarmPlace } from './alarmHere';
import { FormFrame, Legend, Line, Note, Radios, Reading } from './HomeAlarmSetupPartForms';
import { Pill, Tick } from './HomeChoices';

type Edit = (draft: HomeAlarmDraft) => void;
type O = HomeViewOptions & { locale: string };
type MoreOpen =
  | { kind: 'sounder' }
  | { kind: 'sounderEdit'; id: string }
  | { kind: 'doors' | 'shared' | 'duress' };

/** What the setup's list adds after the sirens. */
export function MoreParts({
  current,
  people,
  busy,
  onOpen,
  onEdit,
  o,
}: {
  current: HomeAlarmDraft;
  people: ReadonlyMap<string, string>;
  busy: boolean;
  onOpen: (open: MoreOpen) => void;
  onEdit: Edit;
  o: O;
}) {
  const theme = useTheme();
  const w = homeAlarmLiveWords(o.locale).setup;
  const ws = homeAlarmWords(o.locale).setup;
  const part = (key: string, title: string, detail: string, open: MoreOpen, extra?: ReactNode) => (
    <View key={key} style={{ gap: 4, paddingTop: 8 }} testID={`alarm-setup-${key}`}>
      <Text size={14.5} weight={600}>
        {title}
      </Text>
      <Text size={13} lh={1.4} color={theme.colors.mut}>
        {detail}
      </Text>
      {extra}
      <View style={{ flexDirection: 'row' }}>
        <Button
          label={ws.change}
          accessibilityLabel={fillWords(ws.of, { action: ws.change, name: title })}
          variant="secondary"
          onPress={() => onOpen(open)}
        />
      </View>
    </View>
  );
  const duress = (current.duressTo ?? []).map((p) => people.get(p) ?? w.gone);
  return (
    <>
      <Legend>{w.sounders}</Legend>
      {(current.sounders ?? []).map((s) =>
        part(`sounder-${s.id}`, s.name, homeAlarmSounderText(s, current, o), {
          kind: 'sounderEdit',
          id: s.id,
        }),
      )}
      {(current.sounders?.length ?? 0) < HOME_ALARM_MORE_BOUNDS.sounders ? (
        <Button
          label={w.sounderAdd}
          variant="quiet"
          disabled={busy}
          onPress={() => onOpen({ kind: 'sounder' })}
        />
      ) : null}
      {part(
        'doors',
        w.doors,
        current.doors?.length ? String(current.doors.length) : w.doorOff,
        { kind: 'doors' },
        current.access.length ? (
          <View style={{ gap: 6 }} testID="alarm-setup-doors-move">
            <Note warn>{w.doorsMoveLine}</Note>
            <View style={{ flexDirection: 'row' }}>
              <Button
                label={w.doorsMove}
                variant="secondary"
                onPress={() => {
                  onEdit(homeAlarmDoorsMove(current));
                  onOpen({ kind: 'doors' });
                }}
              />
            </View>
          </View>
        ) : undefined,
      )}
      {part('shared', w.shared, current.shared?.length ? String(current.shared.length) : w.noneChosen, {
        kind: 'shared',
      })}
      {part('duress', w.duress, duress.length ? duress.join(', ') : w.noneChosen, { kind: 'duress' })}
    </>
  );
}

function Done({ onClose, o, children }: { onClose: () => void; o: O; children?: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
      <Button label={homeAlarmWords(o.locale).setup.done} onPress={onClose} />
      {children}
    </View>
  );
}

interface FormProps {
  place: HomeAlarmPlace;
  current: HomeAlarmDraft;
  onEdit: Edit;
  onClose: () => void;
  o: O;
}

export function DoorsForm({ place, current, onEdit, onClose, o }: FormProps) {
  const w = homeAlarmLiveWords(o.locale).setup;
  const ws = homeAlarmWords(o.locale).setup;
  const devices = useHomeAlarmDevices(place.app, true);
  const doors = homeAlarmDoorRows(devices.rows, current, o);
  return (
    <FormFrame title={w.doors} testID="alarm-setup-doors-form">
      <Line>{w.doorsLine}</Line>
      {!devices.rows ? (
        <Reading error={devices.error} loading={ws.pick.loading} o={o} />
      ) : doors.length === 0 ? (
        <Line>{w.doorsNone}</Line>
      ) : (
        doors.map((d) => (
          <View key={d.device} style={{ gap: 4 }}>
            <Legend>{d.name}</Legend>
            <Radios label={d.name}>
              {[{ id: null, name: w.doorOff }, ...current.partitions].map((p) => (
                <Pill
                  key={p.id ?? 'none'}
                  label={p.id ? `${w.doorPart}: ${p.name}` : p.name}
                  role="radio"
                  chosen={d.partition === p.id}
                  onPress={() => onEdit(homeAlarmDoorSet(current, d.device, { partition: p.id }))}
                />
              ))}
            </Radios>
            {d.partition ? (
              <Tick
                label={`${ws.armRequiresSecured} · ${d.name}`}
                checked={d.armRequiresSecured}
                onChange={(on) => onEdit(homeAlarmDoorSet(current, d.device, { armRequiresSecured: on }))}
              />
            ) : null}
          </View>
        ))
      )}
      {devices.hasMore ? (
        <Button label={ws.pick.more} variant="quiet" disabled={devices.readingMore} onPress={devices.more} />
      ) : null}
      <Done onClose={onClose} o={o} />
    </FormFrame>
  );
}

export function SharedForm({ place, current, onEdit, onClose, o }: FormProps) {
  const w = homeAlarmLiveWords(o.locale).setup;
  const me = useHomeMe(place.app);
  const people = useHomePeople(place.app);
  const own = (me.data?.ways ?? []).map((x) => ({ way: x.way, name: x.name, kind: x.kind }));
  const rows = homeAlarmWayRows(people.data ?? null, own, current, o);
  return (
    <FormFrame title={w.shared} testID="alarm-setup-shared-form">
      <Line>{w.sharedLine}</Line>
      {rows.length ? (
        rows.map((r) => (
          <Tick
            key={r.way}
            label={r.label}
            checked={r.chosen}
            onChange={(on) => onEdit(homeAlarmSharedSet(current, r.way, on))}
          />
        ))
      ) : (
        <Line>{w.sharedNone}</Line>
      )}
      <Done onClose={onClose} o={o} />
    </FormFrame>
  );
}

export function DuressForm({
  people,
  current,
  onEdit,
  onClose,
  o,
}: Omit<FormProps, 'place'> & { people: readonly { person: string; name: string }[] }) {
  const w = homeAlarmLiveWords(o.locale).setup;
  return (
    <FormFrame title={w.duress} testID="alarm-setup-duress-form">
      <Line>{w.duressLine}</Line>
      {people.map((p) => (
        <Tick
          key={p.person}
          label={p.name}
          checked={current.duressTo?.includes(p.person) ?? false}
          onChange={(on) => onEdit(homeAlarmDuressSet(current, p.person, on))}
        />
      ))}
      <Done onClose={onClose} o={o} />
    </FormFrame>
  );
}

/** A buzzer: what it sounds for and when. */
export function SounderForm({ id, current, onEdit, onClose, o }: Omit<FormProps, 'place'> & { id: string }) {
  const w = homeAlarmLiveWords(o.locale).setup;
  const ws = homeAlarmWords(o.locale).setup;
  const s = current.sounders?.find((x) => x.id === id);
  if (!s) return null;
  return (
    <FormFrame title={fillWords(w.sounderTitle, { name: s.name })} testID="alarm-setup-sounder-form">
      <Legend>{w.sounds}</Legend>
      {ALARM_SOUNDS.map((x) => (
        <Tick
          key={x}
          label={w.sound[x]}
          checked={s.sounds.includes(x)}
          onChange={(on) => onEdit(homeAlarmSounderSet(current, s.id, { sound: x, on }))}
        />
      ))}
      <Legend>{ws.siren.partitions}</Legend>
      {current.partitions.map((p) => (
        <Tick
          key={p.id}
          label={p.name}
          checked={s.partitions.includes(p.id)}
          onChange={(on) => onEdit(homeAlarmSounderSet(current, s.id, { partition: p.id, on }))}
        />
      ))}
      <Done onClose={onClose} o={o}>
        <Button
          label={ws.remove}
          variant="secondary"
          onPress={() => {
            onEdit(homeAlarmSounderRemove(current, s.id));
            onClose();
          }}
        />
      </Done>
    </FormFrame>
  );
}

/** What a partition's own form adds: the proof to turn it off, panic, and what an automation may do. */
export function PartitionLive({
  id,
  current,
  onEdit,
  locale,
}: {
  id: string;
  current: HomeAlarmDraft;
  onEdit: Edit;
  locale: string;
}) {
  const w = homeAlarmLiveWords(locale).setup;
  const modes = homeAlarmWords(locale).modes;
  const p = current.partitions.find((x) => x.id === id);
  if (!p) return null;
  const edit = (change: Parameters<typeof homeAlarmPartitionMore>[2]) =>
    onEdit(homeAlarmPartitionMore(current, p.id, change));
  return (
    <>
      <Legend>{w.proof}</Legend>
      <Radios label={w.proof}>
        {(['session', 'away', 'always'] as const).map((x) => (
          <Pill
            key={x}
            label={w.proofs[x]}
            role="radio"
            chosen={(p.disarmProof ?? 'session') === x}
            onPress={() => edit({ disarmProof: x })}
          />
        ))}
      </Radios>
      <Legend>{w.panic}</Legend>
      <Line>{w.panicLine}</Line>
      <Radios label={w.panic}>
        {(['off', 'silent', 'audible'] as const).map((x) => (
          <Pill
            key={x}
            label={w.panics[x]}
            role="radio"
            chosen={(p.panic ?? 'off') === x}
            onPress={() => edit({ panic: x })}
          />
        ))}
      </Radios>
      <Legend>{w.routines}</Legend>
      <Line>{w.routinesLine}</Line>
      {p.modes.map((m) => (
        <Tick
          key={m}
          label={`${w.routines} ${modes[m]}`}
          checked={p.automationMayArm.includes(m)}
          onChange={(on) => edit({ routine: m, on })}
        >
          <Text size={13.5} style={{ flexShrink: 1 }}>
            {modes[m]}
          </Text>
        </Tick>
      ))}
    </>
  );
}

/** The owner takes someone's code away; nobody sets another person's. */
export function PersonCode({
  place,
  person,
  name,
  o,
}: {
  place: HomeAlarmPlace;
  person: string;
  name: string;
  o: O;
}) {
  const w = homeAlarmLiveWords(o.locale).codes;
  const codes = useHomeAlarmCodes(place.app, true, o.locale);
  const has = codes.codes?.people?.find((p) => p.person === person)?.code;
  const { state } = codes;
  if (has === undefined) return null;
  return (
    <View style={{ gap: 6, paddingTop: 8 }} testID="alarm-setup-code">
      <Line>{has ? w.has : w.hasNone}</Line>
      {has ? (
        <View style={{ flexDirection: 'row' }}>
          <Button
            label={fillWords(w.clear, { name })}
            variant="secondary"
            disabled={state.status === 'sending'}
            onPress={() => void codes.set({ do: 'clear', person } as Parameters<typeof codes.set>[0])}
          />
        </View>
      ) : null}
      {state.status === 'problem' || state.status === 'done' ? (
        <Note warn={state.status === 'problem'}>{state.text}</Note>
      ) : null}
    </View>
  );
}
