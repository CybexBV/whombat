/** Whether what Home reads is true and whether a device listens. Only the open unit is asked, every few seconds. */
import { type EnergyUnitView, energyUnitStands, homeEnergySetupWords } from '@whombat/client/home-box-app';
import { useEnergyCheck, useEnergyTest } from '@whombat/client/home-box-app/react';
import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import h from '../homeBox/HomeSection.module.css';
import { EnergyChip, type EnergyPartProps, EnergySaid, PartHead } from './energySetupParts';
import s from './HomeEnergySetup.module.css';

export function CheckPart(props: EnergyPartProps & { shown: boolean; target: string | null }) {
  const { view, o, shown, target } = props;
  const w = homeEnergySetupWords(o.locale, view.advice);
  // A device that changed is checked once its owner said that it is the right one.
  const units = view.groups.flatMap((g) => g.units).filter((u) => u.used && !u.again);
  const looks = (u: EnergyUnitView) => energyUnitStands(u.unit).look;
  // The first unit that needs a look is open by itself; after that it is the person's choice.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (target) setPicked(target);
  }, [target]);
  const open = picked === undefined ? (units.find(looks)?.id ?? null) : picked;
  return (
    <section className={s.part}>
      <PartHead
        part="check"
        title={w.steps.check}
        lead={units.length === 0 ? w.check.none : units.some(looks) ? w.check.lead : w.check.all}
      />
      {units.map((u) => (
        <Unit
          key={u.id}
          {...props}
          u={u}
          open={open === u.id}
          asking={shown && open === u.id}
          onOpen={() => {
            // Opening one keeps it chosen, also when it turns out right.
            setPicked(open === u.id ? null : u.id);
          }}
        />
      ))}
    </section>
  );
}

function Unit({
  u,
  open,
  asking,
  onOpen,
  place,
  state,
  view,
  o,
}: EnergyPartProps & { u: EnergyUnitView; open: boolean; asking: boolean; onOpen: () => void }) {
  const id = useId();
  const stands = energyUnitStands(u.unit, o.locale);
  return (
    <section className={h.card} data-home-energy-check={u.id}>
      <button
        type="button"
        className={cx(s.row, s.fold)}
        style={{ borderTop: 0 }}
        aria-expanded={open}
        aria-controls={`${id}-in`}
        data-energy-at={`check:${u.id}`}
        tabIndex={0}
        onClick={onOpen}
      >
        <span className={s.tx}>
          <b>{u.name}</b>
        </span>
        <EnergyChip text={stands.text} tone={stands.tone} />
        <Icon icon={ChevronDown} size={18} />
      </button>
      <div id={`${id}-in`} hidden={!open} className={open ? s.inside : undefined}>
        {open ? <Inside u={u} asking={asking} place={place} state={state} view={view} o={o} /> : null}
      </div>
    </section>
  );
}

function Inside({
  u,
  asking,
  place,
  state,
  view,
  o,
}: Pick<EnergyPartProps, 'place' | 'state' | 'view' | 'o'> & { u: EnergyUnitView; asking: boolean }) {
  const w = homeEnergySetupWords(o.locale, view.advice);
  const check = useEnergyCheck(place, state, u.unit, asking);
  const test = useEnergyTest(place, u.unit, asking);
  const words = { right: w.check.right, other_way: w.check.otherWay, turn: w.check.turn };
  return (
    <>
      <ul className={s.checks}>
        {check.rows.map((r) => (
          <li key={r.need} data-home-energy-reading={r.need}>
            <p className={s.said}>
              {r.says}
              <span className={s[r.tone]}>{r.state}</span>
            </p>
            {r.todo ? <small>{r.todo}</small> : null}
            {r.may.length ? (
              <div className={s.acts}>
                {r.may.map((a) => (
                  <Button
                    key={a}
                    size="sm"
                    className={cx(s.button)}
                    disabled={check.saying !== null}
                    onClick={() => check.say(r.need, a === 'right' ? 'right' : 'other_way')}
                  >
                    {words[a]}
                  </Button>
                ))}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {check.balance ? (
        <p className={cx(s.quiet, check.balance.tone === 'warn' && s.warn)}>{check.balance.text}</p>
      ) : null}
      {check.error ? <EnergySaid wrong>{check.error}</EnergySaid> : null}
      {test.shown ? (
        <div className={s.try} data-home-energy-try={u.id}>
          <p className={s.quiet}>{test.sub}</p>
          {test.running ? (
            <p className={s.result} role="status">
              <span className={s.spin} aria-hidden="true" />
              {test.running}
            </p>
          ) : test.result ? (
            <p className={cx(s.result, s[test.result.tone])} role="status">
              {test.result.text}
            </p>
          ) : null}
          {test.away ? (
            <p className={s.quiet}>{test.away}</p>
          ) : (
            <div className={s.acts}>
              <Button size="sm" className={cx(s.button)} disabled={!test.may} onClick={test.start}>
                {w.check.test}
              </Button>
            </div>
          )}
          {test.error ? <EnergySaid wrong>{test.error}</EnergySaid> : null}
        </div>
      ) : u.note ? (
        <p className={s.quiet}>{u.note}</p>
      ) : null}
    </>
  );
}
