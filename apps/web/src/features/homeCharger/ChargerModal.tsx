/**
 * The charger's modal, a sheet from the bottom on a phone: the drawing with the wires to where the power comes from,
 * then this charge, the plan and the past months. It reads the same charger as the card, so both move together.
 */
import {
  type ChargerMode,
  type ChargerSource,
  type ChargerTab,
  type ChargerView,
  chargerAmountStep,
  chargerAmps,
  chargerModeSays,
  chargerNoPower,
  chargerPowerChart,
  chargerProgress,
  chargerReadyStep,
  homeChargerWords,
} from '@whombat/client/home-box-app';
import {
  type HomeChargerPlace,
  type HomeChargerState,
  useChargerHistory,
  useChargerPlan,
  useHomeCharger,
} from '@whombat/client/home-box-app/react';
import {
  BatteryMedium,
  Check,
  ChevronLeft,
  ChevronRight,
  type LucideIcon,
  Minus,
  Plus,
  Sun,
  TriangleAlert,
  UtilityPole,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { type CSSProperties, type ReactNode, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalClose, ModalTitle } from '../../components/Modal';
import { SegmentedControl } from '../../components/SegmentedControl';
import { Tabs } from '../../components/Tabs';
import { HomeLink } from '../homeBox/homeParts';
import { DashSlider } from '../homeDashboards/dashParts';
import { ChargerOffer } from '../homeEnergy/ChargerOffer';
import { Keys, PriceBars, StackBars } from './ChargerCharts';
import { SceneCard, SceneWide } from './ChargerScene';
import { ChargerTile, ChipOf, ChoiceNote, Facts, Lead, Modes } from './chargerParts';
import s from './HomeCharger.module.css';

/** Where the modal opens: by itself on what matters now, or on the plan with Cheapest already in mind. */
export interface ChargerOpen {
  /** Which of the home's chargers; the first one without it. */
  device?: string;
  tab?: ChargerTab;
  choosing?: boolean;
}

export function HomeChargerModal({
  place,
  opened,
  onClose,
}: {
  place: HomeChargerPlace;
  opened: ChargerOpen | null;
  onClose: () => void;
}) {
  return (
    <Modal
      open={opened !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      width="lg"
      padded={false}
      className={cx(s.modal)}
    >
      {opened ? <Inside place={place} opened={opened} onClose={onClose} /> : null}
    </Modal>
  );
}

function Inside({
  place,
  opened,
  onClose,
}: {
  place: HomeChargerPlace;
  opened: ChargerOpen;
  onClose: () => void;
}) {
  const w = homeChargerWords(place.o.locale);
  const id = useId();
  const [device, setDevice] = useState<string | null>(opened.device ?? null);
  const [picked, setPicked] = useState<ChargerTab | null>(opened.tab ?? null);
  const [choosing, setChoosing] = useState(opened.choosing === true);
  // What the modal opened on stays, though the charger may move on meanwhile.
  const [first, setFirst] = useState<ChargerTab | null>(null);
  const state = useHomeCharger(place, device);
  const { view, charger, chargers } = state;
  if (view && first === null) setFirst(view.tab);

  const head = (
    <header className={s.head}>
      {view ? <ChargerTile view={view} /> : null}
      <div className={s.names}>
        <ModalTitle>{view?.name ?? w.loading}</ModalTitle>
        {view?.room ? <small>{view.room}</small> : null}
      </div>
      <span className={s.end}>
        {view ? <ChipOf chip={view.chip} /> : null}
        <ModalClose className={s.close} aria-label={w.close}>
          <Icon icon={X} size={18} />
        </ModalClose>
      </span>
    </header>
  );
  if (!view || !charger)
    return (
      <>
        <span className={s.grab} aria-hidden="true" />
        {head}
        <p className={s.quiet} role={state.failed ? 'alert' : 'status'}>
          {state.failed ?? w.loading}
        </p>
      </>
    );
  const wanted = picked ?? first ?? view.tab;
  const tab = view.tabs.some((t) => t.tab === wanted) ? wanted : view.tab;
  const { note } = view;
  return (
    <>
      <span className={s.grab} aria-hidden="true" />
      {head}
      <div className={s.scroll} data-home-charger-modal={view.stage}>
        {chargers.length > 1 ? (
          <SegmentedControl
            variant="soft"
            role="radiogroup"
            label={w.chargers}
            className={s.which}
            options={chargers.map((c) => ({ value: c.device, label: c.name }))}
            value={charger.device}
            onChange={(next) => {
              setDevice(next === chargers[0]?.device ? null : next);
              setPicked(null);
              setFirst(null);
              setChoosing(false);
              state.forget();
            }}
          />
        ) : null}
        {view.sources.length > 0 ? (
          <Hero view={view} title={w.source.title} />
        ) : (
          <div className={cx(s.bay, s.plain)}>
            <Lead lead={view.lead} />
            <SceneCard scene={view.scene} className={s.scene} />
          </div>
        )}
        <Facts facts={view.facts} className={s.four} />
        <Shares sources={view.sources} />
        {note ? (
          <p className={cx(s.note, note.tone === 'bad' && s.noteBad)}>
            <Icon icon={note.tone === 'bad' ? TriangleAlert : WifiOff} size={18} />
            <span>{note.text}</span>
          </p>
        ) : null}
        <Tabs
          tabs={view.tabs.map((t) => ({ key: t.tab, label: t.label }))}
          value={tab}
          onChange={setPicked}
          label={view.name}
          idPrefix={`${id}-tab`}
          panelId={`${id}-panel`}
          className={s.tabs}
          {...(s.tab && { tabClassName: s.tab })}
        />
        <div
          className={s.panel}
          role="tabpanel"
          id={`${id}-panel`}
          aria-labelledby={`${id}-tab-${tab}`}
          key={charger.device}
        >
          {tab === 'charge' ? <ThisCharge state={state} view={view} /> : null}
          {tab === 'plan' ? (
            <Plan place={place} state={state} view={view} choosing={choosing} setChoosing={setChoosing} />
          ) : null}
          {tab === 'history' ? <History place={place} state={state} /> : null}
        </div>
        {/* Without hours to plan there is no Plan tab, where why Home doesn't steer the charger stands otherwise. */}
        {view.choice.blocked && !view.tabs.some((t) => t.tab === 'plan') ? (
          <div className={s.panel}>
            <section>
              <p className={s.only}>{view.choice.blocked}</p>
              <ChargerOffer charger={charger} o={place.o} />
            </section>
          </div>
        ) : null}
      </div>
      {/* The page behind is another one: the modal goes with the click. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the link inside is what someone presses */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: a key on the link arrives here as its click */}
      <div className={s.foot} onClick={onClose}>
        <HomeLink target={{ kind: 'device', device: charger.device }}>
          {w.device.replace('{name}', view.name)}
          <Icon icon={ChevronRight} size={18} />
        </HomeLink>
      </div>
    </>
  );
}

/* Where the power comes from --------------------------------------------------------------------------------------- */

const SOURCE_ICONS: Record<ChargerSource['key'], LucideIcon> = {
  sun: Sun,
  battery: BatteryMedium,
  grid: UtilityPole,
};

function Hero({ view, title }: { view: ChargerView; title: string }) {
  return (
    <div className={s.hero}>
      <Lead lead={view.lead} />
      <SceneWide scene={view.scene} sources={view.sources} className={cx(s.scene, s.wide)} />
      <SceneCard scene={view.scene} className={cx(s.scene, s.slim)} />
      <ul className={s.sources} aria-label={title} style={{ '--n': view.sources.length } as CSSProperties}>
        {view.sources.map((r) => (
          <li
            key={r.key}
            className={cx(r.on && s.on)}
            style={{ '--c': `var(--${r.paint})` } as CSSProperties}
          >
            <span className={s.round} aria-hidden="true">
              <Icon icon={SOURCE_ICONS[r.key]} size={18} />
            </span>
            <span>
              <b>
                {r.figure}
                {r.unit ? <small>{r.unit}</small> : null}
              </b>
              <span>{r.label}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Where the modal is too narrow for the wires: the same shares as one bar. */
function Shares({ sources }: { sources: readonly ChargerSource[] }) {
  const on = sources.filter((r) => r.on);
  if (on.length === 0) return null;
  return (
    <div className={s.shares}>
      <div aria-hidden="true">
        {on.map((r) => (
          <i key={r.key} style={{ flexGrow: r.watts, background: `var(--${r.paint})` }} />
        ))}
      </div>
      <p>
        {on.map((r) => (
          <span key={r.key}>
            <i style={{ background: `var(--${r.paint})` }} />
            {r.name}
            <b>
              {r.figure} {r.unit}
            </b>
          </span>
        ))}
      </p>
    </div>
  );
}

/* This charge ----------------------------------------------------------------------------------------------------- */

function RowHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className={s.rowHead}>
      <span className={s.rowTitle}>{title}</span>
      {children}
    </div>
  );
}

function ThisCharge({ state, view }: { state: HomeChargerState; view: ChargerView }) {
  const { charger, o } = state;
  if (!charger) return null;
  const chart = chargerPowerChart(charger, o);
  const goal = chargerProgress(charger.plan, o.locale);
  const none = chart
    ? null
    : chargerNoPower(charger, view.stage === 'plan' ? (charger.plan?.hours[0]?.start ?? null) : null, o);
  return (
    <>
      {view.problem ? (
        <section>
          <RowHead title={view.problem.title} />
          <ol className={s.steps}>
            {view.problem.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </section>
      ) : null}
      {goal ? (
        <section>
          <RowHead title={goal.title}>
            <b>{goal.spoken}</b>
          </RowHead>
          <div className={s.goal} aria-hidden="true">
            <i style={{ width: `${goal.share}%` }} />
          </div>
        </section>
      ) : null}
      {chart ? (
        <section>
          <RowHead title={chart.title}>
            <Keys keys={chart.keys} />
          </RowHead>
          <StackBars {...chart} height={132} thin />
        </section>
      ) : view.stage === 'problem' ? null : (
        <div className={s.empty}>
          <Icon icon={Zap} size={24} />
          <b>{none?.title}</b>
          <span>{none?.line}</span>
        </div>
      )}
    </>
  );
}

/* Plan ------------------------------------------------------------------------------------------------------------ */

function Stepper({
  label,
  value,
  unit = null,
  sub,
  less,
  more,
  onLess,
  onMore,
}: {
  label: string;
  value: string;
  unit?: string | null;
  sub: string | null;
  less: string;
  more: string;
  onLess: (() => void) | null;
  onMore: (() => void) | null;
}) {
  const id = useId();
  return (
    <div className={s.step}>
      <span className={s.label} id={id}>
        {label}
      </span>
      {/* biome-ignore lint/a11y/useSemanticElements: two buttons around a figure, not a form */}
      <div className={s.stepper} role="group" aria-labelledby={id}>
        <button
          type="button"
          aria-label={`${label}: ${less}`}
          disabled={!onLess}
          onClick={onLess ?? undefined}
        >
          <Icon icon={Minus} size={18} />
        </button>
        <span className={s.stepFig} aria-live="polite">
          {value}
          {unit ? <small>{unit}</small> : null}
        </span>
        <button
          type="button"
          aria-label={`${label}: ${more}`}
          disabled={!onMore}
          onClick={onMore ?? undefined}
        >
          <Icon icon={Plus} size={18} />
        </button>
      </div>
      {sub ? <small>{sub}</small> : null}
    </div>
  );
}

function Plan({
  place,
  state,
  view,
  choosing,
  setChoosing,
}: {
  place: HomeChargerPlace;
  state: HomeChargerState;
  view: ChargerView;
  choosing: boolean;
  setChoosing: (on: boolean) => void;
}) {
  const w = homeChargerWords(place.o.locale);
  const { charger, may, busy, pressed } = state;
  const plan = useChargerPlan(place, state, true);
  if (!charger) return null;
  const { choice } = view;
  const mode = choosing ? 'cheapest' : choice.mode;
  const editing = plan.advice || mode === 'cheapest';
  const pick = (next: ChargerMode) => {
    state.forget();
    if (next === choice.mode) {
      setChoosing(false);
      plan.drop();
    } else if (next === 'cheapest' && !charger.control.goal) setChoosing(true);
    else {
      setChoosing(false);
      state.choose({ mode: next });
    }
  };
  const { goal, words } = plan;
  const less = chargerAmountStep(goal.kWh, -1);
  const more = chargerAmountStep(goal.kWh, 1);
  const current = charger.control.current;
  const still = !plan.advice && !may;
  return (
    <>
      <section>
        <span className={cx(s.label, s.over)}>{view.stage === 'nocar' ? w.next : w.how}</span>
        <Modes choice={choice} state={state} marked={choosing ? 'cheapest' : null} onPick={pick} />
        {mode && !choice.only ? (
          <p className={s.says}>{chargerModeSays(charger, mode, place.o.locale)}</p>
        ) : null}
        <ChoiceNote wait={choosing ? null : choice.wait} error={state.error} />
        <ChargerOffer charger={charger} o={place.o} />
      </section>
      {editing ? (
        <section>
          {plan.advice ? (
            <div className={s.adviceHead}>
              <RowHead title={w.plan.adviceTitle} />
              <p className={s.small}>{w.plan.adviceSub}</p>
            </div>
          ) : null}
          <div className={s.plan}>
            <div className={s.pair}>
              <Stepper
                label={w.plan.readyBy}
                value={words.readyBy}
                sub={words.day}
                less={w.plan.earlier}
                more={w.plan.later}
                onLess={still ? null : () => plan.set({ readyBy: chargerReadyStep(goal.readyBy, -1) })}
                onMore={still ? null : () => plan.set({ readyBy: chargerReadyStep(goal.readyBy, 1) })}
              />
              <Stepper
                label={w.plan.amount}
                value={words.amount.figure}
                unit={words.amount.unit}
                sub={words.amountSub}
                less={w.plan.less}
                more={w.plan.more}
                onLess={still || less === null ? null : () => plan.set({ kWh: less })}
                onMore={still || more === null ? null : () => plan.set({ kWh: more })}
              />
            </div>
            <div className={s.hours}>
              {plan.chart ? <PriceBars chart={plan.chart} /> : null}
              {words.sum ? (
                <p className={cx(s.sum, words.sum.tone === 'warn' && s.sumWarn)} role="status">
                  {words.sum.tone === 'plain' ? null : (
                    <Icon icon={words.sum.tone === 'warn' ? TriangleAlert : Check} size={18} />
                  )}
                  <span>{words.sum.text}</span>
                </p>
              ) : null}
              {!plan.advice && plan.changed ? (
                <Button
                  variant="primary"
                  className={s.use}
                  disabled={!may || busy}
                  onClick={() => {
                    plan.use();
                    setChoosing(false);
                  }}
                >
                  {pressed.mode === 'cheapest' ? <span className={s.spin} aria-hidden="true" /> : null}
                  {choice.mode === 'cheapest' ? w.plan.use : w.plan.start}
                </Button>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}
      {current && current.max > current.min && (mode === 'cheapest' || mode === 'now') ? (
        <section className={s.current}>
          <RowHead title={w.plan.current}>
            <b>{chargerAmps(pressed.amps ?? current.amps, place.o.locale)}</b>
          </RowHead>
          <DashSlider
            value={current.amps}
            {...(pressed.amps !== null && { dimming: { level: pressed.amps, waiting: true, group: null } })}
            min={Math.ceil(current.min)}
            max={Math.floor(current.max)}
            lit={false}
            disabled={!may}
            label={w.plan.current}
            valueText={(v) => chargerAmps(v, place.o.locale)}
            onSet={(amps) => state.choose({ amps })}
          />
          <div className={s.ends} aria-hidden="true">
            <span>{w.plan.slower}</span>
            <span>{w.plan.faster}</span>
          </div>
        </section>
      ) : null}
    </>
  );
}

/* History --------------------------------------------------------------------------------------------------------- */

const ROWS = 5;

function History({ place, state }: { place: HomeChargerPlace; state: HomeChargerState }) {
  const w = homeChargerWords(place.o.locale).history;
  const { view, error, turning, show, read } = useChargerHistory(place, state, true);
  const [all, setAll] = useState<string | null>(null);
  if (!view)
    return (
      <p className={s.quiet} role={error ? 'alert' : 'status'}>
        {error ?? w.loading}
        {error ? (
          <Button size="sm" onClick={() => void read.refetch()}>
            {homeChargerWords(place.o.locale).retry}
          </Button>
        ) : null}
      </p>
    );
  const rows = all === view.title ? view.rows : view.rows.slice(0, ROWS);
  return (
    <div className={cx(s.month, turning && s.turning)} aria-busy={turning || undefined}>
      <div className={s.monthHead}>
        <button
          type="button"
          aria-label={w.previous}
          disabled={!view.previous}
          onClick={() => show(view.previous)}
        >
          <Icon icon={ChevronLeft} size={18} />
        </button>
        <h3 aria-live="polite">{view.title}</h3>
        <button type="button" aria-label={w.next} disabled={!view.next} onClick={() => show(view.next)}>
          <Icon icon={ChevronRight} size={18} />
        </button>
        <Keys keys={view.keys} />
      </div>
      {view.empty ? (
        <p className={s.small}>{view.empty}</p>
      ) : (
        <>
          <div className={s.trio} style={{ '--n': view.tiles.length } as CSSProperties}>
            {view.tiles.map((t) => (
              <div key={t.key}>
                <span className={s.label}>{t.label}</span>
                <b>
                  {t.figure}
                  {t.unit ? <small>{t.unit}</small> : null}
                </b>
              </div>
            ))}
          </div>
          <StackBars {...view} height={104} />
        </>
      )}
      {rows.length > 0 ? (
        <ul className={s.rows} aria-label={w.list}>
          {rows.map((r) => (
            <li key={r.key}>
              <span>
                <b>{r.day}</b>
                <small>{r.span}</small>
              </span>
              <span>{r.kWh}</span>
              {r.cost ? <span className={s.euro}>{r.cost}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {view.rows.length > rows.length ? (
        <Button size="sm" className={s.use} onClick={() => setAll(view.title)}>
          {w.all(view.rows.length - rows.length)}
        </Button>
      ) : null}
      {view.note ? <p className={s.small}>{view.note}</p> : null}
    </div>
  );
}
