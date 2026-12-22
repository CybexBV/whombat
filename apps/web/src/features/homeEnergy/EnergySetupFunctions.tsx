/** What Home may do. A switch says what the household wants; what is still missing stands under it, first thing first. */
import { type EnergyFunctionView, type EnergyTodo, homeEnergySetupWords } from '@whombat/client/home-box-app';
import { useId, useState } from 'react';
import { cx } from '../../components/cx';
import { Toggle } from '../../components/Toggle';
import h from '../homeBox/HomeSection.module.css';
import { type EnergyPartProps, PartHead, SwitchProblem } from './energySetupParts';
import s from './HomeEnergySetup.module.css';

export function FunctionsPart(props: EnergyPartProps) {
  const { view, o } = props;
  const w = homeEnergySetupWords(o.locale, view.advice);
  return (
    <section className={s.part}>
      <PartHead part="functions" title={w.steps.functions} />
      <div className={h.card}>
        {view.functions.map((f) => (
          <Row key={f.function} f={f} {...props} />
        ))}
      </div>
    </section>
  );
}

function Row({ f, state, view, o, go }: EnergyPartProps & { f: EnergyFunctionView }) {
  const w = homeEnergySetupWords(o.locale, view.advice);
  const id = useId();
  const [all, setAll] = useState(false);
  const { function: name } = f;
  const [first, ...rest] = f.todos;
  const at = `function:${name}`;
  const jump = (t: EnergyTodo) => (
    <button key={t.key} type="button" className={s.link} onClick={() => go(t.place)}>
      {t.text}
    </button>
  );
  return (
    <div className={s.function} data-home-energy-function={name} data-kind={f.kind}>
      <span className={s.tx}>
        <b id={`${id}-name`}>{f.name}</b>
        <small id={`${id}-sub`}>{f.note ?? f.sub}</small>
        {f.gap ? <small>{f.gap}</small> : null}
        {f.says && f.choice ? <small className={s[f.says.tone]}>{f.says.text}</small> : null}
      </span>
      {name === 'fuse_guard' ? (
        <span className={s.quiet}>
          {
            {
              waits: w.functionState.waits,
              advises: w.now.advice,
              off: w.state.off,
              does: w.functionState.always,
              rooms: w.functionState.always,
              no: w.state.off,
            }[f.kind]
          }
        </span>
      ) : f.may ? (
        <Toggle
          aria-labelledby={`${id}-name`}
          aria-describedby={`${id}-sub`}
          className={cx(f.kind !== 'does' && s.adviceSwitch)}
          checked={f.on}
          disabled={state.busy}
          aria-busy={state.saving === at || undefined}
          onCheckedChange={(on) => state.choose(name, on)}
        />
      ) : (
        <span className={s.quiet}>{f.on ? w.state.on : w.state.off}</span>
      )}
      {first ? (
        <div className={s.todo}>
          <span>{w.needsFirst}</span>
          {jump(first)}
          {all ? rest.map(jump) : null}
          {rest.length ? (
            <button type="button" className={s.link} aria-expanded={all} onClick={() => setAll((v) => !v)}>
              {all ? w.fewer : w.more(rest.length)}
            </button>
          ) : null}
        </div>
      ) : null}
      <SwitchProblem state={state} at={at} />
    </div>
  );
}
