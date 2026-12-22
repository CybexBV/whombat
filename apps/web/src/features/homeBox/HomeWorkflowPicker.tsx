/**
 * Choosing in the setup of climate and watering on the web (Home API 2.57, 2.58): what Home found that could be this
 * valve or sensor, with its room, what it reads now and what moves it, or an item of the draft by its name. Nobody has to
 * type an id; somebody who knows the exact name of a value still can, under “Nothing here fits”.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type HomeAppApi,
  type HomeWorkflowField,
  type HomeWorkflowPick,
  type HomeWorkflowReadyWords,
  type HomeWorkflowSetupItem,
  homeWorkflowCandidateRows,
  homeWorkflowDraftChoices,
  homeWorkflowIdLabel,
  homeWorkflowListToggle,
  homeWorkflowMonthDays,
  homeWorkflowReading,
  homeWorkflowTokens,
  type WorkflowCandidate,
  type WorkflowKind,
} from '@whombat/client/home-box-app';
import { useHomeWorkflowCandidates } from '@whombat/client/home-box-app/react';
import { createContext, useContext, useId, useState } from 'react';
import { cx } from '../../components/cx';
import f from './HomeWorkflows.module.css';
import s from './Household.module.css';
import { Button } from './householdParts';

/** What every choice in one item's form needs to know; null in the forms of older Home boxes. */
export interface PickPlace {
  app: HomeAppApi | null;
  kind: WorkflowKind;
  items: Readonly<Record<string, readonly HomeWorkflowSetupItem[]>>;
  /** The device whose room comes first. */
  near: string | null;
  r: HomeWorkflowReadyWords;
  /** A found value was chosen at a path of the form: it fills what follows from it too. */
  onFound: (path: readonly (string | number)[], candidate: WorkflowCandidate) => void;
}
export const PickContext = createContext<PickPlace | null>(null);

type PickField = Extract<HomeWorkflowField, { kind: 'text' | 'list' }>;

export function PickView({
  field,
  pick,
  label,
  value,
  path,
  problem,
  onSet,
  o,
}: {
  field: PickField;
  pick: HomeWorkflowPick;
  label: string;
  value: string;
  path: readonly (string | number)[];
  problem: string | null;
  onSet: (value: string) => void;
  o: HomeViewOptions;
}) {
  const place = useContext(PickContext);
  if (!place) return null;
  const shared = { field, label, value, problem, onSet, place, o };
  return pick.from === 'draft' ? (
    <DraftPick {...shared} pick={pick} />
  ) : (
    <FoundPick {...shared} pick={pick} path={path} />
  );
}

interface PickProps {
  field: PickField;
  label: string;
  value: string;
  problem: string | null;
  onSet: (value: string) => void;
  place: PickPlace;
  o: HomeViewOptions;
}

/** The draft's own items: few, so all of them show. */
function DraftPick({
  field,
  label,
  value,
  problem,
  onSet,
  place,
  pick,
}: PickProps & { pick: Extract<HomeWorkflowPick, { from: 'draft' }> }) {
  const id = useId();
  const many = field.kind === 'list';
  const choices = homeWorkflowDraftChoices(pick, place.items, homeWorkflowIdLabel);
  const chosen = homeWorkflowTokens(value);
  const none = field.kind === 'text' && field.optional;
  return (
    <fieldset className={f.pick} aria-describedby={problem ? `${id}-problem` : undefined}>
      <legend className={f.legend}>{label}</legend>
      {none ? (
        <label className={f.option}>
          <input type="radio" name={id} checked={!chosen.length} onChange={() => onSet('')} />
          <span>{place.r.pick.none}</span>
        </label>
      ) : null}
      {choices.map((c) => (
        <label key={c.value} className={f.option}>
          <input
            type={many ? 'checkbox' : 'radio'}
            name={many ? undefined : id}
            checked={chosen.includes(c.value)}
            onChange={() => onSet(many ? homeWorkflowListToggle(value, c.value) : c.value)}
          />
          <span>{c.label}</span>
        </label>
      ))}
      {choices.length ? null : <p className={f.note}>{place.r.pick.emptyDraft}</p>}
      {problem ? (
        <p className={f.problem} id={`${id}-problem`}>
          {problem}
        </p>
      ) : null}
    </fieldset>
  );
}

function FoundPick({
  field,
  label,
  value,
  problem,
  onSet,
  place,
  pick,
  path,
  o,
}: PickProps & {
  pick: Extract<HomeWorkflowPick, { from: 'home' }>;
  path: readonly (string | number)[];
}) {
  const id = useId();
  const p = place.r.pick;
  const many = field.kind === 'list';
  const [open, setOpen] = useState(false);
  const [byHand, setByHand] = useState('');
  const chosen = homeWorkflowTokens(value);
  const found = useHomeWorkflowCandidates(place.app, place.kind, pick.use, {
    near: place.near,
    enabled: open || chosen.length > 0,
  });
  const rows = homeWorkflowCandidateRows(found.candidates ?? [], o);
  const named = (v: string) => {
    const row = rows.find((x) => x.value === v);
    return {
      title: row?.title ?? homeWorkflowIdLabel(v.split('.')[0] ?? v),
      detail: row?.detail ?? null,
    };
  };
  const choose = (c: WorkflowCandidate) => {
    if (many) onSet(homeWorkflowListToggle(value, c.valueId));
    else {
      place.onFound(path, c);
      setOpen(false);
    }
  };
  const optional = field.kind === 'text' && field.optional;
  const reading = !many && chosen[0] ? rows.find((x) => x.value === chosen[0])?.candidate.reading : null;
  return (
    <fieldset
      className={f.pick}
      aria-describedby={problem ? `${id}-problem` : undefined}
      data-pick={field.key}
    >
      <legend className={f.legend}>{label}</legend>
      {chosen.length ? (
        <ul className={f.picked}>
          {chosen.map((v) => {
            const n = named(v);
            return (
              <li key={v}>
                <span className={s.strong}>{n.title}</span>
                {n.detail ? <span className={s.small}>{n.detail}</span> : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={f.note}>{optional ? p.none : p.nothing}</p>
      )}
      {reading?.kind === 'state' && !open ? (
        <p className={f.note}>
          {p.readsNow.replace('{reading}', homeWorkflowReading(reading, o))}{' '}
          <code className={f.word}>{reading.state}</code>
        </p>
      ) : null}
      {problem ? (
        <p className={f.problem} id={`${id}-problem`}>
          {problem}
        </p>
      ) : null}
      <span className={s.actions}>
        <Button
          onClick={() => setOpen(!open)}
          label={`${open ? p.close : chosen.length ? p.change : p.choose} · ${label}`}
        >
          {open ? p.close : chosen.length ? p.change : p.choose}
        </Button>
        {optional && chosen.length && !open ? (
          <Button onClick={() => onSet('')} label={`${p.none} · ${label}`}>
            {p.none}
          </Button>
        ) : null}
      </span>
      {open ? (
        <div className={f.found}>
          {found.loading ? (
            <p className={s.quiet} role="status">
              {p.reading}
            </p>
          ) : found.failed ? (
            <p className={f.problem} role="alert">
              {p.failed}{' '}
              <button type="button" className={s.bare} onClick={found.readAgain}>
                {p.choose}
              </button>
            </p>
          ) : !rows.length ? (
            <p className={s.quiet}>{p.empty}</p>
          ) : null}
          {rows.map((x) => (
            <label key={x.value} className={cx(f.option, !x.fits && f.notFit)}>
              <input
                type={many ? 'checkbox' : 'radio'}
                name={many ? undefined : id}
                checked={chosen.includes(x.value)}
                disabled={!x.fits}
                onChange={() => choose(x.candidate)}
              />
              <span>
                {x.title}
                <span className={cx(s.small, f.under)}>{x.detail}</span>
                {x.note ? (
                  <span className={cx(s.small, f.under, x.tone === 'warn' && f.warn)}>{x.note}</span>
                ) : null}
              </span>
            </label>
          ))}
          {found.hasMore ? <Button onClick={found.more}>{p.more}</Button> : null}
          <details className={f.fold}>
            <summary>
              <span>{p.byHand}</span>
            </summary>
            <p className={f.note}>{p.byHandLine}</p>
            <div className={f.field}>
              <label htmlFor={`${id}-hand`}>{p.byHandLabel}</label>
              <input
                id={`${id}-hand`}
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={byHand}
                onChange={(e) => setByHand(e.target.value)}
              />
            </div>
            <Button
              disabled={!byHand.trim()}
              onClick={() => {
                const v = byHand.trim();
                onSet(many ? homeWorkflowListToggle(value, v) : v);
                setByHand('');
                if (!many) setOpen(false);
              }}
            >
              {p.use}
            </Button>
          </details>
        </div>
      ) : null}
    </fieldset>
  );
}

/** A day of the year as a day and a month to choose. */
export function MonthDayView({
  label,
  value,
  problem,
  onSet,
  r,
  o,
}: {
  label: string;
  value: string;
  problem: string | null;
  onSet: (value: string) => void;
  r: HomeWorkflowReadyWords;
  o: HomeViewOptions;
}) {
  const id = useId();
  const [month = '01', day = '01'] = value.split('-');
  const months = Array.from({ length: 12 }, (_, i) => ({
    value: String(i + 1).padStart(2, '0'),
    label: new Intl.DateTimeFormat(o.locale ?? undefined, { month: 'long', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2024, i, 15)),
    ),
  }));
  const last = homeWorkflowMonthDays(Number(month));
  return (
    <fieldset className={f.pick} aria-describedby={problem ? `${id}-problem` : undefined}>
      <legend className={f.legend}>{label}</legend>
      <span className={f.monthDay}>
        <select
          aria-label={`${label} · ${r.setup.day}`}
          value={day}
          onChange={(e) => onSet(`${month}-${e.target.value}`)}
        >
          {Array.from({ length: last }, (_, i) => String(i + 1).padStart(2, '0')).map((d) => (
            <option key={d} value={d}>
              {Number(d)}
            </option>
          ))}
        </select>
        <select
          aria-label={`${label} · ${r.setup.month}`}
          value={month}
          onChange={(e) => {
            const max = homeWorkflowMonthDays(Number(e.target.value));
            onSet(`${e.target.value}-${String(Math.min(Number(day), max)).padStart(2, '0')}`);
          }}
        >
          {months.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
      </span>
      {problem ? (
        <p className={f.problem} id={`${id}-problem`}>
          {problem}
        </p>
      ) : null}
    </fieldset>
  );
}

/** What is chosen of a few words (what protects a heat pump by itself): any of them. */
export function MarksView({
  label,
  options,
  value,
  onSet,
}: {
  label: string;
  options: readonly { value: string; label: string }[];
  value: readonly string[];
  onSet: (value: readonly string[]) => void;
}) {
  return (
    <fieldset className={f.fields}>
      <legend className={f.legend}>{label}</legend>
      <div className={f.inline}>
        {options.map((opt) => (
          <label key={opt.value} className={f.option}>
            <input
              type="checkbox"
              checked={value.includes(opt.value)}
              onChange={(e) =>
                onSet(e.target.checked ? [...value, opt.value] : value.filter((x) => x !== opt.value))
              }
            />
            <span>{opt.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
