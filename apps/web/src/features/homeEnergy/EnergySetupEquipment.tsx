/** What Home found, by what it is to the home's energy: the owner says what Home may use and answers its questions. */
import { Link } from '@tanstack/react-router';
import {
  type EnergyField,
  type EnergyForm,
  type EnergyUnitView,
  energySuggestion,
  energyUnitUsed,
  fillWords,
  homeEnergySetupWords,
} from '@whombat/client/home-box-app';
import { useEnergyUnitForm, useEnergyUnitOptions } from '@whombat/client/home-box-app/react';
import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Toggle } from '../../components/Toggle';
import h from '../homeBox/HomeSection.module.css';
import { useHomeBase } from '../homeBoxApp/context';
import {
  EnergyFieldRow,
  type EnergyPartProps,
  EnergySaid,
  PartHead,
  SwitchProblem,
} from './energySetupParts';
import s from './HomeEnergySetup.module.css';

export function EquipmentPart(props: EnergyPartProps & { target: string | null }) {
  const { setup, view, o } = props;
  const w = homeEnergySetupWords(o.locale, view.advice);
  const base = useHomeBase();
  return (
    <section className={s.part}>
      <PartHead part="equipment" title={w.steps.equipment} lead={w.equipment.lead} />
      {setup.origin === 'moved' ? (
        <div className={cx(h.card, s.pad)}>
          <p className={s.quiet}>{w.moved}</p>
        </div>
      ) : null}
      {view.groups.map((g) => (
        <div key={g.role} className={s.role}>
          <h3>{g.title}</h3>
          {g.units.map((u) => (
            <Unit key={u.id} {...props} u={u} />
          ))}
        </div>
      ))}
      {view.without.length ? (
        <div className={s.role}>
          <h3>{w.equipment.none}</h3>
          <div className={h.card}>
            <div className={s.unitHead}>
              <span className={s.tx}>
                <small>{view.without.map((r) => r.title).join(', ')}</small>
              </span>
              <Link to={`${base}/connectors` as never} className={cx(h.btn, h.small, s.button)}>
                {w.equipment.add}
              </Link>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function Unit({ u, target, ...props }: EnergyPartProps & { u: EnergyUnitView; target: string | null }) {
  const { state, view, o, go } = props;
  const w = homeEnergySetupWords(o.locale, view.advice);
  const id = useId();
  const [open, setOpen] = useState(target === u.id);
  useEffect(() => {
    if (target === u.id) setOpen(true);
  }, [target, u.id]);
  // A first setup leaves the units open one after another; once it is done they fold away.
  const { guided } = state;
  const led = useRef(guided);
  useEffect(() => {
    if (led.current && !guided) setOpen(false);
    led.current = guided;
  }, [guided]);
  const at = `use:${u.id}`;
  const [first] = u.todos.filter((t) => t.place.part === 'equipment');
  return (
    <section className={h.card} data-home-energy-unit={u.id}>
      <div className={s.unitHead}>
        <span className={s.tx}>
          <b tabIndex={-1} data-energy-at={`equipment:${u.id}`}>
            {u.name}
          </b>
          <small>{[u.room, u.used ? null : u.state].filter(Boolean).join(' · ')}</small>
          {u.problem ? <small className={s.warn}>{u.problem}</small> : null}
          {!open && first ? <small className={s.warn}>{first.text}</small> : null}
          {u.note ? <small>{u.note}</small> : null}
          {u.again ? <small>{w.equipment.useThisSub}</small> : null}
          {u.open && u.sheds ? <small>{w.settings.shedSub}</small> : null}
        </span>
        <span className={s.unitActs}>
          {view.owner && u.again ? (
            <Button
              size="sm"
              className={cx(s.button)}
              disabled={state.busy}
              onClick={() => state.use(u.unit, true, () => setOpen(true))}
            >
              {w.equipment.useThis}
            </Button>
          ) : null}
          {view.owner && u.open ? (
            <>
              <Button
                size="sm"
                className={cx(s.button)}
                disabled={state.busy}
                aria-label={`${w.equipment.use}: ${u.name}`}
                onClick={() => state.use(u.unit, true, () => setOpen(true))}
              >
                {w.equipment.use}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className={cx(s.button)}
                disabled={state.busy}
                aria-label={`${w.equipment.leaveOut}: ${u.name}`}
                onClick={() => state.use(u.unit, false)}
              >
                {w.equipment.leaveOut}
              </Button>
            </>
          ) : view.owner ? (
            <Toggle
              aria-label={`${w.equipment.use}: ${u.name}`}
              className={cx(u.steers?.tone === 'advice' && s.adviceSwitch)}
              checked={u.used}
              disabled={state.busy}
              onCheckedChange={(v) => state.use(u.unit, v, () => setOpen(v))}
            />
          ) : (
            <span className={s.quiet}>{u.state}</span>
          )}
          <button
            type="button"
            className={cx(h.btn, h.small, h.ghost, s.button, s.fold)}
            aria-expanded={open}
            aria-controls={`${id}-in`}
            aria-label={fillWords(w.equipment.details, { name: u.name })}
            onClick={() => setOpen((v) => !v)}
          >
            <Icon icon={ChevronDown} size={18} />
          </button>
        </span>
      </div>
      <SwitchProblemRow state={state} at={at} />
      <div id={`${id}-in`} className={open ? s.inside : undefined} hidden={!open}>
        {open ? (
          <>
            {u.used && !u.again ? <Questions {...props} u={u} /> : null}
            {u.allow ? (
              <div>
                <p className={s.quiet}>{u.allow}</p>
                <button
                  type="button"
                  className={s.link}
                  onClick={() => go({ part: 'permissions', unit: u.id, field: null })}
                >
                  {w.equipment.allowOpen}
                </button>
              </div>
            ) : null}
            <Readings {...props} u={u} />
          </>
        ) : null}
      </div>
    </section>
  );
}

function SwitchProblemRow({ state, at }: Pick<EnergyPartProps, 'state'> & { at: string }) {
  return state.problem?.at === at ? (
    <div className={s.inRow}>
      <SwitchProblem state={state} at={at} />
    </div>
  ) : null;
}

/** The answers as plain text, for someone who can't change them. */
export function EnergyAnswers({
  fields,
  form,
  locale,
}: {
  fields: readonly EnergyField[];
  form: EnergyForm;
  locale: string | null | undefined;
}) {
  const w = homeEnergySetupWords(locale);
  return (
    <dl className={s.values}>
      {fields.map((f) => {
        const value = form[f.key] ?? '';
        const shown =
          f.kind === 'choice'
            ? f.choices.find((c) => c.value === value)?.label
            : value && [value, f.unit].filter(Boolean).join('\u00a0');
        return (
          <div key={f.key}>
            <dt>{f.label}</dt>
            <dd className={cx(!shown && s.gone)}>{shown || w.equipment.notYet}</dd>
          </div>
        );
      })}
    </dl>
  );
}

function Questions({ u, state, view, o }: EnergyPartProps & { u: EnergyUnitView }) {
  const w = homeEnergySetupWords(o.locale, view.advice);
  const form = useEnergyUnitForm(state, u.unit, o);
  if (!form.fields.length) return null;
  if (!view.owner)
    return (
      <div>
        <h4>{w.equipment.settingsTitle}</h4>
        <EnergyAnswers fields={form.fields} form={form.form} locale={o.locale} />
        <p className={s.quiet} style={{ marginTop: 10 }}>
          {w.ownerOnly}
        </p>
      </div>
    );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        form.save();
      }}
    >
      <h4>{w.equipment.settingsTitle}</h4>
      <div className={s.form}>
        {form.fields.map((field) => (
          <EnergyFieldRow
            key={field.key}
            at={u.id}
            field={field}
            form={form.form}
            onChange={form.set}
            guess={energySuggestion(u.unit, field, form.form, o.locale)}
            wrong={form.wrong?.field === field.key ? form.wrong.text : null}
            locale={o.locale}
          />
        ))}
        {form.error ? <EnergySaid wrong>{form.error}</EnergySaid> : null}
        <div className={s.saveRow}>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            className={cx(s.button)}
            disabled={!form.changed || form.busy}
          >
            {form.saving ? w.saving : w.save}
          </Button>
          <span role="status">{form.saved ? w.saved : form.changed ? w.unsaved : null}</span>
        </div>
      </div>
    </form>
  );
}

function Readings({ u, state, place, view, o }: EnergyPartProps & { u: EnergyUnitView }) {
  const w = homeEnergySetupWords(o.locale, view.advice);
  const [choosing, setChoosing] = useState(false);
  const commands = u.commands.filter((c) => c.here);
  return (
    <>
      <div>
        <h4>{w.equipment.readsTitle}</h4>
        <dl className={s.values}>
          {u.readings
            .filter((r) => r.here || r.required)
            .map((r) => (
              <div key={r.need}>
                <dt>{r.label}</dt>
                <dd className={cx(!r.value && s.gone)}>
                  {r.value ?? (r.here ? w.equipment.noReading : w.equipment.noValue)}
                  {r.asOf ? <small>{r.asOf}</small> : null}
                </dd>
              </div>
            ))}
        </dl>
        {view.owner && energyUnitUsed(u.unit) && !u.again ? (
          <button
            type="button"
            className={s.link}
            aria-expanded={choosing}
            onClick={() => setChoosing((v) => !v)}
          >
            {w.equipment.other}
          </button>
        ) : null}
        {choosing ? <Values u={u} place={place} state={state} view={view} o={o} /> : null}
      </div>
      {commands.length ? (
        <div>
          <h4>{u.steers?.tone === 'advice' ? w.equipment.setsLater : w.equipment.setsTitle}</h4>
          <dl className={s.values}>
            {commands.map((c) => (
              <div key={c.command}>
                <dt>{c.label}</dt>
                <dd className={s.gone}>{c.proof}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : u.steers ? (
        <p className={s.quiet}>{u.steers.text}</p>
      ) : null}
    </>
  );
}

/** Another value for a reading. A new one has to be checked again before Home uses it. */
function Values({
  u,
  place,
  state,
  view,
  o,
}: Pick<EnergyPartProps, 'place' | 'state' | 'view' | 'o'> & { u: EnergyUnitView }) {
  const w = homeEnergySetupWords(o.locale, view.advice);
  const at = `values:${u.id}`;
  const options = useEnergyUnitOptions(place, u.id, true);
  if (options.failed) return <EnergySaid wrong>{options.failed}</EnergySaid>;
  if (!options.unit) return <EnergySaid>{w.loading}</EnergySaid>;
  return (
    <div className={s.form}>
      {options.unit.readings.flatMap((r) => {
        const label = u.readings.find((x) => x.need === r.need)?.label;
        if (!label || r.options.length === 0) return [];
        return [
          <div key={r.need} className={cx(s.field, s.pick)}>
            <label htmlFor={`${at}:${r.need}`}>{label}</label>
            <select
              id={`${at}:${r.need}`}
              value={r.value ?? ''}
              disabled={state.busy}
              onChange={(e) =>
                state.save(at, { units: [{ id: u.id, values: { [r.need]: e.target.value || null } }] })
              }
            >
              {r.required && r.value !== null ? null : <option value="">{w.equipment.noValue}</option>}
              {r.options.map((x) => (
                <option key={x.value} value={x.value}>
                  {x.deviceName} · {x.valueName}
                </option>
              ))}
            </select>
          </div>,
        ];
      })}
      <SwitchProblem state={state} at={at} />
    </div>
  );
}
