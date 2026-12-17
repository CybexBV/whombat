/**
 * A lock or gate in the alarm setup on the phone (Home API 2.34), added from scratch or changed: its name and kind, the
 * exact value Home would switch, how it switches (only the pairs that value takes), the reading that says it is locked
 * or closed and how long that reading counts, a gate's safety sensor, the partition it is tied to, and whether it may be
 * released from away. Nothing is chosen for the owner, nothing goes into the draft until the form is whole, and nobody
 * gains the right to release it here. It stays disconnected: nothing moves.
 */
import {
  fillWords,
  type HomeAlarmAccessForm,
  type HomeAlarmAccessMissing,
  type HomeAlarmDraft,
  type HomeAlarmWords,
  homeAlarmAccessForm,
  homeAlarmAccessFormWith,
  homeAlarmAccessMissing,
  homeAlarmAccessOptions,
  homeAlarmAccessPut,
  homeAlarmCommandKey,
  homeAlarmCommandText,
  homeAlarmFeedbackText,
  homeAlarmRemove,
  homeAlarmValueName,
} from '@whombat/client/home-box-app';
import { useHomeAlarmDevices } from '@whombat/client/home-box-app/react';
import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { FormField } from '../ui/formField';
import { Button } from '../ui/primitives';
import type { HomeAlarmPlace } from './alarmHere';
import {
  FormFrame,
  Legend,
  Line,
  Missing,
  Pick,
  Radios,
  Reading,
  WholeField,
} from './HomeAlarmSetupPartForms';
import { Pill, Tick } from './MigrateLedger';

type O = { locale: string };

const feedbackKey = (f: { valueId: string; securedWhen: boolean | string }) =>
  `${f.valueId}#${String(f.securedWhen)}`;

export function AccessForm({
  id,
  place,
  current,
  w,
  o,
  onEdit,
  onClose,
}: {
  /** The lock or gate to change, or null for a new one. */
  id: string | null;
  place: HomeAlarmPlace;
  current: HomeAlarmDraft;
  w: HomeAlarmWords;
  o: O;
  onEdit: (draft: HomeAlarmDraft) => void;
  onClose: () => void;
}) {
  const ws = w.setup;
  const wd = ws.door;
  const existing = id ? (current.access.find((x) => x.id === id) ?? null) : null;
  const devices = useHomeAlarmDevices(place.app, true);
  const [form, setForm] = useState<HomeAlarmAccessForm>(() => homeAlarmAccessForm(existing));
  const [tried, setTried] = useState(false);
  const options = useMemo(
    () => (devices.rows ? homeAlarmAccessOptions(devices.rows, current, id, form, o) : null),
    [devices.rows, current, id, form, o],
  );
  if (id && !existing) return null;
  const set = (change: Partial<HomeAlarmAccessForm>) => setForm((f) => homeAlarmAccessFormWith(f, change));
  const missing = homeAlarmAccessMissing(form);
  const lacking = (m: HomeAlarmAccessMissing) =>
    tried && missing.includes(m) ? (
      <Missing
        text={m === 'name' ? ws.newPartition.chooseName : wd.choose[m]}
        testID={`alarm-setup-access-missing-${m}`}
      />
    ) : null;
  const put = () => {
    setTried(true);
    if (missing.length) return;
    onEdit(homeAlarmAccessPut(current, id, form));
    onClose();
  };
  const valueName = (valueId: string) => homeAlarmValueName(devices.rows, valueId, o);
  const kind = form.kind;
  const savedOutput =
    form.output && options && !options.outputs.some((c) => c.valueId === form.output?.valueId)
      ? form.output
      : null;
  const chosenCommands =
    form.commands && options
      ? homeAlarmCommandKey(
          form.commands,
          options.commands.filter((c) => c.key !== 'saved'),
        )
      : null;
  const savedFeedback =
    form.feedback &&
    options &&
    !options.feedback.some((c) => form.feedback && c.key === feedbackKey(form.feedback))
      ? form.feedback
      : null;
  const savedSensor =
    form.obstruction && options && !options.sensors.some((c) => c.valueId === form.obstruction?.valueId)
      ? form.obstruction
      : null;
  const reading = options ? null : <Reading error={devices.error} loading={ws.pick.loading} o={o} />;
  const more = devices.hasMore ? (
    <Button label={ws.pick.more} variant="quiet" disabled={devices.readingMore} onPress={devices.more} />
  ) : null;
  return (
    <FormFrame title={existing ? existing.name : wd.title} testID="alarm-setup-access">
      <Line>{w.rehearsal.off}</Line>
      <FormField
        label={ws.name}
        value={form.name}
        maxLength={48}
        onChangeText={(name) => set({ name })}
        testID="alarm-setup-access-name"
      />
      {lacking('name')}
      <Legend>{wd.kind}</Legend>
      <Radios label={wd.kind}>
        {(['lock', 'gate'] as const).map((k) => (
          <Pill
            key={k}
            label={k === 'gate' ? ws.gateKind : ws.lockKind}
            role="radio"
            chosen={kind === k}
            onPress={() => set({ kind: k })}
            testID={`alarm-setup-access-kind-${k}`}
          />
        ))}
      </Radios>
      {lacking('kind')}
      <Legend>{wd.output}</Legend>
      <Line>{wd.outputLine}</Line>
      {reading}
      <View accessibilityRole="radiogroup" accessibilityLabel={wd.output} style={{ gap: 2 }}>
        {savedOutput ? (
          <Pick
            label={fillWords(wd.kept, { value: valueName(savedOutput.valueId) })}
            chosen
            onPress={() => undefined}
          />
        ) : null}
        {options?.outputs.map((c) => (
          <Pick
            key={c.valueId}
            label={c.label}
            under={c.room}
            chosen={form.output?.valueId === c.valueId}
            onPress={() => set({ output: { deviceId: c.deviceId, valueId: c.valueId } })}
            testID={`alarm-setup-access-output-${c.valueId}`}
          />
        ))}
      </View>
      {options && options.outputs.length === 0 && !savedOutput ? (
        <Line testID="alarm-setup-access-gap-output">{wd.outputNone}</Line>
      ) : null}
      {more}
      {lacking('output')}
      <Legend>{wd.commands}</Legend>
      {!kind || !form.output || !options ? (
        <Line>{wd.commandsFirst}</Line>
      ) : (
        <View accessibilityRole="radiogroup" accessibilityLabel={wd.commands} style={{ gap: 2 }}>
          {options.commands.map((c) => (
            <Pick
              key={c.key}
              label={homeAlarmCommandText(c, kind, o)}
              chosen={chosenCommands === c.key}
              onPress={() => set({ commands: { release: c.release, secure: c.secure } })}
              testID={`alarm-setup-access-commands-${c.key}`}
            />
          ))}
        </View>
      )}
      {lacking('commands')}
      <Legend>{wd.feedback}</Legend>
      <Line>{wd.feedbackLine}</Line>
      {!kind ? (
        <Line>{wd.choose.kind}</Line>
      ) : (
        <View accessibilityRole="radiogroup" accessibilityLabel={wd.feedback} style={{ gap: 2 }}>
          {savedFeedback ? (
            <Pick
              label={`${fillWords(wd.kept, { value: valueName(savedFeedback.valueId) })} · ${homeAlarmFeedbackText(savedFeedback, kind, o)}`}
              chosen
              onPress={() => undefined}
            />
          ) : null}
          {options?.feedback.map((c) => (
            <Pick
              key={c.key}
              label={`${c.label} · ${homeAlarmFeedbackText(c, kind, o)}`}
              under={c.room}
              chosen={!!form.feedback && feedbackKey(form.feedback) === c.key}
              onPress={() =>
                set({
                  feedback: {
                    deviceId: c.deviceId,
                    valueId: c.valueId,
                    sense: c.sense,
                    securedWhen: c.securedWhen,
                  },
                })
              }
              testID={`alarm-setup-access-feedback-${c.key}`}
            />
          ))}
          {options && options.feedback.length === 0 && !savedFeedback ? (
            <Line testID="alarm-setup-access-gap-feedback">{wd.feedbackNone}</Line>
          ) : null}
        </View>
      )}
      {lacking('feedback')}
      <WholeField
        label={wd.maxAgeS}
        value={form.maxAgeS}
        keepLast={false}
        problem={wd.choose.maxAge}
        onValue={(n) => set({ maxAgeS: n })}
        testID="alarm-setup-access-max-age"
      />
      {lacking('maxAge')}
      <Legend>{wd.obstruction}</Legend>
      {kind === 'gate' ? <Line>{wd.obstructionLine}</Line> : null}
      <View accessibilityRole="radiogroup" accessibilityLabel={wd.obstruction} style={{ gap: 2 }}>
        {kind !== 'gate' ? (
          <Pick
            label={wd.obstructionNone}
            chosen={form.obstruction === null}
            onPress={() => set({ obstruction: null })}
          />
        ) : null}
        {savedSensor ? (
          <Pick
            label={fillWords(wd.kept, { value: valueName(savedSensor.valueId) })}
            chosen
            onPress={() => undefined}
          />
        ) : null}
        {options?.sensors.map((c) => (
          <Pick
            key={c.valueId}
            label={c.label}
            under={[c.room, ws.senses[c.sense]].filter(Boolean).join(' · ')}
            chosen={form.obstruction?.valueId === c.valueId}
            onPress={() => set({ obstruction: { deviceId: c.deviceId, valueId: c.valueId, sense: c.sense } })}
            testID={`alarm-setup-access-sensor-${c.valueId}`}
          />
        ))}
      </View>
      {kind === 'gate' && options && options.sensors.length === 0 && !savedSensor ? (
        <Line testID="alarm-setup-access-gap-obstruction">{wd.obstructionMissing}</Line>
      ) : null}
      {lacking('obstruction')}
      <Legend>{wd.partition}</Legend>
      <Line>{wd.partitionLine}</Line>
      <Radios label={wd.partition}>
        <Pill
          label={wd.partitionNone}
          role="radio"
          chosen={form.partition === null}
          onPress={() => set({ partition: null })}
        />
        {current.partitions.map((p) => (
          <Pill
            key={p.id}
            label={p.name}
            role="radio"
            chosen={form.partition === p.id}
            onPress={() => set({ partition: p.id })}
          />
        ))}
      </Radios>
      {form.partition ? (
        <Tick
          label={ws.armRequiresSecured}
          checked={form.armRequiresSecured}
          onChange={(on) => set({ armRequiresSecured: on })}
        />
      ) : null}
      <Tick
        label={ws.remoteRelease}
        checked={form.remoteRelease}
        onChange={(on) => set({ remoteRelease: on })}
      />
      <Line testID="alarm-setup-access-no-rights">{wd.rights}</Line>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        <Button label={existing ? ws.done : ws.add.add} onPress={put} />
        <Button label={ws.cancel} variant="secondary" onPress={onClose} />
        {existing ? (
          <Button
            label={ws.remove}
            variant="secondary"
            onPress={() => {
              onEdit(homeAlarmRemove(current, 'access', existing.id));
              onClose();
            }}
          />
        ) : null}
      </View>
    </FormFrame>
  );
}
