/**
 * What still needs Home Assistant, one page: what it still runs and what only it reaches, each with why; Home's AI where
 * it is set up on the Home box, its suggestions in place; Bring in again; and, for the owner, Start over (a preview,
 * clearing what was brought in, then Connect).
 */

import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { homeWhereFrom } from '@whombat/client/home-box';
import { useHomeDevices } from '@whombat/client/home-box/react';
import {
  type HomeMoveSuggestion,
  homeMoveAiShown,
  homeMoveAiView,
  homeMoveFill,
  homeMoveGuessedHead,
  homeMoveGuessView,
  homeMoveStartOverView,
  homeMoveStillRows,
  homeMoveStillView,
  homeMoveSuggestion,
  type Proposal,
} from '@whombat/client/home-box-app';
import {
  useHomeImportReview,
  useHomeMoveAi,
  useHomeMoveAiCancel,
  useHomeMoveAiDecide,
  useHomeMoveAiProposals,
  useHomeMoveAiStart,
  useHomeMoveBroughtIn,
  useHomeMoveReach,
  useHomeMoveStartOver,
} from '@whombat/client/home-box-app/react';
import {
  Check,
  ChevronDown,
  CircleHelp,
  Cloud,
  Download,
  Lightbulb,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Shield,
  Sparkles,
  TriangleAlert,
  Undo2,
  Zap,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import m from './HomeMigrate.module.css';
import { Card, Chip, Dialog, HaMark, Head, type MoveCtx, Note, Spin } from './HomeMigrateBits';
import d from './HomeMigrateDialog.module.css';

/** How often the page reads Home's AI again while it looks. */
const AI_POLL_MS = 5_000;

export function StatusScreen({ ctx }: { ctx: MoveCtx }) {
  const { here, o, w, m: mig } = ctx;
  const qc = useQueryClient();
  const reachRead = useHomeMoveReach(here.app);
  const reach = reachRead.data ?? null;
  const broughtIn = useHomeMoveBroughtIn(here.app).data ?? null;
  const ai = useHomeMoveAi(here.app).data ?? null;
  const ready = ai?.state === 'ready';
  const proposals = useHomeMoveAiProposals(here.app, ready);
  const running = ai?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(
      () => void qc.invalidateQueries({ predicate: (q) => isMoveAi(q.queryKey) }),
      AI_POLL_MS,
    );
    return () => clearInterval(timer);
  }, [running, qc]);
  const items = ready ? (proposals.data?.items ?? []) : [];
  const shown = homeMoveAiShown(mig, items);
  const view = homeMoveStillView(mig, reach, broughtIn, ready ? items : null, ctx.role, ctx.owner, o);
  // Until the suggestions are read nothing is said of them; a failed read says so, with Try again.
  const aiView = homeMoveAiView(
    ai,
    !ready ? null : proposals.data ? shown.all : proposals.isError ? 'failed' : 'reading',
    ctx.owner,
    o,
  );
  const answers = shown.answers;
  const [all, setAll] = useState(false);
  const [startOver, setStartOver] = useState(false);
  // A row with a suggestion is never folded away: Accept all takes only what the page shows.
  const rows = homeMoveStillRows(view.ha.rows, all);
  const more = view.ha.rows.length - rows.length;

  return (
    <div data-home-migrate-step="status">
      <Head kick={w.kick} title={view.title} sub={view.sub} lead={view.lead} />
      <div className={m.body}>
        {aiView ? (
          <Ai
            ctx={ctx}
            view={aiView}
            run={ai?.run?.id ?? null}
            reread={() => void proposals.refetch()}
            rereading={proposals.isFetching}
          />
        ) : null}
        <Card icon={<HaMark size={18} />} title={view.ha.title} sub={view.ha.sub || null} testid="still-runs">
          {view.ha.none ? (
            <div className={cx(m.sr, m.first)}>
              <span className={m.gl}>
                <Icon icon={Check} size={15} />
              </span>
              <div className={m.tx}>
                <p>{view.ha.none}</p>
              </div>
            </div>
          ) : null}
          {rows.map((r, i) => (
            <div key={r.key} className={cx(m.sr, i === 0 && m.first)} data-home-migrate-still-row={r.entity}>
              <span className={m.gl}>
                <Icon icon={r.kind === 'scene' ? Sparkles : Zap} size={15} />
              </span>
              <div className={m.tx}>
                <b>{r.name}</b>
                <span className={m.where}>{r.where}</span>
                {r.stays ? (
                  <p className={m.ai}>
                    <Icon icon={Sparkles} size={14} />
                    <span>{r.stays}</span>
                  </p>
                ) : null}
              </div>
              {r.suggestions.length ? (
                <div className={m.sugWrap}>
                  {r.suggestions.map((s) => (
                    <Suggestion key={s.id} ctx={ctx} s={s} />
                  ))}
                </div>
              ) : null}
            </div>
          ))}
          {more > 0 ? (
            <div className={m.more}>
              <button
                type="button"
                className={m.qlink}
                onClick={() => setAll(true)}
                data-home-migrate-more=""
              >
                <Icon icon={ChevronDown} size={16} />
                {view.more(more)}
              </button>
            </div>
          ) : null}
        </Card>
        {answers.length ? <Guessed ctx={ctx} answers={answers} /> : null}
        <Card
          icon={<Icon icon={Radio} size={18} />}
          title={view.reach.title}
          sub={view.reach.sub}
          testid="reach"
        >
          {reachRead.isPending ? (
            <div className={cx(m.sr, m.first)} role="status">
              <Spin />
            </div>
          ) : null}
          {!reach && reachRead.isError ? (
            <div className={cx(m.sr, m.first)} data-home-migrate-reach="unread">
              <span className={cx(m.gl, m.warn)}>
                <Icon icon={TriangleAlert} size={15} />
              </span>
              <div className={m.tx}>
                <p>{w.still.reachUnread}</p>
              </div>
              <button
                type="button"
                className={cx(m.btn, m.sm, m.act)}
                disabled={reachRead.isFetching}
                onClick={() => void reachRead.refetch()}
                data-home-migrate-reach-again=""
              >
                {reachRead.isFetching ? <Spin /> : <Icon icon={RefreshCw} size={15} />}
                {w.tryAgain}
              </button>
            </div>
          ) : null}
          {view.reach.none ? (
            <div className={cx(m.sr, m.first)}>
              <span className={m.gl}>
                <Icon icon={Check} size={15} />
              </span>
              <div className={m.tx}>
                <p>{view.reach.none}</p>
              </div>
            </div>
          ) : null}
          {view.reach.rows.map((r, i) => (
            <div key={r.key} className={cx(m.sr, i === 0 && m.first)} data-home-migrate-reach={r.key}>
              <span className={m.gl}>
                <Icon icon={r.key === 'cloud' ? Cloud : Radio} size={15} />
              </span>
              <div className={m.tx}>
                <b>{r.title}</b>
                <p>{r.line}</p>
              </div>
              {r.connector ? (
                <Link to={`${here.base}/discover` as never} className={cx(m.btn, m.sm, m.act)}>
                  <Icon icon={Plus} size={15} />
                  {r.connector}
                </Link>
              ) : null}
            </div>
          ))}
        </Card>
        <section className={m.card} data-home-migrate-card="again">
          <div className={m.endrow}>
            <div className={m.tx}>
              <p>{view.again.line}</p>
            </div>
            <button
              type="button"
              className={m.btn}
              onClick={() => ctx.go({ step: 'bring_in' })}
              data-home-migrate-again=""
            >
              <Icon icon={Download} size={16} />
              {view.again.label}
            </button>
          </div>
          {ctx.role === 'owner' ? (
            <div className={m.endrow}>
              <div className={m.tx}>
                <p>{view.startOver.line}</p>
              </div>
              <button
                type="button"
                className={m.btn}
                onClick={() => setStartOver(true)}
                data-home-migrate-start-over=""
              >
                <Icon icon={RotateCcw} size={16} />
                {view.startOver.label}
              </button>
            </div>
          ) : null}
        </section>
      </div>
      {startOver ? <StartOver ctx={ctx} onClose={() => setStartOver(false)} /> : null}
    </div>
  );
}

const isMoveAi = (key: readonly unknown[]) =>
  key.some(
    (k) =>
      !!k &&
      typeof k === 'object' &&
      ((k as { call?: unknown }).call === 'move.ai' ||
        (k as { call?: unknown }).call === 'move.ai.proposals'),
  );

/**
 * Home's AI on the page: the offer, the run going, how it ended, its suggestions' head with Accept all safe ones, or
 * that they couldn't be read, with Try again (`reread`).
 */
function Ai({
  ctx,
  view,
  run,
  reread,
  rereading,
}: {
  ctx: MoveCtx;
  view: NonNullable<ReturnType<typeof homeMoveAiView>>;
  run: string | null;
  reread: () => void;
  rereading: boolean;
}) {
  const { here, w } = ctx;
  const start = useHomeMoveAiStart(here.app);
  const cancel = useHomeMoveAiCancel(here.app);
  const decide = useHomeMoveAiDecide(here.app);
  const go = () => start.mutate({ parts: ['answers', 'automations'] }, { onError: ctx.fail });
  const offer = (icon: ReactNode, title: string, lines: ReactNode, button: ReactNode) => (
    <section className={cx(m.card, m.offer)} data-home-migrate-ai={view.kind}>
      <span className={cx(m.ic, m.ai)}>{icon}</span>
      <div className={m.tx}>
        <b>{title}</b>
        {lines}
      </div>
      {button}
    </section>
  );
  switch (view.kind) {
    case 'offer':
      return offer(
        <Icon icon={Sparkles} size={18} />,
        view.title,
        <>
          <p>{view.line}</p>
          <p className={m.who}>{view.who}</p>
        </>,
        <button
          type="button"
          className={cx(m.btn, start.isPending && m.busy)}
          disabled={start.isPending}
          onClick={go}
        >
          {start.isPending ? <Spin /> : null}
          {view.start}
        </button>,
      );
    case 'working':
      return offer(
        <Spin />,
        view.title,
        <p>{view.line}</p>,
        view.stop && run ? (
          <button
            type="button"
            className={cx(m.btn, m.ghost)}
            disabled={cancel.isPending}
            onClick={() => cancel.mutate(run, { onError: ctx.fail })}
          >
            {view.stop}
          </button>
        ) : null,
      );
    case 'failed':
      return (
        <div data-home-migrate-ai="failed">
          <Note warn icon={TriangleAlert}>
            {view.line}
          </Note>
          {view.start ? (
            <div className={m.linkrow}>
              <button type="button" className={cx(m.btn, m.sm)} disabled={start.isPending} onClick={go}>
                <Icon icon={RefreshCw} size={15} />
                {w.tryAgain}
              </button>
            </div>
          ) : null}
        </div>
      );
    case 'none':
      return <Note icon={Sparkles}>{view.line}</Note>;
    case 'unread':
      return (
        <div data-home-migrate-ai="unread">
          <Note warn icon={TriangleAlert}>
            {view.line}
          </Note>
          <div className={m.linkrow}>
            <button
              type="button"
              className={cx(m.btn, m.sm)}
              disabled={rereading}
              onClick={reread}
              data-home-migrate-ai-again=""
            >
              {rereading ? <Spin /> : <Icon icon={RefreshCw} size={15} />}
              {view.again}
            </button>
          </div>
        </div>
      );
    case 'head':
      return offer(
        <Icon icon={Sparkles} size={18} />,
        view.title,
        <p>{view.line}</p>,
        view.acceptAll ? (
          <button
            type="button"
            className={cx(m.btn, m.pri, decide.isPending && m.busy)}
            disabled={decide.isPending}
            // The safe ones the page shows, by id: never one it doesn't.
            onClick={() => decide.mutate({ accept: view.safe, decline: [] }, { onError: ctx.fail })}
            data-home-migrate-accept-all=""
          >
            {decide.isPending ? <Spin /> : <Icon icon={Check} size={16} />}
            {view.acceptAll}
          </button>
        ) : null,
      );
  }
}

/** One of the AI's suggestions, in place: Accept and Decline, or how it was decided. */
function Suggestion({ ctx, s }: { ctx: MoveCtx; s: HomeMoveSuggestion }) {
  const { here, w } = ctx;
  const decide = useHomeMoveAiDecide(here.app);
  const head = (
    <div className={m.sh2}>
      <Icon icon={Sparkles} size={14} />
      <span>{w.ai.suggests}</span>
      <Chip tone={s.chip.tone} icon={s.chip.safety ? Shield : undefined}>
        {s.chip.label}
      </Chip>
    </div>
  );
  if (s.state !== 'proposed')
    return (
      <div className={cx(m.sug, m.done)} data-home-migrate-suggestion={s.id}>
        {head}
        <p>{s.says}</p>
        <div className={m.sa}>
          {s.state === 'accepted' ? (
            <>
              <span className={m.okLine}>
                <Icon icon={Check} size={14} />
                {s.done}
              </span>
              {s.takeOver ? (
                <button type="button" className={cx(m.btn, m.sm)} onClick={() => ctx.go({})}>
                  {s.takeOver}
                </button>
              ) : null}
              {s.onlyOwner ? <small data-home-migrate-suggestion-owner="">{s.onlyOwner}</small> : null}
            </>
          ) : (
            <small>{s.done}</small>
          )}
        </div>
      </div>
    );
  const act = (accept: boolean) =>
    decide.mutate(accept ? { accept: [s.id], decline: [] } : { accept: [], decline: [s.id] }, {
      onError: ctx.fail,
    });
  return (
    <div className={m.sug} data-home-migrate-suggestion={s.id}>
      {head}
      <p>{s.says}</p>
      <div className={m.sa}>
        {s.declineOnly ? null : (
          <button
            type="button"
            className={cx(m.btn, m.sm)}
            disabled={decide.isPending}
            onClick={() => act(true)}
          >
            <Icon icon={Check} size={15} />
            {w.ai.accept}
          </button>
        )}
        <button
          type="button"
          className={cx(m.btn, m.sm, m.ghost)}
          disabled={decide.isPending}
          onClick={() => act(false)}
        >
          {w.ai.decline}
        </button>
        {s.note ? <small className={cx(s.note.warn && m.warn)}>{s.note.text}</small> : null}
      </div>
    </div>
  );
}

/** Where Home guessed and the AI would answer otherwise: each guess, with the AI's answer under it. */
function Guessed({ ctx, answers }: { ctx: MoveCtx; answers: Proposal[] }) {
  const { here, o } = ctx;
  const review = useHomeImportReview(here.app);
  const devices = useHomeDevices(here.api, { limit: 200 });
  const rows = useMemo(() => new Map((devices.data?.rows ?? []).map((d) => [d.id, d])), [devices.data]);
  const items = useMemo(() => new Map((review.data?.items ?? []).map((i) => [i.item, i])), [review.data]);
  const head = homeMoveGuessedHead(answers.length, o);
  return (
    <Card icon={<Icon icon={CircleHelp} size={18} />} title={head.title} sub={head.sub} testid="guessed">
      {answers.map((p, i) => {
        const item = p.kind === 'answer' ? items.get(p.payload.item) : undefined;
        const g = item
          ? homeMoveGuessView(item, {
              ...o,
              where: (id) => {
                const d = rows.get(id);
                return d ? homeWhereFrom(d, o.locale) : null;
              },
            })
          : null;
        return (
          <div key={p.id} className={cx(m.sr, i === 0 && m.first)} data-home-migrate-guessed={p.id}>
            <span className={m.gl}>
              <Icon icon={Lightbulb} size={15} />
            </span>
            <div className={m.tx}>
              <b>{g?.title ?? p.says}</b>
              {g?.src ? <span className={m.where}>{g.src}</span> : null}
              {g ? <p>{g.says}</p> : null}
            </div>
            <div className={m.sugWrap}>
              <Suggestion ctx={ctx} s={homeMoveSuggestion(p, ctx.role, ctx.owner, o)} />
            </div>
          </div>
        );
      })}
    </Card>
  );
}

/**
 * Start over, the owner's: what it removes, read as the dialog opens; Home hands everything back first where it runs
 * the home. Once done, the move starts again at Connect.
 */
function StartOver({ ctx, onClose }: { ctx: MoveCtx; onClose: () => void }) {
  const { here, home, o, w } = ctx;
  const toast = useToast();
  const id = useId();
  const s = useHomeMoveStartOver(here.app, () => {
    toast.show(w.startOver.done);
    ctx.go({}, true);
  });
  const r = s.result;
  const view = r ? homeMoveStartOverView(r, o) : null;
  const problem = s.stale
    ? w.startOver.stale
    : r?.state === 'busy'
      ? w.startOver.busy
      : r?.state === 'in_use'
        ? w.startOver.inUse
        : r?.state === 'empty'
          ? w.startOver.empty
          : s.error
            ? w.failed
            : null;
  return (
    <Dialog title={w.startOver.title} onClose={s.clearing ? () => {} : onClose} testid="start-over">
      <p>{w.startOver.text}</p>
      {r?.state === 'hand_back' ? (
        <Note warn icon={Undo2}>
          {homeMoveFill(w.startOver.handFirst, { home })}
        </Note>
      ) : null}
      {problem ? (
        <Note warn={r?.state !== 'empty'} icon={TriangleAlert}>
          {problem}
        </Note>
      ) : null}
      {s.looking && !r ? (
        <p className={m.quiet} role="status">
          <Spin />
          <span>{w.startOver.checking}</span>
        </p>
      ) : null}
      {view && s.canClear ? (
        <>
          <p className={d.h4}>{view.removes}</p>
          <div className={d.cnts}>
            {view.counts.map((c) => (
              <span key={c.key}>
                <b>{c.n}</b>
                {c.noun}
              </span>
            ))}
          </div>
          <p className={m.small}>{view.more}</p>
          <label className={d.chk} htmlFor={`${id}-sure`}>
            <input
              id={`${id}-sure`}
              type="checkbox"
              checked={s.sure}
              onChange={(e) => s.setSure(e.target.checked)}
              data-home-migrate-start-over-sure=""
            />
            <span>{view.understand}</span>
          </label>
        </>
      ) : null}
      <div className={m.dacts}>
        <button type="button" className={cx(m.btn, m.lg)} onClick={onClose} disabled={s.clearing}>
          {w.cancel}
        </button>
        {s.canClear ? (
          <button
            type="button"
            className={cx(m.btn, m.lg, m.pri, s.clearing && m.busy)}
            disabled={!s.sure || s.clearing}
            aria-busy={s.clearing || undefined}
            onClick={s.clear}
            data-home-migrate-start-over-confirm=""
          >
            {s.clearing ? <Spin /> : null}
            {w.startOver.submit}
          </button>
        ) : s.canRetry ? (
          <button
            type="button"
            className={cx(m.btn, m.lg)}
            onClick={s.again}
            disabled={s.looking}
            data-home-migrate-start-over-again=""
          >
            <Icon icon={RefreshCw} size={16} />
            {w.tryAgain}
          </button>
        ) : null}
      </div>
    </Dialog>
  );
}
