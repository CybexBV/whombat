/**
 * Entity coverage of the move on the web (Home API 2.27, `migration.entities`): Home Assistant's entries by what each
 * needs, a tab of What still needs Home Assistant. The summary with the fixed list's score worked out from its counts
 * (an exact percentage, none for a list not read whole) and the one before it, the parallel tracks, what Home can't
 * support kept apart by kind, then the work left in order and, for the owner on the household's own routes, every entry
 * a page at a time with its checks read when opened, and the next fixed list previewed and confirmed once. Nothing here
 * records proof, links a value, switches a device or hands control over.
 */
import {
  type EntityBaselineAccept,
  type EntityQueueBucket,
  type EntityRow,
  type EntityStage,
  fillWords,
  type HomeEntitiesAccess,
  type HomeEntitiesSummaryView,
  type HomeEntityFilter,
  type HomeEntityQueueFilter,
  homeAppErrorText,
  homeEntitiesBucketView,
  homeEntitiesFiltered,
  homeEntitiesReadOnlyText,
  homeEntitiesSummaryView,
  homeEntitiesUnavailableText,
  homeEntitiesWords,
  homeEntityAcceptChoice,
  homeEntityDetailView,
  homeEntityFilterOptions,
  homeEntityPickable,
  homeEntityPreviewView,
  homeEntityRefusalText,
  homeEntityRowView,
} from '@whombat/client/home-box-app';
import {
  HomeEntitiesRefused,
  useHomeEntities,
  useHomeEntity,
  useHomeEntityBaseline,
  useHomeEntityEntries,
  useHomeEntityQueue,
} from '@whombat/client/home-box-app/react';
import { ChevronDown, ChevronUp, Gauge, History, Layers, RefreshCw, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Tabs } from '../../components/Tabs';
import { useWebI18n } from '../../i18n/provider';
import e from './HomeEntityCoverage.module.css';
import m from './HomeMigrate.module.css';
import { Chip, type MoveCtx } from './HomeMigrateBits';
import l from './HomeMigrationLedger.module.css';

type Section = 'queue' | 'entries' | 'changes';
type Words = ReturnType<typeof homeEntitiesWords>;
type Coverage = Extract<HomeEntitiesAccess, { view: 'coverage' }>;
type Baseline = ReturnType<typeof useHomeEntityBaseline>;

/** What the part has to hand on What still needs Home Assistant: the Home box and the words' options. */
type Ctx = Pick<MoveCtx, 'here' | 'o'>;

/** The route of the session open now; null while it isn't. */
function routeOf(ctx: Ctx) {
  return ctx.here.state.phase === 'open' ? ctx.here.state.route : null;
}

/** Entity coverage, for a Home box that speaks 2.27, to its owner and admins. */
export function EntityCoverage({ ctx }: { ctx: Ctx }) {
  const { here, o } = ctx;
  const { t } = useWebI18n();
  const ew = useMemo(() => homeEntitiesWords(o.locale), [o.locale]);
  const coverage = useHomeEntities(here.app, {
    version: here.version,
    role: here.role,
    route: routeOf(ctx),
    connected: here.state.phase === 'open',
  });
  const { access } = coverage;
  if (access.view === 'older') return null;
  if (access.view === 'unavailable' && !coverage.loading && !coverage.error)
    return (
      <section className={m.card} data-home-entities="unavailable">
        <div className={cx(m.lr, m.first)}>
          <span className={m.tx} role="status">
            {homeEntitiesUnavailableText(access.why, o)}
          </span>
          {access.why !== 'member' ? (
            <button type="button" className={cx(m.btn, m.sm)} onClick={coverage.readAgain}>
              {ew.access.readAgain}
            </button>
          ) : null}
        </div>
      </section>
    );
  if (access.view !== 'coverage')
    return (
      <section className={m.card} data-home-entities={coverage.error ? 'failed' : 'loading'}>
        <div className={cx(m.lr, m.first)}>
          {coverage.error ? (
            <>
              <span className={cx(m.tx, l.problem)} role="alert">
                {homeAppErrorText(coverage.error, o)}
              </span>
              <button type="button" className={cx(m.btn, m.sm)} onClick={coverage.readAgain}>
                {t('common.tryAgain')}
              </button>
            </>
          ) : (
            <Chip tone="plain" busy>
              {ew.access.loading}
            </Chip>
          )}
        </div>
      </section>
    );
  return (
    <CoverageBody
      key={here.box}
      ctx={ctx}
      access={access}
      reading={coverage.reading}
      readAgain={coverage.readAgain}
      ew={ew}
    />
  );
}

function CoverageBody({
  ctx,
  access,
  reading,
  readAgain,
  ew,
}: {
  ctx: Ctx;
  access: Coverage;
  reading: boolean;
  readAgain: () => void;
  ew: Words;
}) {
  const { o } = ctx;
  const view = useMemo(() => homeEntitiesSummaryView(access.summary, o), [access.summary, o]);
  const [section, setSection] = useState<Section>('queue');
  const [filter, setFilter] = useState<HomeEntityFilter>({});
  const ids = useId();
  const readOnly = homeEntitiesReadOnlyText(access, o);
  const showStage = (stage: EntityStage) => {
    setFilter((f) => (f.stage === stage ? { ...f, stage: undefined } : { ...f, stage }));
    setSection('entries');
  };
  // Entries and the fixed list are the owner's, on the household's own routes: everyone else sees the queue.
  const tabs = access.entries
    ? ([
        { key: 'queue', label: ew.sections.queue, meta: view.queue },
        { key: 'entries', label: ew.sections.entries, meta: view.total },
        { key: 'changes', label: ew.sections.changes, meta: view.waiting },
      ] as const)
    : ([{ key: 'queue', label: ew.sections.queue, meta: view.queue }] as const);
  const shown: Section = access.entries ? section : 'queue';
  return (
    <div className={m.body} data-home-entities="coverage" data-home-entities-revision={view.revision}>
      <Summary view={view} ew={ew} filter={filter} onStage={access.entries ? showStage : null} />
      <div
        className={cx(
          m.rnote,
          l.accessNote,
          access.readOnly === 'offline' || access.readOnly === 'stale' ? m.warn : undefined,
        )}
      >
        <Icon icon={History} size={15} />
        <span className={l.access}>
          <span>{view.checked}.</span>
          <span data-home-entities-inventory="">{view.inventory}</span>
          {readOnly ? (
            <span role="status" data-home-entities-readonly={access.readOnly ?? ''}>
              {readOnly}
            </span>
          ) : null}
          <span>{view.nothingChanges}</span>
        </span>
        <button
          type="button"
          className={cx(m.btn, m.sm, l.again)}
          onClick={readAgain}
          disabled={reading}
          aria-busy={reading || undefined}
          data-home-entities-read-again=""
        >
          <Icon icon={RefreshCw} size={14} />
          {ew.access.readAgain}
        </button>
      </div>
      <Tracks view={view} ew={ew} />
      <Unsupported view={view} ew={ew} />
      <section className={m.card} data-home-entities-parts="">
        <Tabs
          label={ew.sections.label}
          idPrefix={`${ids}-tab`}
          panelId={`${ids}-panel`}
          value={shown}
          onChange={setSection}
          className={cx(l.tabs, tabs.length === 3 ? e.tabs3 : e.tabs1)}
          tabClassName={l.tab}
          tabs={tabs}
        />
        <div id={`${ids}-panel`} role="tabpanel" aria-labelledby={`${ids}-tab-${shown}`}>
          {shown === 'queue' ? (
            <Queue ctx={ctx} access={access} ew={ew} />
          ) : shown === 'entries' ? (
            <Entries ctx={ctx} access={access} filter={filter} onFilter={setFilter} ew={ew} />
          ) : (
            <Changes ctx={ctx} access={access} view={view} ew={ew} />
          )}
        </div>
        {access.readOnly === 'admin' || access.readOnly === 'relay' ? (
          <p className={cx(l.small, e.pad)} data-home-entities-owner-only="">
            {ew.baseline.ownerOnly}
          </p>
        ) : null}
      </section>
    </div>
  );
}

/* The summary ---------------------------------------------------------------------------------------------------- */

function Summary({
  view,
  ew,
  filter,
  onStage,
}: {
  view: HomeEntitiesSummaryView;
  ew: Words;
  filter: HomeEntityFilter;
  /** Only the owner opens entries by stage; everyone else reads the counts. */
  onStage: ((stage: EntityStage) => void) | null;
}) {
  const s = view.score;
  return (
    <section className={m.card} data-home-entities-summary="">
      <div className={m.ch}>
        <span className={cx(m.ic, s?.met ? m.ok : undefined)} aria-hidden="true">
          <Icon icon={Gauge} size={18} />
        </span>
        <div>
          <h3>{view.title}</h3>
          <small>{view.lead}</small>
        </div>
      </div>
      <div className={l.summary}>
        {s ? (
          <>
            <div className={l.big}>
              <b className={s.met ? l.keeps : undefined} data-home-entities-score={s.independent}>
                {s.headline}
              </b>
              <span data-home-entities-percent={s.percent ? '' : 'none'}>{s.percentLine}</span>
              <span className={l.target}>
                <Chip tone={s.met ? 'ok' : 'plain'}>{s.target}</Chip>
              </span>
            </div>
            {/* The numbers are written beside it; the bar only shows them, with a mark where the target is. */}
            {s.share !== null && s.neededShare !== null ? (
              <div className={l.meter} aria-hidden="true">
                <i style={{ width: `${s.share}%` }} />
                <span className={l.needed} style={{ left: `${s.neededShare}%` }} />
              </div>
            ) : null}
            <p className={l.small}>
              {[s.needed, s.remaining].filter(Boolean).join(' · ')}
              {s.targetLine ? ` ${s.targetLine}` : ''}
            </p>
            <p className={l.small}>{s.baseline}</p>
            {s.where ? (
              <p className={l.small} data-home-entities-where="">
                {s.where}
              </p>
            ) : null}
          </>
        ) : (
          <p className={l.small} data-home-entities-no-score="">
            {view.none}
          </p>
        )}
        {view.earlier ? (
          <p className={m.rnote} data-home-entities-earlier="">
            <Icon icon={History} size={15} />
            <span>
              <b className={l.earlierTitle}>{view.earlier.title}</b> {view.earlier.line}
            </span>
          </p>
        ) : null}
        {view.observer ? (
          <p className={cx(m.rnote, m.warn)} data-home-entities-observer="">
            <Icon icon={TriangleAlert} size={15} />
            <span>{view.observer}</span>
          </p>
        ) : null}
      </div>
      <fieldset className={l.stages} aria-label={ew.stagesLegend}>
        {view.stages.map((st) =>
          onStage ? (
            <button
              key={st.stage}
              type="button"
              className={l.state}
              aria-pressed={filter.stage === st.stage}
              onClick={() => onStage(st.stage)}
              data-home-entities-stage={st.stage}
            >
              <b className={st.stage === 'independent' ? l.keeps : undefined}>{st.countText}</b>
              <span>{st.label}</span>
            </button>
          ) : (
            <span key={st.stage} className={cx(l.state, e.stageStill)} data-home-entities-stage={st.stage}>
              <b className={st.stage === 'independent' ? l.keeps : undefined}>{st.countText}</b>
              <span>{st.label}</span>
            </span>
          ),
        )}
      </fieldset>
      <div className={l.counts}>
        <p data-home-entities-now="">{view.now}</p>
        {view.quality.length > 0 ? (
          <p data-home-entities-quality="">
            {ew.quality.label}: {view.quality.join(' · ')}
          </p>
        ) : null}
        <p data-home-entities-compatibility-note="">{view.compatibility}</p>
      </div>
    </section>
  );
}

function Tracks({ view, ew }: { view: HomeEntitiesSummaryView; ew: Words }) {
  const shown = view.tracks.filter((t) => t.share !== null);
  if (shown.length === 0) return null;
  return (
    <section className={m.card} data-home-entities-tracks="">
      <div className={m.ch}>
        <span className={m.ic} aria-hidden="true">
          <Icon icon={Layers} size={18} />
        </span>
        <div>
          <h3>{ew.tracks.label}</h3>
          <small>{ew.tracks.lead}</small>
        </div>
      </div>
      <ul className={e.tracks}>
        {shown.map((t) => (
          <li key={t.track} className={e.track} data-home-entities-track={t.track}>
            <span className={e.trackHead}>
              <b>{t.name}</b>
              <span className={e.mono}>{t.line}</span>
            </span>
            <span className={cx(l.meter, e.trackMeter)} aria-hidden="true">
              <i style={{ width: `${t.share ?? 0}%` }} />
            </span>
            {t.extra ? <small>{t.extra}</small> : null}
            {t.gaps.length > 0 ? <small>{t.gaps.join(' · ')}</small> : null}
            {t.blockers.length > 0 ? <small className={l.mut}>{t.blockers.join(' · ')}</small> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What Home can't support, each kind apart: hardware, accounts, kinds of value and what only Home Assistant has. */
function Unsupported({ view, ew }: { view: HomeEntitiesSummaryView; ew: Words }) {
  const u = view.unsupported;
  return (
    <section className={m.card} data-home-entities-unsupported={u.any}>
      <div className={m.ch}>
        <span className={cx(m.ic, u.any > 0 ? undefined : m.ok)} aria-hidden="true">
          <Icon icon={TriangleAlert} size={18} />
        </span>
        <div>
          <h3>{ew.unsupported.title}</h3>
          <small>{u.any > 0 ? ew.unsupported.lead : u.line}</small>
        </div>
      </div>
      {u.kinds.length > 0 ? (
        <>
          <p className={cx(l.small, e.pad)}>{u.line}</p>
          <ul className={e.kinds}>
            {u.kinds.map((k) => (
              <li key={k.kind} className={e.kind} data-home-entities-unsupported-kind={k.kind}>
                <span className={e.trackHead}>
                  <b>{k.label}</b>
                  <span className={e.mono}>{k.countText}</span>
                </span>
                <small>{k.first}</small>
                {k.items.length > 0 ? (
                  <ul className={e.items}>
                    {k.items.map((i) => (
                      <li key={i.key}>
                        <span>{i.label}</span>
                        <span className={e.mono}>{i.countText}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
          {u.platformsMore ? <p className={cx(l.small, e.pad)}>{u.platformsMore}</p> : null}
        </>
      ) : null}
    </section>
  );
}

/* Lists ---------------------------------------------------------------------------------------------------------- */

type Pages = {
  items: readonly unknown[];
  loading: boolean;
  hasMore: boolean;
  readingMore: boolean;
  more: () => void;
  refetch: () => void;
  restarted: boolean;
};

/** What a list says when the coverage changed while it was read and it started over. */
function Restarted({ pages, ew }: { pages: Pages; ew: Words }) {
  if (!pages.restarted) return null;
  return (
    <p className={cx(m.rnote, l.inset)} role="status" data-home-entities-restarted="">
      <Icon icon={RefreshCw} size={15} />
      <span>{ew.access.listChanged}</span>
    </p>
  );
}

function ListFoot({
  pages,
  empty,
  more,
  failed,
}: {
  pages: Pages;
  empty: string;
  more: string;
  failed: string | null;
}) {
  const { t } = useWebI18n();
  if (pages.loading)
    return (
      <div className={m.lr}>
        <Chip tone="plain" busy>
          {t('common.loading')}
        </Chip>
      </div>
    );
  return (
    <>
      {failed ? (
        <div className={m.lr}>
          <span className={cx(m.tx, l.problem)} role="alert">
            {failed}
          </span>
          <button type="button" className={cx(m.btn, m.sm)} onClick={pages.refetch}>
            {t('common.tryAgain')}
          </button>
        </div>
      ) : null}
      {!failed && pages.items.length === 0 ? (
        <div className={m.lr} data-home-entities-empty="">
          <span className={m.tx}>
            <small>{empty}</small>
          </span>
        </div>
      ) : null}
      {pages.hasMore ? (
        <div className={l.more}>
          <button
            type="button"
            className={cx(m.btn, m.sm)}
            disabled={pages.readingMore}
            aria-busy={pages.readingMore || undefined}
            onClick={pages.more}
            data-home-entities-more=""
          >
            {more}
          </button>
        </div>
      ) : null}
    </>
  );
}

function failedText(error: unknown, ctx: Ctx): string | null {
  if (!error) return null;
  return error instanceof HomeEntitiesRefused
    ? homeEntityRefusalText(error.why, ctx.o)
    : homeAppErrorText(error, ctx.o);
}

/** A filter's list of choices, with a first choice for every value. */
function Pick<T extends string>({
  label,
  all,
  value,
  options,
  onChange,
  name,
}: {
  label: string;
  all: string;
  value: T | undefined;
  options: readonly { value: T; label: string }[];
  onChange: (v: T | undefined) => void;
  name: string;
}) {
  return (
    <label className={l.pick}>
      <span className={l.srOnly}>{label}</span>
      <select
        className={l.select}
        value={value ?? ''}
        onChange={(ev) => onChange((ev.target.value || undefined) as T | undefined)}
        data-home-entities-filter={name}
      >
        <option value="">{all}</option>
        {options.map((op) => (
          <option key={op.value} value={op.value}>
            {op.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/* The work left ------------------------------------------------------------------------------------------------- */

function Queue({ ctx, access, ew }: { ctx: Ctx; access: Coverage; ew: Words }) {
  const { here, o } = ctx;
  const [filter, setFilter] = useState<HomeEntityQueueFilter>({});
  // Asked only while connected: offline the page keeps the summary it read and asks nothing.
  const pages = useHomeEntityQueue(here.app, filter, access.summary.revision, here.state.phase === 'open');
  const options = useMemo(() => homeEntityFilterOptions(o), [o]);
  return (
    <div data-home-entities-queue="">
      <p className={l.lead}>{ew.queue.lead}</p>
      <fieldset className={l.filters} aria-label={ew.filters.legend}>
        <Pick
          label={ew.filters.tier}
          all={ew.filters.tierAll}
          value={filter.tier}
          options={options.tiers}
          onChange={(tier) => setFilter((f) => ({ ...f, tier }))}
          name="queue-tier"
        />
        <Pick
          label={ew.filters.track}
          all={ew.filters.trackAll}
          value={filter.track}
          options={options.tracks}
          onChange={(track) => setFilter((f) => ({ ...f, track }))}
          name="queue-track"
        />
      </fieldset>
      <Restarted pages={pages} ew={ew} />
      <ul className={l.list} aria-label={ew.sections.queue} aria-busy={pages.loading || undefined}>
        {pages.items.map((b) => (
          <Bucket key={bucketKey(b)} b={b} ctx={ctx} />
        ))}
      </ul>
      <ListFoot
        pages={pages}
        empty={ew.queue.empty}
        more={ew.queue.more}
        failed={failedText(pages.error, ctx)}
      />
    </div>
  );
}

const bucketKey = (b: EntityQueueBucket) =>
  JSON.stringify([
    b.tier,
    b.family,
    b.track,
    b.platform,
    b.domain,
    b.gap,
    b.phase,
    b.blocker,
    b.locality,
    b.unsupported,
  ]);

function Bucket({ b, ctx }: { b: EntityQueueBucket; ctx: Ctx }) {
  const v = useMemo(() => homeEntitiesBucketView(b, ctx.o), [b, ctx.o]);
  return (
    <li className={cx(m.lr, l.task, e.bucket)} data-home-entities-bucket={v.tier}>
      <span className={m.tx}>
        <b>{v.title}</b>
        <small>
          {v.entries} · {v.gap} · {v.blocker}
        </small>
        <small>{v.meta}</small>
        {v.reach.length > 0 ? <small>{v.reach.join(' · ')}</small> : null}
        {v.missing ? <small className={l.mut}>{v.missing}</small> : null}
      </span>
      <span className={e.chips}>
        <Chip tone={v.safety || v.essential ? 'warn' : 'plain'}>{v.tierLabel}</Chip>
        {v.unsupported.map((u) => (
          <span key={u} className={l.tag}>
            {u}
          </span>
        ))}
      </span>
    </li>
  );
}

/* Every entry, the owner's -------------------------------------------------------------------------------------- */

function Entries({
  ctx,
  access,
  filter,
  onFilter,
  ew,
}: {
  ctx: Ctx;
  access: Coverage;
  filter: HomeEntityFilter;
  onFilter: (f: HomeEntityFilter) => void;
  ew: Words;
}) {
  const { here, o } = ctx;
  const open = here.state.phase === 'open';
  const pages = useHomeEntityEntries(here.app, filter, access.summary.revision, access.entries && open);
  const options = useMemo(() => homeEntityFilterOptions(o), [o]);
  const filtered = homeEntitiesFiltered(filter);
  const set = <K extends keyof HomeEntityFilter>(key: K, value: HomeEntityFilter[K] | undefined) =>
    onFilter({ ...filter, [key]: value });
  const toggle = (key: 'essential' | 'changed') => set(key, filter[key] ? undefined : true);
  return (
    <div data-home-entities-entries="">
      <fieldset className={l.filters} aria-label={ew.filters.legend}>
        <button
          type="button"
          className={l.filter}
          aria-pressed={!filtered}
          onClick={() => onFilter({})}
          data-home-entities-filter="all"
        >
          {ew.filters.all}
        </button>
        <button
          type="button"
          className={l.filter}
          aria-pressed={!!filter.essential}
          onClick={() => toggle('essential')}
          data-home-entities-filter="essential"
        >
          {ew.filters.essential}
        </button>
        <button
          type="button"
          className={l.filter}
          aria-pressed={!!filter.changed}
          onClick={() => toggle('changed')}
          data-home-entities-filter="changed"
        >
          {ew.filters.changed}
        </button>
        <Pick
          label={ew.filters.stage}
          all={ew.filters.stageAll}
          value={filter.stage}
          options={options.stages}
          onChange={(v) => set('stage', v)}
          name="stage"
        />
        <Pick
          label={ew.filters.track}
          all={ew.filters.trackAll}
          value={filter.track}
          options={options.tracks}
          onChange={(v) => set('track', v)}
          name="track"
        />
        <Pick
          label={ew.filters.family}
          all={ew.filters.familyAll}
          value={filter.family}
          options={options.families}
          onChange={(v) => set('family', v)}
          name="family"
        />
        <Pick
          label={ew.filters.gap}
          all={ew.filters.gapAll}
          value={filter.gap}
          options={options.gaps}
          onChange={(v) => set('gap', v)}
          name="gap"
        />
        <Pick
          label={ew.filters.unsupported}
          all={ew.filters.unsupportedAll}
          value={filter.unsupported}
          options={options.unsupported}
          onChange={(v) => set('unsupported', v)}
          name="unsupported"
        />
        {filtered ? (
          <button
            type="button"
            className={cx(m.btn, m.sm)}
            onClick={() => onFilter({})}
            data-home-entities-clear=""
          >
            {ew.filters.clear}
          </button>
        ) : null}
      </fieldset>
      <Restarted pages={pages} ew={ew} />
      <ul className={l.list} aria-label={ew.sections.entries} aria-busy={pages.loading || undefined}>
        {pages.items.map((row) => (
          <li key={row.entry}>
            <EntryRow ctx={ctx} row={row} ew={ew} />
          </li>
        ))}
      </ul>
      <ListFoot
        pages={pages}
        empty={ew.filters.empty}
        more={ew.filters.more}
        failed={failedText(pages.error, ctx)}
      />
    </div>
  );
}

/** One entry: its name, kind and how far it got; the rest behind Details, its checks read when opened. */
function EntryRow({ ctx, row, ew }: { ctx: Ctx; row: EntityRow; ew: Words }) {
  const { here, o } = ctx;
  const [open, setOpen] = useState(false);
  const r = useMemo(() => homeEntityRowView(row, o), [row, o]);
  const id = `entity-${row.entry}`;
  return (
    <div
      className={l.row}
      data-home-entities-row={row.entry}
      data-home-entities-row-stage={r.stage}
      data-home-entities-row-counts={r.counts ? 'yes' : 'no'}
    >
      <button
        type="button"
        className={l.rowHead}
        aria-expanded={open}
        aria-controls={id}
        aria-label={`${r.name}, ${r.stageLabel}, ${open ? ew.row.hide : ew.row.details}`}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={m.tx}>
          <b>{r.name}</b>
          <small>{[r.kind, ...r.marks].join(' · ')}</small>
        </span>
        <Chip tone={r.tone}>{r.stageLabel}</Chip>
        <Icon icon={open ? ChevronUp : ChevronDown} size={16} />
      </button>
      {open ? (
        <div className={l.detail} id={id}>
          <dl className={l.dl}>
            <dt>{ew.stagesLegend}</dt>
            <dd>{r.stageLine}</dd>
            <dt>{ew.row.why}</dt>
            <dd>
              {r.gap}
              {r.blockers.length > 0 ? (
                <ul>
                  {r.blockers.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                  {r.blockersMore ? <li className={l.mut}>{r.blockersMore}</li> : null}
                </ul>
              ) : null}
            </dd>
            {r.unsupported.length > 0 ? (
              <>
                <dt>{ew.unsupported.title}</dt>
                <dd data-home-entities-row-unsupported="">{r.unsupported.join(' · ')}</dd>
              </>
            ) : null}
            <dt>{ew.row.needs}</dt>
            <dd>
              <ul>
                {r.needs.map((n) => (
                  <li key={n.cls} className={n.done ? l.keeps : undefined} data-home-entities-need={n.cls}>
                    {n.line}
                  </li>
                ))}
              </ul>
            </dd>
            <dt>{ew.row.works}</dt>
            <dd>
              {r.works} · {r.runs}
            </dd>
            <dt>{ew.row.values}</dt>
            <dd>
              {r.noValues ?? (
                <>
                  <span className={e.mono}>{r.values.join(', ')}</span>
                  {r.valuesMore ? <span className={l.mut}> {r.valuesMore}</span> : null}
                </>
              )}
            </dd>
            {r.reach ? (
              <>
                <dt>{ew.row.usedBy}</dt>
                <dd>{r.reach}</dd>
              </>
            ) : null}
            <dt>{ew.row.source}</dt>
            <dd>{r.source}</dd>
            <dt>{ew.row.onOff}</dt>
            <dd>{r.enabled}</dd>
            <dt>{ew.row.proofLabel}</dt>
            <dd>{r.proof}</dd>
          </dl>
          <Detail ctx={ctx} entry={row.entry} offline={here.state.phase !== 'open'} ew={ew} />
        </div>
      ) : null}
    </div>
  );
}

function Detail({ ctx, entry, offline, ew }: { ctx: Ctx; entry: string; offline: boolean; ew: Words }) {
  const { here, o } = ctx;
  const detail = useHomeEntity(here.app, offline ? null : entry);
  const d = useMemo(
    () => (detail.data && detail.data.row.entry === entry ? homeEntityDetailView(detail.data, o) : null),
    [detail.data, entry, o],
  );
  if (offline && !d) return <p className={l.small}>{ew.detail.offline}</p>;
  if (detail.isError && !d)
    return (
      <p className={cx(l.small, l.problem)} role="alert">
        {detail.error instanceof HomeEntitiesRefused
          ? homeEntityRefusalText(detail.error.why, o)
          : ew.detail.failed}
      </p>
    );
  if (!d)
    return (
      <Chip tone="plain" busy>
        {ew.detail.loading}
      </Chip>
    );
  return (
    <div data-home-entities-detail="">
      <ul className={e.reqs}>
        {d.requirements.map((r) => (
          <li key={r.key} data-home-entities-requirement={r.cls}>
            <span className={m.tx}>
              <b>
                {r.classLabel} · {r.what}
              </b>
              {r.limits ? <small>{r.limits}</small> : null}
            </span>
            <span className={e.chips}>
              <Chip tone={r.localOk ? 'ok' : 'warn'}>{r.local}</Chip>
              <Chip tone={r.proven ? 'ok' : 'plain'}>{r.proof}</Chip>
            </span>
          </li>
        ))}
      </ul>
      {d.requirementsMore ? <p className={l.small}>{d.requirementsMore}</p> : null}
    </div>
  );
}

/* The fixed list ------------------------------------------------------------------------------------------------- */

function Changes({
  ctx,
  access,
  view,
  ew,
}: {
  ctx: Ctx;
  access: Coverage;
  view: HomeEntitiesSummaryView;
  ew: Words;
}) {
  const { here, o } = ctx;
  const open = here.state.phase === 'open';
  const base = useHomeEntityBaseline(here.app, here.box, access.summary.revision);
  const pages = useHomeEntityEntries(
    here.app,
    { changed: true },
    access.summary.revision,
    access.entries && open && view.hasBaseline,
  );
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  // Taken into the list: nothing stays picked for the next one.
  useEffect(() => {
    if (base.state.status === 'saved') setPicked(new Set());
  }, [base.state.status]);
  const busy = base.sending || base.state.status === 'lost';
  // The owner previews only with the coverage read in the last two minutes, the list read at the same revision.
  const may = access.accept && !busy && (!view.hasBaseline || pages.revision === access.summary.revision);
  const choice = homeEntityAcceptChoice(pages.items, picked, view.hasBaseline);
  const preview = (accept: EntityBaselineAccept) => void base.preview(access.summary.revision, accept);
  return (
    <div data-home-entities-changes="">
      <p className={l.lead}>{ew.baseline.lead}</p>
      <BaselineNote ctx={ctx} base={base} ew={ew} />
      {view.hasBaseline ? (
        <>
          <p className={l.small}>{ew.baseline.pickLead}</p>
          <Restarted pages={pages} ew={ew} />
          <ul className={l.list} aria-label={ew.sections.changes}>
            {pages.items.map((row) => {
              const r = homeEntityRowView(row, o);
              const id = `entity-change-${row.entry}`;
              const pickable = homeEntityPickable(row, view.hasBaseline);
              return (
                <li
                  key={row.entry}
                  className={cx(m.lr, l.task, l.choice)}
                  data-home-entities-change={row.entry}
                >
                  <span className={m.tx}>
                    <b id={id}>{r.name}</b>
                    <small>{r.source}</small>
                  </span>
                  {may && pickable ? (
                    <label className={l.check}>
                      <input
                        type="checkbox"
                        checked={picked.has(row.entry)}
                        onChange={(ev) => {
                          setPicked((p) => {
                            const next = new Set(p);
                            if (ev.target.checked) next.add(row.entry);
                            else next.delete(row.entry);
                            return next;
                          });
                        }}
                        aria-describedby={id}
                        data-home-entities-pick={row.entry}
                      />
                      <span>{ew.row.pick}</span>
                    </label>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <ListFoot
            pages={pages}
            empty={ew.baseline.nothingWaiting}
            more={ew.filters.more}
            failed={failedText(pages.error, ctx)}
          />
        </>
      ) : (
        <p className={l.small}>{ew.baseline.first}</p>
      )}
      {base.state.status === 'preview' || base.state.status === 'confirming' ? (
        <Preview ctx={ctx} base={base} may={access.accept} ew={ew} />
      ) : (
        <div className={l.cardFoot}>
          <span aria-live="polite">
            {choice.tooMany
              ? ew.baseline.tooMany
              : choice.picked > 0
                ? ew.baseline.picked(choice.picked, { count: String(choice.picked) })
                : null}
          </span>
          <span className={l.acts}>
            {view.hasBaseline ? (
              <button
                type="button"
                className={cx(m.btn, m.sm, m.pri)}
                disabled={!may || !choice.accept || base.sending}
                aria-busy={base.state.status === 'previewing' || undefined}
                onClick={() => choice.accept && preview(choice.accept)}
                data-home-entities-accept=""
              >
                {ew.baseline.accept}
              </button>
            ) : null}
            {/* Nothing brought in yet: there is nothing to fix as a list. */}
            {access.summary.inventory ? (
              <button
                type="button"
                className={cx(m.btn, m.sm, view.hasBaseline ? undefined : m.pri)}
                disabled={!may || base.sending}
                onClick={() => preview({ kind: 'freeze' })}
                data-home-entities-freeze=""
              >
                {ew.baseline.freeze}
              </button>
            ) : null}
          </span>
        </div>
      )}
    </div>
  );
}

/** What the next fixed list would be, with Confirm while its token holds and nothing moved since. */
function Preview({ ctx, base, may, ew }: { ctx: Ctx; base: Baseline; may: boolean; ew: Words }) {
  const titleId = useId();
  const s = base.state;
  const p = s.status === 'preview' || s.status === 'confirming' ? s.preview : null;
  const v = useMemo(() => (p ? homeEntityPreviewView(p, ctx.o) : null), [p, ctx.o]);
  if (!p || !v) return null;
  const lapsed = s.status === 'preview' ? s.lapsed : null;
  return (
    <section className={e.preview} aria-labelledby={titleId} data-home-entities-preview="">
      <h4 id={titleId}>{ew.baseline.previewTitle}</h4>
      <p>
        <b>{v.title}</b>
      </p>
      <ul>
        {v.lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className={cx(l.small, v.whole ? undefined : l.problem)} data-home-entities-preview-whole={v.whole}>
        {v.wholeLine}
      </p>
      {v.keeps ? <p className={l.small}>{v.keeps}</p> : null}
      {lapsed ? (
        <p className={cx(m.rnote, m.warn)} role="status" data-home-entities-lapsed={lapsed}>
          <Icon icon={TriangleAlert} size={15} />
          <span>{lapsed === 'expired' ? ew.baseline.expired : ew.refused.stale}</span>
        </p>
      ) : (
        <p className={l.small}>{v.holds}</p>
      )}
      <div className={l.acts}>
        <button type="button" className={cx(m.btn, m.sm)} onClick={base.cancel} disabled={base.sending}>
          {ew.baseline.cancel}
        </button>
        <button
          type="button"
          className={cx(m.btn, m.sm, m.pri)}
          disabled={!may || !base.mayConfirm || base.sending}
          aria-busy={s.status === 'confirming' || undefined}
          onClick={() => void base.confirm()}
          data-home-entities-confirm=""
        >
          {s.status === 'confirming' ? ew.baseline.sending : ew.baseline.confirm}
        </button>
      </div>
    </section>
  );
}

/** What happened to the owner's last choice: saved, refused, lost (with Try again) or unknown. */
function BaselineNote({ ctx, base, ew }: { ctx: Ctx; base: Baseline; ew: Words }) {
  const s = base.state;
  if (s.status === 'saved') {
    return (
      <p
        className={cx(m.rnote, l.inset)}
        role="status"
        data-home-entities-saved={s.saved.again ? 'again' : 'saved'}
      >
        <Icon icon={History} size={15} />
        <span>
          {fillWords(s.saved.again ? ew.baseline.savedAgain : ew.baseline.saved, {
            version: String(s.saved.baseline),
          })}
        </span>
      </p>
    );
  }
  if (s.status === 'refused' || s.status === 'failed' || s.status === 'unknown')
    return (
      <p className={cx(m.rnote, m.warn, l.inset)} role="alert" data-home-entities-refused={s.status}>
        <Icon icon={TriangleAlert} size={15} />
        <span>
          {s.status === 'refused'
            ? homeEntityRefusalText(s.why, ctx.o)
            : s.status === 'failed'
              ? homeAppErrorText(s.error, ctx.o)
              : ew.baseline.unknown}
        </span>
      </p>
    );
  if (s.status === 'lost')
    return (
      <div className={cx(m.rnote, m.warn, l.inset)} role="alert" data-home-entities-lost="">
        <Icon icon={TriangleAlert} size={15} />
        <span>{ew.baseline.lost}</span>
        <button
          type="button"
          className={cx(m.btn, m.sm)}
          onClick={() => void base.retry()}
          disabled={base.sending}
          data-home-entities-try-again=""
        >
          {ew.baseline.tryAgain}
        </button>
      </div>
    );
  return null;
}
