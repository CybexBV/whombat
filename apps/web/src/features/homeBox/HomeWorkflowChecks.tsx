/**
 * The checks on the real equipment and the steps to real use on the web (Home API 2.57 climate, 2.58 water). A check is
 * walked through one step at a time while Home only watches: the person moves the equipment, and no button here does. What
 * stands between the rehearsal and real use is listed by who can clear it; while Whombat hasn't released it the page
 * says that nobody in a home can, and draws no switch. Everything words and decides comes from `workflowsChecks.ts`.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type HomeWorkflowCheckRowView,
  type HomeWorkflowNames,
  type HomeWorkflowReadyWords,
  type HomeWorkflowSensorRoles,
  type HomeWorkflowsAccess,
  type HomeWorkflowsWords,
  homeAppErrorText,
  homeWorkflowCheckBegin,
  homeWorkflowCheckFinishInput,
  homeWorkflowCheckSheet,
  homeWorkflowCheckStepInput,
  homeWorkflowChecksView,
  homeWorkflowGoLiveInput,
  homeWorkflowLiveView,
  homeWorkflowRehearseInput,
  homeWorkflowRequest,
  type WorkflowReadyKind,
} from '@whombat/client/home-box-app';
import {
  useHomeWorkflowCheck,
  useHomeWorkflowChecks,
  useHomeWorkflowLive,
  useHomeWorkflowReport,
} from '@whombat/client/home-box-app/react';
import {
  Check,
  CircleAlert,
  CircleCheck,
  CircleDot,
  Eye,
  RefreshCw,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import type { HomeWorkflowsPlace } from './HomeWorkflows';
import f from './HomeWorkflows.module.css';
import { readyTone } from './HomeWorkflowsReady';
import s from './Household.module.css';
import { Button, Card, Notice, Row, Sheet, Tag } from './householdParts';

interface Shared {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  kind: WorkflowReadyKind;
  place: HomeWorkflowsPlace;
  access: HomeWorkflowsAccess;
  names: HomeWorkflowNames;
  say: (text: string) => void;
  o: HomeViewOptions;
}

/** Gives the browser a text to keep as a file. */
function keepFile(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/* The checks ------------------------------------------------------------------------------------------------------ */

export function WorkflowChecks({
  w,
  r,
  kind,
  place,
  access,
  names,
  roles,
  say,
  o,
}: Shared & { roles: HomeWorkflowSensorRoles }) {
  const c = r.checks;
  const shown = access.view === 'shown';
  const list = useHomeWorkflowChecks(place.app, kind, shown && place.connected);
  const check = useHomeWorkflowCheck(place.app, kind, {
    box: place.box,
    session: place.session,
    enabled: shown && place.connected,
  });
  const report = useHomeWorkflowReport(place.app, kind);
  const view = useMemo(
    () => homeWorkflowChecksView(list.pages, kind, access, names, roles, list.now, o),
    [list.pages, kind, access, names, roles, list.now, o],
  );
  const note = check.note;
  const outcome =
    note.status === 'saved'
      ? c.saved[note.verdict]
      : note.status === 'lost'
        ? c.lost
        : note.status === 'refused'
          ? c.refused[note.why]
          : note.status === 'failed'
            ? homeAppErrorText(note.error, o)
            : null;
  useEffect(() => {
    if (outcome) say(outcome);
  }, [outcome, say]);
  const start = (row: HomeWorkflowCheckRowView) => {
    if (row.state === 'open' && view?.open) return void check.resume(view.open);
    const input = homeWorkflowCheckBegin(kind, row.row, view?.revision ?? 0, homeWorkflowRequest());
    if (input) void check.send(input);
  };
  const admin = shown && access.role !== 'member' && access.local && access.connected;
  return (
    <Card
      title={c.title}
      extra={view?.progress ? <Tag>{view.progress}</Tag> : null}
      className={f.cardGap}
      data="workflows-checks"
    >
      <p>{c.lead}</p>
      {!check.walk && outcome ? (
        <Notice
          icon={note.status === 'saved' ? CircleCheck : CircleAlert}
          role={note.status === 'saved' ? 'status' : 'alert'}
          data={`check-${note.status}`}
          action={<Button onClick={check.dismiss}>{w.hide}</Button>}
        >
          {outcome}
        </Notice>
      ) : null}
      {list.error ? (
        <Notice
          icon={CircleAlert}
          role="alert"
          data="checks-error"
          action={
            <Button icon={RefreshCw} onClick={list.readAgain}>
              {w.readAgain}
            </Button>
          }
        >
          {w.failed}
        </Notice>
      ) : list.loading ? (
        <p className={s.quiet} role="status">
          {w.loading}
        </p>
      ) : view && !view.groups.length ? (
        <p className={s.quiet}>{c.none}</p>
      ) : null}
      {view?.why && view.groups.length ? <p className={f.note}>{view.why}</p> : null}
      {view?.first ? <p className={f.note}>{view.first}</p> : null}
      {view?.groups.map((g) => {
        const left = g.rows.filter((x) => x.state !== 'passed').length;
        return (
          <details key={g.key} className={f.fold} open={g.rows.some((x) => x.state === 'open')}>
            <summary data-check-item={g.key}>
              <span className={s.strong}>{g.title}</span>
              <Tag tone={left ? undefined : 'sage'}>
                {left ? `${g.rows.length - left} / ${g.rows.length}` : c.state.passed}
              </Tag>
            </summary>
            {g.rows.map((x) => (
              <Row
                key={x.key}
                icon={x.state === 'passed' ? CircleCheck : x.state === 'missing' ? Wrench : CircleAlert}
                tone={readyTone(x.tone)}
                title={x.title}
                detail={x.detail}
                data={`check:${x.key}`}
                end={
                  x.action ? (
                    <Button label={x.action.spoken} onClick={() => start(x)} disabled={check.busy}>
                      {x.action.label}
                    </Button>
                  ) : undefined
                }
              />
            ))}
          </details>
        );
      })}
      {view?.bench.length ? (
        <details className={f.fold} data-checks-bench="">
          <summary>
            <span className={s.strong}>{c.bench}</span>
          </summary>
          <p className={f.note}>{c.benchLine}</p>
          <ul className={f.plainList}>
            {view.bench.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {admin && view?.groups.length ? (
        <div className={f.after}>
          <Button
            onClick={async () => {
              const made = await report.gather();
              if (made.status === 'ready') keepFile(made.name, made.text);
              else if (made.status === 'failed') say(c.exportFailed);
            }}
            disabled={report.state.status === 'gathering'}
          >
            {report.state.status === 'gathering' ? c.exporting : c.export}
          </Button>
          {report.state.status === 'failed' ? <p className={f.problem}>{c.exportFailed}</p> : null}
        </div>
      ) : null}
      <CheckSheet r={r} names={names} check={check} outcome={outcome} o={o} />
    </Card>
  );
}

function CheckSheet({
  r,
  names,
  check,
  outcome,
  o,
}: {
  r: HomeWorkflowReadyWords;
  names: HomeWorkflowNames;
  check: ReturnType<typeof useHomeWorkflowCheck>;
  outcome: string | null;
  o: HomeViewOptions;
}) {
  const c = r.checks;
  const id = useId();
  const walk = check.walk;
  const view = walk ? homeWorkflowCheckSheet(walk, names, check.now, o) : null;
  const [typed, setTyped] = useState('');
  const [wrong, setWrong] = useState(false);
  const [witness, setWitness] = useState('');
  const [note, setNote] = useState('');
  const step = view?.now ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: every step and every check starts empty
  useEffect(() => {
    setTyped('');
    setWrong(false);
  }, [step?.step, walk?.session]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another check has its own note
  useEffect(() => {
    setWitness('');
    setNote('');
  }, [walk?.session]);
  const said = (what: Parameters<typeof homeWorkflowCheckStepInput>[1]) => {
    const input = walk ? homeWorkflowCheckStepInput(walk, what, homeWorkflowRequest()) : null;
    if (input) void check.send(input);
    else if (what.as === 'measured') setWrong(true);
  };
  const finish = (verdict: 'passed' | 'failed') => {
    const input = walk
      ? homeWorkflowCheckFinishInput(walk, verdict, { witness, note }, homeWorkflowRequest())
      : null;
    if (input) void check.send(input);
  };
  return (
    <Sheet
      open={view !== null}
      onClose={() => void check.leave()}
      title={view ? `${view.title} · ${view.item}` : ''}
      pinActions
      data="workflows-check"
      actions={
        view?.expired ? (
          <Button onClick={() => void check.leave()}>{r.pick.close}</Button>
        ) : (
          <>
            <Button onClick={() => void check.leave()}>{c.leave}</Button>
            {view && !step ? (
              <>
                <Button onClick={() => finish('failed')} disabled={check.busy}>
                  {c.finish.failed}
                </Button>
                {view.mayPass ? (
                  <Button primary onClick={() => finish('passed')} disabled={check.busy}>
                    {c.finish.passed}
                  </Button>
                ) : null}
              </>
            ) : step?.kind === 'do' ? (
              <Button primary onClick={() => said({ as: 'done' })} disabled={check.busy}>
                {c.next}
              </Button>
            ) : step?.kind === 'answer' ? (
              <>
                <Button onClick={() => said({ as: 'answer', yes: false })} disabled={check.busy}>
                  {c.no}
                </Button>
                <Button primary onClick={() => said({ as: 'answer', yes: true })} disabled={check.busy}>
                  {c.yes}
                </Button>
              </>
            ) : step?.kind === 'measure' ? (
              <Button primary onClick={() => said({ as: 'measured', typed })} disabled={check.busy}>
                {c.next}
              </Button>
            ) : null}
          </>
        )
      }
    >
      {view ? (
        <>
          {outcome ? (
            <p className={f.problem} role="alert">
              {outcome}
            </p>
          ) : null}
          {view.moved ? (
            <Notice icon={CircleAlert} role="alert" data="check-moved" tone="warn">
              {view.moved}
            </Notice>
          ) : null}
          {view.expired ? <p className={f.line}>{c.expired}</p> : null}
          {step && !view.expired ? (
            <div className={f.nowStep} aria-live="polite" data-check-step={step.step}>
              <span className={s.small}>{step.place}</span>
              <strong className={f.nowText}>{step.text}</strong>
              {step.kind === 'watch' ? (
                <span className={f.watching}>
                  <Icon icon={Eye} size={18} /> {c.waiting}
                </span>
              ) : null}
              {view.reads ? <span className={f.reads}>{view.reads}</span> : null}
              {step.kind === 'measure' ? (
                <div className={f.measure}>
                  <label htmlFor={`${id}-value`}>{c.value}</label>
                  <span>
                    <input
                      id={`${id}-value`}
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      value={typed}
                      aria-invalid={wrong || undefined}
                      aria-describedby={wrong ? `${id}-wrong` : undefined}
                      onChange={(e) => {
                        setTyped(e.target.value);
                        setWrong(false);
                      }}
                    />
                    {step.unit}
                  </span>
                  {wrong ? (
                    <p className={f.problem} id={`${id}-wrong`} role="alert">
                      {c.valueWrong}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
          {!step && !view.expired ? (
            <div className={f.nowStep} data-check-step="finish">
              <strong className={f.nowText}>{c.result}</strong>
              <span>{view.mayPass ? c.finish.ready : c.finish.notReady}</span>
            </div>
          ) : null}
          {view.made.length ? (
            <ol className={f.madeSteps}>
              {view.made.map((m) => (
                <li key={m.key} data-tone={m.tone}>
                  <Icon icon={m.tone === 'warn' ? CircleAlert : Check} size={16} />
                  <span>
                    {m.text}
                    <span className={cx(s.small, f.under)}>{m.detail}</span>
                  </span>
                </li>
              ))}
            </ol>
          ) : null}
          {view.facts.length ? (
            <ul className={f.facts}>
              {view.facts.map((x) => (
                <li key={x.key}>
                  <Tag tone={readyTone(x.tone)}>{x.text}</Tag>
                </li>
              ))}
            </ul>
          ) : null}
          {!step && !view.expired ? (
            <div className={f.form}>
              <div className={f.field}>
                <label htmlFor={`${id}-witness`}>{c.witness}</label>
                <input
                  id={`${id}-witness`}
                  type="text"
                  maxLength={60}
                  autoComplete="off"
                  value={witness}
                  onChange={(e) => setWitness(e.target.value)}
                />
              </div>
              <div className={f.field}>
                <label htmlFor={`${id}-note`}>{c.note}</label>
                <input
                  id={`${id}-note`}
                  type="text"
                  maxLength={200}
                  autoComplete="off"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
            </div>
          ) : null}
          <p className={f.note}>{c.leaveLine}</p>
        </>
      ) : null}
    </Sheet>
  );
}

/* Real equipment -------------------------------------------------------------------------------------------------- */

export function WorkflowLive({ w, r, kind, place, access, names, say, o }: Shared) {
  const l = r.live;
  const live = useHomeWorkflowLive(place.app, kind, {
    box: place.box,
    enabled: access.view === 'shown' && place.connected,
  });
  const view = useMemo(
    () => homeWorkflowLiveView(live.pages, access, names, live.now, o),
    [live.pages, access, names, live.now, o],
  );
  const [asking, setAsking] = useState<'go' | 'back' | null>(null);
  const [accepted, setAccepted] = useState<ReadonlySet<string>>(new Set());
  const digest = view?.digest ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another setup is accepted anew
  useEffect(() => setAccepted(new Set()), [digest]);
  const note = live.note;
  const outcome =
    note.status === 'done'
      ? note.again
        ? l.again
        : l.done[note.now]
      : note.status === 'refused'
        ? l.refused[note.why]
        : note.status === 'lost'
          ? l.lost
          : note.status === 'failed'
            ? homeAppErrorText(note.error, o)
            : null;
  useEffect(() => {
    if (outcome) say(outcome);
  }, [outcome, say]);
  const all = !!view && view.accept.every((a) => accepted.has(a.key));
  const send = async () => {
    if (!view) return;
    const input =
      asking === 'go'
        ? homeWorkflowGoLiveInput(kind, view, accepted, homeWorkflowRequest())
        : homeWorkflowRehearseInput(kind, view.revision, homeWorkflowRequest());
    setAsking(null);
    if (input) await live.send(input);
  };
  return (
    <Card
      title={l.title}
      extra={view ? <Tag tone={readyTone(view.tone)}>{view.now}</Tag> : null}
      className={f.cardGap}
      data="workflows-live"
    >
      {outcome ? (
        <Notice
          icon={note.status === 'done' ? CircleCheck : CircleAlert}
          role={note.status === 'done' ? 'status' : 'alert'}
          data={`live-${note.status}`}
          action={<Button onClick={live.dismiss}>{w.hide}</Button>}
        >
          {outcome}
        </Notice>
      ) : null}
      {live.error ? (
        <Notice
          icon={CircleAlert}
          role="alert"
          data="live-error"
          action={
            <Button icon={RefreshCw} onClick={live.readAgain}>
              {w.readAgain}
            </Button>
          }
        >
          {w.failed}
        </Notice>
      ) : live.loading ? (
        <p className={s.quiet} role="status">
          {w.loading}
        </p>
      ) : null}
      {view ? (
        <>
          {view.release ? (
            <>
              <Notice icon={ShieldCheck} data="live-release">
                {view.release}
              </Notice>
              <p className={f.line}>{l.meanwhile}</p>
            </>
          ) : !view.live && !view.groups.length ? (
            <p className={f.line}>{l.ready}</p>
          ) : null}
          {view.title ? <h3 className={f.subhead}>{view.title}</h3> : null}
          {view.groups.map((g) => (
            <details key={g.by} className={f.fold} open={g.rows.length <= 3} data-live-by={g.by}>
              <summary>
                <span className={s.strong}>{g.title}</span>
                <Tag>{g.rows.length}</Tag>
              </summary>
              <ul className={f.blockers}>
                {g.rows.map((b) => (
                  <li key={b.key}>
                    <Icon icon={CircleDot} size={14} />
                    <span>{b.text}</span>
                  </li>
                ))}
              </ul>
            </details>
          ))}
          {view.more ? <p className={f.note}>{view.more}</p> : null}
          {view.who ? <p className={f.note}>{view.who}</p> : null}
          {view.accept.length ? (
            <fieldset className={f.fields}>
              <legend className={f.legend}>{l.acceptTitle}</legend>
              {view.accept.map((a) => (
                <label key={a.key} className={f.option}>
                  <input
                    type="checkbox"
                    checked={accepted.has(a.key)}
                    onChange={(e) =>
                      setAccepted((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(a.key);
                        else next.delete(a.key);
                        return next;
                      })
                    }
                  />
                  <span>{a.label}</span>
                </label>
              ))}
            </fieldset>
          ) : null}
          {view.canGoLive ? (
            <Button primary label={l.goOf[kind]} onClick={() => setAsking('go')} disabled={live.busy || !all}>
              {live.busy ? l.going : l.go}
            </Button>
          ) : view.canGoBack ? (
            <Button onClick={() => setAsking('back')} disabled={live.busy}>
              {live.busy ? l.going : l.back}
            </Button>
          ) : null}
        </>
      ) : null}
      <Sheet
        open={asking !== null}
        onClose={() => setAsking(null)}
        title={asking === 'go' ? l.goOf[kind] : l.back}
        data="workflows-live"
        actions={
          <>
            <Button onClick={() => setAsking(null)}>{w.control.cancel}</Button>
            <Button primary onClick={() => void send()}>
              {asking === 'go' ? l.go : l.back}
            </Button>
          </>
        }
      >
        <p className={f.line}>{asking === 'go' ? l.goConfirm[kind] : l.backLine}</p>
      </Sheet>
    </Card>
  );
}
