/**
 * What is wrong with what Home does (`energy.now`), on the card and on the setup page, also while it is off: something
 * Home switched on and never saw stop may still be on then. The owner says here that they switched it off.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import { type EnergyNowProblem, fillWords, homeEnergySetupWords } from '@whombat/client/home-box-app';
import { type HomeEnergySetupPlace, useEnergySwitchedOff } from '@whombat/client/home-box-app/react';
import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import s from './HomeEnergySetup.module.css';

export function EnergyProblems({
  problems,
  place,
  o,
}: {
  problems: readonly EnergyNowProblem[];
  place: HomeEnergySetupPlace;
  o: HomeViewOptions;
}) {
  const stopped = useEnergySwitchedOff(place);
  return problems.map((p) => (
    <div key={p.key} className={s.problem} role="alert">
      <Icon icon={TriangleAlert} size={17} />
      <span>{p.text}</span>
      {p.stop && stopped.may ? <SwitchedOff stop={p.stop} stopped={stopped} o={o} /> : null}
    </div>
  ));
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
