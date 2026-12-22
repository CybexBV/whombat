/**
 * The alarm setup's smaller forms on the phone (Home API 2.34), opened from `HomeAlarmSetupPart.tsx`, and the pieces
 * its forms share: a zone's modes, its tamper input and how long it may stay silent; a siren's partitions; and a
 * partition's behaviour after a trigger, how often one zone may sound and who hears of incidents. Each change goes
 * straight into the owner's draft and touches only its own field; nothing is saved until Home has reviewed the draft.
 * Where a sensor has nothing to offer the form says so instead of guessing.
 */
import { formatHomeStateWord } from '@whombat/client/home-box';
import {
  fillWords,
  HOME_ALARM_ROLES,
  type HomeAlarmDraft,
  type HomeAlarmWords,
  homeAlarmLikelyWords,
  homeAlarmLiveWords,
  homeAlarmPartitionEdit,
  homeAlarmRemove,
  homeAlarmRolesBelow,
  homeAlarmSirenPartition,
  homeAlarmStates,
  homeAlarmTamperChoices,
  homeAlarmValueName,
  homeAlarmWhole,
  homeAlarmWordToggle,
  homeAlarmZoneEdit,
  homeAppErrorText,
} from '@whombat/client/home-box-app';
import { useHomeAlarmDevices } from '@whombat/client/home-box-app/react';
import { type ReactNode, type RefCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { ErrorLine } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { tint } from '../ui/glanceColors';
import { TriangleAlert, Unplug } from '../ui/icons';
import { Button } from '../ui/primitives';
import type { HomeAlarmPlace } from './alarmHere';
import { Landing, useFormPlace } from './HomeAlarmSetupPartPlace';
import { Pill, Tick } from './HomeChoices';
import { MoveChip } from './moveParts';

type O = { locale: string };

/** How long a zone may stay silent when the owner first asks Home to notice; they change it before they save. */
const DEFAULT_SUPERVISION_S = 3_600;

/** A group's heading; with `at`, a form that closes can bring a screen reader back to it. */
export function Legend({ children, at }: { children: string; at?: RefCallback<View> }) {
  const theme = useTheme();
  const text = (
    <Text
      size={13}
      weight={600}
      color={theme.colors.ink}
      accessibilityRole={at ? undefined : 'header'}
      style={{ marginTop: 6 }}
    >
      {children}
    </Text>
  );
  return at ? (
    <Landing at={at} label={children} header>
      {text}
    </Landing>
  ) : (
    text
  );
}

export function Note({ children, warn, testID }: { children: string; warn: boolean; testID?: string }) {
  const theme = useTheme();
  const Glyph = warn ? TriangleAlert : Unplug;
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        gap: 10,
        padding: 12,
        borderRadius: 12,
        backgroundColor: warn ? tint(theme.colors.warn, 0.1) : theme.colors.sf2,
      }}
    >
      <Glyph
        size={16}
        color={warn ? theme.colors.warnText : theme.colors.mut}
        strokeWidth={1.75}
        style={{ marginTop: 1 }}
      />
      <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
        {children}
      </Text>
    </View>
  );
}

/** What a form's field still lacks, said once the owner tried to go on. */
export function Missing({ text, testID }: { text: string; testID?: string }) {
  const theme = useTheme();
  return (
    <Text size={12.5} lh={1.4} color={theme.colors.warnText} accessibilityLiveRegion="polite" testID={testID}>
      {text}
    </Text>
  );
}

/** A quiet line under a legend: what the choices are for, or why there are none. */
export function Line({ children, testID }: { children: string; testID?: string }) {
  const theme = useTheme();
  return (
    <Text size={13} lh={1.4} color={theme.colors.mut} testID={testID}>
      {children}
    </Text>
  );
}

/** A form in place of the setup's parts: it opens at its heading (`HomeAlarmSetupPartPlace.tsx`). */
export function FormFrame({
  title,
  children,
  testID,
}: {
  title: string;
  children: ReactNode;
  testID: string;
}) {
  const theme = useTheme();
  const place = useFormPlace();
  return (
    <View
      ref={place?.frame}
      onLayout={place?.laidOut}
      style={{ padding: 16, gap: 8, borderTopWidth: 1, borderTopColor: theme.colors.line }}
      testID={testID}
    >
      <Landing at={place?.heading} label={title} header>
        <Text size={15} weight={700}>
          {title}
        </Text>
      </Landing>
      {children}
    </View>
  );
}

/** Choices in a row that wraps, read as one group of radios. */
export function Radios({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}
    >
      {children}
    </View>
  );
}

/** A choice with a quieter line under it: a value, and its room or what it means. */
export function Pick({
  label,
  under,
  chosen,
  onPress,
  testID,
}: {
  label: string;
  under?: string | null;
  chosen: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <View>
      <Pill label={label} role="radio" chosen={chosen} onPress={onPress} testID={testID} />
      {under ? (
        <Text size={12.5} lh={1.4} color={theme.colors.mut}>
          {under}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * A field for a whole number: what the owner types stays, and only a whole number reaches the draft (`onValue`);
 * anything else says `problem` and, in a form (`keepLast` false), is reported as null.
 */
export function WholeField({
  label,
  value,
  problem,
  onValue,
  keepLast = true,
  testID,
}: {
  label: string;
  value: number | null;
  problem: string;
  onValue: (n: number | null) => void;
  keepLast?: boolean;
  testID?: string;
}) {
  const [text, setText] = useState(value === null ? '' : String(value));
  // The draft's value wins when it changes elsewhere.
  useEffect(() => {
    if (value !== null) setText(String(value));
  }, [value]);
  return (
    <FormField
      label={label}
      value={text}
      keyboardType="number-pad"
      error={homeAlarmWhole(text) === null ? problem : null}
      testID={testID}
      onChangeText={(next) => {
        setText(next);
        const n = homeAlarmWhole(next);
        if (n !== null || !keepLast) onValue(n);
      }}
    />
  );
}

/** The devices' state while they are read for a form: reading, or what went wrong. */
export function Reading({ error, loading, o }: { error: unknown; loading: string; o: O }) {
  return error ? (
    <ErrorLine text={homeAppErrorText(error, o)} />
  ) : (
    <MoveChip tone="plain" text={loading} busy />
  );
}

/** The words of a state that mean open, active or tampered with (2.59). */
export function WordChoices({
  legend,
  states,
  chosen,
  missing,
  onChange,
  locale,
}: {
  legend: string;
  states: readonly string[];
  chosen: readonly string[];
  /** Said while none is chosen. */
  missing: string | null;
  onChange: (words: string[]) => void;
  locale: string;
}) {
  return (
    <>
      <Legend>{legend}</Legend>
      {[...new Set([...states, ...chosen])].map((x) => (
        <Tick
          key={x}
          label={formatHomeStateWord(x, locale)}
          checked={chosen.includes(x)}
          onChange={(on) => onChange(homeAlarmWordToggle(chosen, x, on))}
        />
      ))}
      {missing && !chosen.length ? <Missing text={missing} /> : null}
    </>
  );
}

/** A zone's own settings: when it is watched, its sensor's tamper input, and how long it may stay silent. */
export function ZoneForm({
  id,
  place,
  current,
  w,
  o,
  more = false,
  onEdit,
  onClose,
}: {
  id: string;
  /** From 2.59: sensors that report words. */
  more?: boolean;
  place: HomeAlarmPlace;
  current: HomeAlarmDraft;
  w: HomeAlarmWords;
  o: O;
  onEdit: (draft: HomeAlarmDraft) => void;
  onClose: () => void;
}) {
  const ws = w.setup;
  const wz = ws.zone;
  const devices = useHomeAlarmDevices(place.app, true);
  const z = current.zones.find((x) => x.id === id);
  if (!z) return null;
  const own = current.partitions.find((p) => p.id === z.partition)?.modes ?? [];
  const edit = (change: Parameters<typeof homeAlarmZoneEdit>[2]) =>
    onEdit(homeAlarmZoneEdit(current, z.id, change));
  const tamper = devices.rows ? homeAlarmTamperChoices(devices.rows, current, z.id, o, more) : null;
  const wl = homeAlarmLiveWords(o.locale).setup;
  /** What a state of the home may read as, from the devices read. */
  const statesOf = (valueId: string) => {
    for (const r of devices.rows ?? [])
      for (const v of [r.main, ...r.more]) if (v?.id === valueId) return homeAlarmStates(v);
    return [];
  };
  const savedTamper = z.tamper && !tamper?.some((t) => t.valueId === z.tamper?.valueId) ? z.tamper : null;
  return (
    <FormFrame title={fillWords(wz.title, { name: z.name })} testID="alarm-setup-zone">
      {z.type === 'day24' ? (
        <Line>{wz.always}</Line>
      ) : (
        <>
          <Legend>{wz.modes}</Legend>
          {own.map((m) => (
            <Tick
              key={m}
              label={w.modes[m]}
              checked={z.modes.includes(m)}
              onChange={(on) => edit({ modes: on ? [...z.modes, m] : z.modes.filter((x) => x !== m) })}
              testID={`alarm-setup-zone-mode-${m}`}
            />
          ))}
        </>
      )}
      {z.input.sense === 'state' ? (
        <WordChoices
          legend={wl.words}
          states={statesOf(z.input.valueId)}
          chosen={z.input.activeWhen ?? []}
          missing={wl.wordsNone}
          onChange={(activeWhen) => edit({ activeWhen })}
          locale={o.locale}
        />
      ) : null}
      <Legend>{wz.tamper}</Legend>
      <Line>{wz.tamperLine}</Line>
      {!tamper ? (
        <Reading error={devices.error} loading={ws.pick.loading} o={o} />
      ) : (
        <View accessibilityRole="radiogroup" accessibilityLabel={wz.tamper} style={{ gap: 2 }}>
          <Pick label={wz.tamperNone} chosen={z.tamper === null} onPress={() => edit({ tamper: null })} />
          {savedTamper ? (
            <Pick
              label={fillWords(ws.door.kept, {
                value: homeAlarmValueName(devices.rows, savedTamper.valueId, o),
              })}
              chosen
              onPress={() => undefined}
            />
          ) : null}
          {tamper.map((t) => (
            <Pick
              key={t.valueId}
              label={t.label}
              chosen={z.tamper?.valueId === t.valueId}
              onPress={() =>
                edit({
                  tamper: {
                    deviceId: t.deviceId,
                    valueId: t.valueId,
                    ...(t.states && { activeWhen: homeAlarmLikelyWords(t.states, true) }),
                  },
                })
              }
              testID={`alarm-setup-tamper-${t.valueId}`}
            />
          ))}
          {tamper.length === 0 && !savedTamper ? (
            <Line testID="alarm-setup-tamper-missing">{wz.tamperMissing}</Line>
          ) : null}
        </View>
      )}
      {devices.hasMore ? (
        <Button label={ws.pick.more} variant="quiet" disabled={devices.readingMore} onPress={devices.more} />
      ) : null}
      {z.tamper?.activeWhen ? (
        <WordChoices
          legend={wl.tamperWords}
          states={statesOf(z.tamper.valueId)}
          chosen={z.tamper.activeWhen}
          missing={wl.wordsNone}
          onChange={(activeWhen) => z.tamper && edit({ tamper: { ...z.tamper, activeWhen } })}
          locale={o.locale}
        />
      ) : null}
      <Tick
        label={wz.supervised}
        checked={z.supervisionS !== null}
        onChange={(on) => edit({ supervisionS: on ? DEFAULT_SUPERVISION_S : null })}
        testID="alarm-setup-supervised"
      />
      {z.supervisionS === null ? (
        <Line>{wz.unsupervised}</Line>
      ) : (
        <WholeField
          label={wz.supervisionS}
          value={z.supervisionS}
          problem={fillWords(ws.problems.supervision, { name: z.name })}
          onValue={(n) => n !== null && edit({ supervisionS: n })}
        />
      )}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        <Button label={ws.done} onPress={onClose} />
      </View>
    </FormFrame>
  );
}

/** A siren's partitions: what it sounds for, each its own choice. */
export function SirenForm({
  id,
  current,
  w,
  onEdit,
  onClose,
}: {
  id: string;
  current: HomeAlarmDraft;
  w: HomeAlarmWords;
  onEdit: (draft: HomeAlarmDraft) => void;
  onClose: () => void;
}) {
  const ws = w.setup;
  const r = current.sirens.find((x) => x.id === id);
  if (!r) return null;
  return (
    <FormFrame title={fillWords(ws.siren.title, { name: r.name })} testID="alarm-setup-siren">
      <Line>{ws.siren.line}</Line>
      <Legend>{ws.siren.partitions}</Legend>
      {current.partitions.map((p) => (
        <Tick
          key={p.id}
          label={p.name}
          checked={r.partitions.includes(p.id)}
          onChange={(on) => onEdit(homeAlarmSirenPartition(current, r.id, p.id, on))}
          testID={`alarm-setup-siren-partition-${p.id}`}
        />
      ))}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        <Button label={ws.done} onPress={onClose} />
        <Button
          label={ws.remove}
          variant="secondary"
          onPress={() => {
            onEdit(homeAlarmRemove(current, 'siren', r.id));
            onClose();
          }}
        />
      </View>
    </FormFrame>
  );
}

/** A partition's behaviour after a trigger, how often one zone may sound, and who hears of its incidents. */
export function PartitionMore({
  id,
  current,
  w,
  guardsOn,
  onEdit,
}: {
  id: string;
  current: HomeAlarmDraft;
  w: HomeAlarmWords;
  /** From 2.59 nothing to choose: after the siren it guards on, and only a person turns it off. */
  guardsOn: boolean;
  onEdit: (draft: HomeAlarmDraft) => void;
}) {
  const ws = w.setup;
  const wm = ws.partitionMore;
  const p = current.partitions.find((x) => x.id === id);
  if (!p) return null;
  const edit = (change: Parameters<typeof homeAlarmPartitionEdit>[2]) =>
    onEdit(homeAlarmPartitionEdit(current, p.id, change));
  const below = homeAlarmRolesBelow(p.notify);
  return (
    <>
      {guardsOn ? (
        <Line testID="alarm-setup-guards-on">{wm.guardsOn}</Line>
      ) : (
        <>
          <Legend>{wm.afterTrigger}</Legend>
          <Radios label={wm.afterTrigger}>
            {(['rearm', 'disarm'] as const).map((t) => (
              <Pill
                key={t}
                label={wm[t]}
                role="radio"
                chosen={p.afterTrigger === t}
                onPress={() => edit({ afterTrigger: t })}
                testID={`alarm-setup-after-${t}`}
              />
            ))}
          </Radios>
        </>
      )}
      <WholeField
        label={wm.swinger}
        value={p.swingerLimit}
        problem={fillWords(ws.problems.swinger, { name: p.name })}
        onValue={(n) => n !== null && edit({ swingerLimit: n })}
      />
      <Legend>{wm.notify}</Legend>
      <Line>{wm.notifyLine}</Line>
      {HOME_ALARM_ROLES.map((r) => (
        <Tick
          key={r}
          label={`${wm.notify} · ${wm.roles[r]}`}
          checked={p.notify.roles.includes(r)}
          onChange={(on) => edit({ notifyRole: r, on })}
          testID={`alarm-setup-notify-${r}`}
        >
          <Text size={13.5} style={{ flexShrink: 1 }}>
            {wm.roles[r]}
          </Text>
        </Tick>
      ))}
      <Legend>{wm.minRole}</Legend>
      <Radios label={wm.minRole}>
        {HOME_ALARM_ROLES.map((r) => (
          <Pill
            key={r}
            label={wm.roles[r]}
            role="radio"
            chosen={p.notify.minRole === r}
            onPress={() => edit({ minRole: r })}
          />
        ))}
      </Radios>
      {below.length ? (
        <Line testID="alarm-setup-below">
          {fillWords(wm.belowMin, { list: below.map((r) => wm.roles[r]).join(', ') })}
        </Line>
      ) : null}
    </>
  );
}
