/**
 * What Home may do with the home's energy (`/homebox/<key>/energy/setup`, Home API 2.56). On top, in one look: what
 * Home does by itself, what it only gives advice about and the one thing to do next. Under it four parts: the
 * equipment, the home's limits, whether the readings and devices are right, and what Home may do. A home nobody set up
 * yet is taken through the parts one at a time; nothing is ever filled in beforehand.
 */
import { Link, Navigate, useNavigate, useSearch } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import { homeDay } from '@whombat/client/home-box';
import {
  ENERGY_PARTS,
  type EnergyPart,
  type EnergyPlace,
  type EnergySetup,
  type EnergySetupView,
  homeEnergySetupSpoken,
  homeEnergySetupWords,
} from '@whombat/client/home-box-app';
import {
  type HomeEnergySetupPlace,
  type HomeEnergySetupState,
  useEnergyLimitsForm,
  useHomeEnergyNow,
  useHomeEnergySetup,
} from '@whombat/client/home-box-app/react';
import { ChevronLeft } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { Toggle } from '../../components/Toggle';
import { EnergySettings } from '../homeBox/HomeEnergyPeriod';
import h from '../homeBox/HomeSection.module.css';
import { HomeLink, homeRulePath } from '../homeBox/homeParts';
import { useHouseholdOptions } from '../homeBox/householdParts';
import { type HomeBoxHere, useHomeBoxHere } from '../homeBoxApp/context';
import { EnergyProblems } from './EnergyProblems';
import { CheckPart } from './EnergySetupCheck';
import { EquipmentPart } from './EnergySetupEquipment';
import { FunctionsPart } from './EnergySetupFunctions';
import { LimitsPart } from './EnergySetupLimits';
import { EnergyChip, type EnergyPartProps, useEnergySetupPlace } from './energySetupParts';
import s from './HomeEnergySetup.module.css';

export function EnergySetupPage() {
  const here = useHomeBoxHere();
  const o = useHouseholdOptions();
  if (!here) return null;
  if (here.version && !homeEnergySetupSpoken(here.version))
    return <Navigate to={`${here.base}/energy` as never} replace />;
  return (
    <div className={h.scroll}>
      <div className={cx(h.page, s.page)} data-home-energy-setup="">
        <Setup key={here.box} here={here} o={o} />
      </div>
    </div>
  );
}

function Setup({ here, o }: { here: HomeBoxHere; o: HomeViewOptions }) {
  const w = homeEnergySetupWords(o.locale);
  const place = useEnergySetupPlace(here, o);
  const state = useHomeEnergySetup(place);
  const { setup, view } = state;
  return (
    <>
      <HomeLink target={{ kind: 'tab', tab: 'energy' }} className={h.back}>
        <Icon icon={ChevronLeft} size={16} />
        {w.back}
      </HomeLink>
      <h1 className={cx(h.title, h.titleSmall)}>{w.title}</h1>
      {view ? (
        <>
          <p className={s.lead}>{homeEnergySetupWords(o.locale, view.advice).intro}</p>
          {view.advice ? (
            <p className={s.later} data-home-energy-later="">
              {w.advice.later}
            </p>
          ) : null}
        </>
      ) : null}
      {place.role !== null && place.role !== 'owner' && place.role !== 'admin' ? (
        <p className={s.lead}>{w.askOwner}</p>
      ) : state.failed ? (
        <p className={s.lead} role="alert">
          {state.failed}{' '}
          <Button size="sm" onClick={() => void state.read.refetch()}>
            {w.again}
          </Button>
        </p>
      ) : setup && view ? (
        <Parts here={here} place={place} state={state} setup={setup} view={view} o={o} />
      ) : (
        <p className={s.lead} role="status">
          {w.loading}
        </p>
      )}
    </>
  );
}

/** Where the cursor goes for a place on the page: the field, else the unit, else the part's heading. */
function find(root: HTMLElement, place: EnergyPlace): HTMLElement | null {
  const at = (key: string) => root.querySelector<HTMLElement>(`[data-energy-at="${CSS.escape(key)}"]`);
  const field = place.field ? at(`${place.unit ?? 'limits'}:${place.field}`) : null;
  return field ?? (place.unit ? at(`${place.part}:${place.unit}`) : null) ?? at(place.part);
}

function Parts({
  here,
  place,
  state,
  setup,
  view,
  o,
}: {
  here: HomeBoxHere;
  place: HomeEnergySetupPlace;
  state: HomeEnergySetupState;
  setup: EnergySetup;
  view: EnergySetupView;
  o: HomeViewOptions;
}) {
  const w = homeEnergySetupWords(o.locale, view.advice);
  const navigate = useNavigate();
  const asked = (useSearch({ strict: false }) as { unit?: string }).unit;
  const root = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<EnergyPlace | null>(() =>
    asked ? { part: 'equipment', unit: asked, field: null } : null,
  );
  const [contract, setContract] = useState(false);
  const limits = useEnergyLimitsForm(state, setup, o);
  const { guided } = state;

  const go = (to: EnergyPlace) => {
    if (to.part === 'contract') return setContract(true);
    if (to.part === 'permissions') return void navigate({ to: `${here.base}/connectors` as never });
    state.show(to.part);
    setTarget({ ...to });
  };
  // The part and the unit open first; then the place exists to go to.
  useEffect(() => {
    if (!target || !root.current) return;
    const el = find(root.current, target);
    if (!el) return;
    el.scrollIntoView?.({ block: 'center' });
    const first = el.matches('h2, h3, [tabindex]')
      ? el
      : el.querySelector<HTMLElement>('input, select, button');
    first?.focus({ preventScroll: true });
  }, [target]);
  // Each step of a first setup starts at its own heading.
  const shown = useRef(guided);
  useEffect(() => {
    if (shown.current === guided) return;
    shown.current = guided;
    const el = root.current?.querySelector<HTMLElement>(`[data-energy-at="${guided ?? 'top'}"]`);
    el?.scrollIntoView?.({ block: 'start' });
    el?.focus({ preventScroll: true });
  }, [guided]);

  // The page says at a device itself what is wrong with it; the rest stands on top.
  const problems = useHomeEnergyNow(place).view?.problems.filter((p) => !p.atDevice) ?? [];
  const on = (part: EnergyPart) => guided !== null && guided !== part;
  const props = { place, state, setup, view, o, go };
  const top = <Top {...props} here={here} />;
  return (
    <div ref={root}>
      {problems.length ? (
        <div className={s.onPage} data-home-energy-problems="">
          <EnergyProblems problems={problems} place={place} o={o} />
        </div>
      ) : null}
      {guided ? null : top}
      <div className={s.parts}>
        <div hidden={on('equipment')}>
          <EquipmentPart {...props} target={target?.part === 'equipment' ? target.unit : null} />
        </div>
        <div hidden={on('limits')}>
          <LimitsPart {...props} form={limits} />
        </div>
        <div hidden={on('check')}>
          <CheckPart
            {...props}
            shown={guided === null || guided === 'check'}
            target={target?.part === 'check' ? target.unit : null}
          />
        </div>
        <div hidden={on('functions')}>
          <FunctionsPart {...props} />
        </div>
      </div>
      {guided === 'functions' ? top : null}
      {guided ? (
        <div className={s.steps}>
          {state.back ? (
            <Button className={cx(s.button)} onClick={state.back}>
              {w.previous}
            </Button>
          ) : null}
          <Button
            variant="primary"
            className={cx(s.button)}
            disabled={state.busy}
            onClick={() =>
              // What was filled in on this step is kept before the next one.
              guided === 'limits' && limits.changed ? limits.save(state.next) : state.next()
            }
          >
            {guided === 'functions' ? w.done : w.next}
          </Button>
          <span className={s.quiet} style={{ alignSelf: 'center' }}>
            {state.step} / {ENERGY_PARTS.length}
          </span>
        </div>
      ) : null}
      <EnergySettings
        open={contract}
        app={here.app}
        contract={{ here, today: homeDay(o) }}
        o={o}
        onClose={() => setContract(false)}
      />
    </div>
  );
}

/** The switch for all of it, and what Home does, what it only advises and what is next. */
function Top({ here, place, state, setup, view, o, go }: EnergyPartProps & { here: HomeBoxHere }) {
  const w = homeEnergySetupWords(o.locale, view.advice);
  const [asking, setAsking] = useState(false);
  const { does, advises, next } = view.glance;
  // What someone gets for setting it up: the advice as it is right now.
  const now = useHomeEnergyNow(place).view;
  const preview = now?.advice.slice(0, 3) ?? [];
  // Off isn't the whole story while something Home switched on wasn't seen off.
  const sub = (!setup.on && now?.problems.some((p) => p.stop) && now.sub) || view.state.sub;
  const { advice } = view;
  const problem = state.problem?.at === 'on' ? state.problem.text : null;
  return (
    <section className={h.card} style={{ marginTop: 20 }} data-home-energy-glance="">
      <div className={s.turn}>
        <span className={s.tx}>
          <b id="home-energy-on" tabIndex={-1} data-energy-at="top">
            {view.switch}
          </b>
          <small>{setup.rule ? w.byRule : sub}</small>
          {problem ? (
            <small className={s.warn} role="alert">
              {problem}
            </small>
          ) : null}
        </span>
        <EnergyChip text={view.state.word} tone={view.state.tone} />
        {setup.rule ? (
          <Link
            to={homeRulePath(here.base, setup.rule) as never}
            className={cx(h.btn, h.small, s.button)}
            data-home-energy-rule=""
          >
            {w.openRule}
          </Link>
        ) : view.owner ? (
          <Toggle
            aria-labelledby="home-energy-on"
            className={cx(advice && s.adviceSwitch)}
            checked={setup.on}
            disabled={state.busy}
            aria-busy={state.saving === 'on' || undefined}
            onCheckedChange={(v) => (v ? state.turn(true) : setAsking(true))}
            data-home-energy-on=""
          />
        ) : null}
      </div>
      <dl className={s.glance}>
        {does ? (
          <div data-energy-glance="does">
            <dt>
              <i className={cx(s.dot, does.names.length > 0 && s.isOk)} aria-hidden="true" />
              {w.glance.does}
            </dt>
            <dd className={cx(!does.names.length && s.none)}>
              {does.names.length ? does.names.join(', ') : does.none}
            </dd>
          </div>
        ) : null}
        {advice && setup.on ? (
          <div data-energy-glance="preview">
            <dt>
              <i className={s.dot} aria-hidden="true" />
              {w.preview}
            </dt>
            <dd>
              {preview.length ? (
                <ul className={s.preview}>
                  {preview.map((r) => (
                    <li key={r.key}>
                      {[r.title, r.detail].filter(Boolean).join(' · ')}
                      {r.why ? <small>{r.why}</small> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <span className={s.none}>{w.previewEmpty}</span>
              )}
            </dd>
          </div>
        ) : null}
        {advises.length ? (
          <div data-energy-glance="advises">
            <dt>
              <i className={s.dot} aria-hidden="true" />
              {w.glance.advises}
            </dt>
            <dd>
              {advises.join(', ')}
              <small>{w.glance.advisesSub}</small>
            </dd>
          </div>
        ) : null}
        <div className={cx(next && s.nextThing)} data-energy-glance="next">
          <dt>
            <i className={cx(s.dot, next ? s.isWarn : s.isOk)} aria-hidden="true" />
            {w.glance.next}
          </dt>
          <dd>
            {next ? (
              next.owners ? (
                <>
                  {next.text}
                  <small>{w.glance.ownerDoes}</small>
                </>
              ) : (
                <button type="button" className={s.link} onClick={() => go(next.place)}>
                  {next.text}
                </button>
              )
            ) : (
              w.glance.complete
            )}
          </dd>
        </div>
      </dl>
      <Modal open={asking} onOpenChange={setAsking}>
        <ModalTitle>{view.switch}</ModalTitle>
        <p className={s.confirm}>{w.turnOff}</p>
        <div className={s.acts}>
          <Button onClick={() => setAsking(false)}>{w.cancel}</Button>
          <Button
            variant="primary"
            disabled={state.busy}
            onClick={() => {
              setAsking(false);
              state.turn(false);
            }}
          >
            {w.turnOffNow}
          </Button>
        </div>
      </Modal>
    </section>
  );
}
