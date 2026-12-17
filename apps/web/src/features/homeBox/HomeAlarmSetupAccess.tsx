/**
 * A lock or gate in the alarm setup on the web (Home API 2.34), added from scratch or changed: its name and kind, the
 * exact value Home would switch, how it switches (only the pairs that value takes), the reading that says it is locked
 * or closed and how long that reading counts, a gate's safety sensor, the partition it is tied to, and whether it may be
 * released from away. Nothing is chosen for the owner, nothing goes into the draft until the form is whole, and nobody
 * gains the right to release it here. It stays disconnected: nothing moves.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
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
  homeAppErrorText,
} from '@whombat/client/home-box-app';
import { useHomeAlarmDevices } from '@whombat/client/home-box-app/react';
import { useId, useMemo, useState } from 'react';
import type { HomeAlarmPlace } from './HomeAlarm';
import a from './HomeAlarm.module.css';
import { Choice, Choices, Lacking, WholeField } from './HomeAlarmSetupSheets';
import { Button, MoreButton, Sheet } from './householdParts';

const feedbackKey = (f: { valueId: string; securedWhen: boolean | string }) =>
  `${f.valueId}#${String(f.securedWhen)}`;

export function AccessSheet({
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
  o: HomeViewOptions;
  onEdit: (draft: HomeAlarmDraft) => void;
  onClose: () => void;
}) {
  const ws = w.setup;
  const wd = ws.door;
  const existing = id ? (current.access.find((x) => x.id === id) ?? null) : null;
  const devices = useHomeAlarmDevices(place.app, true);
  const [form, setForm] = useState<HomeAlarmAccessForm>(() => homeAlarmAccessForm(existing));
  const [tried, setTried] = useState(false);
  const names = {
    kind: useId(),
    output: useId(),
    commands: useId(),
    feedback: useId(),
    sensor: useId(),
    tie: useId(),
  };
  const options = useMemo(
    () => (devices.rows ? homeAlarmAccessOptions(devices.rows, current, id, form, o) : null),
    [devices.rows, current, id, form, o],
  );
  if (id && !existing) return null;
  const set = (change: Partial<HomeAlarmAccessForm>) => setForm((f) => homeAlarmAccessFormWith(f, change));
  const missing = homeAlarmAccessMissing(form);
  const lacking = (m: HomeAlarmAccessMissing) =>
    tried && missing.includes(m) ? (m === 'name' ? ws.newPartition.chooseName : wd.choose[m]) : null;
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
  const reading = devices.error ? (
    <p className={a.problem}>{homeAppErrorText(devices.error, o)}</p>
  ) : !options ? (
    <p className={a.note}>{ws.pick.loading}</p>
  ) : null;
  const more = devices.hasMore ? (
    <MoreButton onClick={devices.more} disabled={devices.readingMore}>
      {ws.pick.more}
    </MoreButton>
  ) : null;
  return (
    <Sheet
      open
      onClose={onClose}
      title={existing ? existing.name : wd.title}
      data="alarm-setup-access"
      actions={
        <>
          {existing ? (
            <Button
              onClick={() => {
                onEdit(homeAlarmRemove(current, 'access', existing.id));
                onClose();
              }}
            >
              {ws.remove}
            </Button>
          ) : null}
          <Button onClick={onClose}>{ws.cancel}</Button>
          <Button primary onClick={put}>
            {existing ? ws.done : ws.add.add}
          </Button>
        </>
      }
    >
      <p className={a.note}>{w.rehearsal.off}</p>
      <label className={a.field}>
        {ws.name}
        <input value={form.name} maxLength={48} onChange={(e) => set({ name: e.currentTarget.value })} />
      </label>
      <Lacking text={lacking('name')} />
      <Choices legend={wd.kind}>
        {(['lock', 'gate'] as const).map((k) => (
          <Choice
            key={k}
            type="radio"
            name={names.kind}
            checked={kind === k}
            onChange={() => set({ kind: k })}
          >
            {k === 'gate' ? ws.gateKind : ws.lockKind}
          </Choice>
        ))}
      </Choices>
      <Lacking text={lacking('kind')} />
      <Choices legend={wd.output} line={wd.outputLine}>
        {reading}
        {savedOutput ? (
          <Choice type="radio" name={names.output} checked onChange={() => undefined}>
            {fillWords(wd.kept, { value: valueName(savedOutput.valueId) })}
          </Choice>
        ) : null}
        {options?.outputs.map((c) => (
          <Choice
            key={c.valueId}
            type="radio"
            name={names.output}
            checked={form.output?.valueId === c.valueId}
            onChange={() => set({ output: { deviceId: c.deviceId, valueId: c.valueId } })}
          >
            {c.label}
            {c.room ? <span className={`${a.note} ${a.muted}`}>{` · ${c.room}`}</span> : null}
          </Choice>
        ))}
        {options && options.outputs.length === 0 && !savedOutput ? (
          <p className={a.note} data-alarm-setup-gap="output">
            {wd.outputNone}
          </p>
        ) : null}
        {more}
      </Choices>
      <Lacking text={lacking('output')} />
      <Choices legend={wd.commands}>
        {!kind || !form.output || !options ? (
          <p className={`${a.note} ${a.muted}`}>{wd.commandsFirst}</p>
        ) : (
          options.commands.map((c) => (
            <Choice
              key={c.key}
              type="radio"
              name={names.commands}
              checked={chosenCommands === c.key}
              onChange={() => set({ commands: { release: c.release, secure: c.secure } })}
            >
              {homeAlarmCommandText(c, kind, o)}
            </Choice>
          ))
        )}
      </Choices>
      <Lacking text={lacking('commands')} />
      <Choices legend={wd.feedback} line={wd.feedbackLine}>
        {!kind ? (
          <p className={`${a.note} ${a.muted}`}>{wd.choose.kind}</p>
        ) : (
          <>
            {reading}
            {savedFeedback ? (
              <Choice type="radio" name={names.feedback} checked onChange={() => undefined}>
                {`${fillWords(wd.kept, { value: valueName(savedFeedback.valueId) })} · ${homeAlarmFeedbackText(savedFeedback, kind, o)}`}
              </Choice>
            ) : null}
            {options?.feedback.map((c) => (
              <Choice
                key={c.key}
                type="radio"
                name={names.feedback}
                checked={!!form.feedback && feedbackKey(form.feedback) === c.key}
                onChange={() =>
                  set({
                    feedback: {
                      deviceId: c.deviceId,
                      valueId: c.valueId,
                      sense: c.sense,
                      securedWhen: c.securedWhen,
                    },
                  })
                }
              >
                {`${c.label} · ${homeAlarmFeedbackText(c, kind, o)}`}
              </Choice>
            ))}
            {options && options.feedback.length === 0 && !savedFeedback ? (
              <p className={a.note} data-alarm-setup-gap="feedback">
                {wd.feedbackNone}
              </p>
            ) : null}
          </>
        )}
      </Choices>
      <Lacking text={lacking('feedback')} />
      <WholeField
        label={wd.maxAgeS}
        value={form.maxAgeS}
        keepLast={false}
        onValue={(n) => set({ maxAgeS: n })}
      />
      <Lacking text={lacking('maxAge')} />
      <Choices legend={wd.obstruction} line={kind === 'gate' ? wd.obstructionLine : undefined}>
        {reading}
        {kind !== 'gate' ? (
          <Choice
            type="radio"
            name={names.sensor}
            checked={form.obstruction === null}
            onChange={() => set({ obstruction: null })}
          >
            {wd.obstructionNone}
          </Choice>
        ) : null}
        {savedSensor ? (
          <Choice type="radio" name={names.sensor} checked onChange={() => undefined}>
            {fillWords(wd.kept, { value: valueName(savedSensor.valueId) })}
          </Choice>
        ) : null}
        {options?.sensors.map((c) => (
          <Choice
            key={c.valueId}
            type="radio"
            name={names.sensor}
            checked={form.obstruction?.valueId === c.valueId}
            onChange={() =>
              set({ obstruction: { deviceId: c.deviceId, valueId: c.valueId, sense: c.sense } })
            }
          >
            {c.label}
            <span className={`${a.note} ${a.muted}`}>{` · ${ws.senses[c.sense]}`}</span>
          </Choice>
        ))}
        {kind === 'gate' && options && options.sensors.length === 0 && !savedSensor ? (
          <p className={a.note} data-alarm-setup-gap="obstruction">
            {wd.obstructionMissing}
          </p>
        ) : null}
      </Choices>
      <Lacking text={lacking('obstruction')} />
      <Choices legend={wd.partition} line={wd.partitionLine}>
        <Choice
          type="radio"
          name={names.tie}
          checked={form.partition === null}
          onChange={() => set({ partition: null })}
        >
          {wd.partitionNone}
        </Choice>
        {current.partitions.map((p) => (
          <Choice
            key={p.id}
            type="radio"
            name={names.tie}
            checked={form.partition === p.id}
            onChange={() => set({ partition: p.id })}
          >
            {p.name}
          </Choice>
        ))}
      </Choices>
      {form.partition ? (
        <Choice
          type="checkbox"
          checked={form.armRequiresSecured}
          onChange={(on) => set({ armRequiresSecured: on })}
        >
          {ws.armRequiresSecured}
        </Choice>
      ) : null}
      <Choice type="checkbox" checked={form.remoteRelease} onChange={(on) => set({ remoteRelease: on })}>
        {ws.remoteRelease}
      </Choice>
      <p className={a.note} data-alarm-setup-no-rights="">
        {wd.rights}
      </p>
    </Sheet>
  );
}
