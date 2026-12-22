/**
 * “What Home does now” on the Energy tab (Home API 2.56): what Home does by itself and why, apart from what it would
 * do where it only gives advice, the main fuse, and for who may set it up the one thing that is missing. A home where
 * it is off shows the household nothing.
 */
import { Link } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type EnergyDoingRow,
  type EnergyNowView,
  fillWords,
  homeEnergySetupSpoken,
  homeEnergySetupWords,
} from '@whombat/client/home-box-app';
import { useEnergySwitchedOff, useHomeEnergyNow } from '@whombat/client/home-box-app/react';
import { ChevronRight, TriangleAlert, Zap } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import h from '../homeBox/HomeSection.module.css';
import { HomeLink } from '../homeBox/homeParts';
import { useHomeBoxHere } from '../homeBoxApp/context';
import { type ChargerOpen, HomeChargerModal } from '../homeCharger/ChargerModal';
import { useChargerPlace } from '../homeCharger/chargerParts';
import { EnergyChip, useEnergySetupPlace } from './energySetupParts';
import s from './HomeEnergySetup.module.css';

const ROWS = 4;
const EARLIER = 3;

export function EnergyNowCard({ o }: { o: HomeViewOptions }) {
  const here = useHomeBoxHere();
  if (!here || !homeEnergySetupSpoken(here.version)) return null;
  return <Card key={here.box} o={o} />;
}

function Card({ o }: { o: HomeViewOptions }) {
  const here = useHomeBoxHere();
  const place = useEnergySetupPlace(here, o);
  const state = useHomeEnergyNow(place);
  const chargers = useChargerPlace(here, o, !!here?.role);
  const [charger, setCharger] = useState<ChargerOpen | null>(null);
  const [all, setAll] = useState(false);
  const stopped = useEnergySwitchedOff(place);
  // The words follow what goes on; before anything is set up they promise nothing.
  const w = homeEnergySetupWords(
    o.locale,
    state.view?.onlyAdvice || (state.now?.state === 'off' && state.advice),
  );
  const { view, now, manages, owner, fresh, next } = state;
  if (state.failed)
    return (
      <section className={cx(h.card, s.card)} data-home-energy-now="failed">
        <p className={s.text} style={{ paddingTop: 16 }} role="alert">
          {state.failed}
        </p>
      </section>
    );
  if (!view || !now || !here) return null;
  const off = now.state === 'off';
  const setupPath = `${here.base}/energy/setup`;
  const head = (
    <div className={h.ch}>
      <span className={h.ic} aria-hidden="true">
        <Icon icon={Zap} size={18} />
      </span>
      <div className={h.chText}>
        <h3>{off && fresh ? w.title : w.now.title}</h3>
      </div>
      <div className={h.chEnd}>
        <EnergyChip text={view.state.word} tone={view.state.tone} />
      </div>
    </div>
  );
  if (off)
    return (
      <section className={cx(h.card, s.card)} data-home-energy-now="off">
        {head}
        <p className={s.text}>
          {fresh ? w.intro : w.stateSub.off}
          {fresh && state.advice ? ` ${w.advice.later}` : null}
        </p>
        <div className={s.foot}>
          <span className={s.tx}>
            <small>{owner ? (fresh ? w.startSub : null) : w.askOwner}</small>
          </span>
          <SetupLink to={setupPath} primary={owner && fresh} label={owner && fresh ? w.start : w.open} />
        </div>
      </section>
    );
  const more = view.live.length + view.advice.length > ROWS || view.earlier.length > EARLIER;
  const live = all ? view.live : view.live.slice(0, ROWS);
  const advice = all ? view.advice : view.advice.slice(0, Math.max(1, ROWS - live.length));
  return (
    <section className={cx(h.card, s.card)} data-home-energy-now={now.state}>
      {head}
      {view.problems.map((p) => (
        <div key={p.key} className={s.problem} role="alert">
          <Icon icon={TriangleAlert} size={17} />
          <span>{p.text}</span>
          {p.stop && stopped.may ? <SwitchedOff stop={p.stop} stopped={stopped} o={o} /> : null}
        </div>
      ))}
      {view.sub && view.problems.length === 0 ? <p className={s.text}>{view.sub}</p> : null}
      {live.length ? (
        <ul className={s.rows} data-home-energy-live="">
          {live.map((r) => (
            <Doing key={r.key} row={r} onCharger={(device) => setCharger({ device })} />
          ))}
        </ul>
      ) : null}
      {advice.length ? (
        <div className={s.advised} data-home-energy-advice="">
          <p>{w.now.rehearsal}</p>
          <ul className={s.rows}>
            {advice.map((r) => (
              <Doing key={r.key} row={r} onCharger={(device) => setCharger({ device })} />
            ))}
          </ul>
        </div>
      ) : null}
      {view.nothing ? <p className={s.text}>{w.now.nothing}</p> : null}
      <Fuse view={view} title={w.now.fuse} />
      {view.earlier.length ? (
        <div className={s.earlier}>
          <h4>{w.now.earlier}</h4>
          <ul>
            {(all ? view.earlier : view.earlier.slice(0, EARLIER)).map((r) => (
              <li key={r.key}>
                <time>{r.time}</time>
                <span>{r.text}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {more ? (
        <div className={s.inRow}>
          <button type="button" className={s.link} aria-expanded={all} onClick={() => setAll((v) => !v)}>
            {all
              ? w.fewer
              : w.more(
                  view.live.length +
                    view.advice.length -
                    live.length -
                    advice.length +
                    Math.max(0, view.earlier.length - EARLIER),
                )}
          </button>
        </div>
      ) : null}
      {manages ? (
        <div className={s.foot}>
          <span className={s.tx}>
            {next ? (
              <>
                <small>{w.glance.next}</small>
                <b>{next.text}</b>
              </>
            ) : null}
          </span>
          <SetupLink to={setupPath} primary={false} label={w.open} />
        </div>
      ) : null}
      <HomeChargerModal place={chargers} opened={charger} onClose={() => setCharger(null)} />
    </section>
  );
}

/** The owner's word that they switched it off themselves, asked once: Home then stops trying. */
function SwitchedOff({
  stop,
  stopped,
  o,
}: {
  stop: { device: string; name: string };
  stopped: ReturnType<typeof useEnergySwitchedOff>;
  o: HomeViewOptions;
}) {
  const w = homeEnergySetupWords(o.locale);
  const [asking, setAsking] = useState(false);
  const { button, ask } = w.now.switchedOff;
  const problem = stopped.problem?.device === stop.device ? stopped.problem.text : null;
  return (
    <span className={s.stop} data-home-energy-stop={stop.device}>
      <Button
        className={cx(s.button)}
        disabled={stopped.busy !== null}
        aria-busy={stopped.busy === stop.device || undefined}
        onClick={() => setAsking(true)}
      >
        {button}
      </Button>
      {problem ? <span>{problem}</span> : null}
      <Modal open={asking} onOpenChange={setAsking}>
        <ModalTitle>{stop.name}</ModalTitle>
        <p className={s.confirm}>{fillWords(ask, { name: stop.name })}</p>
        <div className={s.acts}>
          <Button className={cx(s.button)} onClick={() => setAsking(false)}>
            {w.cancel}
          </Button>
          <Button
            variant="primary"
            className={cx(s.button)}
            onClick={() => {
              setAsking(false);
              stopped.say(stop);
            }}
          >
            {button}
          </Button>
        </div>
      </Modal>
    </span>
  );
}

function SetupLink({ to, primary, label }: { to: string; primary: boolean; label: string }) {
  return (
    <Link
      to={to as never}
      className={cx(h.btn, s.button)}
      data-home-energy-setup-open=""
      {...(primary && {
        style: { background: 'var(--btn)', borderColor: 'var(--btn)', color: 'var(--btnfg)' },
      })}
    >
      {label}
    </Link>
  );
}

function Doing({ row, onCharger }: { row: EnergyDoingRow; onCharger: (device: string) => void }) {
  const { device } = row;
  const inside = (
    <>
      <i
        className={cx(s.dot, row.tone === 'ok' && s.isOk, row.tone === 'warn' && s.isWarn)}
        aria-hidden="true"
      />
      <span className={s.tx}>
        <b>{row.title}</b>
        {row.why ? <small>{row.why}</small> : null}
      </span>
      {row.detail ? <span className={s.end}>{row.detail}</span> : null}
      {device ? <Icon icon={ChevronRight} size={17} /> : null}
    </>
  );
  return (
    <li>
      {device && row.charger ? (
        <button type="button" className={s.row} aria-haspopup="dialog" onClick={() => onCharger(device)}>
          {inside}
        </button>
      ) : device ? (
        <HomeLink target={{ kind: 'device', device }} className={s.row}>
          {inside}
        </HomeLink>
      ) : (
        <div className={s.row}>{inside}</div>
      )}
    </li>
  );
}

function Fuse({ view, title }: { view: EnergyNowView; title: string }) {
  const { fuse } = view;
  if (!fuse) return null;
  return (
    <div className={s.fuse} data-home-energy-fuse={fuse.tone}>
      <p>
        <b>{title}</b> · <span className={fuse.tone === 'warn' ? s.warn : undefined}>{fuse.word}</span>
      </p>
      {fuse.phases.map((p) => (
        <div key={p.line} className={s.phase}>
          <span>{p.text}</span>
          <div className={s.bar} aria-hidden="true">
            <i className={cx(p.tone === 'warn' && s.isWarn)} style={{ width: `${p.share}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}
