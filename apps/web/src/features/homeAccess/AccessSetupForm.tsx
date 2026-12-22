/**
 * Putting a gate, garage door or lock together on the web: what it is, what moves it, how Home knows where it is, and
 * the rest under More. Nothing is chosen for the owner except what Home guessed in a suggestion. What a contact says now
 * stands under it, live, so a wrong one shows before the test does.
 */

import { Link } from '@tanstack/react-router';
import type { DeviceRow } from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import { homeV2Lang } from '@whombat/client/home-box/v2';
import {
  ACCESS_AUTO_CLOSE_TIMES,
  ACCESS_NEW_DRAFT,
  ACCESS_PULSES,
  ACCESS_RELEASES,
  ACCESS_TELL_MINUTES,
  type AccessChoice,
  type AccessDraft,
  type AccessKind,
  type AccessMissing,
  type AccessSenseAt,
  type AccessSetupIssue,
  type AccessSuggestion,
  type AccessUser,
  accessAutoCloseNeeds,
  accessAutomationsNeed,
  accessDraftFrom,
  accessDraftOf,
  accessDraftWith,
  accessDrivesFor,
  accessIssueAt,
  accessKindDriven,
  accessMissing,
  accessOutputChoices,
  accessSenseChoices,
  accessSenseNote,
  accessSensePicked,
  accessSensesFor,
  accessSetupOf,
  accessTimes,
  fillWords,
  homeAccessWords,
  homeAppErrorText,
  homeWorkflowDuration,
} from '@whombat/client/home-box-app';
import {
  type AccessSetupState,
  type HomeAccessPlace,
  useHomeAlarmDevices,
  useHomePeople,
} from '@whombat/client/home-box-app/react';
import { ChevronDown, Hourglass } from 'lucide-react';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import a from '../homeBox/HomeAlarm.module.css';
import { Choice, Choices, Lacking } from '../homeBox/HomeAlarmSetupSheets';
import { Button, MoreButton, Notice, Sheet } from '../homeBox/householdParts';
import { useHomeApi, useHomeBase } from '../homeBoxApp/context';
import s from './HomeAccess.module.css';

const KINDS: readonly AccessKind[] = ['gate', 'garage', 'lock'];

export function AccessForm({
  place,
  state,
  device,
  suggestion,
  onClose,
  onSaved,
}: {
  place: HomeAccessPlace;
  state: AccessSetupState;
  /** The one to change; null for a new one. */
  device: string | null;
  suggestion: AccessSuggestion | null;
  onClose: () => void;
  onSaved: (device: string, ready: boolean) => void;
}) {
  const { o } = place;
  const w = homeAccessWords(o.locale);
  const ws = w.setup;
  const row = state.answer?.points.find((p) => p.device === device) ?? null;
  const [draft, setDraft] = useState<AccessDraft>(() =>
    row ? accessDraftOf(row.setup) : suggestion ? accessDraftFrom(suggestion) : ACCESS_NEW_DRAFT,
  );
  const [tried, setTried] = useState(false);
  const [found, setFound] = useState<{ issues: AccessSetupIssue[]; usedBy: AccessUser[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const devices = useHomeAlarmDevices(place.app, true);
  const overview = useHomeOverview(useHomeApi());
  const people = useHomePeople(place.app);
  const names = { kind: useId(), drive: useId(), confirm: useId(), closing: useId(), who: useId() };
  const rows = devices.rows;
  const set = (change: Partial<AccessDraft>) => {
    setDraft((d) => accessDraftWith(d, change));
    setFound(null);
    setProblem(null);
  };
  const missing = accessMissing(draft);
  const lacking = (m: AccessMissing) => (tried && missing.includes(m) ? ws.choose[m] : null);
  const own = accessSetupOf(draft, homeV2Lang(o.locale));
  const issues = found?.issues ?? (tried ? (own?.issues ?? []) : []);
  const issueAt = (at: AccessSetupIssue['at']) => accessIssueAt(issues, at, o, draft.by);
  const driven = state.answer ? accessKindDriven(state.answer.drives, draft.kind) : true;

  const save = async () => {
    setTried(true);
    if (!own?.setup) {
      if (own?.issues.some((i) => i.at === 'autoCloseSeconds' || i.at === 'tell')) setMore(true);
      return;
    }
    const said = await state.save(device, own.setup, { suggestion: draft.suggestion });
    if (said.status === 'saved') onSaved(said.device, said.ready);
    else if (said.status === 'checked') setFound(said);
    else setProblem(said.text);
  };

  const outputs = useMemo(
    () => (rows ? accessOutputChoices(rows, draft.by, device, o) : []),
    [rows, draft.by, device, o],
  );
  const rooms = (overview.data?.floors ?? []).flatMap((f) =>
    f.rooms.map((r) => ({ id: r.id, name: r.name })),
  );
  const reading = devices.error ? (
    <p className={a.problem}>{homeAppErrorText(devices.error, o)}</p>
  ) : !rows ? (
    <p className={a.note}>{ws.loading}</p>
  ) : null;

  return (
    <Sheet
      open
      onClose={onClose}
      title={row ? row.setup.name : ws.add}
      data="access-form"
      pinActions
      actions={
        <>
          <Button onClick={onClose}>{ws.cancel}</Button>
          <Button primary onClick={() => void save()} disabled={state.busy}>
            {row?.ready ? ws.save : ws.saveAndTest}
          </Button>
        </>
      }
    >
      {!driven && draft.kind ? (
        <Notice icon={Hourglass} data="access-not-driven">
          {draft.kind === 'lock' ? ws.notDriven.locks : ws.notDriven.gates}
        </Notice>
      ) : null}
      <Choices legend={ws.kind}>
        {KINDS.map((k) => (
          <Choice
            key={k}
            type="radio"
            name={names.kind}
            checked={draft.kind === k}
            onChange={() => set({ kind: k })}
          >
            {w.kinds[k]}
          </Choice>
        ))}
      </Choices>
      <Lacking text={lacking('kind')} />
      <label className={a.field}>
        {ws.name}
        <input value={draft.name} maxLength={80} onChange={(e) => set({ name: e.currentTarget.value })} />
      </label>
      <Lacking text={lacking('name') ?? issueAt('name')} />
      <Select
        label={ws.room}
        value={draft.room ?? ''}
        onChange={(room) => set({ room: room || null })}
        options={[{ value: '', label: ws.noRoom }, ...rooms.map((r) => ({ value: r.id, label: r.name }))]}
      />
      <Lacking text={issueAt('room')} />

      {draft.kind ? (
        <>
          <Choices legend={ws.drive}>
            {accessDrivesFor(draft.kind).map((by) => (
              <Choice
                key={by}
                type="radio"
                name={names.drive}
                checked={draft.by === by}
                onChange={() => set({ by })}
              >
                {ws.drives[by]}
                <small className={s.choiceLine}>{ws.drives[`${by}Line`]}</small>
              </Choice>
            ))}
          </Choices>
          <Lacking text={lacking('drive')} />
        </>
      ) : null}
      {draft.by ? (
        <>
          {reading}
          <OutputSelect
            label={draft.by === 'buttons' ? ws.openButton : ws.output}
            choices={outputs}
            value={draft.output}
            onChange={(output) => set({ output })}
            place={place}
          />
          {draft.by === 'buttons' ? (
            <>
              <OutputSelect
                label={ws.closeButton}
                none={ws.noButton}
                choices={outputs}
                value={draft.close}
                onChange={(close) => set({ close })}
                place={place}
              />
              <OutputSelect
                label={ws.stopButton}
                none={ws.noButton}
                choices={outputs}
                value={draft.stop}
                onChange={(stop) => set({ stop })}
                place={place}
              />
            </>
          ) : null}
          {rows && outputs.length === 0 ? <p className={a.note}>{ws.nothingFits}</p> : null}
          <Lacking text={lacking('output') ?? issueAt('drive')} />
          {found?.usedBy.length ? <UsedBy users={found.usedBy} text={ws.usedBy} /> : null}
          {draft.by === 'switch' ? (
            <Two
              label={ws.openWhen}
              value={draft.openWhen}
              options={[
                { value: true, label: ws.on },
                { value: false, label: ws.off },
              ]}
              onChange={(openWhen) => set({ openWhen })}
            />
          ) : null}
          {draft.by === 'release' ? (
            <Select
              label={ws.release}
              value={String(draft.seconds)}
              onChange={(v) => set({ seconds: Number(v) })}
              options={accessTimes(ACCESS_RELEASES, draft.seconds).map((n) => ({
                value: String(n),
                label: homeWorkflowDuration(n, o),
              }))}
            />
          ) : null}
          <h3 className={s.sub}>{ws.senses}</h3>
          {accessSensesFor(draft.kind).map((at) => (
            <SenseField
              key={at}
              at={at}
              draft={draft}
              rows={rows}
              device={device}
              place={place}
              issue={issueAt(at)}
              onChange={(sense) => set({ [at]: sense })}
            />
          ))}
          {devices.hasMore ? (
            <MoreButton onClick={devices.more} disabled={devices.readingMore}>
              {ws.moreDevices}
            </MoreButton>
          ) : null}
          <button
            type="button"
            className={s.fold}
            aria-expanded={more}
            onClick={() => setMore((x) => !x)}
            data-access-more=""
          >
            {ws.more}
            <Icon icon={ChevronDown} size={18} className={cx(s.foldIcon, more && s.foldOpen)} />
          </button>
          {more ? (
            <MoreFields
              draft={draft}
              set={set}
              place={place}
              names={names}
              issueAt={issueAt}
              people={people.data?.people ?? []}
            />
          ) : null}
        </>
      ) : null}
      {problem ? (
        <p className={a.problem} role="alert" data-access-problem="">
          {problem}
        </p>
      ) : null}
    </Sheet>
  );
}

function MoreFields({
  draft,
  set,
  place,
  names,
  issueAt,
  people,
}: {
  draft: AccessDraft;
  set: (change: Partial<AccessDraft>) => void;
  place: HomeAccessPlace;
  names: { confirm: string; closing: string; who: string };
  issueAt: (at: AccessSetupIssue['at']) => string | null;
  people: readonly { person: string; name: string }[];
}) {
  const { o } = place;
  const w = homeAccessWords(o.locale);
  const ws = w.setup;
  const needs = accessAutoCloseNeeds(draft, w);
  const waits = accessAutomationsNeed(draft, w);
  const { tell } = draft;
  const chosen = tell && 'people' in tell.to ? tell.to.people : null;
  return (
    <div data-access-more-fields="">
      {draft.by === 'toggle' || draft.by === 'buttons' ? (
        <Select
          label={ws.pulse}
          value={String(draft.pulse)}
          onChange={(v) => set({ pulse: Number(v) })}
          options={accessTimes(ACCESS_PULSES, draft.pulse).map((ms) => ({
            value: String(ms),
            label: `${new Intl.NumberFormat(o.locale ?? 'en').format(ms / 1000)} s`,
          }))}
        />
      ) : null}
      <Choices legend={ws.confirm}>
        {(['always', 'away'] as const).map((c) => (
          <Choice
            key={c}
            type="radio"
            name={names.confirm}
            checked={draft.confirm === c}
            onChange={() => set({ confirm: c })}
          >
            {c === 'always' ? ws.confirmAlways : ws.confirmAway}
          </Choice>
        ))}
      </Choices>
      <Choices legend={ws.closing}>
        {(['everyone', 'who_may_open'] as const).map((c) => (
          <Choice
            key={c}
            type="radio"
            name={names.closing}
            checked={draft.closing === c}
            onChange={() => set({ closing: c })}
          >
            {c === 'everyone' ? ws.closingEveryone : ws.closingRight}
          </Choice>
        ))}
      </Choices>
      <Choice
        type="checkbox"
        checked={draft.automationsMayClose}
        onChange={(on) => set({ automationsMayClose: on })}
      >
        {ws.automations}
      </Choice>
      {waits ? (
        <p className={a.note} data-access-automations-need="">
          {waits}
        </p>
      ) : null}
      {draft.kind !== 'lock' ? (
        <>
          <Select
            label={ws.autoClose}
            value={draft.autoCloseSeconds === null ? '' : String(draft.autoCloseSeconds)}
            disabled={needs !== null && draft.autoCloseSeconds === null}
            onChange={(v) => set({ autoCloseSeconds: v ? Number(v) : null })}
            options={[
              { value: '', label: ws.never },
              ...accessTimes(ACCESS_AUTO_CLOSE_TIMES, draft.autoCloseSeconds).map((n) => ({
                value: String(n),
                label: fillWords(ws.autoCloseAfter, { time: homeWorkflowDuration(n, o) }),
              })),
            ]}
          />
          {needs ? <p className={a.note}>{needs}</p> : null}
          <Lacking text={issueAt('autoCloseSeconds')} />
        </>
      ) : null}
      <Select
        label={ws.tell}
        value={tell ? String(tell.afterMinutes) : ''}
        onChange={(v) =>
          set({ tell: v ? { afterMinutes: Number(v), to: tell?.to ?? { everyone: true } } : null })
        }
        options={[
          { value: '', label: ws.never },
          ...accessTimes(ACCESS_TELL_MINUTES, tell?.afterMinutes ?? null).map((n) => ({
            value: String(n),
            label: fillWords(ws.tellAfter, { time: homeWorkflowDuration(n * 60, o) }),
          })),
        ]}
      />
      <Lacking text={issueAt('tell')} />
      {tell ? (
        <Choices legend={ws.tellWho}>
          <Choice
            type="checkbox"
            checked={chosen === null}
            onChange={(on) => {
              const first = people[0]?.person;
              if (on || !first) set({ tell: { ...tell, to: { everyone: true } } });
              else set({ tell: { ...tell, to: { people: [first] } } });
            }}
          >
            {ws.everyone}
          </Choice>
          {chosen !== null
            ? people.map((p) => (
                <Choice
                  key={p.person}
                  type="checkbox"
                  checked={chosen.includes(p.person)}
                  onChange={(on) => {
                    const next = on ? [...chosen, p.person] : chosen.filter((x) => x !== p.person);
                    set({ tell: { ...tell, to: next.length ? { people: next } : { everyone: true } } });
                  }}
                >
                  {p.name}
                </Choice>
              ))
            : null}
        </Choices>
      ) : null}
    </div>
  );
}

/** What still switches the output: each leads to where it is turned off or changed. */
function UsedBy({ users, text }: { users: readonly AccessUser[]; text: string }) {
  const base = useHomeBase();
  return (
    <div className={s.usedBy} data-access-used-by="">
      <p className={a.note}>{text}</p>
      <ul>
        {users.map((u) => (
          <li key={u.kind === 'rule' ? u.rule : u.scene}>
            <Link
              to={(u.kind === 'rule' ? `${base}/automations/${u.rule}` : `${base}/automations`) as never}
              className={s.link}
            >
              {u.name}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SenseField({
  at,
  draft,
  rows,
  device,
  place,
  issue,
  onChange,
}: {
  at: AccessSenseAt;
  draft: AccessDraft;
  rows: readonly DeviceRow[] | null;
  device: string | null;
  place: HomeAccessPlace;
  issue: string | null;
  onChange: (sense: AccessDraft['closed']) => void;
}) {
  const { o } = place;
  const w = homeAccessWords(o.locale);
  const ws = w.setup;
  const choices = rows ? accessSenseChoices(rows, at, device, o) : [];
  const sense = draft[at];
  const picked = choices.find((c) => c.value === sense?.value) ?? null;
  const label =
    at === 'closed' && draft.kind === 'lock' ? ws.closedLock : at === 'door' ? ws.doorContact : ws[at];
  const note = accessSenseNote(draft, at, w);
  return (
    <div className={s.sense} data-access-sense={at}>
      <OutputSelect
        label={label}
        none={ws.noButton}
        choices={choices}
        value={sense?.value ?? null}
        onChange={(value) => {
          const c = choices.find((x) => x.value === value);
          onChange(c ? accessSensePicked(c, at) : null);
        }}
        place={place}
      />
      {sense && picked ? (
        <Two
          label={ws.whenReads.replace(' {reading}', '')}
          value={sense.when}
          options={picked.readings.map((r) => ({ value: r.when, label: r.label }))}
          onChange={(when) => onChange({ ...sense, when })}
        />
      ) : null}
      {note ? <p className={a.note}>{note}</p> : null}
      <Lacking text={issue} />
    </div>
  );
}

/** One of the home's own values, with under it what it says now. One that is gone stays named by its id. */
function OutputSelect({
  label,
  choices,
  value,
  onChange,
  none,
  place,
}: {
  label: string;
  choices: readonly AccessChoice[];
  value: string | null;
  onChange: (value: string | null) => void;
  none?: string;
  place: HomeAccessPlace;
}) {
  const ws = homeAccessWords(place.o.locale).setup;
  const picked = choices.find((c) => c.value === value);
  return (
    <>
      <Select
        label={label}
        value={value ?? ''}
        onChange={(v) => onChange(v || null)}
        options={[
          { value: '', label: none ?? '–' },
          ...(value && !picked ? [{ value, label: value }] : []),
          ...choices.map((c) => ({ value: c.value, label: c.room ? `${c.label} · ${c.room}` : c.label })),
        ]}
      />
      {picked ? (
        <p className={cx(a.note, s.now)} aria-live="polite">
          {picked.now ? fillWords(ws.now, { reading: picked.now }) : ws.nowUnknown}
        </p>
      ) : null}
    </>
  );
}

function Select({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className={cx(a.field, s.select)}>
      {label}
      <select value={value} disabled={disabled} onChange={(e) => onChange(e.currentTarget.value)}>
        {options.map((x) => (
          <option key={x.value} value={x.value}>
            {x.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Two words to choose between, side by side. */
function Two<T extends string | boolean>({
  label,
  value,
  options,
  onChange,
}: {
  label: ReactNode;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className={s.two}>
      <span id={id}>{label}</span>
      <span role="radiogroup" aria-labelledby={id} className={s.pair}>
        {options.map((x) => (
          // biome-ignore lint/a11y/useSemanticElements: two words drawn as one control, each a button of its own
          <button
            key={String(x.value)}
            type="button"
            role="radio"
            aria-checked={x.value === value}
            onClick={() => onChange(x.value)}
          >
            {x.label}
          </button>
        ))}
      </span>
    </div>
  );
}
