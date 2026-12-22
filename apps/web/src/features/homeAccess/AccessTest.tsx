/**
 * The guided test of a gate, garage door or lock on the web, for the owner standing at it: each contact is seen saying
 * both, then Home does it once and the owner says what it did. One step at a time; leaving it ends the test.
 */
import { accessKindDriven, accessTestView, fillWords, homeAccessWords } from '@whombat/client/home-box-app';
import {
  type AccessSetupState,
  type HomeAccessPlace,
  useAccessTest,
} from '@whombat/client/home-box-app/react';
import { Check, Hourglass, TriangleAlert } from 'lucide-react';
import { Icon } from '../../components/Icon';
import { Button, Notice, Sheet } from '../homeBox/householdParts';
import s from './HomeAccess.module.css';

export function AccessTestSheet({
  place,
  state,
  device,
  onClose,
  onRights,
}: {
  place: HomeAccessPlace;
  state: AccessSetupState;
  device: string;
  onClose: () => void;
  onRights: () => void;
}) {
  const { o } = place;
  const w = homeAccessWords(o.locale);
  const wt = w.testing;
  const t = useAccessTest(place, state, device);
  const setup = t.row?.setup;
  if (!setup || !state.answer) return null;
  const { name, kind } = setup;
  const live = accessKindDriven(state.answer.drives, kind);
  const view = t.testing ? accessTestView(t.testing, setup, live, o) : null;
  const title = fillWords(wt.title, { name });
  const now = view?.now;
  return (
    <Sheet
      open
      onClose={onClose}
      title={title}
      step={now?.text ?? (t.done ? 'done' : 'start')}
      data="access-test"
      actions={
        t.done ? (
          <>
            <Button onClick={onClose}>{w.act.done}</Button>
            <Button primary onClick={onRights}>
              {wt.rightsNext}
            </Button>
          </>
        ) : !view ? (
          <>
            <Button onClick={onClose}>{w.act.cancel}</Button>
            <Button primary onClick={t.start} disabled={t.busy}>
              {wt.start}
            </Button>
          </>
        ) : now?.step === 'finish' ? (
          <>
            <Button onClick={onClose}>{w.act.cancel}</Button>
            <Button primary onClick={t.finish} disabled={t.busy}>
              {wt.finish}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>{now?.step === 'no_press' ? wt.close : w.act.cancel}</Button>
        )
      }
    >
      {!live ? (
        <Notice icon={Hourglass} data="access-not-driven">
          {w.line.rehearsal}
        </Notice>
      ) : null}
      {t.done ? <p className={s.step}>{fillWords(wt.passed, { name })}</p> : null}
      {!view && !t.done ? <p className={s.step}>{wt.intro}</p> : null}
      {view ? (
        <>
          {view.seen.length ? (
            <ul className={s.seen}>
              {view.seen.map((x) => (
                <li key={x.key}>
                  <Icon icon={Check} size={17} />
                  <span>{x.text}</span>
                  <small>{wt.seen}</small>
                </li>
              ))}
            </ul>
          ) : null}
          <p className={s.step} aria-live="polite" data-access-step={now?.step}>
            {now?.text}
          </p>
          {now?.step === 'see' ? (
            <>
              <p className={s.waiting}>{wt.waiting}</p>
              {now.flip ? (
                <button
                  type="button"
                  className={s.link}
                  disabled={t.busy}
                  onClick={() => now.flip && void t.flip(now.flip)}
                >
                  {wt.wrongWay}
                </button>
              ) : null}
            </>
          ) : null}
          {now?.step === 'press' ? (
            <div className={`${s.buttons} ${s.wide}`}>
              {now.actions.map((x) => (
                <button
                  key={x.action}
                  type="button"
                  className={`${s.button} ${s.primary}`}
                  disabled={t.busy}
                  data-access-test-press={x.action}
                  onClick={() => t.press(x.action)}
                >
                  {x.label}
                </button>
              ))}
            </div>
          ) : null}
          {now?.step === 'saw' ? (
            <div className={`${s.buttons} ${s.wide}`}>
              {now.answers.map((x) => (
                <button
                  key={x.saw}
                  type="button"
                  className={s.button}
                  disabled={t.busy}
                  data-access-saw={x.saw}
                  onClick={() => t.moved(x.saw)}
                >
                  {x.label}
                </button>
              ))}
            </div>
          ) : null}
          {view.disagrees ? <p className={`${s.note} ${s.warn}`}>{view.disagrees}</p> : null}
          {view.travel ? <p className={s.note}>{view.travel}</p> : null}
        </>
      ) : null}
      {t.problem ? (
        <p className={s.problem} role="alert" data-access-problem="">
          <Icon icon={TriangleAlert} size={16} />
          {t.problem}
        </p>
      ) : null}
    </Sheet>
  );
}
