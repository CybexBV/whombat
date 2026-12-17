/**
 * A group's commands on the web, inside the group's detail on the Automations tab (Home API 2.29, `groups.actions`):
 * the owner chooses one of the group's actions and its exact value, previews what goes to each member and what is left
 * out and why, sends it once and reads how each member went. When the answer doesn't come, Try again sends the same run
 * while its preview holds, and after that Check how it went reads it back; nothing is sent twice. The same command
 * becomes ordinary steps for a new automation in the automation editor, and an automation's steps are compared with the
 * group now. Comparing changes nothing.
 *
 * Shown to the owner alone, in their own session on the home network or the box's own Link, on a Home box at 2.29 or
 * later; sent only while the session is open and the groups were read within two minutes. `groupActions.ts` turns the
 * answers into words; this file draws them.
 */
import { Link, useNavigate } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  type GroupsOutput,
  type HomeAppApi,
  type HomeGroupActionDraft,
  type HomeGroupActionSkipView,
  type HomeGroupActionsAccess,
  type HomeGroupActionsWords,
  type HomeGroupActionTone,
  type HomeGroupDriftRule,
  homeGroupActionChoices,
  homeGroupActionDraft,
  homeGroupActionPreviewView,
  homeGroupActionRanView,
  homeGroupActionRefusalText,
  homeGroupActionSetOf,
  homeGroupActionSetText,
  homeGroupActionsWords,
  homeGroupDriftCandidates,
  homeGroupDriftView,
  homeGroupExpansionView,
  homeGroupMemberDevices,
  homeGroupRuleSetSteps,
  homeGroupsWords,
} from '@whombat/client/home-box-app';
import {
  type HomeGroupActionAsk,
  homeGroupActionPlace,
  type useHomeGroupAction,
  useHomeGroupDrift,
  type useHomeGroupExpansion,
  useHomeRule,
} from '@whombat/client/home-box-app/react';
import { Check, Send, ShieldCheck, TriangleAlert, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SegmentedControl } from '../../components/SegmentedControl';
import c from './HomeControls.module.css';
import a from './HomeGroupActions.module.css';
import g from './HomeGroups.module.css';
import e from './HomeRuleEditor.module.css';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';
import s from './HomeWorkshopHelpers.module.css';
import { homeRuleEditPath, homeRulePath } from './homeParts';

type Detail = Extract<GroupsOutput, { status: 'group' }>;

const TONE_CHIP: Record<HomeGroupActionTone, string | undefined> = {
  ok: styles.chipOk,
  warn: styles.chipWarn,
  plain: undefined,
};

/** What the groups card shares with a group's commands. */
export interface GroupActionsHere {
  app: HomeAppApi;
  base: string;
  o: HomeViewOptions;
  rooms: ReadonlyMap<string, string>;
  access: Extract<HomeGroupActionsAccess, { view: 'shown' }>;
  /** Connected, and the groups read within two minutes: the owner may send now. */
  choose: boolean;
  command: ReturnType<typeof useHomeGroupAction>;
  steps: ReturnType<typeof useHomeGroupExpansion>;
  /** Every automation, for the ones a comparison offers. */
  rules: readonly HomeGroupDriftRule[];
  /** Names of the values the editors pick from, for steps outside the group. */
  names: ReadonlyMap<string, string>;
}

/**
 * The group's commands and the comparison with an automation, for the group's detail; nothing below 2.29, for anyone
 * but the owner, or on a route the call may not come by.
 */
export function GroupActions({
  here,
  detail,
  revision,
  blocked,
}: {
  here: GroupActionsHere;
  detail: Detail;
  revision: number;
  /** Another flow is open on this group (a change's preview): nothing starts here meanwhile. */
  blocked: boolean;
}) {
  const { o, access, command, steps } = here;
  const aw = useMemo(() => homeGroupActionsWords(o.locale), [o.locale]);
  const choices = useMemo(() => homeGroupActionChoices(detail, o), [detail, o]);
  const [draft, setDraft] = useState<HomeGroupActionDraft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();
  const group = detail.group;
  const first = choices[0];
  const current =
    draft && choices.some((ch) => ch.action === draft.action)
      ? draft
      : first
        ? homeGroupActionDraft(first.action)
        : null;
  const choice = choices.find((ch) => ch.action === current?.action) ?? null;
  const commandHere = homeGroupActionPlace(command.state) === group.group;
  const stepsHere = steps.state.status !== 'idle' && steps.state.ask.group === group.group;
  const previewBack = useFocusBack<HTMLButtonElement>(commandHere);
  const stepsBack = useFocusBack<HTMLButtonElement>(stepsHere);
  const canSend = access.run && here.choose && !blocked;
  const busy = command.busy || steps.busy;
  const ask = (set: HomeGroupActionAsk['set']): HomeGroupActionAsk => ({
    group: group.group,
    version: group.version,
    name: group.name,
    set,
  });
  const start = (what: 'preview' | 'steps') => {
    if (!current || !canSend || busy) return;
    const made = homeGroupActionSetOf(current, o);
    if (!made.ok) {
      setProblem(made.problem);
      return;
    }
    setProblem(null);
    if (what === 'preview') {
      steps.reset();
      void command.preview(ask(made.set), revision);
    } else {
      command.reset();
      void steps.expand(ask(made.set), revision);
    }
  };
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    start('preview');
  };
  const cannot = !access.run ? aw.control.offline : !here.choose ? aw.control.readOnly : null;
  return (
    <>
      <div className={g.section} data-home-group-actions={group.group}>
        <h4 className={g.h} id={`${id}-title`}>
          {aw.control.title}
        </h4>
        {choices.length === 0 || !current || !choice ? (
          <p className={g.muted} data-home-group-actions-none="">
            {aw.control.none}
          </p>
        ) : commandHere ? (
          <CommandPanel here={here} aw={aw} detail={detail} revision={revision} />
        ) : stepsHere ? (
          <StepsPanel here={here} aw={aw} revision={revision} />
        ) : (
          <form className={a.chooser} onSubmit={submit} noValidate aria-labelledby={`${id}-title`}>
            <p className={g.muted}>{aw.control.lead}</p>
            <div className={a.choose}>
              {choices.length > 1 ? (
                <SegmentedControl
                  label={aw.control.action}
                  role="radiogroup"
                  size="sm"
                  className={a.switch}
                  value={current.action}
                  onChange={(v) => {
                    setProblem(null);
                    setDraft(homeGroupActionDraft(v, current));
                  }}
                  options={choices.map((ch) => ({ value: ch.action, label: ch.label }))}
                  disabled={busy}
                />
              ) : (
                <span className={a.only}>{choice.label}</span>
              )}
              {choice.input === 'power' ? (
                <SegmentedControl
                  label={aw.control.value}
                  role="radiogroup"
                  size="sm"
                  className={a.switch}
                  value={current.on ? 'on' : 'off'}
                  onChange={(v) => setDraft({ ...current, on: v === 'on' })}
                  options={[
                    { value: 'on', label: aw.control.on },
                    { value: 'off', label: aw.control.off },
                  ]}
                  disabled={busy}
                />
              ) : choice.range ? (
                <label className={a.amount}>
                  <input
                    className={e.input}
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    value={current.amount}
                    aria-label={choice.amountLabel ?? undefined}
                    aria-invalid={problem ? true : undefined}
                    aria-describedby={`${id}-range`}
                    disabled={busy}
                    onChange={(ev) => {
                      setProblem(null);
                      setDraft({ ...current, amount: ev.target.value });
                    }}
                    data-home-group-action-amount=""
                  />
                  <span aria-hidden="true">{choice.range.unit}</span>
                </label>
              ) : null}
            </div>
            {choice.rangeText ? (
              <p className={e.hint} id={`${id}-range`}>
                {choice.rangeText}
              </p>
            ) : null}
            {problem ? (
              <p className={e.problem} role="alert" data-home-group-action-problem="">
                {problem}
              </p>
            ) : null}
            {cannot ? (
              <p className={g.muted} data-home-group-actions-cannot={!access.run ? 'offline' : 'stale'}>
                {cannot}
              </p>
            ) : null}
            <div className={s.acts}>
              <button
                ref={previewBack}
                type="submit"
                className={cx(styles.btn, styles.small, x.pri)}
                disabled={!canSend || busy}
                data-home-group-action-preview=""
              >
                {aw.control.preview}
              </button>
              <button
                ref={stepsBack}
                type="button"
                className={cx(styles.btn, styles.small)}
                onClick={() => start('steps')}
                disabled={!canSend || busy}
                data-home-group-action-steps=""
              >
                {aw.control.steps}
              </button>
            </div>
          </form>
        )}
      </div>
      <Drift here={here} aw={aw} detail={detail} />
    </>
  );
}

/** The button that started a flow gets the keyboard back when the flow closes, instead of the page's top. */
function useFocusBack<T extends HTMLElement>(open: boolean) {
  const back = useRef<T>(null);
  const was = useRef(open);
  useEffect(() => {
    if (was.current && !open) back.current?.focus();
    was.current = open;
  }, [open]);
  return back;
}

/** A flow's frame: its heading takes the keyboard each time the flow moves on, and Escape or × leaves it. */
function Flow({
  title,
  status,
  busy,
  closeLabel,
  onClose,
  data,
  children,
}: {
  title: string;
  status: string;
  busy: boolean;
  closeLabel: string;
  onClose: () => void;
  data: Record<string, string>;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the heading takes the keyboard each time the flow moves on
  useEffect(() => {
    heading.current?.focus();
  }, [status]);
  return (
    <section
      className={cx(s.form, g.preview)}
      aria-labelledby={`${id}-title`}
      aria-busy={busy || undefined}
      onKeyDown={(ev) => {
        if (ev.key === 'Escape' && !busy) {
          ev.stopPropagation();
          onClose();
        }
      }}
      {...data}
    >
      <div className={g.previewHead}>
        <h4 id={`${id}-title`} ref={heading} tabIndex={-1} className={s.formTitle}>
          {title}
        </h4>
        <button
          type="button"
          className={cx(s.close, g.x)}
          aria-label={closeLabel}
          onClick={onClose}
          disabled={busy}
          data-home-group-action-close=""
        >
          <Icon icon={X} size={18} />
        </button>
      </div>
      {children}
    </section>
  );
}

function Skipped({
  aw,
  skipped,
  more,
}: {
  aw: HomeGroupActionsWords;
  skipped: HomeGroupActionSkipView[];
  more: string | null;
}) {
  if (skipped.length === 0 && !more) return null;
  return (
    <div className={g.section}>
      <h5 className={g.h}>{aw.preview.skipped}</h5>
      <ul className={g.members}>
        {skipped.map((m) => (
          <li
            key={m.key}
            className={g.member}
            data-home-group-action-skip={m.member ?? m.name}
            data-why={m.why}
          >
            <span className={g.memberText}>
              <b>{m.name}</b>
            </span>
            <span
              className={cx(
                styles.chip,
                a.why,
                m.why === 'pending' || m.why === 'contradicts' ? styles.chipWarn : undefined,
              )}
            >
              {m.whyText}
            </span>
          </li>
        ))}
      </ul>
      {more ? <p className={g.muted}>{more}</p> : null}
    </div>
  );
}

/* Preview, run, and how it went ---------------------------------------------------------------------------------- */

function CommandPanel({
  here,
  aw,
  detail,
  revision,
}: {
  here: GroupActionsHere;
  aw: HomeGroupActionsWords;
  detail: Detail;
  revision: number;
}) {
  const { o, rooms, command } = here;
  const st = command.state;
  const group = detail.group;
  const canSend = here.access.run && here.choose;
  const again = (ask: HomeGroupActionAsk) =>
    void command.preview({ ...ask, version: group.version, name: group.name }, revision);
  const close = () => command.reset();
  const frame = (title: string, children: ReactNode) => (
    <Flow
      title={title}
      status={st.status}
      busy={command.busy}
      closeLabel={homeGroupsClose(o)}
      onClose={close}
      data={{ 'data-home-group-command': st.status }}
    >
      {children}
    </Flow>
  );
  if (st.status === 'idle') return null;
  if (st.status === 'previewing')
    return frame(
      fillTitle(aw.preview.title, st.ask.name, st.ask.set, o),
      <p className={s.quiet} role="status">
        <i className={c.spin} aria-hidden="true" />
        {aw.preview.working}
      </p>,
    );
  if (st.status === 'preview' || st.status === 'running') {
    const held = st.held;
    const v = homeGroupActionPreviewView(held.preview, held.ask.name, held.ask, { ...o, rooms });
    const expired = st.status === 'preview' && st.expired;
    return frame(
      v.title,
      <>
        <p className={s.formKind}>{v.lead}</p>
        <div className={g.section}>
          <h5 className={g.h}>{v.writesLine}</h5>
          <ul className={g.members}>
            {v.writes.map((w) => (
              <li key={w.value} className={g.member} data-home-group-action-write={w.member}>
                <span className={g.memberText}>
                  <b>{w.name}</b>
                  <small>{w.where}</small>
                  {w.inverted ? <small className={a.inverted}>{w.inverted}</small> : null}
                </span>
                <span className={g.beforeAfter}>
                  <small className={a.sends}>{w.sends}</small>
                  <small>{w.now}</small>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <Skipped aw={aw} skipped={v.skipped} more={v.skippedMore} />
        {!v.holdsUp ? (
          <p className={cx(x.note, g.noteTight)} role="alert" data-home-group-action-not-holding="">
            <Icon icon={TriangleAlert} size={15} />
            <span>{aw.preview.notHolding}</span>
          </p>
        ) : null}
        <p
          className={cx(g.muted, expired && g.expired)}
          data-home-group-action-holds={expired ? 'expired' : ''}
        >
          {expired ? aw.preview.expired : v.holds}
        </p>
        <div className={s.acts}>
          {expired ? (
            <button
              type="button"
              className={cx(styles.btn, x.pri)}
              onClick={() => again(held.ask)}
              disabled={command.busy || !canSend}
              data-home-group-action-again=""
            >
              {aw.preview.again}
            </button>
          ) : (
            <button
              type="button"
              className={cx(styles.btn, x.pri)}
              onClick={() => void command.run()}
              disabled={st.status !== 'preview' || !v.holdsUp || !canSend || command.busy}
              aria-busy={st.status === 'running' || undefined}
              data-home-group-action-run=""
            >
              {st.status === 'running' ? (
                <i className={c.spin} aria-hidden="true" />
              ) : (
                <Icon icon={Send} size={15} />
              )}
              {st.status === 'running' ? aw.preview.running : v.run}
            </button>
          )}
          <button
            type="button"
            className={cx(styles.btn, styles.ghost)}
            onClick={close}
            disabled={command.busy}
            data-home-group-action-back=""
          >
            {aw.preview.back}
          </button>
        </div>
      </>,
    );
  }
  if (st.status === 'ran' || st.status === 'checking') {
    const held = st.held;
    const names = new Map(held.preview.writes.map((w) => [w.member, w.name]));
    const where = new Map(
      homeGroupActionPreviewView(held.preview, held.ask.name, held.ask, { ...o, rooms }).writes.map((w) => [
        w.member,
        w.where,
      ]),
    );
    const v = st.ran ? homeGroupActionRanView(st.ran, held.ask.name, names, o) : null;
    return frame(
      v?.title ?? fillTitle(aw.ran.title, held.ask.name, held.ask.set, o),
      <>
        {v ? (
          <>
            <p className={g.line} role="status" data-home-group-action-counts="">
              {v.counts}
            </p>
            {v.again ? (
              <p className={cx(x.note, g.noteTight)} data-home-group-action-again-note="">
                <Icon icon={ShieldCheck} size={15} />
                <span>{v.again}</span>
              </p>
            ) : null}
            <ul className={g.members}>
              {v.outcomes.map((m) => (
                <li
                  key={m.value}
                  className={g.member}
                  data-home-group-action-outcome={m.member}
                  data-result={m.result}
                >
                  <span className={g.memberText}>
                    <b>{m.name}</b>
                    <small>
                      {[where.get(m.member), m.reading].filter((p): p is string => !!p).join(' · ')}
                    </small>
                    {m.failure ? <small className={a.failure}>{m.failure}</small> : null}
                  </span>
                  <span className={cx(styles.chip, TONE_CHIP[m.tone])}>{m.resultText}</span>
                </li>
              ))}
            </ul>
            {v.skipped ? <p className={g.muted}>{v.skipped}</p> : null}
            <p className={g.muted}>{v.checked}</p>
          </>
        ) : (
          <p className={s.quiet} role="status">
            <i className={c.spin} aria-hidden="true" />
            {aw.ran.checking}
          </p>
        )}
        <div className={s.acts}>
          <button
            type="button"
            className={cx(styles.btn, x.pri)}
            onClick={close}
            disabled={command.busy}
            data-home-group-action-done=""
          >
            <Icon icon={Check} size={15} />
            {aw.ran.done}
          </button>
          <button
            type="button"
            className={cx(styles.btn, styles.ghost)}
            onClick={() => void command.check()}
            disabled={command.busy || !here.access.run}
            aria-busy={st.status === 'checking' || undefined}
            data-home-group-action-check=""
          >
            {st.status === 'checking' ? <i className={c.spin} aria-hidden="true" /> : null}
            {st.status === 'checking' ? aw.ran.checking : aw.ran.checkAgain}
          </button>
        </div>
      </>,
    );
  }
  if (st.status === 'lost') {
    const held = st.held;
    return frame(
      fillTitle(aw.preview.title, held.ask.name, held.ask.set, o),
      <>
        <p
          className={cx(x.note, g.noteTight)}
          role="alert"
          data-home-group-action-lost={st.expired ? 'expired' : ''}
        >
          <Icon icon={TriangleAlert} size={15} />
          <span>{st.expired ? aw.lostExpired : aw.lost}</span>
        </p>
        <div className={s.acts}>
          {st.expired ? (
            <button
              type="button"
              className={cx(styles.btn, x.pri)}
              onClick={() => void command.check()}
              disabled={command.busy || !here.access.run}
              data-home-group-action-check-lost=""
            >
              {aw.checkLost}
            </button>
          ) : (
            <button
              type="button"
              className={cx(styles.btn, x.pri)}
              onClick={() => void command.retry()}
              disabled={command.busy || !here.access.run}
              data-home-group-action-retry=""
            >
              {aw.retry}
            </button>
          )}
        </div>
      </>,
    );
  }
  // Refused or failed: nothing was sent (or, late, the box no longer says how it went).
  const text =
    st.status === 'refused' ? (st.late ? aw.forgotten : homeGroupActionRefusalText(st.why, o)) : aw.failed;
  return frame(
    fillTitle(aw.preview.title, st.ask.name, st.ask.set, o),
    <>
      <p
        className={cx(x.note, g.noteTight)}
        role="alert"
        data-home-group-action-refused={st.status === 'refused' ? st.why : 'failed'}
      >
        <Icon icon={TriangleAlert} size={15} />
        <span>{text}</span>
      </p>
      <div className={s.acts}>
        <button
          type="button"
          className={cx(styles.btn, x.pri)}
          onClick={() => again(st.ask)}
          disabled={command.busy || !canSend}
          data-home-group-action-again=""
        >
          {aw.preview.again}
        </button>
        <button
          type="button"
          className={cx(styles.btn, styles.ghost)}
          onClick={close}
          data-home-group-action-back=""
        >
          {aw.preview.back}
        </button>
      </div>
    </>,
  );
}

/* A group as ordinary steps -------------------------------------------------------------------------------------- */

function StepsPanel({
  here,
  aw,
  revision,
}: {
  here: GroupActionsHere;
  aw: HomeGroupActionsWords;
  revision: number;
}) {
  const { o, rooms, steps } = here;
  const navigate = useNavigate();
  const st = steps.state;
  const close = () => steps.reset();
  const frame = (title: string, children: ReactNode) => (
    <Flow
      title={title}
      status={st.status}
      busy={steps.busy}
      closeLabel={homeGroupsClose(o)}
      onClose={close}
      data={{ 'data-home-group-steps': st.status }}
    >
      {children}
    </Flow>
  );
  if (st.status === 'idle') return null;
  if (st.status === 'expanding')
    return frame(
      fillExpandTitle(aw, st.ask.set, o),
      <p className={s.quiet} role="status">
        <i className={c.spin} aria-hidden="true" />
        {aw.expand.working}
      </p>,
    );
  if (st.status === 'expansion') {
    const v = homeGroupExpansionView(st.expansion, { ...st.ask, slots: st.slots }, { ...o, rooms });
    return frame(
      v.title,
      <>
        <p className={s.formKind}>{v.lead}</p>
        <div className={g.section}>
          <h5 className={g.h}>{aw.expand.steps}</h5>
          <ol className={g.members}>
            {v.steps.map((m) => (
              <li key={m.key} className={g.member} data-home-group-step={m.key}>
                <span className={g.memberText}>
                  <b>{m.name}</b>
                  <small>{m.where}</small>
                </span>
                <span className={g.beforeAfter}>
                  <small className={a.sends}>{m.sets}</small>
                </span>
              </li>
            ))}
          </ol>
        </div>
        <Skipped aw={aw} skipped={v.skipped} more={v.skippedMore} />
        {!v.holdsUp ? (
          <p className={cx(x.note, g.noteTight)} role="alert" data-home-group-steps-not-holding="">
            <Icon icon={TriangleAlert} size={15} />
            <span>{aw.expand.notHolding}</span>
          </p>
        ) : null}
        <div className={s.acts}>
          <button
            type="button"
            className={cx(styles.btn, x.pri)}
            disabled={!v.holdsUp}
            onClick={() => {
              if (steps.give()) void navigate({ to: homeRuleEditPath(here.base, null) } as never);
            }}
            data-home-group-steps-start=""
          >
            {aw.expand.start}
          </button>
          <button
            type="button"
            className={cx(styles.btn, styles.ghost)}
            onClick={close}
            data-home-group-steps-back=""
          >
            {aw.expand.back}
          </button>
        </div>
      </>,
    );
  }
  const text = st.status === 'refused' ? homeGroupActionRefusalText(st.why, o) : aw.failed;
  return frame(
    fillExpandTitle(aw, st.ask.set, o),
    <>
      <p
        className={cx(x.note, g.noteTight)}
        role="alert"
        data-home-group-steps-refused={st.status === 'refused' ? st.why : 'failed'}
      >
        <Icon icon={TriangleAlert} size={15} />
        <span>{text}</span>
      </p>
      <div className={s.acts}>
        <button
          type="button"
          className={cx(styles.btn, x.pri)}
          onClick={() => void steps.expand(st.ask, revision)}
          disabled={steps.busy || !(here.access.run && here.choose)}
          data-home-group-steps-again=""
        >
          {aw.preview.again}
        </button>
        <button
          type="button"
          className={cx(styles.btn, styles.ghost)}
          onClick={close}
          data-home-group-steps-back=""
        >
          {aw.expand.back}
        </button>
      </div>
    </>,
  );
}

/* Comparing an automation with the group now --------------------------------------------------------------------- */

function Drift({ here, aw, detail }: { here: GroupActionsHere; aw: HomeGroupActionsWords; detail: Detail }) {
  const id = useId();
  const [chosen, setChosen] = useState<string | null>(null);
  const candidates = useMemo(
    () => homeGroupDriftCandidates(here.rules, homeGroupMemberDevices(detail.members)),
    [here.rules, detail.members],
  );
  const names = useMemo(
    () =>
      new Map([
        ...here.names,
        ...detail.members.flatMap((m): [string, string][] => (m.value ? [[m.value, m.name]] : [])),
      ]),
    [here.names, detail.members],
  );
  const pick = chosen && candidates.some((r) => r.rule === chosen) ? chosen : null;
  return (
    <div className={g.section} data-home-group-drift={detail.group.group}>
      <h4 className={g.h}>{aw.drift.title}</h4>
      {candidates.length === 0 ? (
        <p className={g.muted} data-home-group-drift-none="">
          {aw.drift.none}
        </p>
      ) : (
        <>
          <p className={g.muted}>{aw.drift.lead}</p>
          <div className={a.pick}>
            <select
              id={`${id}-rule`}
              className={e.select}
              aria-label={aw.drift.choose}
              value={pick ?? ''}
              disabled={!here.access.run}
              onChange={(ev) => setChosen(ev.target.value || null)}
              data-home-group-drift-rule=""
            >
              <option value="">{aw.drift.chooseNone}</option>
              {candidates.map((r) => (
                <option key={r.rule} value={r.rule}>
                  {r.name}
                </option>
              ))}
            </select>
            {pick ? (
              <Link
                to={homeRulePath(here.base, pick) as never}
                className={cx(styles.btn, styles.small, styles.ghost)}
              >
                {aw.drift.open}
              </Link>
            ) : null}
          </div>
          {pick ? (
            <DriftResult here={here} aw={aw} group={detail.group.group} rule={pick} names={names} />
          ) : null}
        </>
      )}
    </div>
  );
}

function DriftResult({
  here,
  aw,
  group,
  rule,
  names,
}: {
  here: GroupActionsHere;
  aw: HomeGroupActionsWords;
  group: string;
  rule: string;
  names: ReadonlyMap<string, string>;
}) {
  const r = useHomeRule(here.app, rule);
  const stepsOf = useMemo(() => (r.data ? homeGroupRuleSetSteps(r.data) : null), [r.data]);
  const drift = useHomeGroupDrift(here.app, group, stepsOf && stepsOf.length > 0 ? stepsOf : null);
  if (r.isError || drift.isError)
    return (
      <p className={cx(x.note, g.noteTight)} role="alert" data-home-group-drift-error="">
        <Icon icon={TriangleAlert} size={15} />
        <span>{aw.drift.error}</span>
      </p>
    );
  if (stepsOf && stepsOf.length === 0)
    return (
      <p className={g.muted} data-home-group-drift-empty="">
        {aw.drift.noSteps}
      </p>
    );
  if (!drift.data)
    return (
      <p className={s.quiet} role="status">
        <i className={c.spin} aria-hidden="true" />
        {aw.drift.working}
      </p>
    );
  const v = homeGroupDriftView(drift.data, names, here.o);
  return (
    <div
      className={g.section}
      aria-live="polite"
      data-home-group-drift-result={v.matches ? 'matches' : 'differs'}
    >
      <p className={cx(g.line, v.matches && a.matches)}>{v.line}</p>
      <ul className={g.members}>
        {v.steps.map((m) => (
          <li key={m.key} className={g.member} data-home-group-drift-step={m.value} data-state={m.state}>
            <span className={g.memberText}>
              <b>{m.name}</b>
            </span>
            <span className={cx(styles.chip, TONE_CHIP[m.tone])}>{m.stateText}</span>
          </li>
        ))}
      </ul>
      {v.uncovered ? <p className={g.line}>{v.uncovered}</p> : null}
      {v.follow ? <p className={g.muted}>{v.follow}</p> : null}
    </div>
  );
}

/* Words ---------------------------------------------------------------------------------------------------------- */

const homeGroupsClose = (o: HomeViewOptions) => homeGroupsWords(o.locale).close;

function fillTitle(text: string, name: string, set: HomeGroupActionAsk['set'], o: HomeViewOptions): string {
  return fillWords(text, { name, what: homeGroupActionSetText(set, o) });
}

function fillExpandTitle(
  aw: HomeGroupActionsWords,
  set: HomeGroupActionAsk['set'],
  o: HomeViewOptions,
): string {
  return fillWords(aw.expand.title, { what: homeGroupActionSetText(set, o) });
}
