/**
 * Step 3 of the move from Home Assistant on the web: “Let Home sort it out” (Home API 2.14, `move.ai`; the design in
 * docs/design-handoff/home-dashboards/, screens `move`, `move-off`, `move-running`, `move-ready`). Before it starts:
 * what it may do, what goes to the AI and what never does, and Start (or why it can't). While it works: its fixed steps
 * and Cancel. Then What Home decided: four tiles, Accept all safe ones, and each suggestion with its reason, evidence and
 * confidence; a safety one is the owner's, one by one. Nothing runs again by itself: Try again shows what goes to the AI
 * once more and is a person's Start.
 */

import { Link, useNavigate } from '@tanstack/react-router';
import {
  type HomeMoveAiEntry,
  type HomeMoveAiGroupView,
  type HomeProposalDoes,
  type HomeProposalTone,
  type HomeProposalView,
  homeMoveAiDecidedNote,
  homeMoveAiDecideProblem,
  homeMoveAiEndNote,
  homeMoveAiParts,
  homeMoveAiProblemText,
  homeMoveAiReadyView,
  homeMoveAiRunningView,
  homeMoveAiScreen,
  homeMoveAiStartView,
  type Migration,
  type MoveAi,
  type MoveAiPart,
  type ProposalKind,
} from '@whombat/client/home-box-app';
import {
  type HomeMoveAiAll,
  useHomeDashboardStart,
  useHomeDashboards,
  useHomeMoveAi,
  useHomeMoveAiCancel,
  useHomeMoveAiDecide,
  useHomeMoveAiFacts,
  useHomeMoveAiNames,
  useHomeMoveAiOutcomes,
  useHomeMoveAiProposals,
  useHomeMoveAiStart,
} from '@whombat/client/home-box-app/react';
import {
  Check,
  ChevronDown,
  Cloud,
  Home as HomeIcon,
  Info,
  Layers,
  LayoutGrid,
  type LucideIcon,
  Shield,
  Sparkle,
  Star,
  TriangleAlert,
  Undo2,
  X,
  Zap,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import m from './HomeMigrate.module.css';
import { type Ctx, StepsHead } from './HomeMigrateBits';
import s from './HomeMigrateSort.module.css';

/**
 * The AI move's step. `onNext`: on to Rooms and devices (Skip, or Continue once it decided); the page sets the move's
 * step. `parts`: what is ticked before the person changes it, every part unless given (Improve it with AI on the start
 * screens ticks Home Assistant's dashboards alone).
 */
export function SortStep({
  ctx,
  m: mig,
  onNext,
  parts,
}: {
  ctx: Ctx;
  m: Migration;
  onNext: () => void;
  parts?: readonly MoveAiPart[];
}) {
  const app = ctx.here.app;
  const ai = useHomeMoveAi(app);
  const proposals = useHomeMoveAiProposals(app, !!ai.data?.run);
  const [again, setAgain] = useState(false);
  const data = ai.data;
  if (!data)
    return (
      <div data-home-migrate-step="sort">
        <StepsHead ctx={ctx} step="sort" title={ctx.w.ai.title} lead={ctx.w.ai.lead} titleClass={s.big} />
        {ai.isError ? (
          <p className={cx(m.body, s.rnote, s.rnoteWarn)} role="alert">
            <Icon icon={TriangleAlert} size={16} />
            <span>{homeMoveAiProblemText(ai.error, ctx.o)}</span>
          </p>
        ) : null}
      </div>
    );
  const screen = homeMoveAiScreen(data, proposals.data?.items.length ?? 0, again);
  if (screen === 'running') return <Running ctx={ctx} ai={data} />;
  if (screen === 'ready' && proposals.data)
    return <Ready ctx={ctx} ai={data} all={proposals.data} onAgain={() => setAgain(true)} onNext={onNext} />;
  return (
    <Start
      ctx={ctx}
      m={mig}
      ai={data}
      again={again}
      onStarted={() => setAgain(false)}
      onNext={onNext}
      {...(parts ? { parts } : {})}
    />
  );
}

/* Small parts ---------------------------------------------------------------------------------------------------- */

/** A state chip as the reference draws it: a dot of its tone, or an icon; plain has neither. */
function Chip({ tone, icon, children }: { tone: HomeProposalTone; icon?: LucideIcon; children: ReactNode }) {
  return (
    <span
      className={cx(
        s.chip,
        tone === 'ok' && s.chipOk,
        tone === 'warn' && s.chipWarn,
        tone === 'plain' && s.chipPlain,
      )}
    >
      {icon ? (
        <Icon icon={icon} size={14} />
      ) : tone === 'plain' ? null : (
        <i className={cx(s.dot, tone === 'ok' ? s.dotOk : s.dotWarn)} aria-hidden="true" />
      )}
      {children}
    </span>
  );
}

/** How the last run ended, when it didn't end ready: stopped, or failed and why. */
function EndNote({ ctx, ai }: { ctx: Ctx; ai: MoveAi }) {
  const note = homeMoveAiEndNote(ai, ctx.o);
  if (!note) return null;
  return (
    <p
      className={cx(s.rnote, note.tone === 'warn' && s.rnoteWarn)}
      role="status"
      data-home-move-ai-end={ai.state}
    >
      <Icon icon={note.tone === 'warn' ? TriangleAlert : Info} size={16} />
      <span>
        <b>{note.title}</b>
        {note.text ? (
          <>
            <br />
            {note.text}
          </>
        ) : null}
      </span>
    </p>
  );
}

/* Before it starts ----------------------------------------------------------------------------------------------- */

function Start({
  ctx,
  m: mig,
  ai,
  again,
  onStarted,
  onNext,
  parts: first,
}: {
  ctx: Ctx;
  m: Migration;
  ai: MoveAi;
  again: boolean;
  onStarted: () => void;
  onNext: () => void;
  parts?: readonly MoveAiPart[];
}) {
  const navigate = useNavigate();
  const toast = useToast();
  const facts = useHomeMoveAiFacts(ctx.here.app, mig);
  const start = useHomeMoveAiStart(ctx.here.app);
  const [ticked, setTicked] = useState<ReadonlySet<MoveAiPart>>(
    () =>
      new Set(
        again && ai.run ? ai.run.parts : (first ?? (['answers', 'dashboards', 'automations'] as const)),
      ),
  );
  const v = homeMoveAiStartView(ai, { ...facts, after: ctx.after }, ctx.o);
  const parts = homeMoveAiParts(ticked);
  const toggle = (part: MoveAiPart) =>
    setTicked((t) => {
      const next = new Set(t);
      if (next.has(part)) next.delete(part);
      else next.add(part);
      return next;
    });
  const go = () =>
    start.mutate(
      { parts },
      { onSuccess: onStarted, onError: (e) => toast.show(homeMoveAiProblemText(e, ctx.o)) },
    );
  return (
    <div data-home-migrate-step="sort" data-home-move-ai="start">
      <StepsHead ctx={ctx} step="sort" title={v.title} lead={v.lead} titleClass={s.big} />
      <div className={cx(m.body, s.body)}>
        {v.off ? (
          <p className={cx(s.rnote, s.rnoteWarn)} data-home-move-ai-off={v.off.why}>
            <Icon icon={TriangleAlert} size={16} />
            <span>
              <b>{v.off.title}</b>
              {v.off.text ? (
                <>
                  <br />
                  {v.off.text}
                </>
              ) : null}
            </span>
          </p>
        ) : (
          <EndNote ctx={ctx} ai={ai} />
        )}
        <section className={m.card}>
          <div className={cx(m.ch, s.ch)}>
            <div>
              <h3>{v.what}</h3>
              <small>{v.whatSub}</small>
            </div>
          </div>
          <fieldset className={s.picks}>
            <legend className={s.srOnly}>{v.what}</legend>
            {v.parts.map((p) => {
              const on = ticked.has(p.part);
              return (
                <label key={p.part} className={cx(s.pick, on && s.pickOn)}>
                  <input
                    type="checkbox"
                    className={s.srOnly}
                    checked={on}
                    onChange={() => toggle(p.part)}
                    data-home-move-ai-part={p.part}
                  />
                  <span className={cx(s.cbox, on && s.cboxOn)} aria-hidden="true">
                    {on ? <Icon icon={Check} size={13} /> : null}
                  </span>
                  <span className={m.tx}>
                    <b>{p.label}</b>
                    <small>{p.sub}</small>
                  </span>
                </label>
              );
            })}
          </fieldset>
        </section>
        <section className={m.card}>
          <div className={cx(m.ch, s.ch)}>
            <span className={m.ic} aria-hidden="true">
              <Icon icon={Shield} size={18} />
            </span>
            <div>
              <h3>{v.sent}</h3>
              <small>{v.sentSub}</small>
            </div>
          </div>
          <div className={s.disc}>
            <div className={s.yes}>
              <span className={s.label}>{v.yesLabel}</span>
              <ul>
                {v.yes.map((line) => (
                  <li key={line}>
                    <Icon icon={Check} size={16} />
                    {line}
                  </li>
                ))}
              </ul>
            </div>
            <div className={s.no}>
              <span className={s.label}>{v.noLabel}</span>
              <ul>
                {v.no.map((line) => (
                  <li key={line}>
                    <Icon icon={X} size={16} />
                    {line}
                  </li>
                ))}
              </ul>
            </div>
          </div>
          {v.who ? (
            <div className={s.who}>
              <Icon icon={Sparkle} size={16} />
              <span>{v.who}</span>
            </div>
          ) : null}
        </section>
      </div>
      <div className={cx(m.foot, s.foot)}>
        <span className={m.footNote}>{v.time}</span>
        <span className={m.spacer} />
        <button type="button" className={cx(m.btn, m.lg)} onClick={onNext} data-home-move-ai-skip="">
          {v.skip}
        </button>
        {v.off?.settings ? (
          <button
            type="button"
            className={cx(m.btn, m.lg)}
            onClick={() => void navigate({ to: `${ctx.here.base}/settings` as never })}
            data-home-move-ai-settings=""
          >
            {v.offGo}
          </button>
        ) : null}
        <button
          type="button"
          className={cx(m.btn, m.lg, m.pri)}
          disabled={!!v.off || parts.length === 0 || start.isPending}
          aria-busy={start.isPending || undefined}
          onClick={go}
          data-home-move-ai-start=""
        >
          <Icon icon={Sparkle} size={16} />
          {start.isPending ? ctx.w.ai.starting : v.start}
        </button>
      </div>
    </div>
  );
}

/* While it works ------------------------------------------------------------------------------------------------- */

function Running({ ctx, ai }: { ctx: Ctx; ai: MoveAi }) {
  const toast = useToast();
  const cancel = useHomeMoveAiCancel(ctx.here.app);
  const run = ai.run;
  if (!run) return null;
  const v = homeMoveAiRunningView(run, ctx.o);
  return (
    <div data-home-migrate-step="sort" data-home-move-ai="running">
      <StepsHead ctx={ctx} step="sort" title={v.title} lead={v.lead} titleClass={s.big} />
      <div className={cx(m.body, s.body)}>
        <section className={m.card}>
          <ol className={s.steps} aria-live="polite">
            {v.steps.map((step) => (
              <li
                key={step.step}
                className={cx(
                  step.state === 'done' && s.done,
                  step.state === 'now' && s.now,
                  step.state === 'wait' && s.wait,
                  step.state === 'skipped' && s.skipped,
                )}
                aria-current={step.state === 'now' ? 'step' : undefined}
                data-home-move-ai-step={step.step}
                data-state={step.state}
              >
                <span className={s.mk} aria-hidden="true">
                  {step.state === 'done' ? (
                    <Icon icon={Check} size={14} />
                  ) : step.state === 'now' ? (
                    <i className={m.spin} />
                  ) : null}
                </span>
                <span className={m.tx}>
                  <b>{step.label}</b>
                  {step.sub ? <small>{step.sub}</small> : null}
                </span>
              </li>
            ))}
          </ol>
        </section>
      </div>
      <div className={cx(m.foot, s.foot)}>
        <span className={m.footNote}>{v.time}</span>
        <span className={m.spacer} />
        {ai.canCancel ? (
          <button
            type="button"
            className={cx(m.btn, m.lg)}
            disabled={cancel.isPending}
            aria-busy={cancel.isPending || undefined}
            onClick={() =>
              cancel.mutate(run.id, { onError: (e) => toast.show(homeMoveAiProblemText(e, ctx.o)) })
            }
            data-home-move-ai-cancel=""
          >
            {cancel.isPending ? ctx.w.ai.cancelling : v.cancel}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/* What Home decided ---------------------------------------------------------------------------------------------- */

const GROUP_ICONS: Record<ProposalKind, LucideIcon> = {
  answer: HomeIcon,
  dashboard: LayoutGrid,
  rule: Zap,
  stays: Cloud,
};

/** A suggestion's two buttons' words, and Make it my start and Open it for an accepted dashboard. */
type Acts = {
  accept: string;
  decline: string;
  makeStart: (id: string) => void;
  starting: boolean;
  /** Where the dashboard `id` opens. */
  openAt: (id: string) => string;
};

type Decide = (input: { accept?: string[]; decline?: string[]; acceptAllSafe?: boolean }) => void;

function Ready({
  ctx,
  ai,
  all,
  onAgain,
  onNext,
}: {
  ctx: Ctx;
  ai: MoveAi;
  all: HomeMoveAiAll;
  onAgain: () => void;
  onNext: () => void;
}) {
  const toast = useToast();
  const decide = useHomeMoveAiDecide(ctx.here.app);
  const names = useHomeMoveAiNames(ctx.here.app);
  const dashboards = useHomeDashboards(ctx.here.app);
  const start = useHomeDashboardStart(ctx.here.app);
  const outcomes = useHomeMoveAiOutcomes();
  const [open, setOpen] = useState<ReadonlySet<ProposalKind>>(new Set());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const v = homeMoveAiReadyView(ai, all, ctx.here.role, {
    ...ctx.o,
    open,
    names,
    dashboards: dashboards.data ?? null,
    outcomes,
    after: ctx.after,
  });
  const acts: Acts = {
    accept: v.accept,
    decline: v.decline,
    makeStart: (id) => start.mutate(id, { onError: () => toast.show(ctx.w.ai.decideFailed) }),
    starting: start.isPending,
    openAt: (id) => `${ctx.here.base}/dashboards/${id}`,
  };
  const send: Decide = ({ accept = [], decline = [], acceptAllSafe }) => {
    const ids = [...accept, ...decline];
    setBusy((b) => new Set([...b, ...ids]));
    decide.mutate(
      { accept, decline, ...(acceptAllSafe ? { acceptAllSafe: true } : {}) },
      {
        // Suggestions that became safety items waited: say so once, in plain words.
        onSuccess: (out) => {
          const note = homeMoveAiDecidedNote(out, ctx.here.role, ctx.o);
          if (note) toast.show(note);
        },
        onError: (e) => toast.show(homeMoveAiDecideProblem(e, { accept, acceptAllSafe }, all.items, ctx.o)),
        onSettled: () =>
          setBusy((b) => {
            const next = new Set(b);
            for (const id of ids) next.delete(id);
            return next;
          }),
      },
    );
  };
  const bulkBusy = decide.isPending && busy.size === 0;
  return (
    <div data-home-migrate-step="sort" data-home-move-ai="ready">
      <StepsHead ctx={ctx} step="sort" title={v.title} sub={v.sub} titleClass={s.big} />
      <div className={cx(m.body, s.body)}>
        <EndNote ctx={ctx} ai={ai} />
        <section className={cx(m.card, s.sumt)}>
          {v.tiles.map((t) => (
            <div key={t.key} data-home-move-ai-tile={t.key}>
              <span className={s.label}>{t.label}</span>
              <div className={s.v}>{t.value}</div>
              <div className={s.s}>{t.sub}</div>
            </div>
          ))}
        </section>
        <div className={s.bulk}>
          <button
            type="button"
            className={cx(m.btn, m.lg, m.pri)}
            disabled={v.acceptAll.count === 0 || decide.isPending}
            aria-busy={bulkBusy || undefined}
            onClick={() => send({ acceptAllSafe: true })}
            data-home-move-ai-accept-all=""
          >
            <Icon icon={Check} size={16} />
            {v.acceptAll.label}
          </button>
          <button
            type="button"
            className={cx(m.btn, m.lg)}
            disabled={v.declineRest.ids.length === 0 || decide.isPending}
            onClick={() => send({ decline: v.declineRest.ids })}
            data-home-move-ai-decline-rest=""
          >
            {v.declineRest.label}
          </button>
          <span className={s.spacer} />
          <button
            type="button"
            className={cx(m.btn, m.lg, m.ghost)}
            onClick={onAgain}
            data-home-move-ai-again=""
          >
            <Icon icon={Undo2} size={16} />
            {v.again}
          </button>
        </div>
        {v.none ? (
          <section className={cx(m.card, m.notice)} data-home-move-ai-none="">
            {v.none}
          </section>
        ) : null}
        {v.groups.map((g) => (
          <Group
            key={g.kind}
            g={g}
            acts={acts}
            busy={busy}
            send={send}
            onMore={() => setOpen((o) => new Set([...o, g.kind]))}
          />
        ))}
        {v.cut ? (
          <section className={cx(m.card, m.notice)} data-home-move-ai-cut="">
            {v.cut}
          </section>
        ) : null}
      </div>
      <div className={cx(m.foot, s.foot)}>
        <span className={m.footNote}>{v.footNote}</span>
        <span className={m.spacer} />
        <button type="button" className={cx(m.btn, m.lg, m.pri)} onClick={onNext} data-home-move-ai-next="">
          {v.next}
        </button>
      </div>
    </div>
  );
}

function Group({
  g,
  acts,
  busy,
  send,
  onMore,
}: {
  g: HomeMoveAiGroupView;
  acts: Acts;
  busy: ReadonlySet<string>;
  send: Decide;
  onMore: () => void;
}) {
  return (
    <section className={m.card} data-home-move-ai-group={g.kind}>
      <div className={cx(m.ch, s.ch)}>
        <span className={m.ic} aria-hidden="true">
          <Icon icon={GROUP_ICONS[g.kind]} size={18} />
        </span>
        <div>
          <h3>{g.title}</h3>
          <small>{g.sub}</small>
        </div>
      </div>
      {g.entries.map((e, i) => (
        <Entry
          key={e.type === 'one' ? e.item.id : e.key}
          e={e}
          first={i === 0}
          acts={acts}
          busy={busy}
          send={send}
        />
      ))}
      {g.moreLabel ? (
        <button type="button" className={s.more} onClick={onMore} data-home-move-ai-more={g.kind}>
          <Icon icon={ChevronDown} size={16} />
          {g.moreLabel}
        </button>
      ) : null}
    </section>
  );
}

function Entry({
  e,
  first,
  acts,
  busy,
  send,
}: {
  e: HomeMoveAiEntry;
  first: boolean;
  acts: Acts;
  busy: ReadonlySet<string>;
  send: Decide;
}) {
  if (e.type === 'one') return <Suggestion p={e.item} first={first} acts={acts} busy={busy} send={send} />;
  const accept = e.accept;
  return (
    <div className={s.grp} data-home-move-ai-together={e.key}>
      <div className={s.gh}>
        <Icon icon={Layers} size={16} />
        <span>
          <b>{e.name}</b>
          {e.after}
        </span>
        {accept ? (
          <span className={s.end}>
            <button
              type="button"
              className={cx(m.btn, m.sm)}
              disabled={accept.ids.some((id) => busy.has(id))}
              onClick={() => send({ accept: accept.ids })}
              data-home-move-ai-accept-group={e.key}
            >
              {accept.label}
            </button>
          </span>
        ) : e.note ? (
          <span className={s.gnote} data-home-move-ai-one-by-one={e.key}>
            {e.note}
          </span>
        ) : null}
      </div>
      {e.items.map((p, i) => (
        <Suggestion key={p.id} p={p} first={i === 0} acts={acts} busy={busy} send={send} />
      ))}
    </div>
  );
}

function Suggestion({
  p,
  first,
  acts,
  busy,
  send,
}: {
  p: HomeProposalView;
  first: boolean;
  acts: Acts;
  busy: ReadonlySet<string>;
  send: Decide;
}) {
  if (p.stays)
    return (
      <div className={cx(s.stay, first && s.first)} data-home-move-ai-proposal={p.id}>
        <b>{p.stays.automation}</b>
        <small>{p.stays.reason}</small>
      </div>
    );
  const pending = busy.has(p.id);
  return (
    <div
      className={cx(
        s.prop,
        first && s.first,
        p.safety && p.state === 'proposed' && s.safety,
        p.chip && s.decided,
      )}
      data-home-move-ai-proposal={p.id}
      data-state={p.state}
    >
      <div>
        <div className={s.says}>{p.says}</div>
        <div className={s.why}>{p.why}</div>
        {p.does ? <Does does={p.does} id={p.id} /> : null}
        <div className={s.ev}>
          {p.evidence.map((ev) => (
            <span key={`${ev.kind}${ev.ref}`} title={ev.says}>
              <em>{ev.kind}</em>
              <code>{ev.ref}</code>
            </span>
          ))}
        </div>
        <div className={s.meta}>
          <Chip tone={p.confidence.tone}>{p.confidence.label}</Chip>
          {p.safety ? (
            <Chip tone="warn" icon={Shield}>
              {p.safety}
            </Chip>
          ) : null}
          {p.lowNote ? <span className={s.metaNote}>{p.lowNote}</span> : null}
        </div>
        {p.safetyNow ? (
          <p className={s.safetyNow} data-home-move-ai-safety-now={p.id}>
            <Icon icon={Shield} size={15} />
            {p.safetyNow}
          </p>
        ) : null}
      </div>
      <div className={s.pa}>
        {p.chip ? (
          <span className={s.paStack}>
            <Chip tone={p.chip.tone} icon={p.chip.tone === 'ok' ? Check : undefined}>
              {p.chip.label}
            </Chip>
            {p.start ? (
              p.start.now ? (
                <Chip tone="ok" icon={Star}>
                  {p.start.label}
                </Chip>
              ) : (
                <button
                  type="button"
                  className={cx(m.btn, m.sm)}
                  disabled={acts.starting}
                  onClick={() => p.start && acts.makeStart(p.start.id)}
                  data-home-move-ai-make-start={p.start.id}
                >
                  {p.start.label}
                </button>
              )
            ) : null}
            {p.open ? (
              <Link
                to={acts.openAt(p.open.id) as never}
                className={cx(m.btn, m.sm)}
                data-home-move-ai-open={p.open.id}
              >
                {p.open.label}
              </Link>
            ) : null}
          </span>
        ) : p.note ? (
          <small className={s.paNote}>{p.note}</small>
        ) : p.act === 'decide' ? (
          <>
            <button
              type="button"
              className={cx(m.btn, m.sm)}
              disabled={pending}
              onClick={() => send({ decline: [p.id] })}
              data-home-move-ai-decline={p.id}
            >
              {acts.decline}
            </button>
            <button
              type="button"
              className={cx(m.btn, m.sm, p.primary && m.pri)}
              disabled={pending}
              aria-busy={pending || undefined}
              onClick={() => send({ accept: [p.id] })}
              data-home-move-ai-accept={p.id}
            >
              {acts.accept}
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}

/** What a suggestion does as Home would apply it: its name and labelled lines, in Home's words. */
function Does({ does, id }: { does: HomeProposalDoes; id: string }) {
  return (
    <div className={s.does} data-home-move-ai-does={id}>
      <span className={s.label}>{does.label}</span>
      <b>{does.title}</b>
      <dl>
        {does.rows.map((r) => (
          <div key={r.key} className={s.drow} data-home-move-ai-row={r.key}>
            <dt>{r.label}</dt>
            <dd>{r.text}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
