/**
 * The parts of the alarm's setup that came with Home API 2.59, on the web (`HomeAlarmSetup.tsx` shows them): the home's
 * own locks and gates the alarm looks at but never moves, buzzers for leaving and coming in, devices more people use, who
 * hears of a duress code, what turning a partition off takes, panic, and the modes an automation may turn it on in. Each
 * change goes into the owner's draft; Home reviews it like the rest.
 */
import { formatHomeStateWord, type HomeViewOptions } from '@whombat/client/home-box';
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
  homeAlarmWordToggle,
  homeAppErrorText,
} from '@whombat/client/home-box-app';
import {
  useHomeAlarmCodes,
  useHomeAlarmDevices,
  useHomeMe,
  useHomePeople,
} from '@whombat/client/home-box-app/react';
import { BellRing, CircleAlert, KeyRound, LockKeyhole, Megaphone, TabletSmartphone } from 'lucide-react';
import { useId, useState } from 'react';
import type { HomeAlarmPlace } from './HomeAlarm';
import a from './HomeAlarm.module.css';
import { Choice, Choices } from './HomeAlarmSetupSheets';
import { Button, MoreButton, Notice, Row, Sheet } from './householdParts';

type Edit = (draft: HomeAlarmDraft) => void;

/** What the setup's list adds after the sirens. */
export function MoreParts({
  place,
  current,
  busy,
  onAddSounder,
  onSounder,
  onEdit,
  o,
}: {
  place: HomeAlarmPlace;
  current: HomeAlarmDraft;
  busy: boolean;
  onAddSounder: () => void;
  onSounder: (id: string) => void;
  onEdit: Edit;
  o: HomeViewOptions;
}) {
  const w = homeAlarmLiveWords(o.locale).setup;
  const ws = homeAlarmWords(o.locale).setup;
  const [open, setOpen] = useState<'doors' | 'shared' | 'duress' | null>(null);
  const people = useHomePeople(place.app, place.connected);
  const names = new Map((people.data?.people ?? []).map((p) => [p.person, p.name]));
  const change = (kind: typeof open, title: string) => (
    <Button label={fillWords(ws.of, { action: ws.change, name: title })} onClick={() => setOpen(kind)}>
      {ws.change}
    </Button>
  );
  const duress = (current.duressTo ?? []).map((p) => names.get(p) ?? w.gone);
  return (
    <>
      <h3 className={a.sub}>{w.sounders}</h3>
      {(current.sounders ?? []).map((s) => (
        <Row
          key={s.id}
          icon={BellRing}
          title={s.name}
          detail={homeAlarmSounderText(s, current, o)}
          data={`alarm-setup-sounder:${s.id}`}
          end={
            <Button
              label={fillWords(ws.of, { action: ws.change, name: s.name })}
              onClick={() => onSounder(s.id)}
            >
              {ws.change}
            </Button>
          }
        />
      ))}
      {(current.sounders?.length ?? 0) < HOME_ALARM_MORE_BOUNDS.sounders ? (
        <MoreButton onClick={onAddSounder} disabled={busy}>
          {w.sounderAdd}
        </MoreButton>
      ) : null}
      <Row
        icon={LockKeyhole}
        title={w.doors}
        detail={current.doors?.length ? String(current.doors.length) : w.doorOff}
        data="alarm-setup-doors"
        end={change('doors', w.doors)}
      />
      {current.access.length ? (
        <Notice
          icon={CircleAlert}
          tone="warn"
          data="alarm-setup-doors-move"
          action={
            <Button
              onClick={() => {
                onEdit(homeAlarmDoorsMove(current));
                setOpen('doors');
              }}
            >
              {w.doorsMove}
            </Button>
          }
        >
          {w.doorsMoveLine}
        </Notice>
      ) : null}
      <Row
        icon={TabletSmartphone}
        title={w.shared}
        detail={current.shared?.length ? String(current.shared.length) : w.noneChosen}
        data="alarm-setup-shared"
        end={change('shared', w.shared)}
      />
      <Row
        icon={Megaphone}
        title={w.duress}
        detail={duress.length ? duress.join(', ') : w.noneChosen}
        data="alarm-setup-duress"
        end={change('duress', w.duress)}
      />
      {open === 'doors' ? (
        <DoorsSheet place={place} current={current} onEdit={onEdit} onClose={() => setOpen(null)} o={o} />
      ) : null}
      {open === 'shared' ? (
        <SharedSheet place={place} current={current} onEdit={onEdit} onClose={() => setOpen(null)} o={o} />
      ) : null}
      {open === 'duress' ? (
        <Sheet
          open
          onClose={() => setOpen(null)}
          title={w.duress}
          data="alarm-setup-duress"
          actions={
            <Button primary onClick={() => setOpen(null)}>
              {ws.done}
            </Button>
          }
        >
          <p className={a.note}>{w.duressLine}</p>
          {(people.data?.people ?? []).map((p) => (
            <Choice
              key={p.person}
              type="checkbox"
              checked={current.duressTo?.includes(p.person) ?? false}
              onChange={(on) => onEdit(homeAlarmDuressSet(current, p.person, on))}
            >
              {p.name}
            </Choice>
          ))}
        </Sheet>
      ) : null}
    </>
  );
}

function DoorsSheet({
  place,
  current,
  onEdit,
  onClose,
  o,
}: {
  place: HomeAlarmPlace;
  current: HomeAlarmDraft;
  onEdit: Edit;
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const w = homeAlarmLiveWords(o.locale).setup;
  const ws = homeAlarmWords(o.locale).setup;
  const devices = useHomeAlarmDevices(place.app, true);
  const id = useId();
  const doors = homeAlarmDoorRows(devices.rows, current, o);
  return (
    <Sheet
      open
      onClose={onClose}
      title={w.doors}
      data="alarm-setup-doors"
      actions={
        <Button primary onClick={onClose}>
          {ws.done}
        </Button>
      }
    >
      <p className={a.note}>{w.doorsLine}</p>
      {devices.error ? (
        <p className={a.problem}>{homeAppErrorText(devices.error, o)}</p>
      ) : !devices.rows ? (
        <p className={a.note}>{ws.pick.loading}</p>
      ) : doors.length === 0 ? (
        <p className={a.note}>{w.doorsNone}</p>
      ) : (
        doors.map((d) => (
          <Choices key={d.device} legend={d.name}>
            {[{ id: null, name: w.doorOff }, ...current.partitions].map((p) => (
              <Choice
                key={p.id ?? 'none'}
                type="radio"
                name={`${id}-${d.device}`}
                checked={d.partition === p.id}
                onChange={() => onEdit(homeAlarmDoorSet(current, d.device, { partition: p.id }))}
              >
                {p.id ? `${w.doorPart}: ${p.name}` : p.name}
              </Choice>
            ))}
            {d.partition ? (
              <Choice
                type="checkbox"
                checked={d.armRequiresSecured}
                onChange={(on) => onEdit(homeAlarmDoorSet(current, d.device, { armRequiresSecured: on }))}
              >
                {ws.armRequiresSecured}
              </Choice>
            ) : null}
          </Choices>
        ))
      )}
      {devices.hasMore ? (
        <MoreButton onClick={devices.more} disabled={devices.readingMore}>
          {ws.pick.more}
        </MoreButton>
      ) : null}
    </Sheet>
  );
}

function SharedSheet({
  place,
  current,
  onEdit,
  onClose,
  o,
}: {
  place: HomeAlarmPlace;
  current: HomeAlarmDraft;
  onEdit: Edit;
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const w = homeAlarmLiveWords(o.locale).setup;
  const ws = homeAlarmWords(o.locale).setup;
  const me = useHomeMe(place.app);
  const people = useHomePeople(place.app);
  const own = (me.data?.ways ?? []).map((x) => ({ way: x.way, name: x.name, kind: x.kind }));
  const rows = homeAlarmWayRows(people.data ?? null, own, current, o);
  return (
    <Sheet
      open
      onClose={onClose}
      title={w.shared}
      data="alarm-setup-shared"
      actions={
        <Button primary onClick={onClose}>
          {ws.done}
        </Button>
      }
    >
      <p className={a.note}>{w.sharedLine}</p>
      {rows.length ? (
        rows.map((r) => (
          <Choice
            key={r.way}
            type="checkbox"
            checked={r.chosen}
            onChange={(on) => onEdit(homeAlarmSharedSet(current, r.way, on))}
          >
            {r.label}
          </Choice>
        ))
      ) : (
        <p className={a.note}>{w.sharedNone}</p>
      )}
    </Sheet>
  );
}

/** A buzzer: what it sounds for and when. */
export function SounderSheet({
  id,
  current,
  onEdit,
  onClose,
  o,
}: {
  id: string;
  current: HomeAlarmDraft;
  onEdit: Edit;
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const w = homeAlarmLiveWords(o.locale).setup;
  const ws = homeAlarmWords(o.locale).setup;
  const s = current.sounders?.find((x) => x.id === id);
  if (!s) return null;
  return (
    <Sheet
      open
      onClose={onClose}
      title={fillWords(w.sounderTitle, { name: s.name })}
      data="alarm-setup-sounder"
      actions={
        <>
          <Button
            onClick={() => {
              onEdit(homeAlarmSounderRemove(current, s.id));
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
      <Choices legend={w.sounds}>
        {ALARM_SOUNDS.map((x) => (
          <Choice
            key={x}
            type="checkbox"
            checked={s.sounds.includes(x)}
            onChange={(on) => onEdit(homeAlarmSounderSet(current, s.id, { sound: x, on }))}
          >
            {w.sound[x]}
          </Choice>
        ))}
      </Choices>
      <Choices legend={ws.siren.partitions}>
        {current.partitions.map((p) => (
          <Choice
            key={p.id}
            type="checkbox"
            checked={s.partitions.includes(p.id)}
            onChange={(on) => onEdit(homeAlarmSounderSet(current, s.id, { partition: p.id, on }))}
          >
            {p.name}
          </Choice>
        ))}
      </Choices>
    </Sheet>
  );
}

/** What a partition's own sheet adds: the proof to turn it off, panic, and what an automation may do. */
export function PartitionLive({
  id,
  current,
  onEdit,
  locale,
}: {
  id: string;
  current: HomeAlarmDraft;
  onEdit: Edit;
  locale?: string | null;
}) {
  const w = homeAlarmLiveWords(locale).setup;
  const modes = homeAlarmWords(locale).modes;
  const names = { proof: useId(), panic: useId() };
  const p = current.partitions.find((x) => x.id === id);
  if (!p) return null;
  const edit = (change: Parameters<typeof homeAlarmPartitionMore>[2]) =>
    onEdit(homeAlarmPartitionMore(current, p.id, change));
  return (
    <>
      <Choices legend={w.proof}>
        {(['session', 'away', 'always'] as const).map((x) => (
          <Choice
            key={x}
            type="radio"
            name={names.proof}
            checked={(p.disarmProof ?? 'session') === x}
            onChange={() => edit({ disarmProof: x })}
          >
            {w.proofs[x]}
          </Choice>
        ))}
      </Choices>
      <Choices legend={w.panic} line={w.panicLine}>
        {(['off', 'silent', 'audible'] as const).map((x) => (
          <Choice
            key={x}
            type="radio"
            name={names.panic}
            checked={(p.panic ?? 'off') === x}
            onChange={() => edit({ panic: x })}
          >
            {w.panics[x]}
          </Choice>
        ))}
      </Choices>
      <Choices legend={w.routines} line={w.routinesLine}>
        {p.modes.map((m) => (
          <Choice
            key={m}
            type="checkbox"
            checked={p.automationMayArm.includes(m)}
            onChange={(on) => edit({ routine: m, on })}
          >
            {modes[m]}
          </Choice>
        ))}
      </Choices>
    </>
  );
}

/** The words of a state that mean open, active or tampered with. */
export function WordChoices({
  legend,
  states,
  chosen,
  onChange,
  locale,
}: {
  legend: string;
  states: readonly string[];
  chosen: readonly string[];
  onChange: (words: string[]) => void;
  locale?: string | null;
}) {
  const all = [...new Set([...states, ...chosen])];
  return (
    <Choices legend={legend}>
      {all.map((x) => (
        <Choice
          key={x}
          type="checkbox"
          checked={chosen.includes(x)}
          onChange={(on) => onChange(homeAlarmWordToggle(chosen, x, on))}
        >
          {formatHomeStateWord(x, locale)}
        </Choice>
      ))}
    </Choices>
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
  o: HomeViewOptions;
}) {
  const w = homeAlarmLiveWords(o.locale).codes;
  const codes = useHomeAlarmCodes(place.app, true, o.locale);
  const has = codes.codes?.people?.find((p) => p.person === person)?.code;
  const { state } = codes;
  if (has === undefined) return null;
  return (
    <>
      <Row
        icon={KeyRound}
        title={has ? w.has : w.hasNone}
        data="alarm-setup-code"
        end={
          has ? (
            <Button
              label={fillWords(w.clear, { name })}
              disabled={state.status === 'sending'}
              onClick={() => void codes.set({ do: 'clear', person } as Parameters<typeof codes.set>[0])}
            >
              {fillWords(w.clear, { name })}
            </Button>
          ) : undefined
        }
      />
      {state.status === 'problem' || state.status === 'done' ? (
        <p className={state.status === 'problem' ? a.problem : a.note} role="status">
          {state.text}
        </p>
      ) : null}
    </>
  );
}
