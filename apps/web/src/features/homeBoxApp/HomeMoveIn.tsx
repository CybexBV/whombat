/**
 * The familiar move-in on the web (Home API 2.22, `docs/contracts/home-move-in.md`): where Bring in reads (the Home box's
 * connection, Home Assistant's folder through one of the person's Whombats, or both in one preview, with an explicit
 * choice when both can't go), and each person's start screen made again from the dashboard they opened first in Home
 * Assistant, offered right after Bring in so Home is usable before the rest of the move. Where each thing stands is in
 * HomeMoveInStatus.tsx. Nothing here reads Home Assistant unless the person asks, and nothing is sent twice.
 */
import { Link } from '@tanstack/react-router';
import { homeSetupWords } from '@whombat/client/home-box';
import {
  fillWords,
  type HomeFolderChoice,
  type HomeMoveInNotCopiedView,
  type HomeMoveInStartsResult,
  type HomeMoveInStartsView,
  homeAppErrorText,
  homeFolderCombinedRetryText,
  homeFolderProblemText,
  homeFolderStageText,
  homeMoveInNotCopiedForAsk,
  homeMoveInSpoken,
  homeMoveInStartsDone,
  homeMoveInStartsView,
  homeMoveInWords,
  type Migration,
} from '@whombat/client/home-box-app';
import {
  type HomeMigrateWhombat,
  useHomeAssistantConnection,
  useHomeBringInFolder,
  useHomeMoveInStarts,
} from '@whombat/client/home-box-app/react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  FolderOpen,
  LayoutDashboard,
  Sparkle,
  Star,
  TriangleAlert,
  Users,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import type { HomeBoxHere } from './context';
import m from './HomeMigrate.module.css';
import { Chip, type Ctx, StepsHead } from './HomeMigrateBits';
import x from './HomeMoveIn.module.css';
import { StartCompatibility } from './HomeMoveInStatus';
import { MoveAsk } from './MoveQuestion';

/* Where Bring in reads ------------------------------------------------------------------------------------------- */

const NO_WHOMBATS: readonly HomeMigrateWhombat[] = [];
const noWhombats = () => NO_WHOMBATS;
const noChange = () => () => {};
/** How often the page asks the app to keep its sessions with the person's Whombats open, as step 1 does. */
const HOLD_WHOMBATS_MS = 20_000;

/** The person's own Whombats the app holds, kept open while the page shows; none when `here` is null. */
function useHeldWhombats(here: HomeBoxHere | null): readonly HomeMigrateWhombat[] {
  const hub = here?.hub ?? null;
  const whombats = useSyncExternalStore(
    hub?.subscribe ?? noChange,
    hub?.haWhombats ?? noWhombats,
    hub?.haWhombats ?? noWhombats,
  );
  useEffect(() => {
    if (!hub) return;
    hub.holdWhombats();
    const timer = setInterval(() => hub.holdWhombats(), HOLD_WHOMBATS_MS);
    return () => clearInterval(timer);
  }, [hub]);
  return whombats;
}

/** What Bring in reads: the Home box's connection, or a folder alone or with the connection in one preview. */
export type MoveInSource = { kind: 'live' } | { kind: 'folder'; key: string; both: boolean };

export const LIVE: MoveInSource = { kind: 'live' };

export const sameSource = (a: MoveInSource, b: MoveInSource) =>
  a.kind === b.kind && (a.kind === 'live' || (b.kind === 'folder' && a.key === b.key && a.both === b.both));

/**
 * Home Assistant's folder through the person's Whombats on a Home box at 2.22 (`enabled`): one preview of both only for
 * the exact Home Assistant the Home box reads with a connection that works now, as the move names it.
 */
export function useMoveInFolder(here: HomeBoxHere, mig: Migration, enabled: boolean) {
  const { tag } = useWebI18n();
  const spoken = enabled && homeMoveInSpoken(here.version);
  const conn = useHomeAssistantConnection(here.app, spoken).data?.connection ?? null;
  const url = mig.homeAssistant?.url ?? null;
  const ha = mig.homeAssistant?.ha ?? null;
  const works = conn?.state === 'ok';
  const combine = useMemo(() => (spoken && works && url ? { url, ha } : null), [spoken, works, url, ha]);
  return useHomeBringInFolder(here.app, useHeldWhombats(spoken ? here : null), url, {
    enabled: spoken,
    locale: tag ?? null,
    combine,
  });
}

export type MoveInFolder = ReturnType<typeof useMoveInFolder>;

/**
 * Where Bring in reads, under its preview: the Home box's connection, each folder alone and, for the Home Assistant the
 * Home box reads, the folder and the connection together. Read it reads the one picked; nothing is read another way by
 * itself.
 */
export function MoveInSources({
  folder,
  pick,
  onPick,
  onRead,
  reading,
}: {
  folder: MoveInFolder;
  pick: MoveInSource;
  onPick: (source: MoveInSource) => void;
  onRead: () => void;
  reading: boolean;
}) {
  const { t, tag } = useWebI18n();
  const id = useId();
  const sw = useMemo(() => homeSetupWords(tag).bringIn, [tag]);
  const picked = pick.kind === 'folder' ? folder.choices.find((c) => c.key === pick.key) : undefined;
  const stage = folder.stage && picked ? homeFolderStageText(folder.stage, picked.whombat, tag) : null;
  const row = (
    key: string,
    source: MoveInSource,
    title: string,
    line: string,
    disabled: boolean,
    kind: 'live' | 'both' | 'folder',
  ) => {
    const on = sameSource(pick, source);
    return (
      <label key={key} className={cx(x.pick, on && x.pickOn, disabled && x.pickOff)}>
        <input
          type="radio"
          name={`${id}-source`}
          checked={on}
          disabled={disabled || reading}
          onChange={() => onPick(source)}
          data-home-move-in-source={kind}
        />
        <span className={cx(x.mark, x.round)} aria-hidden="true" />
        <span className={m.tx}>
          <b>{title}</b>
          <small>{line}</small>
        </span>
      </label>
    );
  };
  return (
    <section className={m.card} data-home-move-in-sources="">
      <div className={m.ch}>
        <span className={m.ic} aria-hidden="true">
          <Icon icon={FolderOpen} size={18} />
        </span>
        <div>
          <h3 id={`${id}-title`}>{t('hmi.sources.title')}</h3>
          <small>{sw.onlyReads}</small>
        </div>
      </div>
      <fieldset className={x.choices} aria-labelledby={`${id}-title`}>
        {row('live', LIVE, sw.fromHa, sw.fromHaBoxLine, false, 'live')}
        {folder.choices
          .filter((c) => c.combines)
          .map((c) =>
            row(
              `both ${c.key}`,
              { kind: 'folder', key: c.key, both: true },
              t('hmi.sources.both'),
              t('hmi.sources.bothLine', { folder: c.title }),
              !c.ready,
              'both',
            ),
          )}
        {folder.choices.map((c) =>
          row(c.key, { kind: 'folder', key: c.key, both: false }, c.title, c.line, !c.ready, 'folder'),
        )}
      </fieldset>
      <div className={x.cardFoot}>
        <button
          type="button"
          className={cx(m.btn, m.sm)}
          onClick={onRead}
          disabled={reading}
          aria-busy={reading || undefined}
          data-home-move-in-read=""
        >
          {stage ?? (reading ? sw.reading : t('hmi.sources.read'))}
        </button>
      </div>
    </section>
  );
}

/**
 * Why the last read from a folder didn't come, and when it was of both sources, the one source that can still go,
 * offered as a choice: the page never reads it by itself.
 */
export function MoveInReadProblem({
  folder,
  choice,
  onLive,
  onFolderAlone,
}: {
  folder: MoveInFolder;
  choice: HomeFolderChoice | undefined;
  onLive: () => void;
  onFolderAlone: () => void;
}) {
  const { t, tag } = useWebI18n();
  const error = folder.read.error;
  if (!error) return null;
  const retry = folder.retry ? homeFolderCombinedRetryText(folder.retry, tag) : null;
  return (
    <div className={x.compatState} data-home-move-in-read-problem={folder.retry ?? 'failed'}>
      <p className={cx(m.rnote, m.rnoteWarn)} role="alert">
        <Icon icon={TriangleAlert} size={15} />
        <span>
          {retry ? retry.line : choice ? homeFolderProblemText(error, choice, tag) : homeAppErrorText(error)}
          {retry ? (
            <>
              <br />
              {t('hmi.sources.fallback')}
            </>
          ) : null}
        </span>
      </p>
      {retry ? (
        <div className={x.acts}>
          <button
            type="button"
            className={cx(m.btn, m.sm)}
            onClick={folder.retry === 'live' ? onLive : onFolderAlone}
            data-home-move-in-fallback={folder.retry ?? ''}
          >
            {retry.button}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/* The start screens ---------------------------------------------------------------------------------------------- */

const LAYOUT_ICONS = { familiar: LayoutDashboard, improve: Sparkle, fresh: Star } as const;

/**
 * Each person's start screen, right after Bring in (owners and admins): how Home should look, the asker's start (the
 * one Home Assistant opened first for them, or another they pick), the household's and a wall tablet's only on their
 * explicit yes, and what is copied. `onNext` goes on to the rest of the move; `improve` when Home's AI is to look at
 * the dashboards next.
 */
export function MoveInStarts({
  ctx,
  onNext,
  restart = false,
}: {
  ctx: Ctx;
  onNext: (improve: boolean) => void;
  restart?: boolean;
}) {
  const { here, o, w } = ctx;
  const { t } = useWebI18n();
  const toast = useToast();
  const mw = useMemo(() => homeMoveInWords(o.locale), [o.locale]);
  const id = useId();
  const { ha, mine, choices, choose, plan, run, copying, names } = useHomeMoveInStarts(
    here.app,
    true,
    restart,
  );
  const view = plan ? homeMoveInStartsView(plan, choices, o) : null;
  if (run.data && plan)
    return <StartsDone ctx={ctx} result={run.data} names={names} improve={plan.ai} onNext={onNext} />;
  const go = () => {
    if (!plan || !view || choices.layout === 'fresh' || plan.steps.length === 0) return onNext(!!plan?.ai);
    run.mutate(undefined, { onError: (e) => toast.show(homeAppErrorText(e, o)) });
  };
  const recommended = ha.data?.recommended?.yours ?? ha.data?.recommended?.home ?? null;
  const own = plan?.steps.find(
    (s) => s.kind === 'bring_in' && s.path === plan.yours?.path && s.input.startFor !== 'matched',
  );
  const failed = ha.isError || mine.isError;
  return (
    <div data-home-migrate-step="bring_in" data-home-move-in="starts">
      <StepsHead ctx={ctx} step="bring_in" title={mw.starts.title} lead={mw.starts.lead} />
      <div className={m.body}>
        {!view || !plan || !ha.data ? (
          <section className={m.card}>
            <div className={cx(m.lr, m.lrFirst)}>
              {failed ? (
                <>
                  <span className={cx(m.tx, m.problem)} role="alert">
                    {t('hmi.starts.readFailed')}
                  </span>
                  <button
                    type="button"
                    className={cx(m.btn, m.sm)}
                    onClick={() => {
                      void ha.refetch();
                      void mine.refetch();
                    }}
                  >
                    {t('common.tryAgain')}
                  </button>
                </>
              ) : (
                <Chip tone="plain" busy>
                  {t('common.loading')}
                </Chip>
              )}
            </div>
          </section>
        ) : (
          <>
            <section className={m.card} data-home-move-in-layouts="">
              <div className={m.ch}>
                <div>
                  <h3 id={`${id}-layout`}>{view.layoutTitle}</h3>
                </div>
              </div>
              <fieldset className={x.layouts} aria-labelledby={`${id}-layout`}>
                {view.layouts.map((l) => (
                  <label
                    key={l.layout}
                    className={cx(x.layout, l.chosen && x.layoutOn)}
                    data-home-move-in-layout={l.layout}
                  >
                    <input
                      type="radio"
                      className={x.srOnly}
                      name={`${id}-layout`}
                      checked={l.chosen}
                      onChange={() => choose({ layout: l.layout })}
                    />
                    <b>
                      <Icon icon={LAYOUT_ICONS[l.layout]} size={16} />
                      {l.label}
                    </b>
                    <small>{l.line}</small>
                  </label>
                ))}
              </fieldset>
            </section>
            {choices.layout !== 'fresh' ? (
              <section className={m.card} data-home-move-in-yours="">
                <div className={m.ch}>
                  <span className={m.ic} aria-hidden="true">
                    <Icon icon={Star} size={18} />
                  </span>
                  <div>
                    <h3>{view.yours?.label ?? t('hmi.starts.yourStart')}</h3>
                    <small>{view.yours ? view.yours.name : view.yoursNone}</small>
                  </div>
                  {view.yours && plan.yours?.path === recommended && !choices.dashboard ? (
                    <span className={m.chAside}>
                      <Chip tone="ok">{t('hmi.starts.recommended')}</Chip>
                    </span>
                  ) : null}
                </div>
                {view.yours?.line ? <p className={x.note}>{view.yours.line}</p> : null}
                <div className={x.yours}>
                  <label className={x.field}>
                    {plan.yours ? t('hmi.starts.pick') : t('hmi.starts.pickNone')}
                    <select
                      className={m.select}
                      value={choices.dashboard ?? plan.yours?.path ?? ''}
                      onChange={(e) => {
                        if (e.target.value) choose({ dashboard: e.target.value, tablet: null });
                      }}
                      data-home-move-in-start-pick=""
                    >
                      {plan.yours ? null : <option value="">{t('hmi.starts.choose')}</option>}
                      {ha.data.dashboards.map((d) => (
                        <option key={d.path} value={d.path}>
                          {d.path === recommended ? `${d.title} · ${t('hmi.starts.recommended')}` : d.title}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {own ? (
                  <label className={cx(x.pick, choices.shareYours && x.pickOn)}>
                    <input
                      type="checkbox"
                      checked={choices.shareYours}
                      onChange={() => choose({ shareYours: !choices.shareYours })}
                      data-home-move-in-share-yours=""
                    />
                    <span className={x.mark} aria-hidden="true">
                      {choices.shareYours ? <Icon icon={Check} size={13} /> : null}
                    </span>
                    <span className={m.tx}>
                      <b>{t('hmi.starts.shareYours')}</b>
                      <small>{t('hmi.starts.shareYoursLine')}</small>
                    </span>
                  </label>
                ) : null}
                {view.privateNote ? <p className={x.note}>{view.privateNote}</p> : null}
              </section>
            ) : null}
            {view.household || view.tablet ? (
              <section className={m.card} data-home-move-in-others="">
                {view.household ? (
                  <label className={cx(x.pick, view.household.on && x.pickOn)}>
                    <input
                      type="checkbox"
                      checked={view.household.on}
                      onChange={() => choose({ household: !choices.household })}
                      data-home-move-in-household=""
                    />
                    <span className={x.mark} aria-hidden="true">
                      {view.household.on ? <Icon icon={Check} size={13} /> : null}
                    </span>
                    <span className={m.tx}>
                      <b>
                        <Icon icon={Users} size={15} /> {view.household.title}
                      </b>
                      <small>{view.household.line}</small>
                    </span>
                  </label>
                ) : null}
                {view.tablet ? (
                  <div className={cx(m.lr, !view.household && m.lrFirst)}>
                    <span className={m.tx}>
                      <b>{view.tablet.title}</b>
                      <small>{view.tablet.line}</small>
                    </span>
                    <select
                      className={m.select}
                      aria-label={view.tablet.title}
                      value={choices.tablet ?? ''}
                      onChange={(e) => choose({ tablet: e.target.value || null })}
                      data-home-move-in-tablet=""
                    >
                      <option value="">{view.tablet.none}</option>
                      {view.tablet.options.map((d) => (
                        <option key={d.path} value={d.path}>
                          {d.title}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
              </section>
            ) : null}
            <Copies view={view} copying={copying?.path ?? null} t={t} />
            {view.aiNext ? (
              <p className={m.rnote} data-home-move-in-ai-next="">
                <Icon icon={Sparkle} size={15} />
                <span>{view.aiNext}</span>
              </p>
            ) : null}
          </>
        )}
      </div>
      <StartsFoot
        ctx={ctx}
        primary={{
          label: copying
            ? fillWords(mw.starts.copying, { name: copying.title })
            : (view?.submit ?? w.continue),
          onClick: failed && !view ? () => onNext(false) : go,
        }}
        busy={run.isPending}
        disabled={!view && !failed}
      />
    </div>
  );
}

/** What the plan copies, one row each, with who sees it and whose start it becomes; what it leaves alone below. */
function Copies({
  view,
  copying,
  t,
}: {
  view: HomeMoveInStartsView;
  copying: string | null;
  t: ReturnType<typeof useWebI18n>['t'];
}) {
  if (view.rows.length === 0 && view.skipped.length === 0 && !view.nothing) return null;
  return (
    <section className={m.card} data-home-move-in-copies="">
      <div className={m.ch}>
        <div>
          <h3>{t('hmi.starts.copies')}</h3>
        </div>
      </div>
      {view.rows.map((r) => (
        <div key={r.path} className={m.lr} data-home-move-in-copy={r.path} aria-busy={copying === r.path}>
          <span className={m.gl} aria-hidden="true">
            <Icon icon={LayoutDashboard} size={16} />
          </span>
          <span className={m.tx}>
            <b>{r.name}</b>
            <small>{r.start}</small>
          </span>
          <span className={x.who}>
            <Chip tone="plain" busy={copying === r.path}>
              {r.who}
            </Chip>
          </span>
        </div>
      ))}
      {view.skipped.map((line) => (
        <div key={line} className={cx(m.lr, m.lrQuiet)}>
          <span className={m.tx}>
            <small>{line}</small>
          </span>
        </div>
      ))}
      {view.nothing ? (
        <div className={m.lr}>
          <span className={m.tx}>
            <small>{view.nothing}</small>
          </span>
        </div>
      ) : null}
    </section>
  );
}

function StartsFoot({
  ctx,
  primary,
  busy = false,
  disabled = false,
  extra,
}: {
  ctx: Ctx;
  primary: { label: string; onClick: () => void };
  busy?: boolean;
  disabled?: boolean;
  extra?: ReactNode;
}) {
  return (
    <div className={m.foot}>
      {extra}
      <span className={m.spacer} />
      <button
        type="button"
        className={cx(m.btn, m.ghost, m.lg)}
        onClick={ctx.later}
        title={ctx.w.laterNote}
        data-home-migrate-later=""
      >
        {ctx.w.later}
      </button>
      <button
        type="button"
        className={cx(m.btn, m.lg, m.pri)}
        onClick={primary.onClick}
        disabled={busy || disabled}
        aria-busy={busy || undefined}
        data-home-migrate-continue=""
      >
        {primary.label}
      </button>
    </div>
  );
}

/**
 * Copying is done: how it went, the person's familiar start shown at once with Open it now, what each copy left out
 * (folded, each part and why), and dashboard help where the layout is known. The rest of the move waits for Check the
 * rest.
 */
function StartsDone({
  ctx,
  result,
  names,
  improve,
  onNext,
}: {
  ctx: Ctx;
  result: HomeMoveInStartsResult;
  names: Readonly<Record<string, string>>;
  improve: boolean;
  onNext: (improve: boolean) => void;
}) {
  const { here, o } = ctx;
  const { t } = useWebI18n();
  const mw = useMemo(() => homeMoveInWords(o.locale), [o.locale]);
  const done = homeMoveInStartsDone(result, names, o);
  const start = result.start === undefined ? result.before : result.start;
  const shown = result.copied.find((c) => c.out.dashboard.id === start) ?? result.copied[0] ?? null;
  const isStart = shown !== null && shown.out.dashboard.id === start;
  const open = shown
    ? isStart
      ? here.base
      : `${here.base}/dashboards/${shown.out.dashboard.id}`
    : here.base;
  return (
    <div data-home-migrate-step="bring_in" data-home-move-in="starts-done">
      <StepsHead ctx={ctx} step="bring_in" title={mw.starts.title} lead={mw.starts.lead} />
      <div className={m.body}>
        <div className={x.okbanner} role="status">
          <span className={x.tick} aria-hidden="true">
            <Icon icon={Check} size={18} />
          </span>
          <div>
            <b>{done.done}</b>
            {done.lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        </div>
        {shown ? (
          <section className={m.card} data-home-move-in-familiar={shown.out.dashboard.id}>
            <div className={cx(m.ch, m.chWrap)}>
              <span className={m.ic} aria-hidden="true">
                <Icon icon={LayoutDashboard} size={18} />
              </span>
              <div>
                <h3>{shown.out.dashboard.name}</h3>
                <small>{isStart ? t('hmi.starts.yourStart') : shown.title}</small>
              </div>
              <span className={cx(m.chAside, x.acts)}>
                <MoveAsk
                  start={{ kind: 'dashboard' }}
                  layout={{
                    pages: shown.out.dashboard.pages,
                    madeBy: shown.out.dashboard.madeBy,
                    notCopied: homeMoveInNotCopiedForAsk(shown.out.notCopied),
                  }}
                />
                <Link
                  to={open as never}
                  className={cx(m.btn, m.sm, m.pri)}
                  data-home-move-in-open={shown.out.dashboard.id}
                >
                  {t('hmi.starts.openNow')}
                </Link>
              </span>
            </div>
            {shown.out.dashboard.pages.length > 0 ? (
              <ul className={x.pages} aria-label={t('hmi.starts.pages')}>
                {shown.out.dashboard.pages.map((p) => (
                  <li key={p.key} className={x.page}>
                    {p.title}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className={x.note}>{t('hmi.starts.openNowLine')}</p>
          </section>
        ) : null}
        {!shown && start ? (
          <Link to={here.base as never} className={cx(m.btn, m.sm, m.pri)} data-home-move-in-open={start}>
            {t('hmi.starts.openNow')}
          </Link>
        ) : null}
        {done.notCopied.length > 0 ? (
          <section className={m.card} data-home-move-in-left-out="">
            <div className={m.ch}>
              <div>
                <h3>{mw.starts.leftOut.title}</h3>
                <small>{mw.starts.leftOut.sub}</small>
              </div>
            </div>
            {done.notCopied.map((copy) => (
              <LeftOut
                key={copy.dashboard}
                copy={copy}
                show={mw.starts.leftOut.show}
                hide={mw.starts.leftOut.hide}
              />
            ))}
          </section>
        ) : null}
        {shown || start ? <StartCompatibility ctx={ctx} /> : null}
        {improve ? (
          <p className={m.rnote} data-home-move-in-ai-next="">
            <Icon icon={Sparkle} size={15} />
            <span>{mw.starts.aiNext}</span>
          </p>
        ) : null}
      </div>
      <StartsFoot ctx={ctx} primary={{ label: t('hmi.starts.next'), onClick: () => onNext(improve) }} />
    </div>
  );
}

/**
 * One copy and what it left out, folded: its name, who sees it and how much stayed behind; opened, each part as Home
 * Assistant names it and why. Names are the home's own data, shown as text only.
 */
function LeftOut({ copy, show, hide }: { copy: HomeMoveInNotCopiedView; show: string; hide: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className={x.row} data-home-move-in-left-out-copy={copy.dashboard}>
      <button
        type="button"
        className={x.rowHead}
        aria-expanded={open}
        aria-controls={`${id}-parts`}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={m.tx}>
          <b>{copy.name}</b>
          <small>{copy.summary}</small>
        </span>
        <Chip tone="plain">{copy.who}</Chip>
        <span className={x.toggle}>{open ? hide : show}</span>
        <Icon icon={open ? ChevronUp : ChevronDown} size={16} />
      </button>
      <ul className={x.parts} id={`${id}-parts`} hidden={!open} aria-label={copy.summary}>
        {copy.items.map((part, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: one card may be left out twice for different reasons
          <li key={`${part.what}-${i}`} className={x.part} data-home-move-in-left-out-part={part.why}>
            <span className={x.what}>{part.what}</span>
            <span className={x.why}>{part.reason}</span>
          </li>
        ))}
        {copy.more ? <li className={x.partMore}>{copy.more}</li> : null}
      </ul>
    </div>
  );
}
