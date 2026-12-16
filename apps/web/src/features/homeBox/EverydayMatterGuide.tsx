/**
 * Under the Matter code on the web: how to add a device that only pairs over Bluetooth, with the person's phone first
 * (its own home app sets it up, then shares it with a new code the Home box takes over the network), and why a Thread
 * device needs a border router. It opens by itself when the Home box said the device only pairs over Bluetooth or
 * wasn't found.
 */
import {
  type EverydayPhone,
  everydayMatterGuideOpens,
  everydayMatterGuideView,
  everydayPhoneOf,
  type MatterCommissionProblem,
} from '@whombat/client/home-box-app';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Icon } from '../../components/Icon';
import { SegmentedControl } from '../../components/SegmentedControl';
import s from './Everyday.module.css';

export function EverydayMatterGuide({
  locale,
  problem,
}: {
  locale: string | null | undefined;
  problem: MatterCommissionProblem | null;
}) {
  const bodyId = useId();
  const [open, setOpen] = useState(() => everydayMatterGuideOpens(problem));
  const [phone, setPhone] = useState<EverydayPhone>(() =>
    everydayPhoneOf(typeof navigator === 'undefined' ? null : navigator.userAgent),
  );
  // A refusal that the guide answers opens it; the person closes it again themselves.
  useEffect(() => {
    if (everydayMatterGuideOpens(problem)) setOpen(true);
  }, [problem]);
  const view = everydayMatterGuideView({ phone, problem }, locale);
  return (
    <div className={s.guide} data-home-everyday-matter={open ? 'open' : 'closed'}>
      <button
        type="button"
        className={s.toggle}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon icon={open ? ChevronDown : ChevronRight} size={16} />
        {view.open}
      </button>
      {open ? (
        <div id={bodyId} className={s.guideBody}>
          <h3>{view.title}</h3>
          <p>{view.lead}</p>
          <SegmentedControl
            label={view.phone.label}
            size="sm"
            role="radiogroup"
            value={phone}
            onChange={setPhone}
            options={view.phone.choices.map((c) => ({ value: c.id, label: c.label }))}
          />
          <ol data-home-everyday-matter-steps={phone}>
            {view.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p>{view.codeLasts}</p>
          <div className={s.thread} data-home-everyday-thread={view.thread.notFound ? 'not_found' : ''}>
            <h4>{view.thread.title}</h4>
            <p>{view.thread.text}</p>
            <p>{view.thread.keep}</p>
            {view.thread.notFound ? <p role="status">{view.thread.notFound}</p> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
