/**
 * The alarm setup's smaller sheets on the web (Home API 2.34), opened from `HomeAlarmSetup.tsx`: a zone's modes, its
 * tamper input and how long it may stay silent; a siren's partitions; and a partition's behaviour after a trigger, how
 * often one zone may sound and who hears of incidents. Each change goes straight into the owner's draft and touches only
 * its own field; nothing is saved until Home has reviewed the draft. Choices come from the home's own values, and where
 * a sensor has nothing to offer the sheet says so instead of guessing.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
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
  homeAlarmZoneEdit,
  homeAppErrorText,
} from '@whombat/client/home-box-app';
import { useHomeAlarmDevices } from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import type { HomeAlarmPlace } from './HomeAlarm';
import a from './HomeAlarm.module.css';
import { WordChoices } from './HomeAlarmSetupMore';
import { Button, MoreButton, Sheet } from './householdParts';

/** How long a zone may stay silent when the owner first asks Home to notice; they change it before they save. */
const DEFAULT_SUPERVISION_S = 3_600;

/**
 * A field for a whole number: what the owner types stays, and only a whole number reaches the draft (`onValue`);
 * anything else is reported as null, so a form can say what is missing.
 */
export function WholeField({
  label,
  value,
  onValue,
  keepLast = true,
}: {
  label: string;
  value: number | null;
  onValue: (n: number | null) => void;
  /** Keep the last whole number in the draft while what is typed isn't one (a delay), or report null (a form). */
  keepLast?: boolean;
}) {
  const [text, setText] = useState(value === null ? '' : String(value));
  // The draft's value wins when it changes elsewhere.
  useEffect(() => {
    if (value !== null) setText(String(value));
  }, [value]);
  const bad = homeAlarmWhole(text) === null;
  return (
    <label className={a.field}>
      {label}
      <input
        inputMode="numeric"
        value={text}
        aria-invalid={bad || undefined}
        onChange={(e) => {
          const next = e.currentTarget.value;
          setText(next);
          const n = homeAlarmWhole(next);
          if (n !== null || !keepLast) onValue(n);
        }}
      />
    </label>
  );
}

/** A group of choices with its legend and, when it helps, a line saying what they are for. */
export function Choices({ legend, line, children }: { legend: string; line?: string; children: ReactNode }) {
  const id = useId();
  return (
    <fieldset className={a.fields} aria-labelledby={id}>
      <legend id={id} className={a.legend}>
        {legend}
      </legend>
      {line ? <p className={`${a.note} ${a.muted}`}>{line}</p> : null}
      {children}
    </fieldset>
  );
}

/** One choice: a radio or a checkbox inside its label, the whole row a target. */
export function Choice({
  type,
  name,
  checked,
  onChange,
  children,
}: {
  type: 'radio' | 'checkbox';
  name?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className={a.option}>
      <input type={type} name={name} checked={checked} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span>{children}</span>
    </label>
  );
}

/** What a sheet's field still lacks, said once the owner tried to go on. */
export function Lacking({ text }: { text: string | null }) {
  return text ? (
    <p className={a.problem} role="alert">
      {text}
    </p>
  ) : null;
}

/** A zone's own settings: when it is watched, its sensor's tamper input, and how long it may stay silent. */
export function ZoneSheet({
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
  o: HomeViewOptions;
  onEdit: (draft: HomeAlarmDraft) => void;
  onClose: () => void;
}) {
  const ws = w.setup;
  const wz = ws.zone;
  const devices = useHomeAlarmDevices(place.app, true);
  const radios = useId();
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
    <Sheet
      open
      onClose={onClose}
      title={fillWords(wz.title, { name: z.name })}
      data="alarm-setup-zone"
      actions={
        <Button primary onClick={onClose}>
          {ws.done}
        </Button>
      }
    >
      {z.type === 'day24' ? (
        <p className={a.note}>{wz.always}</p>
      ) : (
        <Choices legend={wz.modes}>
          {own.map((m) => (
            <Choice
              key={m}
              type="checkbox"
              checked={z.modes.includes(m)}
              onChange={(on) => edit({ modes: on ? [...z.modes, m] : z.modes.filter((x) => x !== m) })}
            >
              {w.modes[m]}
            </Choice>
          ))}
        </Choices>
      )}
      {z.input.sense === 'state' ? (
        <>
          <WordChoices
            legend={wl.words}
            states={statesOf(z.input.valueId)}
            chosen={z.input.activeWhen ?? []}
            onChange={(activeWhen) => edit({ activeWhen })}
            locale={o.locale}
          />
          <Lacking text={z.input.activeWhen?.length ? null : wl.wordsNone} />
        </>
      ) : null}
      <Choices legend={wz.tamper} line={wz.tamperLine}>
        {devices.error ? (
          <p className={a.problem}>{homeAppErrorText(devices.error, o)}</p>
        ) : !tamper ? (
          <p className={a.note}>{ws.pick.loading}</p>
        ) : (
          <>
            <Choice
              type="radio"
              name={radios}
              checked={z.tamper === null}
              onChange={() => edit({ tamper: null })}
            >
              {wz.tamperNone}
            </Choice>
            {savedTamper ? (
              <Choice type="radio" name={radios} checked onChange={() => undefined}>
                {fillWords(ws.door.kept, {
                  value: homeAlarmValueName(devices.rows, savedTamper.valueId, o),
                })}
              </Choice>
            ) : null}
            {tamper.map((t) => (
              <Choice
                key={t.valueId}
                type="radio"
                name={radios}
                checked={z.tamper?.valueId === t.valueId}
                onChange={() =>
                  edit({
                    tamper: {
                      deviceId: t.deviceId,
                      valueId: t.valueId,
                      ...(t.states && { activeWhen: homeAlarmLikelyWords(t.states, true) }),
                    },
                  })
                }
              >
                {t.label}
              </Choice>
            ))}
            {tamper.length === 0 && !savedTamper ? <p className={a.note}>{wz.tamperMissing}</p> : null}
          </>
        )}
        {devices.hasMore ? (
          <MoreButton onClick={devices.more} disabled={devices.readingMore}>
            {ws.pick.more}
          </MoreButton>
        ) : null}
      </Choices>
      {z.tamper?.activeWhen ? (
        <>
          <WordChoices
            legend={wl.tamperWords}
            states={statesOf(z.tamper.valueId)}
            chosen={z.tamper.activeWhen}
            onChange={(activeWhen) => z.tamper && edit({ tamper: { ...z.tamper, activeWhen } })}
            locale={o.locale}
          />
          <Lacking text={z.tamper.activeWhen.length ? null : wl.wordsNone} />
        </>
      ) : null}
      <Choice
        type="checkbox"
        checked={z.supervisionS !== null}
        onChange={(on) => edit({ supervisionS: on ? DEFAULT_SUPERVISION_S : null })}
      >
        {wz.supervised}
      </Choice>
      {z.supervisionS === null ? (
        <p className={`${a.note} ${a.muted}`}>{wz.unsupervised}</p>
      ) : (
        <WholeField
          label={wz.supervisionS}
          value={z.supervisionS}
          onValue={(n) => n !== null && edit({ supervisionS: n })}
        />
      )}
    </Sheet>
  );
}

/** A siren's partitions: what it sounds for, each its own choice. */
export function SirenSheet({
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
    <Sheet
      open
      onClose={onClose}
      title={fillWords(ws.siren.title, { name: r.name })}
      data="alarm-setup-siren"
      actions={
        <>
          <Button
            onClick={() => {
              onEdit(homeAlarmRemove(current, 'siren', r.id));
              onClose();
            }}
          >
            {ws.remove}
          </Button>
          <Button primary onClick={onClose}>
            {ws.done}
          </Button>
        </>
      }
    >
      <p className={a.note}>{ws.siren.line}</p>
      <Choices legend={ws.siren.partitions}>
        {current.partitions.map((p) => (
          <Choice
            key={p.id}
            type="checkbox"
            checked={r.partitions.includes(p.id)}
            onChange={(on) => onEdit(homeAlarmSirenPartition(current, r.id, p.id, on))}
          >
            {p.name}
          </Choice>
        ))}
      </Choices>
    </Sheet>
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
  const wm = w.setup.partitionMore;
  const after = useId();
  const lowest = useId();
  const p = current.partitions.find((x) => x.id === id);
  if (!p) return null;
  const edit = (change: Parameters<typeof homeAlarmPartitionEdit>[2]) =>
    onEdit(homeAlarmPartitionEdit(current, p.id, change));
  const below = homeAlarmRolesBelow(p.notify);
  return (
    <>
      {guardsOn ? (
        <p className={a.note} data-alarm-guards-on="">
          {wm.guardsOn}
        </p>
      ) : (
        <Choices legend={wm.afterTrigger}>
          {(['rearm', 'disarm'] as const).map((t) => (
            <Choice
              key={t}
              type="radio"
              name={after}
              checked={p.afterTrigger === t}
              onChange={() => edit({ afterTrigger: t })}
            >
              {wm[t]}
            </Choice>
          ))}
        </Choices>
      )}
      <WholeField
        label={wm.swinger}
        value={p.swingerLimit}
        onValue={(n) => n !== null && edit({ swingerLimit: n })}
      />
      <Choices legend={wm.notify} line={wm.notifyLine}>
        {HOME_ALARM_ROLES.map((r) => (
          <Choice
            key={r}
            type="checkbox"
            checked={p.notify.roles.includes(r)}
            onChange={(on) => edit({ notifyRole: r, on })}
          >
            {wm.roles[r]}
          </Choice>
        ))}
      </Choices>
      <Choices legend={wm.minRole}>
        {HOME_ALARM_ROLES.map((r) => (
          <Choice
            key={r}
            type="radio"
            name={lowest}
            checked={p.notify.minRole === r}
            onChange={() => edit({ minRole: r })}
          >
            {wm.roles[r]}
          </Choice>
        ))}
      </Choices>
      {below.length ? (
        <p className={a.note} data-alarm-setup-below="">
          {fillWords(wm.belowMin, { list: below.map((r) => wm.roles[r]).join(', ') })}
        </p>
      ) : null}
    </>
  );
}
