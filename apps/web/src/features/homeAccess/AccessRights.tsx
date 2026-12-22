/**
 * Who may open one gate, garage door or lock, on the web: per person at home, from anywhere or not, for good or for a
 * while, and what each screen that shows it may do. Opening without unlocking asks once more, because anyone who can
 * reach the screen can then open it.
 */
import { Link } from '@tanstack/react-router';
import {
  ACCESS_DAYS,
  ACCESS_FROMS,
  type AccessDays,
  type AccessPersonRow,
  type AccessScreenRow,
  accessDaysText,
  accessPeopleRows,
  accessScreenRows,
  fillWords,
  homeAccessWords,
} from '@whombat/client/home-box-app';
import { type HomeAccessPlace, useAccessOfPerson, useAccessRights } from '@whombat/client/home-box-app/react';
import { CircleAlert, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Choice } from '../homeBox/HomeAlarmSetupSheets';
import { Button, Notice, Sheet } from '../homeBox/householdParts';
import { useHomeBase } from '../homeBoxApp/context';
import { useAccessPlace } from './accessParts';
import s from './HomeAccess.module.css';

export function AccessRightsSheet({
  place,
  device,
  name,
  onClose,
}: {
  place: HomeAccessPlace;
  device: string;
  name: string;
  onClose: () => void;
}) {
  const { o } = place;
  const w = homeAccessWords(o.locale);
  const wr = w.rights;
  const state = useAccessRights(place, device);
  const { rights } = state;
  const people = rights ? accessPeopleRows(rights, o) : [];
  const screens = rights ? accessScreenRows(rights, o) : [];
  return (
    <Sheet
      open
      onClose={onClose}
      title={name ? `${wr.title} · ${name}` : wr.title}
      data="access-rights"
      actions={
        <Button primary onClick={onClose}>
          {w.act.done}
        </Button>
      }
    >
      <p className={s.para}>{wr.line}</p>
      {state.wrongRoute ? (
        <Notice icon={ShieldCheck} data="access-route">
          {wr.refused.route}
        </Notice>
      ) : state.failed ? (
        <Notice icon={CircleAlert} role="alert" data="access-failed">
          {state.failed}
        </Notice>
      ) : !rights ? (
        <p className={s.empty}>{w.setup.loading}</p>
      ) : null}
      {state.problem ? (
        <p className={s.problem} role="alert">
          {state.problem}
        </p>
      ) : null}
      <div className={s.rows}>
        {people.map((p) => (
          <PersonRow key={p.person} row={p} state={state} place={place} />
        ))}
      </div>
      {screens.length ? (
        <>
          <h3 className={s.sub}>{wr.screens}</h3>
          <p className={s.para}>{wr.screensLine}</p>
          <div className={s.rows}>
            {screens.map((x) => (
              <ScreenRow key={x.screen} row={x} state={state} place={place} name={name} />
            ))}
          </div>
        </>
      ) : null}
    </Sheet>
  );
}

type State = ReturnType<typeof useAccessRights>;

function PersonRow({ row, state, place }: { row: AccessPersonRow; state: State; place: HomeAccessPlace }) {
  const { o } = place;
  const wr = homeAccessWords(o.locale).rights;
  const [days, setDays] = useState<AccessDays>(null);
  const busy = state.busy !== null;
  return (
    <div className={s.row} data-access-person={row.person} aria-busy={state.busy === row.person || undefined}>
      <div className={s.main}>
        <div className={s.text}>
          <b>{row.name}</b>
          {row.line ? <small className={row.ended ? s.ended : undefined}>{row.line}</small> : null}
        </div>
        <span className={s.picks}>
          <select
            aria-label={`${wr.title} · ${row.name}`}
            value={row.from}
            disabled={busy}
            onChange={(e) => {
              const from = ACCESS_FROMS.find((f) => f === e.currentTarget.value);
              if (from) state.person(row.person, from, from === 'no' ? null : days);
            }}
          >
            {ACCESS_FROMS.map((f) => (
              <option key={f} value={f}>
                {wr[f]}
              </option>
            ))}
          </select>
          {row.from !== 'no' ? (
            <select
              aria-label={`${wr.howLong} · ${row.name}`}
              value={row.line ? 'now' : 'good'}
              disabled={busy}
              onChange={(e) => {
                const picked = ACCESS_DAYS.find(
                  (d) => (d === null ? 'good' : String(d)) === e.currentTarget.value,
                );
                if (picked === undefined) return;
                setDays(picked);
                state.person(row.person, row.from, picked);
              }}
            >
              {row.line ? <option value="now">{row.line}</option> : null}
              {ACCESS_DAYS.map((d) => (
                <option key={String(d)} value={d === null ? 'good' : String(d)}>
                  {accessDaysText(d, o)}
                </option>
              ))}
            </select>
          ) : null}
        </span>
      </div>
    </div>
  );
}

function ScreenRow({
  row,
  state,
  place,
  name,
}: {
  row: AccessScreenRow;
  state: State;
  place: HomeAccessPlace;
  name: string;
}) {
  const w = homeAccessWords(place.o.locale);
  const wr = w.rights;
  const [asking, setAsking] = useState(false);
  const busy = state.busy !== null;
  const words = { never: wr.screenNever, unlocked: wr.screenUnlocked, always: wr.screenAlways };
  return (
    <div className={s.row} data-access-screen={row.screen}>
      <div className={s.main}>
        <div className={s.text}>
          <b>{row.name}</b>
          {!row.canHold ? <small>{wr.screenOld}</small> : null}
        </div>
        <span className={s.picks}>
          <select
            aria-label={`${wr.title} · ${row.name}`}
            value={row.right.open}
            disabled={busy}
            onChange={(e) => {
              const open = (['never', 'unlocked', 'always'] as const).find(
                (x) => x === e.currentTarget.value,
              );
              if (open === 'always' && row.right.open !== 'always') setAsking(true);
              else if (open) state.screen(row.screen, { ...row.right, open });
            }}
          >
            {(['never', 'unlocked', 'always'] as const).map((x) => (
              <option key={x} value={x} disabled={x === 'always' && !row.canHold}>
                {words[x]}
              </option>
            ))}
          </select>
        </span>
      </div>
      {asking ? (
        <div className={s.ask} role="alertdialog" aria-label={wr.screenAlways}>
          <p>{fillWords(wr.screenAlwaysAsk, { name })}</p>
          <span className={s.rowActions}>
            <Button onClick={() => setAsking(false)}>{w.act.cancel}</Button>
            <Button
              primary
              onClick={() => {
                setAsking(false);
                state.screen(row.screen, { ...row.right, open: 'always' });
              }}
            >
              {wr.turnOn}
            </Button>
          </span>
        </div>
      ) : null}
      <Choice
        type="checkbox"
        checked={row.right.close}
        onChange={(close) => !busy && state.screen(row.screen, { ...row.right, close })}
      >
        {wr.screenClose}
      </Choice>
    </div>
  );
}

/** On the owner's People page: the doors this person may open, with a way to where that is decided. */
export function AccessOfPerson({ person }: { person: string }) {
  const place = useAccessPlace();
  const base = useHomeBase();
  const lines = useAccessOfPerson(place, person);
  if (!lines.length) return null;
  return (
    <p className={s.ofPerson} data-access-of={person}>
      <b>{homeAccessWords(place.o.locale).mayOpen}</b>
      <span>{lines.join(', ')}</span>
      <Link to={`${base}/settings` as never} search={{ section: 'security' } as never} className={s.link}>
        {homeAccessWords(place.o.locale).setup.edit}
      </Link>
    </p>
  );
}
