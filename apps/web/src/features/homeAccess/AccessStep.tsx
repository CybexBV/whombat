/**
 * Gates, garage doors and locks in an automation on the web: the step that closes or locks one or opens a gate, and on
 * the automation's page the owner's own yes to an opening, for these steps, on fixed days in a short window.
 */
import {
  ACCESS_WINDOW_MAX_MINUTES,
  type AccessWindow,
  accessWindowDays,
  accessWindowFits,
  accessWindowOf,
  accessWindowWeekdays,
  type HomeAccessStepForm,
  type HomeDoForm,
  type HomeNoDoor,
  homeAccessStepActions,
  homeRuleEditorWords,
  homeRuleOpens,
  homeWeekdays,
  type RuleBody,
} from '@whombat/client/home-box';
import { accessStepNote, fillWords, homeAccessWords } from '@whombat/client/home-box-app';
import {
  type HomeAccessPlace,
  useAccessAllow,
  useAccessSetup,
  useHomeAccess,
} from '@whombat/client/home-box-app/react';
import { formatLocaleList } from '@whombat/core/i18n';
import { useState } from 'react';
import { cx } from '../../components/cx';
import e from '../homeBox/HomeRuleEditor.module.css';
import { Days, EditorSelect } from '../homeBox/HomeRuleEditorInputs';
import hs from '../homeBox/HomeSection.module.css';
import { Button } from '../homeBox/householdParts';
import { useAccessPlace } from './accessParts';
import s from './HomeAccess.module.css';

export function AccessStepFields({
  step,
  onChange,
}: {
  step: HomeAccessStepForm;
  onChange: (step: HomeDoForm) => void;
}) {
  const place = useAccessPlace();
  const words = homeAccessWords(place.o.locale);
  const w = words.automation;
  const points = useHomeAccess(place).data?.points ?? [];
  // Only the owner is told what automations may do with it; Home refuses the rest at the save.
  const setup = useAccessSetup(place).answer?.points.find((p) => p.device === step.device)?.setup;
  const door = points.find((p) => p.device === step.device);
  const actions = door ? homeAccessStepActions(door.kind) : [];
  const acts = { close: w.stepClose, lock: w.stepLock, open: w.stepOpen };
  const note = accessStepNote(step.action, setup, words);
  return (
    <>
      <EditorSelect
        wide
        aria-label={w.door}
        value={step.device ?? ''}
        aria-invalid={!step.device || undefined}
        data-access-step-door=""
        onChange={(ev) => {
          const kind = points.find((p) => p.device === ev.target.value)?.kind;
          // What nobody has to think twice about: closing or locking. Opening is chosen on purpose.
          onChange({
            do: 'access',
            device: ev.target.value,
            action: kind ? (homeAccessStepActions(kind)[0] ?? null) : null,
          });
        }}
      >
        <option value="" disabled>
          {w.pick}
        </option>
        {step.device && !door ? <option value={step.device}>{w.gone}</option> : null}
        {points.map((p) => (
          <option key={p.device} value={p.device}>
            {p.name}
          </option>
        ))}
      </EditorSelect>
      {door ? (
        <EditorSelect
          aria-label={w.what}
          value={step.action ?? ''}
          data-access-step-action=""
          onChange={(ev) => onChange({ ...step, action: actions.find((a) => a === ev.target.value) ?? null })}
        >
          {actions.map((a) => (
            <option key={a} value={a}>
              {acts[a]}
            </option>
          ))}
        </EditorSelect>
      ) : null}
      {note ? (
        <span className={cx(e.hint, e.line)} data-access-step-note="">
          {note}
        </span>
      ) : null}
    </>
  );
}

/** Under the steps of an automation that may move no door: why that kind isn't in the list. Only in a home with doors. */
export function NoDoorStep({ why }: { why: HomeNoDoor }) {
  const place = useAccessPlace();
  const doors = useHomeAccess(place).data?.points.length ?? 0;
  if (!place.spoken || doors === 0) return null;
  return (
    <p className={e.none} data-access-no-step={why}>
      {homeRuleEditorWords(place.o.locale).problem[why]}
    </p>
  );
}

/** One card for each gate the automation opens; nothing for any other automation. */
export function AccessAllowCards({ rule, body }: { rule: string; body: RuleBody }) {
  const place = useAccessPlace();
  if (!place.spoken) return null;
  return homeRuleOpens(body).map((device) => (
    <AllowCard key={device} place={place} rule={rule} body={body} device={device} />
  ));
}

function AllowCard({
  place,
  rule,
  body,
  device,
}: {
  place: HomeAccessPlace;
  rule: string;
  body: RuleBody;
  device: string;
}) {
  const { locale } = place.o;
  const w = homeAccessWords(locale).automation;
  const ew = homeRuleEditorWords(locale);
  const name = useHomeAccess(place).data?.points.find((p) => p.device === device)?.name ?? device;
  const allow = useAccessAllow(place, rule, device, place.owner);
  const start = accessWindowOf(body);
  const [draft, setDraft] = useState<AccessWindow | null>(null);
  const window = draft ?? start;
  const { allowed } = allow;
  const holds = allowed?.holds === true;
  const week = homeWeekdays(locale);
  const days = (all: readonly number[]) =>
    formatLocaleList(
      all.map((d) => week[d - 1]?.long ?? String(d)),
      locale,
    );
  const fits = window !== null && accessWindowFits(window);
  const time = (at: 'from' | 'to', label: string) => (
    <label className={s.time}>
      {label}
      <input
        type="time"
        value={window?.[at] ?? ''}
        onChange={(ev) => window && setDraft({ ...window, [at]: ev.currentTarget.value })}
      />
    </label>
  );
  return (
    <section className={cx(hs.card, s.pad)} data-access-allow={device}>
      <h3 className={s.cardTitle}>{fillWords(w.title, { name })}</h3>
      {!place.owner ? (
        <p className={s.para}>{fillWords(w.onlyOwner, { name })}</p>
      ) : holds && allowed ? (
        <>
          <p className={s.para}>
            {fillWords(w.allowed, { days: days(allowed.days), from: allowed.from, to: allowed.to })}
          </p>
          <Button onClick={() => allow.set(null)} disabled={allow.busy || !allow.ready}>
            {w.take}
          </Button>
        </>
      ) : !window ? (
        <p className={cx(s.para, s.warn)}>{w.trigger}</p>
      ) : (
        <>
          {allowed ? <p className={cx(s.para, s.warn)}>{w.again}</p> : null}
          <p className={s.para}>{fillWords(w.allowLine, { from: window.from, to: window.to })}</p>
          <div className={s.window}>
            <Days
              days={accessWindowWeekdays(window.days)}
              onChange={(next) => setDraft({ ...window, days: accessWindowDays(next) })}
              w={ew}
              locale={locale ?? null}
            />
            {time('from', w.from)}
            {time('to', w.to)}
          </div>
          {fits ? null : (
            <p className={s.problem} role="alert" data-access-window-max={ACCESS_WINDOW_MAX_MINUTES}>
              {w.window}
            </p>
          )}
          <Button primary onClick={() => allow.set(window)} disabled={!fits || !allow.ready || allow.busy}>
            {allow.ready ? w.allow : w.busy}
          </Button>
        </>
      )}
      {allow.problem ? (
        <p className={s.problem} role="alert">
          {allow.problem}
        </p>
      ) : null}
    </section>
  );
}
