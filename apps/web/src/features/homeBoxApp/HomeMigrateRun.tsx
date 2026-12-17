/**
 * The move from Home Assistant once the home is in (docs/decisions/home.md): Shadow as it goes, with the day's score,
 * the week and what differed (an older Home box), or only paused with nothing to wait for (from 2.22, or wherever Shadow
 * needs no good days: the Home box reads nothing from Home Assistant after Bring in); and Take over's three steps, each
 * with Hand back, the rooms opened to show what goes over and the rules a hold keeps back, and Hand back everything.
 */
import { Link } from '@tanstack/react-router';
import { type HomeViewOptions, homeDifferenceView } from '@whombat/client/home-box';
import { useHomeCompare, useHomeCompareMarkRight, useHomeShadowWeek } from '@whombat/client/home-box/react';
import {
  fillWords,
  type HomeMigrateGroupView,
  type HomeMigratePairView,
  type HomeMigrateStageView,
  type HomeMigrateWords,
  homeMigrateGroupPairs,
  homeMigrateHandBackRows,
  homeMigrateProblemText,
  homeMigrateShadowView,
  homeMigrateStopped,
  homeMigrateTakeOverView,
  homeMoveAiOffer,
  type Migration,
} from '@whombat/client/home-box-app';
import {
  useHomeAssistantConnection,
  useHomeMigrationSet,
  useHomeMoveAi,
  useHomeMoveAiHolding,
  useHomeMoveAiProposals,
  useHomeRules,
} from '@whombat/client/home-box-app/react';
import {
  ArrowLeftRight,
  ArrowRight,
  Check,
  CircleMinus,
  Clock,
  GitCompareArrows,
  Info,
  RefreshCw,
  ShieldCheck,
  Sparkle,
  TriangleAlert,
  Undo2,
} from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import m from './HomeMigrate.module.css';
import { Chip, type Ctx, HaMark } from './HomeMigrateBits';
import sortCss from './HomeMigrateSort.module.css';
import tk from './HomeMigrateTakeOver.module.css';

/* Shadow -------------------------------------------------------------------------------------------------------- */

export function ShadowScreen({
  ctx,
  m: mig,
  onTakeOver,
  onSort,
}: {
  ctx: Ctx;
  m: Migration;
  onTakeOver: () => void;
  /** Opens Sort it out, which the move's steps no longer lead to once Home listens. */
  onSort: () => void;
}) {
  const { here, o, w } = ctx;
  const toast = useToast();
  const ai = useHomeMoveAi(here.app, !!ctx.sort);
  const proposals = useHomeMoveAiProposals(here.app, !!ctx.sort && ai.data?.state === 'ready');
  const offer = ctx.sort ? homeMoveAiOffer(ai.data, proposals.data, o) : null;
  const week = useHomeShadowWeek(here.api);
  const ha = useHomeAssistantConnection(here.app);
  const compare = useHomeCompare(here.api);
  const right = useHomeCompareMarkRight(here.api);
  const set = useHomeMigrationSet(here.app);
  const view = homeMigrateShadowView(mig, week.data ?? null, ha.data ?? null, o);
  if (!view) return null;
  const open = (compare.data?.differences ?? [])
    .filter((d) => d.until === null && !d.homeWasRight)
    .slice(0, 3);
  const compareTo = `${here.base}/compare`;
  return (
    <div data-home-migrate-screen="shadow">
      <p className={m.kick}>
        <HaMark size={14} />
        {w.kick}
      </p>
      <div className={m.top}>
        <h1 className={m.title}>{w.shadow.h1}</h1>
        {view.takeNow ? (
          <div className={m.acts}>
            <button type="button" className={m.btn} onClick={onTakeOver} data-home-migrate-take-now="">
              <Icon icon={ArrowLeftRight} size={16} />
              {w.shadow.takeNow}
            </button>
          </div>
        ) : null}
      </div>
      <p className={m.sub}>{view.sub}</p>
      <div className={m.body}>
        {offer ? (
          <p className={sortCss.rnote} role="status" data-home-move-ai-note={offer.key}>
            <Icon icon={Sparkle} size={16} />
            <span>{offer.text}</span>
            <button
              type="button"
              className={cx(m.btn, m.sm, sortCss.go)}
              onClick={onSort}
              data-home-move-ai-open=""
            >
              {offer.open}
            </button>
          </p>
        ) : null}
        {view.ready ? (
          <section className={cx(m.card, m.banner, m.bannerOk)} role="status" data-home-migrate-ready="">
            <span className={cx(m.ic, m.icOk)}>
              <Icon icon={Check} size={18} />
            </span>
            <div className={m.tx}>
              <b>{view.ready.title}</b>
              <small>{view.ready.line}</small>
            </div>
            <div className={m.acts}>
              <button
                type="button"
                className={cx(m.btn, m.pri)}
                onClick={onTakeOver}
                data-home-migrate-take=""
              >
                {w.takeOver.take}
              </button>
              <button
                type="button"
                className={cx(m.btn, m.ghost)}
                disabled={set.isPending}
                onClick={() =>
                  set.mutate(
                    { do: 'keep_listening' },
                    { onError: (e) => toast.show(homeMigrateProblemText(e, o)) },
                  )
                }
                data-home-migrate-keep=""
              >
                {w.shadow.keep}
              </button>
            </div>
          </section>
        ) : null}
        <div className={m.tiles}>
          {view.tiles.map((t) => (
            <div key={t.key} className={m.tile} data-home-migrate-tile={t.key}>
              <span className={m.tileLabel}>{t.label}</span>
              <div className={cx(m.tileV, t.word && m.tileWord, t.tone === 'ok' && m.tileOk)}>{t.value}</div>
              <span className={m.tileS}>
                {t.sub}
                {t.link ? (
                  <>
                    {t.sub ? ' · ' : null}
                    <Link to={compareTo as never}>{t.link}</Link>
                  </>
                ) : null}
              </span>
            </div>
          ))}
        </div>
        {view.days.length ? (
          <section className={m.card} data-home-migrate-week="">
            <div className={m.ch}>
              <span className={m.ic}>
                <Icon icon={GitCompareArrows} size={18} />
              </span>
              <div>
                <h3>{w.shadow.week}</h3>
                <small>{w.shadow.weekSub}</small>
              </div>
            </div>
            <div className={m.week} style={{ ['--days' as string]: view.days.length }}>
              {view.days.map((d) => (
                <Link
                  key={d.day}
                  to={compareTo as never}
                  search={(d.state === 'today' ? {} : { day: d.day }) as never}
                  className={cx(
                    m.day,
                    d.state === 'today' && m.dayToday,
                    d.state === 'warn' && m.dayWarn,
                    d.state === 'good' && m.dayGood,
                  )}
                  aria-label={`${d.label}: ${d.score}, ${d.text}`}
                  data-home-migrate-day={d.state}
                >
                  <span className={m.wd}>{d.label}</span>
                  <span className={m.sc}>{d.score}</span>
                  <span className={m.bar}>
                    <i style={{ width: `${d.bar}%` }} />
                  </span>
                  <span className={m.ds}>
                    {d.state === 'good' ? <Icon icon={Check} size={13} /> : null}
                    {d.state === 'warn' ? <Icon icon={TriangleAlert} size={13} /> : null}
                    {d.state === 'today' ? <small>{d.text}</small> : d.text}
                    {d.small ? <small> {d.small}</small> : null}
                  </span>
                </Link>
              ))}
            </div>
            <p className={m.wkfoot}>{w.shadow.weekFoot}</p>
          </section>
        ) : null}
        {open.length && !view.ready ? (
          <section className={m.card} data-home-migrate-explain="">
            <div className={m.ch}>
              <span className={cx(m.ic, m.icWarn)}>
                <Icon icon={TriangleAlert} size={18} />
              </span>
              <div>
                <h3>{w.shadow.explain}</h3>
                <small>{w.shadow.explainSub}</small>
              </div>
            </div>
            {open.map((d, i) => {
              const dv = homeDifferenceView(d, o);
              return (
                <div key={d.id} className={cx(m.lr, m.dif, i === 0 && m.lrFirst)}>
                  <div className={m.tx}>
                    <b>{d.place ? fillWords(w.shadow.difName, { name: d.name, place: d.place }) : d.name}</b>
                    <small>
                      {fillWords(w.shadow.difWhat, {
                        home: dv.home,
                        ha: dv.homeAssistant,
                        time: new Intl.DateTimeFormat(tagOf(o), {
                          hour: '2-digit',
                          minute: '2-digit',
                          ...(o.timeZone ? { timeZone: o.timeZone } : {}),
                        }).format(new Date(d.since)),
                      })}
                    </small>
                  </div>
                  <div className={m.acts2}>
                    <button
                      type="button"
                      className={cx(m.btn, m.sm)}
                      disabled={right.isPending}
                      onClick={() =>
                        right.mutate(d.id, { onError: (e) => toast.show(homeMigrateProblemText(e, o)) })
                      }
                      data-home-migrate-home-right=""
                    >
                      {w.shadow.homeRight}
                    </button>
                    <Link to={compareTo as never} className={cx(m.btn, m.sm, m.ghost)}>
                      {w.open}
                    </Link>
                  </div>
                </div>
              );
            })}
            <div style={{ height: 6 }} />
          </section>
        ) : null}
        <div className={m.two}>
          <section className={cx(m.card, m.lkline)} data-home-migrate-sent="">
            <span className={cx(m.ic, m.icOk)}>
              <Icon icon={ShieldCheck} size={18} />
            </span>
            <div className={m.tx}>
              <b>{w.shadow.nothingSent}</b>
              <p>{view.nothingSent}</p>
            </div>
          </section>
          <section className={cx(m.card, m.lkline)}>
            <span className={cx(m.haMark, m.haMarkSmall)}>
              <HaMark size={20} />
            </span>
            <div className={m.tx}>
              <b>{w.shadow.ha}</b>
              <p>{w.shadow.haLine}</p>
              {view.haState ? (
                <p className={m.haState}>
                  <Chip tone={view.haState.tone}>{view.haState.text}</Chip>
                </p>
              ) : null}
            </div>
          </section>
        </div>
        {view.foot ? (
          <p className={m.shadowNote}>
            <Icon icon={Info} size={18} />
            <span>{view.foot}</span>
          </p>
        ) : null}
      </div>
    </div>
  );
}

const tagOf = (o: HomeViewOptions) => (o.locale === 'nl' ? 'nl-NL' : 'en-GB');

/**
 * Shadow from Home API 2.22: control paused, so Home sends nothing and Home Assistant keeps running the home. The Home
 * box no longer compares anything with Home Assistant, so there is no score, no week and nothing to wait for: Take
 * over stays at the top the whole time, and nothing here reads Compare, the shadow week or Home Assistant's
 * connection. What still needs Home Assistant and the start screens follow below (the page's own entry).
 */
export function MoveInShadowScreen({
  ctx,
  m: mig,
  onTakeOver,
  onSort,
}: {
  ctx: Ctx;
  m: Migration;
  onTakeOver: () => void;
  onSort: () => void;
}) {
  const { here, o, w } = ctx;
  const { t } = useWebI18n();
  const ai = useHomeMoveAi(here.app, !!ctx.sort);
  const proposals = useHomeMoveAiProposals(here.app, !!ctx.sort && ai.data?.state === 'ready');
  const offer = ctx.sort ? homeMoveAiOffer(ai.data, proposals.data, o) : null;
  const stopped = homeMigrateStopped(mig.shadow, o);
  return (
    <div data-home-migrate-screen="shadow" data-home-migrate-shadow="paused">
      <p className={m.kick}>
        <HaMark size={14} />
        {w.kick}
      </p>
      <div className={m.top}>
        <h1 className={m.title}>{w.shadow.h1}</h1>
        <div className={m.acts}>
          <button type="button" className={m.btn} onClick={onTakeOver} data-home-migrate-take-now="">
            <Icon icon={ArrowLeftRight} size={16} />
            {w.shadow.takeNow}
          </button>
        </div>
      </div>
      <p className={m.sub}>
        {t('hmi.shadow.lead')} <span data-home-migrate-free="">{w.shadow.free}</span>
      </p>
      <div className={m.body}>
        {offer ? (
          <p className={sortCss.rnote} role="status" data-home-move-ai-note={offer.key}>
            <Icon icon={Sparkle} size={16} />
            <span>{offer.text}</span>
            <button
              type="button"
              className={cx(m.btn, m.sm, sortCss.go)}
              onClick={onSort}
              data-home-move-ai-open=""
            >
              {offer.open}
            </button>
          </p>
        ) : null}
        <section className={cx(m.card, m.lkline)} data-home-migrate-sent="">
          <span className={cx(m.ic, m.icOk)} aria-hidden="true">
            <Icon icon={ShieldCheck} size={18} />
          </span>
          <div className={m.tx}>
            <b>{w.shadow.nothingSent}</b>
            <p>{t('hmi.shadow.nothing')}</p>
            {stopped ? <p data-home-migrate-refused="">{stopped}</p> : null}
          </div>
        </section>
      </div>
    </div>
  );
}

/* Take over ----------------------------------------------------------------------------------------------------- */

export function TakeOverScreen({
  ctx,
  m: mig,
  onHandedBack,
}: {
  ctx: Ctx;
  m: Migration;
  onHandedBack: () => void;
}) {
  const { here, home, o, w } = ctx;
  const toast = useToast();
  const set = useHomeMigrationSet(here.app);
  const [asking, setAsking] = useState(false);
  const [handingRooms, setHandingRooms] = useState(false);
  // A room opens to show its pairs; the first room ready to take over is open to begin with, as the reference shows.
  const [opened, setOpened] = useState<string | null | undefined>(undefined);
  const rules = useHomeRules(here.app);
  // What the AI move holds back: a Home box without checks keeps those rules off when it takes their room over.
  const holding = useHomeMoveAiHolding(here.app, !!ctx.sort);
  const view = homeMigrateTakeOverView(mig, home, {
    ...o,
    role: here.role,
    rules: rules.data?.rules ?? null,
    holding,
  });
  if (!view) return null;
  const fail = (e: unknown) => toast.show(homeMigrateProblemText(e, o));
  const busyGroup = set.isPending && set.variables && 'what' in set.variables ? set.variables.what : null;
  const take = (what: { stage: 'control' } | { stage: 'room'; group: string } | { stage: 'energy' }) =>
    set.mutate({ do: 'take_over', what }, { onError: fail });
  const handBack = (what: { stage: 'room'; group: string } | { stage: 'energy' }) =>
    set.mutate({ do: 'hand_back', what }, { onError: fail });
  const rows = homeMigrateHandBackRows(mig, o);
  // Every room back to Home Assistant, one after another: the step's own Hand back once all are Home's.
  const handBackRooms = async () => {
    setHandingRooms(true);
    try {
      for (const g of mig.takeOver?.rooms.groups ?? [])
        if (g.state === 'taken')
          await set.mutateAsync({ do: 'hand_back', what: { stage: 'room', group: g.group } });
    } catch (e) {
      fail(e);
    } finally {
      setHandingRooms(false);
    }
  };
  const all = rules.data?.rules ?? [];
  const groups = mig.takeOver?.rooms.groups ?? [];
  const pairsOf = (group: string) => {
    const g = groups.find((x) => x.group === group);
    return g ? homeMigrateGroupPairs(g, all) : [];
  };
  const firstReady =
    view.rooms.state === 'now'
      ? (view.rooms.groups.find((g) => g.actions.includes('take'))?.group ?? null)
      : null;
  const open = opened === undefined ? firstReady : opened;
  return (
    <div data-home-migrate-screen="take_over">
      <p className={m.kick}>
        <HaMark size={14} />
        {w.kick}
      </p>
      <div className={m.top}>
        <h1 className={m.title}>{w.takeOver.h1}</h1>
      </div>
      <p className={m.sub}>{view.sub}</p>
      <div className={tk.stages}>
        {view.done ? (
          <section className={cx(m.card, m.banner, m.bannerOk)} role="status" data-home-migrate-done="">
            <span className={cx(m.ic, m.icOk)}>
              <Icon icon={Check} size={18} />
            </span>
            <div className={m.tx}>
              <b>{view.done.title}</b>
              <small>{view.done.line}</small>
            </div>
          </section>
        ) : null}
        <Stage
          s={view.control}
          w={w}
          stage="control"
          onTake={() => take({ stage: 'control' })}
          onHandBack={() => setAsking(true)}
          busy={set.isPending && busyGroup?.stage === 'control'}
        />
        <Stage s={view.rooms} w={w} stage="rooms" onHandBack={handBackRooms} busy={handingRooms}>
          {view.rooms.progress ? (
            <div
              className={tk.prog}
              role="img"
              aria-label={view.rooms.progress.label}
              data-home-migrate-progress=""
            >
              {view.rooms.progress.taken ? (
                <i className={tk.progDone} style={{ flex: view.rooms.progress.taken }} />
              ) : null}
              {view.rooms.progress.look ? (
                <i className={tk.progLook} style={{ flex: view.rooms.progress.look }} />
              ) : null}
              {view.rooms.progress.busy ? (
                <i className={tk.progBusy} style={{ flex: view.rooms.progress.busy }} />
              ) : null}
              {view.rooms.progress.ready ? (
                <i className={tk.progReady} style={{ flex: view.rooms.progress.ready }} />
              ) : null}
            </div>
          ) : null}
          {view.rooms.groups.length ? (
            <div className={tk.tlist}>
              {view.rooms.groups.map((g, i) => (
                <GroupRow
                  key={g.group}
                  g={g}
                  first={i === 0}
                  w={w}
                  disabled={view.rooms.state === 'wait' || set.isPending}
                  pending={set.isPending && busyGroup?.stage === 'room' && busyGroup.group === g.group}
                  onTake={() => take({ stage: 'room', group: g.group })}
                  onHandBack={() => handBack({ stage: 'room', group: g.group })}
                  pairs={pairsOf(g.group)}
                  open={open === g.group}
                  onToggle={() => setOpened(open === g.group ? null : g.group)}
                />
              ))}
              {view.rooms.foot ? <div className={tk.tfoot}>{view.rooms.foot}</div> : null}
            </div>
          ) : null}
          {view.rooms.allTaken ? (
            <div className={tk.tlist}>
              <div className={cx(tk.tr, tk.trFirst)}>
                <div>
                  <b>{view.rooms.chip?.text}</b>
                  <small className={tk.trOk}>
                    <Icon icon={Check} size={14} />
                    <span>{view.rooms.allTaken}</span>
                  </small>
                </div>
                <div className={m.ta}>
                  <Link
                    to={`${here.base}/automations/switch-over` as never}
                    className={cx(m.btn, m.sm, m.ghost)}
                  >
                    {w.takeOver.rooms.openSwitch}
                  </Link>
                </div>
              </div>
            </div>
          ) : null}
        </Stage>
        <Stage
          s={view.energy}
          w={w}
          stage="energy"
          onTake={() => take({ stage: 'energy' })}
          onHandBack={() => handBack({ stage: 'energy' })}
          busy={set.isPending && busyGroup?.stage === 'energy'}
        />
      </div>
      {view.everything ? (
        <section className={cx(m.card, m.endrow)}>
          <p>{w.takeOver.everythingLine}</p>
          <button
            type="button"
            className={m.btn}
            onClick={() => setAsking(true)}
            data-home-migrate-everything=""
          >
            <Icon icon={Undo2} size={16} />
            {w.takeOver.everything}
          </button>
        </section>
      ) : null}
      <Modal open={asking} onOpenChange={(open) => !open && setAsking(false)}>
        <ModalTitle className={m.dlgTitle}>{w.handBack.title}</ModalTitle>
        <div>
          <p className={m.dlgText}>{w.handBack.text}</p>
          <div className={m.dl}>
            {rows.map((r, i) => (
              <div key={r.key} className={cx(m.lr, i === 0 && m.lrFirst)}>
                <div className={m.tx}>
                  <b>{r.name}</b>
                </div>
                <span className={m.dlVal}>{r.what}</span>
              </div>
            ))}
          </div>
          <div className={m.dacts}>
            <button type="button" className={cx(m.btn, m.lg)} onClick={() => setAsking(false)}>
              {w.cancel}
            </button>
            <button
              type="button"
              className={cx(m.btn, m.lg, m.pri)}
              disabled={set.isPending}
              aria-busy={set.isPending || undefined}
              onClick={() =>
                set.mutate(
                  { do: 'hand_back', what: { stage: 'everything' } },
                  {
                    onSuccess: () => {
                      setAsking(false);
                      onHandedBack();
                    },
                    onError: fail,
                  },
                )
              }
              data-home-migrate-everything-yes=""
            >
              {set.isPending ? w.handBack.busy : w.takeOver.everything}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function Stage({
  s,
  w,
  stage,
  onTake,
  onHandBack,
  busy = false,
  children,
}: {
  s: HomeMigrateStageView;
  w: HomeMigrateWords;
  stage: 'control' | 'rooms' | 'energy';
  onTake?: () => void;
  onHandBack?: () => void;
  busy?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <section
      className={cx(
        m.card,
        tk.stage,
        s.state === 'done' && tk.stageDone,
        s.state === 'now' && tk.stageNow,
        s.state === 'wait' && tk.stageWait,
      )}
      aria-labelledby={id}
      data-home-migrate-stage={stage}
      data-home-migrate-stage-state={s.state}
    >
      <div className={tk.stageNb}>
        <i aria-hidden="true">{s.state === 'done' ? <Icon icon={Check} size={16} /> : s.n}</i>
      </div>
      <div className={tk.sb}>
        <div className={tk.sh}>
          <span className={tk.shLabel}>{fillWords(w.takeOver.step, { n: String(s.n) })}</span>
        </div>
        <div className={tk.sh} style={{ marginTop: 2 }}>
          <h3 id={id}>{s.title}</h3>
          {s.chip ? (
            <Chip tone={s.chip.tone} busy={s.chip.busy}>
              {s.chip.text}
            </Chip>
          ) : null}
          {s.action ? (
            <div className={tk.shEnd}>
              {s.action === 'take' ? (
                <button
                  type="button"
                  className={cx(m.btn, m.sm, s.state === 'now' && !s.ownerOnly && m.pri)}
                  disabled={s.ownerOnly || s.state === 'wait' || s.busy || busy}
                  aria-busy={busy || undefined}
                  onClick={onTake}
                  data-home-migrate-take={stage}
                >
                  {w.takeOver.take}
                </button>
              ) : (
                <button
                  type="button"
                  className={cx(m.btn, m.sm)}
                  disabled={s.busy || busy}
                  onClick={onHandBack}
                  data-home-migrate-hand-back={stage}
                >
                  <Icon icon={Undo2} size={15} />
                  {w.takeOver.handBack}
                </button>
              )}
            </div>
          ) : null}
        </div>
        <p>{s.text}</p>
        {children}
      </div>
    </section>
  );
}

function GroupRow({
  g,
  first,
  w,
  disabled,
  pending,
  onTake,
  onHandBack,
  pairs,
  open,
  onToggle,
}: {
  g: HomeMigrateGroupView;
  first: boolean;
  w: HomeMigrateWords;
  disabled: boolean;
  pending: boolean;
  onTake: () => void;
  onHandBack: () => void;
  pairs: readonly HomeMigratePairView[];
  open: boolean;
  onToggle: () => void;
}) {
  const pairsId = useId();
  const shown = open && pairs.length > 0;
  const lineIcon =
    g.tone === 'ok' ? (
      <Icon icon={Check} size={14} />
    ) : g.tone === 'warn' ? (
      <Icon icon={TriangleAlert} size={14} />
    ) : g.busy ? (
      <span className={cx(m.spin, tk.trSpin)} aria-hidden="true" />
    ) : g.actions.length === 0 && g.state === 'ready' ? (
      <Icon icon={CircleMinus} size={14} />
    ) : (
      <Icon icon={Clock} size={14} />
    );
  return (
    <div
      className={cx(tk.tr, first && tk.trFirst, g.state === 'needs_look' && m.trLook, shown && tk.trOpen)}
      data-home-migrate-group={g.group}
      data-home-migrate-group-state={g.state}
    >
      <div>
        {pairs.length ? (
          <button
            type="button"
            className={tk.tn}
            aria-expanded={shown}
            aria-controls={pairsId}
            onClick={onToggle}
            title={fillWords(w.takeOver.rooms.pairs, { group: g.name })}
          >
            <b>{g.name}</b>
          </button>
        ) : (
          <b>{g.name}</b>
        )}
        <small className={cx(g.tone === 'ok' && tk.trOk, g.tone === 'warn' && tk.trWarn)}>
          {lineIcon}
          <span>{g.line}</span>
        </small>
      </div>
      <div className={m.ta}>
        {g.busy ? (
          <button type="button" className={cx(m.btn, m.sm)} disabled aria-busy="true">
            {g.busy === 'take' ? w.takeOver.take : w.takeOver.handBack}
          </button>
        ) : null}
        {g.actions.includes('try_again') ? (
          <button type="button" className={cx(m.btn, m.sm)} disabled={disabled} onClick={onTake}>
            <Icon icon={RefreshCw} size={15} />
            {w.takeOver.tryAgain}
          </button>
        ) : null}
        {g.actions.includes('take') ? (
          <button
            type="button"
            className={cx(m.btn, m.sm, shown && m.pri)}
            disabled={disabled}
            aria-busy={pending || undefined}
            onClick={onTake}
            data-home-migrate-take-group={g.group}
          >
            {w.takeOver.take}
          </button>
        ) : null}
        {g.actions.includes('hand_back') ? (
          <button
            type="button"
            className={cx(m.btn, m.sm, g.state === 'needs_look' && m.ghost)}
            disabled={disabled}
            onClick={onHandBack}
            data-home-migrate-hand-back-group={g.group}
          >
            {g.state === 'needs_look' ? null : <Icon icon={Undo2} size={15} />}
            {w.takeOver.handBack}
          </button>
        ) : null}
      </div>
      {shown ? (
        <div className={tk.pairs} id={pairsId} data-home-migrate-pairs="">
          {pairs.map((p) => (
            <div key={p.key} className={tk.pair}>
              <div>
                <b>{p.ha}</b>
                <small className={cx(m.mono, tk.pairMono)}>{p.entity}</small>
                <small>{w.takeOver.rooms.goesOff}</small>
              </div>
              <span className={tk.pairAr} aria-hidden="true">
                <Icon icon={ArrowRight} size={16} />
              </span>
              <div className={tk.pairHm}>
                <b>{p.name}</b>
                <span>{p.says}</span>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
