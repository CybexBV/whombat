/**
 * Where each thing of the house stands during the familiar move-in (Home API 2.22, `migration.status`): what keeps
 * working without Home Assistant, what still blocks switching it off and what to do about each, the owner's switch for
 * lights through Home Assistant while the home moves, and every thing a page at a time with its reasons and actions
 * folded behind Details. The Home box answers from the last Bring in and its own evidence: nothing here asks Home
 * Assistant, waits on Shadow's score or reads again by itself.
 */
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
  type HomeMoveInAction,
  type HomeMoveInCompatibilityView,
  type HomeMoveInRowView,
  type HomeMoveInStatusView,
  homeAppErrorText,
  homeEntitiesEntryLine,
  homeEntitiesOffered,
  homeEntitiesWords,
  homeLedgerEntryLine,
  homeLedgerMayRead,
  homeLedgerSpoken,
  homeLedgerWords,
  homeMaintenanceReviewWords,
  homeMoveInCompatibilityView,
  homeMoveInStatusView,
  homeMoveInWords,
} from '@whombat/client/home-box-app';
import {
  useHomeEntities,
  useHomeLedger,
  useHomeMoveInCompatibility,
  useHomeMoveInStatus,
} from '@whombat/client/home-box-app/react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  ClipboardList,
  History,
  Lightbulb,
  TriangleAlert,
} from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { useSearchUpdate } from '../../app/routing/navigation';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { SegmentedControl } from '../../components/SegmentedControl';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { EntityCoverage } from './HomeEntityCoverage';
import { MaintenanceReview, maintenanceReviewShown } from './HomeMaintenanceReview';
import m from './HomeMigrate.module.css';
import { Chip, type Ctx, HaMark } from './HomeMigrateBits';
import { MigrationLedger } from './HomeMigrationLedger';
import x from './HomeMoveIn.module.css';
import { MoveAsk } from './MoveQuestion';

type MoveInState = HomeMoveInRowView['state'];

const TONE: Record<HomeMoveInRowView['withoutTone'], string | undefined> = {
  keeps: x.keeps,
  partly: x.partly,
  stops: x.stops,
};

/** Where a blocker's or a row's action leads: the move's own steps and pages, or a filter of this page. */
function useMoveInAct(ctx: Ctx, filter: (f: { state: MoveInState | null; stops: boolean }) => void) {
  const navigate = useNavigate();
  const migrate = (search: Record<string, true>) =>
    void navigate({ to: `${ctx.here.base}/migrate` as never, search: search as never });
  return (a: HomeMoveInAction, compat: () => void) => {
    switch (a.kind) {
      case 'filter':
        return filter({ state: a.state, stops: false });
      case 'stops':
        return filter({ state: null, stops: true });
      case 'bring_in':
        return migrate({ bring: true });
      case 'review':
        return migrate({ review: true });
      case 'take_over':
        return migrate({ take: true });
      case 'check':
        return void navigate({ to: `${ctx.here.base}/automations/switch-over` as never });
      case 'replace':
      case 'connector':
        return void navigate({ to: `${ctx.here.base}/discover` as never });
      case 'compatibility':
        return compat();
    }
  };
}

/** Whether the page offers Home Assistant's automations one by one: from 2.24, to owners and admins. */
function ledgerShown(ctx: Ctx): boolean {
  return homeLedgerSpoken(ctx.here.version) && homeLedgerMayRead(ctx.here.role);
}

/** Whether the page offers Home Assistant's entries by what each needs: from 2.27, to owners and admins. */
function entitiesShown(ctx: Ctx): boolean {
  return homeEntitiesOffered(ctx.here.version, ctx.here.role);
}

type View = 'things' | 'automations' | 'entries' | 'maintenance';

/**
 * The page: `onBack` returns to where the move stands. From Home API 2.24 owners and admins switch between the things
 * of the house and Home Assistant's automations one by one, from 2.27 its entries by what each needs, and from 2.35 its
 * maintenance jobs, kept in the address (`ledger`, `entities`, `maintenance`) so Back from a next step returns to them.
 */
export function MoveInStatus({ ctx, onBack }: { ctx: Ctx; onBack: () => void }) {
  const { o, w } = ctx;
  const updateSearch = useSearchUpdate();
  const search = useSearch({ strict: false }) as { ledger?: true; entities?: true; maintenance?: true };
  const mw = useMemo(() => homeMoveInWords(o.locale), [o.locale]);
  const lw = useMemo(() => homeLedgerWords(o.locale), [o.locale]);
  const ew = useMemo(() => homeEntitiesWords(o.locale), [o.locale]);
  const rw = useMemo(() => homeMaintenanceReviewWords(o.locale), [o.locale]);
  const ledgerOn = ledgerShown(ctx);
  const entitiesOn = entitiesShown(ctx);
  const maintenanceOn = maintenanceReviewShown(ctx);
  const views: View[] = [
    'things',
    ...(ledgerOn ? (['automations'] as const) : []),
    ...(entitiesOn ? (['entries'] as const) : []),
    ...(maintenanceOn ? (['maintenance'] as const) : []),
  ];
  const view: View =
    maintenanceOn && search.maintenance === true
      ? 'maintenance'
      : entitiesOn && search.entities === true
        ? 'entries'
        : ledgerOn && search.ledger === true
          ? 'automations'
          : 'things';
  const choose = (v: View) =>
    void updateSearch(
      (prev) => ({
        ...prev,
        ledger: v === 'automations' ? true : undefined,
        entities: v === 'entries' ? true : undefined,
        maintenance: v === 'maintenance' ? true : undefined,
      }),
      { replace: true },
    );
  const labels = {
    things: lw.views.things,
    automations: lw.views.automations,
    entries: ew.view,
    maintenance: rw.view,
  };
  const switcher = (value: View) =>
    views.length > 1 ? (
      <ViewSwitch label={lw.views.label} labels={labels} views={views} value={value} onChange={choose} />
    ) : null;
  if (view === 'things')
    return (
      <Things ctx={ctx} onBack={onBack}>
        {switcher('things')}
      </Things>
    );
  return (
    <div
      data-home-move-in={view === 'entries' ? 'entities' : view === 'maintenance' ? 'maintenance' : 'ledger'}
    >
      <p className={m.kick}>
        <HaMark size={14} />
        {w.kick}
      </p>
      <div className={m.top}>
        <h1 className={m.title}>{mw.status.title}</h1>
        <div className={m.acts}>
          <button type="button" className={cx(m.btn, m.sm)} onClick={onBack} data-home-move-in-back="">
            <Icon icon={ChevronLeft} size={15} />
            {w.back}
          </button>
        </div>
      </div>
      {switcher(view)}
      {view === 'entries' ? (
        <EntityCoverage ctx={ctx} />
      ) : view === 'maintenance' ? (
        <MaintenanceReview key={ctx.here.box} ctx={ctx} />
      ) : (
        <div className={m.body}>
          <MigrationLedger ctx={ctx} />
        </div>
      )}
    </div>
  );
}

/** Things of the house, Home Assistant's automations one by one, its entries by what each needs, or its maintenance. */
function ViewSwitch({
  label,
  labels,
  views,
  value,
  onChange,
}: {
  label: string;
  labels: Record<View, string>;
  views: readonly View[];
  value: View;
  onChange: (v: View) => void;
}) {
  return (
    <div className={x.viewSwitch} data-home-move-in-view={value}>
      <SegmentedControl
        label={label}
        role="radiogroup"
        value={value}
        onChange={onChange}
        options={views.map((v) => ({ value: v, label: labels[v] }))}
      />
    </div>
  );
}

/** Where each thing of the house stands. */
function Things({ ctx, onBack, children }: { ctx: Ctx; onBack: () => void; children?: ReactNode }) {
  const { here, o, w } = ctx;
  const { t } = useWebI18n();
  const mw = useMemo(() => homeMoveInWords(o.locale), [o.locale]);
  const [filter, setFilter] = useState<{ state: MoveInState | null; stops: boolean }>({
    state: null,
    stops: false,
  });
  const [asking, setAsking] = useState(false);
  const status = useHomeMoveInStatus(here.app, filter.state ? { state: filter.state } : {});
  const view = useMemo(
    () => homeMoveInStatusView(status.data?.pages ?? [], here.role, o, filter.state),
    [status.data, here.role, o, filter.state],
  );
  const act = useMoveInAct(ctx, setFilter);
  const run = (a: HomeMoveInAction) => act(a, () => setAsking(true));
  const rows = view ? (filter.stops ? view.rows.filter((r) => r.withoutTone !== 'keeps') : view.rows) : [];
  return (
    <div data-home-move-in="status">
      <p className={m.kick}>
        <HaMark size={14} />
        {w.kick}
      </p>
      <div className={m.top}>
        <h1 className={m.title}>{mw.status.title}</h1>
        <div className={m.acts}>
          <MoveAsk start={{ kind: 'needs' }} />
          <button type="button" className={cx(m.btn, m.sm)} onClick={onBack} data-home-move-in-back="">
            <Icon icon={ChevronLeft} size={15} />
            {w.back}
          </button>
        </div>
      </div>
      {children}
      <p className={m.lead}>{mw.status.lead}</p>
      {view ? (
        <p className={m.sub}>
          {view.checked} · {view.broughtIn}
        </p>
      ) : null}
      <div className={m.body}>
        {!view ? (
          <section className={m.card}>
            <div className={cx(m.lr, m.lrFirst)}>
              {status.isError ? (
                <>
                  <span className={cx(m.tx, m.problem)} role="alert">
                    {t('hmi.status.loadFailed')}
                  </span>
                  <button type="button" className={cx(m.btn, m.sm)} onClick={() => void status.refetch()}>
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
            <p className={m.rnote} data-home-move-in-evidence="">
              <Icon icon={History} size={15} />
              <span>{view.evidence}</span>
            </p>
            <Summary view={view} filter={filter} onFilter={setFilter} t={t} />
            <Readiness view={view} onAct={run} />
            <Compatibility ctx={ctx} view={view.compatibility} asking={asking} onAsk={setAsking} />
            <section className={m.card} data-home-move-in-rows="">
              <div className={m.ch}>
                <span className={m.ic} aria-hidden="true">
                  <Icon icon={ClipboardList} size={18} />
                </span>
                <div>
                  <h3>{view.things}</h3>
                  <small>{view.routines}</small>
                </div>
              </div>
              <fieldset className={x.filters} aria-label={t('hmi.status.filters')}>
                {view.filters.map((f) => (
                  <button
                    key={f.state ?? 'all'}
                    type="button"
                    className={x.filter}
                    aria-pressed={!filter.stops && f.chosen}
                    onClick={() => setFilter({ state: f.state, stops: false })}
                    data-home-move-in-filter={f.state ?? 'all'}
                  >
                    {f.label}
                  </button>
                ))}
                <button
                  type="button"
                  className={x.filter}
                  aria-pressed={filter.stops}
                  onClick={() => setFilter({ state: null, stops: !filter.stops })}
                  data-home-move-in-filter="stops"
                >
                  {mw.status.without.stops}
                </button>
              </fieldset>
              {rows.map((r) => (
                <Row key={r.key} row={r} onAct={run} t={t} />
              ))}
              {rows.length === 0 && status.data ? (
                <div className={m.lr}>
                  <span className={m.tx}>
                    <small>{view.empty ?? mw.status.empty}</small>
                  </span>
                </div>
              ) : null}
              {view.more && status.hasNextPage ? (
                <div className={x.more}>
                  <button
                    type="button"
                    className={cx(m.btn, m.sm)}
                    disabled={status.isFetchingNextPage}
                    aria-busy={status.isFetchingNextPage || undefined}
                    onClick={() => void status.fetchNextPage()}
                    data-home-move-in-more=""
                  >
                    {view.more}
                  </button>
                </div>
              ) : null}
            </section>
          </>
        )}
      </div>
    </div>
  );
}

function Summary({
  view,
  filter,
  onFilter,
  t,
}: {
  view: HomeMoveInStatusView;
  filter: { state: MoveInState | null; stops: boolean };
  onFilter: (f: { state: MoveInState | null; stops: boolean }) => void;
  t: ReturnType<typeof useWebI18n>['t'];
}) {
  return (
    <section className={m.card} data-home-move-in-summary="">
      <div className={x.summary}>
        <div className={x.big}>
          <b className={x.keeps}>{view.keepsWorking}</b>
          <span>{[view.things, view.partly, view.stops].filter(Boolean).join(' · ')}</span>
        </div>
        {/* The share is already written beside it; the bar only shows it. */}
        <div className={x.meter} aria-hidden="true">
          <i style={{ width: `${view.keepsShare}%` }} />
        </div>
      </div>
      <fieldset className={x.states} aria-label={t('hmi.status.filters')}>
        {view.byState.map((s) => (
          <button
            key={s.state}
            type="button"
            className={x.state}
            aria-pressed={!filter.stops && filter.state === s.state}
            onClick={() => onFilter({ state: filter.state === s.state ? null : s.state, stops: false })}
            data-home-move-in-state={s.state}
          >
            <b>{s.countText}</b>
            <span>{s.label}</span>
          </button>
        ))}
      </fieldset>
    </section>
  );
}

function Readiness({ view, onAct }: { view: HomeMoveInStatusView; onAct: (a: HomeMoveInAction) => void }) {
  return (
    <section className={m.card} data-home-move-in-ready={view.ready ? 'yes' : 'no'}>
      <div className={m.ch}>
        <span className={cx(m.ic, view.ready ? m.icOk : m.icWarn)} aria-hidden="true">
          <Icon icon={view.ready ? Lightbulb : TriangleAlert} size={18} />
        </span>
        <div>
          <h3>{view.readiness}</h3>
          <small>{view.review}</small>
        </div>
      </div>
      {view.blockers.map((b) => (
        <div key={b.blocker} className={x.blocker} data-home-move-in-blocker={b.blocker}>
          <span className={m.tx}>
            <b>{b.text}</b>
          </span>
          <button type="button" className={cx(m.btn, m.sm)} onClick={() => onAct(b.action.action)}>
            {b.action.label}
          </button>
        </div>
      ))}
    </section>
  );
}

// Offer the same explicit opt-in beside the newly copied start, before technical review.
export function StartCompatibility({ ctx }: { ctx: Ctx }) {
  const [asking, setAsking] = useState(false);
  const status = useHomeMoveInStatus(ctx.here.app, {}, ctx.here.role === 'owner');
  const current = status.data?.pages[0]?.compatibility;
  if (!current || ctx.here.role !== 'owner' || (!current.available && !current.enabled)) return null;
  return (
    <Compatibility
      ctx={ctx}
      view={homeMoveInCompatibilityView(current, ctx.here.role, ctx.o)}
      asking={asking}
      onAsk={setAsking}
    />
  );
}

/**
 * Switching lights through Home Assistant while the home moves: off until the owner says yes after reading what it
 * does, which only lights, and that a tap goes once. The owner pauses it with one press; others read it.
 */
function Compatibility({
  ctx,
  view,
  asking,
  onAsk,
}: {
  ctx: Ctx;
  view: HomeMoveInCompatibilityView;
  asking: boolean;
  onAsk: (open: boolean) => void;
}) {
  const { t } = useWebI18n();
  const toast = useToast();
  const mw = useMemo(() => homeMoveInWords(ctx.o.locale), [ctx.o.locale]);
  const set = useHomeMoveInCompatibility(ctx.here.app);
  const fail = (e: unknown) => toast.show(homeAppErrorText(e, ctx.o));
  return (
    <section className={m.card} data-home-move-in-compat={view.on ? 'on' : 'off'}>
      <div className={cx(m.ch, m.chWrap)}>
        <span className={m.ic} aria-hidden="true">
          <Icon icon={Lightbulb} size={18} />
        </span>
        <div>
          <h3>{view.title}</h3>
          <small>{view.state}</small>
        </div>
        <span className={m.chAside}>
          <Chip tone={view.on ? 'ok' : 'plain'}>{view.label}</Chip>
        </span>
      </div>
      <div className={x.compatState}>
        <p>{view.line}</p>
        {view.renew ? (
          <p className={m.footNote} data-home-move-in-compat-renew="">
            {view.renew}
          </p>
        ) : null}
        {view.why ? (
          <p className={cx(m.rnote, m.rnoteWarn)} data-home-move-in-compat-why={view.whyCode ?? ''}>
            <Icon icon={TriangleAlert} size={15} />
            <span>{view.why}</span>
          </p>
        ) : null}
        {view.ownerNote ? <p className={m.footNote}>{view.ownerNote}</p> : null}
        {view.mayTurnOn || view.mayTurnOff ? (
          <div className={x.acts}>
            {view.mayTurnOn ? (
              <button
                type="button"
                className={cx(m.btn, m.sm)}
                onClick={() => onAsk(true)}
                data-home-move-in-compat-on=""
              >
                {mw.status.actions.compatibility}
              </button>
            ) : null}
            {view.mayTurnOff ? (
              <button
                type="button"
                className={cx(m.btn, m.sm)}
                disabled={set.isPending}
                aria-busy={set.isPending || undefined}
                onClick={() => set.mutate(false, { onError: fail })}
                data-home-move-in-compat-off=""
              >
                {t('hmi.compat.off')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <Modal open={asking && view.mayTurnOn} onOpenChange={(open) => !open && onAsk(false)}>
        <ModalTitle className={m.dlgTitle}>{view.ask.title}</ModalTitle>
        <div>
          <p className={m.dlgText}>{view.ask.line}</p>
          <p className={m.dlgText}>{view.line}</p>
          <p className={m.dlgText}>{view.ask.renew}</p>
          <div className={m.dacts}>
            <button type="button" className={cx(m.btn, m.lg)} onClick={() => onAsk(false)}>
              {view.ask.no}
            </button>
            <button
              type="button"
              className={cx(m.btn, m.lg, m.pri)}
              disabled={set.isPending}
              aria-busy={set.isPending || undefined}
              onClick={() => set.mutate(true, { onSuccess: () => onAsk(false), onError: fail })}
              data-home-move-in-compat-yes=""
            >
              {view.ask.yes}
            </button>
          </div>
        </div>
      </Modal>
    </section>
  );
}

/** One thing: its name, room, where it stands and whether it keeps working; the rest behind Details. */
function Row({
  row: r,
  onAct,
  t,
}: {
  row: HomeMoveInRowView;
  onAct: (a: HomeMoveInAction) => void;
  t: ReturnType<typeof useWebI18n>['t'];
}) {
  const [open, setOpen] = useState(false);
  const id = `move-in-${r.key}`;
  return (
    <div className={x.row} data-home-move-in-row={r.key} data-home-move-in-row-state={r.state}>
      <button
        type="button"
        className={x.rowHead}
        aria-expanded={open}
        aria-controls={id}
        aria-label={`${r.name}, ${open ? t('hmi.status.hide') : t('hmi.status.details')}`}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={m.tx}>
          <b>{r.name}</b>
          <small>
            {r.room} · <span className={TONE[r.withoutTone]}>{r.without}</span>
          </small>
        </span>
        <Chip tone={r.state === 'native' ? 'ok' : r.state === 'attention' ? 'warn' : 'plain'}>
          {r.stateLabel}
        </Chip>
        <Icon icon={open ? ChevronUp : ChevronDown} size={16} />
      </button>
      {open ? (
        <div className={x.detail} id={id}>
          <dl className={x.dl}>
            <dt>{r.stateLabel}</dt>
            <dd>{r.stateLine}</dd>
            {r.reasons.length > 0 ? (
              <>
                <dt>{t('hmi.status.why')}</dt>
                <dd>
                  <ul>
                    {r.reasons.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                </dd>
              </>
            ) : null}
            {r.reading ? (
              <>
                <dt>{t('hmi.status.reading')}</dt>
                <dd>
                  <b>{r.reading.value}</b> · {r.reading.line}
                </dd>
              </>
            ) : null}
            {r.controls.length > 0 ? (
              <>
                <dt>{t('hmi.status.controls')}</dt>
                <dd>
                  {r.controls.map((c) => (
                    <div key={c.control}>
                      {c.label} · {c.line}
                    </div>
                  ))}
                </dd>
              </>
            ) : null}
            {r.verification ? (
              <>
                <dt aria-hidden="true" />
                <dd>{r.verification}</dd>
              </>
            ) : null}
            <dt aria-hidden="true" />
            <dd>
              {r.usedBy}
              {r.review ? ` · ${r.review}` : ''}
            </dd>
          </dl>
          <div className={x.acts}>
            {r.actions.map((a) => (
              <button
                key={a.action.kind}
                type="button"
                className={cx(m.btn, m.sm)}
                onClick={() => onAct(a.action)}
                data-home-move-in-row-action={a.action.kind}
              >
                {a.label}
              </button>
            ))}
            {r.state !== 'native' ? <MoveAsk start={{ kind: 'gap', key: r.key }} /> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Where the move stands, in one card on the move's own pages once the home is brought in: what keeps working without
 * Home Assistant, Open for the whole breakdown and the start screens. Reads the first page the breakdown reads too.
 */
export function MoveInEntry({
  ctx,
  onStatus,
  onStarts,
  onLedger,
  onEntities,
}: {
  ctx: Ctx;
  onStatus: () => void;
  onStarts: () => void;
  /** From 2.24, owners and admins: Home Assistant's automations one by one. */
  onLedger?: () => void;
  /** From 2.27, owners and admins: Home Assistant's entries by what each needs. */
  onEntities?: () => void;
}) {
  const { here, o } = ctx;
  const { t } = useWebI18n();
  const mw = useMemo(() => homeMoveInWords(o.locale), [o.locale]);
  const lw = useMemo(() => homeLedgerWords(o.locale), [o.locale]);
  const status = useHomeMoveInStatus(here.app, {});
  const shown = ledgerShown(ctx) && !!onLedger;
  const ledger = useHomeLedger(here.app, {
    version: here.version,
    role: here.role,
    route: here.state.phase === 'open' ? here.state.route : null,
    connected: here.state.phase === 'open',
    enabled: shown,
  });
  const ledgerLine =
    shown && ledger.access.view === 'ledger' ? homeLedgerEntryLine(ledger.access.summary, o) : null;
  const ew = useMemo(() => homeEntitiesWords(o.locale), [o.locale]);
  const entitiesOn = entitiesShown(ctx) && !!onEntities;
  const entities = useHomeEntities(here.app, {
    version: here.version,
    role: here.role,
    route: here.state.phase === 'open' ? here.state.route : null,
    connected: here.state.phase === 'open',
    enabled: entitiesOn,
  });
  const entitiesLine =
    entitiesOn && entities.access.view === 'coverage'
      ? homeEntitiesEntryLine(entities.access.summary, o)
      : null;
  const first = status.data?.pages[0];
  const view = useMemo(
    () => (first ? homeMoveInStatusView([first], here.role, o) : null),
    [first, here.role, o],
  );
  if (!view) return null;
  return (
    <section className={cx(m.card, m.lkline)} data-home-move-in-entry={view.ready ? 'ready' : 'moving'}>
      <span className={cx(m.ic, view.ready ? m.icOk : undefined)} aria-hidden="true">
        <Icon icon={ClipboardList} size={18} />
      </span>
      <div className={m.tx}>
        <b>{mw.status.title}</b>
        <p>
          {view.things} · {view.keepsWorking}
        </p>
        <p>{view.readiness}</p>
        {ledgerLine ? <p data-home-move-in-entry-ledger-line="">{ledgerLine}</p> : null}
        {entitiesLine ? <p data-home-move-in-entry-entities-line="">{entitiesLine}</p> : null}
      </div>
      <div className={x.acts}>
        <button
          type="button"
          className={cx(m.btn, m.sm)}
          onClick={onStarts}
          data-home-move-in-entry-starts=""
        >
          {mw.starts.title}
        </button>
        {shown && onLedger ? (
          <button
            type="button"
            className={cx(m.btn, m.sm)}
            onClick={onLedger}
            data-home-move-in-entry-ledger=""
          >
            {lw.entry.open}
          </button>
        ) : null}
        {entitiesOn && onEntities ? (
          <button
            type="button"
            className={cx(m.btn, m.sm)}
            onClick={onEntities}
            data-home-move-in-entry-entities=""
          >
            {ew.entry.open}
          </button>
        ) : null}
        <button
          type="button"
          className={cx(m.btn, m.sm, m.pri)}
          onClick={onStatus}
          data-home-move-in-entry-open=""
        >
          {t('hmi.status.details')}
        </button>
      </div>
    </section>
  );
}
