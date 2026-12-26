/**
 * The move's ledger on the web (Home API 2.24, `migration.ledger`): Home Assistant's automations one by one, a tab of
 * What still needs Home Assistant. The versioned summary with the score of the fixed list and the one before it, then
 * four parts: every automation (filters, a page at a time, details read when opened), the household's essential tasks,
 * changed automations for the owner to accept, and the groups that move together. Next steps open pages that already
 * exist; nothing here switches a rule, a device or who runs the home. Owners choose only on their own routes, connected
 * and with a list read in the last two minutes; everyone else reads.
 */
import { useNavigate } from '@tanstack/react-router';
import {
  fillWords,
  type HomeLedgerAccess,
  type HomeLedgerChange,
  type HomeLedgerFilter,
  type HomeLedgerNextView,
  type HomeLedgerRowView,
  type HomeLedgerSummaryView,
  homeAppErrorText,
  homeChannelSetupOffered,
  homeLedgerAcceptChange,
  homeLedgerDetailView,
  homeLedgerEssentialChange,
  homeLedgerFiltered,
  homeLedgerGroupView,
  homeLedgerReadOnlyText,
  homeLedgerReasonOptions,
  homeLedgerRefusalText,
  homeLedgerRowView,
  homeLedgerSummaryView,
  homeLedgerTaskAdd,
  homeLedgerTaskView,
  homeLedgerUnavailableText,
  homeLedgerWords,
  LEDGER_TASK_KINDS,
  LEDGER_TASK_ORIGINALS_MAX,
  type LedgerGroupRef,
  type LedgerOriginal,
  type LedgerReasonCode,
  type LedgerStage,
  type LedgerTask,
  MIGRATION_LEDGER_CHOICES_MAX,
  migrationOriginalCheck,
  migrationTaskCheck,
} from '@whombat/client/home-box-app';
import {
  HomeLedgerRefused,
  useHomeLedger,
  useHomeLedgerChange,
  useHomeLedgerGroups,
  useHomeLedgerOriginal,
  useHomeLedgerOriginals,
  useHomeLedgerTasks,
  useMigrationReadiness,
} from '@whombat/client/home-box-app/react';
import { ChevronDown, ChevronUp, History, ListChecks, RefreshCw, TriangleAlert } from 'lucide-react';
import { type FormEvent, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Input } from '../../components/Input';
import { Tabs } from '../../components/Tabs';
import { useWebI18n } from '../../i18n/provider';
import hb from '../homeBox/HomeBox.module.css';
import m from './HomeMigrate.module.css';
import { Chip, type MoveCtx } from './HomeMigrateBits';
import l from './HomeMigrationLedger.module.css';

type Section = 'originals' | 'tasks' | 'changes' | 'groups';

/**
 * What the ledger has to hand on What still needs Home Assistant: the Home box, the words' options, the move's own
 * pages (`go`), and whether Home's AI has looked on this Home box, so a suggestion has somewhere to be reviewed.
 */
export type LedgerCtx = Pick<MoveCtx, 'here' | 'o' | 'go'> & { ai: boolean };
type Ctx = LedgerCtx;
type Words = ReturnType<typeof homeLedgerWords>;
type Change = ReturnType<typeof useHomeLedgerChange>;
type Ledger = Extract<HomeLedgerAccess, { view: 'ledger' }>;

/** Whether the person may take a change now: the owner, current, and the lists read at the summary's revision. */
function choosing(access: Ledger, revision: number | null, change: Change): boolean {
  return access.choose && revision === access.summary.revision && change.state.status !== 'sending';
}

/** The route of the session open now; null while it isn't. */
function routeOf(ctx: Ctx) {
  return ctx.here.state.phase === 'open' ? ctx.here.state.route : null;
}

/**
 * Where a next step leads: the move's own pages (Bring in, its guesses in place, Take over, the AI's suggestions beside
 * what still runs in Home Assistant), the Home box's other pages, or a part of this page.
 */
function useLedgerAct(ctx: Ctx, onSection: (s: Section) => void) {
  const navigate = useNavigate();
  const base = ctx.here.base;
  return (n: HomeLedgerNextView) => {
    switch (n.action) {
      case 'bring_in_again':
        return ctx.go({ step: 'bring_in' });
      case 'review_guess':
        return ctx.go({ step: 'brought_in' });
      case 'bind_channel':
        return void navigate({ to: `${base}/channels` as never });
      case 'review_suggestion':
        return ctx.go({ status: true });
      case 'add_device':
        return void navigate({ to: `${base}/discover` as never });
      case 'build_routine':
        return void navigate({ to: `${base}/automations/new` as never });
      case 'check_rule':
        // Take over lists each room's automations beside their routines: the move opens on it once Bring in is done.
        return ctx.go({});
      case 'review_change':
        return onSection('changes');
      case 'choose_essential':
        return onSection('tasks');
      default:
        return undefined;
    }
  };
}

/** The ledger, for a Home box that speaks 2.24, to its owner and admins. */
export function MigrationLedger({
  ctx,
  initialSection = 'originals',
}: {
  ctx: Ctx;
  initialSection?: Section;
}) {
  const { here, o } = ctx;
  const { t } = useWebI18n();
  const lw = useMemo(() => homeLedgerWords(o.locale), [o.locale]);
  const ledger = useHomeLedger(here.app, {
    version: here.version,
    role: here.role,
    route: routeOf(ctx),
    connected: here.state.phase === 'open',
  });
  const { access } = ledger;
  if (access.view === 'older') return null;
  if (access.view === 'unavailable' && !ledger.loading && !ledger.error)
    return (
      <section className={m.card} data-home-ledger="unavailable">
        <div className={cx(m.lr, m.first)}>
          <span className={m.tx} role="status">
            {homeLedgerUnavailableText(access.why, o)}
          </span>
          {access.why !== 'member' ? (
            <button type="button" className={cx(m.btn, m.sm)} onClick={ledger.readAgain}>
              {lw.access.readAgain}
            </button>
          ) : null}
        </div>
      </section>
    );
  if (access.view !== 'ledger')
    return (
      <section className={m.card} data-home-ledger={ledger.error ? 'failed' : 'loading'}>
        <div className={cx(m.lr, m.first)}>
          {ledger.error ? (
            <>
              <span className={cx(m.tx, l.problem)} role="alert">
                {homeAppErrorText(ledger.error, o)}
              </span>
              <button type="button" className={cx(m.btn, m.sm)} onClick={ledger.readAgain}>
                {t('common.tryAgain')}
              </button>
            </>
          ) : (
            <Chip tone="plain" busy>
              {lw.access.loading}
            </Chip>
          )}
        </div>
      </section>
    );
  return (
    <LedgerBody
      key={here.box}
      ctx={ctx}
      access={access}
      reading={ledger.reading}
      readAgain={ledger.readAgain}
      initialSection={initialSection}
      lw={lw}
    />
  );
}

function LedgerBody({
  ctx,
  access,
  reading,
  readAgain,
  initialSection,
  lw,
}: {
  ctx: Ctx;
  access: Ledger;
  reading: boolean;
  readAgain: () => void;
  initialSection: Section;
  lw: Words;
}) {
  const { here, o } = ctx;
  const view = useMemo(() => homeLedgerSummaryView(access.summary, o), [access.summary, o]);
  const [section, setSection] = useState<Section>(initialSection);
  const [filter, setFilter] = useState<HomeLedgerFilter>({});
  const plan = useMigrationReadiness(here.app, access, o);
  const chooseFilter = (next: HomeLedgerFilter) => {
    plan.show(null);
    setFilter(next);
  };
  const change = useHomeLedgerChange(here.app, here.box);
  const act = useLedgerAct(ctx, setSection);
  const ids = useId();
  const readOnly = homeLedgerReadOnlyText(access, o);
  const showGroup = (group: LedgerGroupRef) => {
    chooseFilter({ group });
    setSection('originals');
  };
  return (
    <div className={m.body} data-home-ledger="ledger" data-home-ledger-revision={view.revision}>
      <Summary
        view={view}
        plan={plan}
        lw={lw}
        filter={filter}
        onStage={(stage) => {
          chooseFilter({ ...filter, stage: filter.stage === stage ? undefined : stage });
          setSection('originals');
        }}
      />
      {section === 'originals' && !homeLedgerFiltered(filter) ? (
        <NextChecks plan={plan} lw={lw} tasks={() => setSection('tasks')} />
      ) : null}
      <div
        className={cx(
          m.rnote,
          l.accessNote,
          access.readOnly === 'offline' || access.readOnly === 'stale' ? m.warn : undefined,
        )}
      >
        <Icon icon={History} size={15} />
        <span className={l.access}>
          <span>
            {view.checked}. {view.homeAssistant}
          </span>
          {readOnly ? (
            <span role="status" data-home-ledger-readonly={access.readOnly ?? ''}>
              {readOnly}
            </span>
          ) : null}
          <span>{view.nothingSwitches}</span>
        </span>
        <button
          type="button"
          className={cx(m.btn, m.sm, l.again)}
          onClick={readAgain}
          disabled={reading}
          aria-busy={reading || undefined}
          data-home-ledger-read-again=""
        >
          <Icon icon={RefreshCw} size={14} />
          {lw.access.readAgain}
        </button>
      </div>
      <section className={m.card}>
        <Tabs
          label={lw.sections.label}
          idPrefix={`${ids}-tab`}
          panelId={`${ids}-panel`}
          value={section}
          onChange={setSection}
          className={l.tabs}
          tabClassName={l.tab}
          tabs={[
            { key: 'originals', label: lw.sections.originals, meta: view.total },
            { key: 'tasks', label: lw.sections.tasks, meta: view.tasks },
            { key: 'changes', label: lw.sections.changes, meta: view.changes },
            { key: 'groups', label: lw.sections.groups, meta: view.groups },
          ]}
        />
        <div id={`${ids}-panel`} role="tabpanel" aria-labelledby={`${ids}-tab-${section}`}>
          {section === 'originals' ? (
            <Originals
              ctx={ctx}
              access={access}
              focused={plan.focus}
              filter={filter}
              onFilter={chooseFilter}
              onAct={act}
              lw={lw}
            />
          ) : section === 'tasks' ? (
            <Tasks ctx={ctx} access={access} change={change} lw={lw} allNames={plan.names} />
          ) : section === 'changes' ? (
            <Changes ctx={ctx} access={access} change={change} lw={lw} />
          ) : (
            <Groups ctx={ctx} access={access} onShow={showGroup} lw={lw} />
          )}
        </div>
      </section>
    </div>
  );
}

/* The summary ---------------------------------------------------------------------------------------------------- */

function Summary({
  view,
  plan,
  lw,
  filter,
  onStage,
}: {
  view: HomeLedgerSummaryView;
  plan: Plan;
  lw: Words;
  filter: HomeLedgerFilter;
  onStage: (stage: LedgerStage) => void;
}) {
  const s = view.score;
  return (
    <section className={m.card} data-home-ledger-summary="">
      <div className={m.ch}>
        <span className={cx(m.ic, s?.met ? m.ok : undefined)} aria-hidden="true">
          <Icon icon={ListChecks} size={18} />
        </span>
        <div>
          <h3>{view.title}</h3>
          <small>{s ? plan.w.caution : view.lead}</small>
        </div>
      </div>
      <div className={l.summary}>
        {s ? (
          <>
            <div className={l.big}>
              <b className={s.met ? l.keeps : undefined} data-home-ledger-score={s.independent}>
                {s.headline}
              </b>
              <span>
                {s.needed} · {s.essentials}
              </span>
              <span className={l.target}>
                <Chip tone={s.met ? 'ok' : 'plain'}>{s.target}</Chip>
              </span>
            </div>
            {/* The numbers are written beside it; the bar only shows them, with a mark where the target is. */}
            <div className={l.meter} aria-hidden="true">
              <i style={{ width: `${s.share}%` }} />
              <span className={l.needed} style={{ left: `${s.neededShare}%` }} />
            </div>
            <p className={l.small}>
              {plan.goal ? `${plan.goal} ` : ''}
              {s.baseline}
            </p>
          </>
        ) : (
          <p className={l.small} data-home-ledger-no-score="">
            {plan.goal}
          </p>
        )}
        {view.earlier ? (
          <p className={cx(m.rnote, view.earlier.failed ? m.warn : undefined)} data-home-ledger-earlier="">
            <Icon icon={view.earlier.failed ? TriangleAlert : History} size={15} />
            <span>
              <b className={l.earlierTitle}>{view.earlier.title}</b> {view.earlier.line}
            </span>
          </p>
        ) : null}
      </div>
      <fieldset className={l.stages} aria-label={lw.stagesLegend}>
        {view.stages.map((st) => (
          <button
            key={st.stage}
            type="button"
            className={l.state}
            aria-pressed={filter.stage === st.stage}
            onClick={() => onStage(st.stage)}
            data-home-ledger-stage={st.stage}
          >
            <b className={st.stage === 'independent' ? l.keeps : undefined}>{st.countText}</b>
            <span>{st.label}</span>
          </button>
        ))}
      </fieldset>
      <div className={l.counts}>
        {plan.reliance ? <p data-home-ledger-reliance="">{plan.reliance}</p> : null}
        <p>{plan.w.verified}</p>
        {view.counts.length > 0 ? <p>{view.counts.join(' · ')}</p> : null}
        {view.compatibility ? <p data-home-ledger-compatibility-note="">{view.compatibility}</p> : null}
      </div>
    </section>
  );
}

type Plan = ReturnType<typeof useMigrationReadiness>;

function NextChecks({ plan, lw, tasks }: { plan: Plan; lw: Words; tasks: () => void }) {
  const { w, checks, focus, expand } = plan;
  if (!plan.tasks && !plan.nextTask && !plan.note && !checks.length) return null;
  return (
    <section className={m.card} data-home-ledger-priorities="">
      <div className={m.ch}>
        <span className={m.ic}>
          <Icon icon={ListChecks} size={18} />
        </span>
        <div>
          <h3>{w.next}</h3>
          {plan.note ? (
            <small role="status">{plan.note}</small>
          ) : checks.length ? (
            <small>{w.rank}</small>
          ) : null}
          {plan.limited ? <small>{w.limited}</small> : null}
        </div>
      </div>
      {!focus && (plan.tasks || plan.nextTask) ? (
        <button
          type="button"
          className={cx(l.rowHead, l.priority)}
          onClick={tasks}
          data-home-ledger-check-tasks=""
        >
          <span className={m.tx}>
            <b>{plan.tasks ?? lw.sections.tasks}</b>
            {plan.nextTask ? <small>{plan.nextTask}</small> : null}
            <small>{w.proof}</small>
          </span>
          <span className={l.tag}>{lw.sections.tasks}</span>
        </button>
      ) : null}
      {checks.map((p) => (
        <button
          type="button"
          className={cx(l.rowHead, l.priority)}
          key={p.key}
          onClick={() => plan.show(focus ? null : p.key)}
          aria-pressed={!!focus}
          data-home-ledger-priority={p.key}
        >
          <span className={m.tx}>
            <b>
              {p.title} · {p.impact}
            </b>
            <small>{p.names}</small>
            <small>{p.check}</small>
          </span>
          <span className={l.tag}>{focus ? lw.filters.clear : lw.groups.show}</span>
        </button>
      ))}
      {expand ? (
        <div className={l.more}>
          <button
            type="button"
            className={cx(m.btn, m.sm)}
            aria-expanded={expand.all}
            onClick={expand.toggle}
          >
            {expand.label}
          </button>
        </div>
      ) : null}
    </section>
  );
}

/* The automations ------------------------------------------------------------------------------------------------ */

function Originals({
  ctx,
  focused,
  access,
  filter,
  onFilter,
  onAct,
  lw,
}: {
  ctx: Ctx;
  access: Ledger;
  focused?: Plan['focus'];
  filter: HomeLedgerFilter;
  onFilter: (f: HomeLedgerFilter) => void;
  onAct: (n: HomeLedgerNextView) => void;
  lw: Words;
}) {
  const { here, o } = ctx;
  const { t } = useWebI18n();
  const list = useHomeLedgerOriginals(here.app, filter, access.summary.revision);
  const pages = focused ?? list;
  const groups = useHomeLedgerGroups(here.app, access.summary.revision);
  const reasons = useMemo(() => homeLedgerReasonOptions(o), [o]);
  const filtered = !!focused || homeLedgerFiltered(filter);
  const toggle = (key: 'essential' | 'changed') =>
    onFilter({ ...filter, [key]: filter[key] ? undefined : true });
  return (
    <div data-home-ledger-originals="">
      <fieldset className={l.filters} aria-label={lw.filters.legend}>
        <button
          type="button"
          className={l.filter}
          aria-pressed={!filtered}
          onClick={() => onFilter({})}
          data-home-ledger-filter="all"
        >
          {lw.filters.all}
        </button>
        <button
          type="button"
          className={l.filter}
          aria-pressed={!!filter.essential}
          onClick={() => toggle('essential')}
          data-home-ledger-filter="essential"
        >
          {lw.filters.essential}
        </button>
        <button
          type="button"
          className={l.filter}
          aria-pressed={!!filter.changed}
          onClick={() => toggle('changed')}
          data-home-ledger-filter="changed"
        >
          {lw.filters.changed}
        </button>
        <label className={l.pick}>
          <span className={l.srOnly}>{lw.filters.reason}</span>
          <select
            className={l.select}
            value={filter.reason ?? ''}
            onChange={(e) =>
              onFilter({ ...filter, reason: (e.target.value || undefined) as LedgerReasonCode | undefined })
            }
            data-home-ledger-filter="reason"
          >
            <option value="">{lw.filters.reasonAll}</option>
            {reasons.map((r) => (
              <option key={r.reason} value={r.reason}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        {groups.items.length > 0 || filter.group ? (
          <label className={l.pick}>
            <span className={l.srOnly}>{lw.filters.group}</span>
            <select
              className={l.select}
              value={filter.group ?? ''}
              onChange={(e) =>
                onFilter({ ...filter, group: (e.target.value || undefined) as LedgerGroupRef | undefined })
              }
              data-home-ledger-filter="group"
            >
              <option value="">{lw.filters.groupAll}</option>
              {groups.items.map((g) => (
                <option key={g.ref} value={g.ref}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {filtered ? (
          <button
            type="button"
            className={cx(m.btn, m.sm)}
            onClick={() => onFilter({})}
            data-home-ledger-clear=""
          >
            {lw.filters.clear}
          </button>
        ) : null}
      </fieldset>
      {focused ? null : <Restarted pages={list} lw={lw} />}
      <ul className={l.list} aria-label={lw.sections.originals} aria-busy={pages.loading || undefined}>
        {pages.items.map((row) => (
          <li key={row.ref}>
            <LedgerRow ctx={ctx} row={row} onAct={onAct} lw={lw} />
          </li>
        ))}
      </ul>
      <ListFoot
        pages={pages}
        empty={lw.filters.empty}
        more={lw.filters.more}
        failed={pages.error ? homeAppErrorText(pages.error, o) : null}
        loading={t('common.loading')}
        tryAgain={t('common.tryAgain')}
      />
    </div>
  );
}

/** What a list says when the ledger changed while it was read and it started over. */
function Restarted({
  pages,
  lw,
}: {
  pages: { restarted: boolean; dismissRestarted: () => void };
  lw: Words;
}) {
  if (!pages.restarted) return null;
  return (
    <p className={cx(m.rnote, l.inset)} role="status" data-home-ledger-restarted="">
      <Icon icon={RefreshCw} size={15} />
      <span>{lw.access.listChanged}</span>
    </p>
  );
}

function ListFoot({
  pages,
  empty,
  more,
  failed,
  loading,
  tryAgain,
}: {
  pages: {
    items: readonly unknown[];
    loading: boolean;
    hasMore: boolean;
    readingMore: boolean;
    more: () => void;
    refetch: () => void;
  };
  empty: string;
  more: string;
  failed: string | null;
  loading: string;
  tryAgain: string;
}) {
  if (pages.loading)
    return (
      <div className={m.lr}>
        <Chip tone="plain" busy>
          {loading}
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
            {tryAgain}
          </button>
        </div>
      ) : null}
      {!failed && pages.items.length === 0 ? (
        <div className={m.lr} data-home-ledger-empty="">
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
            data-home-ledger-more=""
          >
            {more}
          </button>
        </div>
      ) : null}
    </>
  );
}

/** One automation: its name, who runs it and how far it got; the rest behind Details, its parts read when opened. */
function LedgerRow({
  ctx,
  row,
  onAct,
  lw,
}: {
  ctx: Ctx;
  row: LedgerOriginal;
  onAct: (n: HomeLedgerNextView) => void;
  lw: Words;
}) {
  const { here, o } = ctx;
  const [open, setOpen] = useState(false);
  const detail = useHomeLedgerOriginal(here.app, open && here.state.phase === 'open' ? row.ref : null);
  const parts = detail.data?.original.ref === row.ref ? detail.data.parts : null;
  const r: HomeLedgerRowView = useMemo(
    () => homeLedgerRowView(row, here.role, { ...o, parts }),
    [row, here.role, o, parts],
  );
  const check = open ? migrationOriginalCheck(row, o) : null;
  const id = `ledger-${row.ref}`;
  const sub = [r.controller, r.essential, r.changed].filter(Boolean).join(' · ');
  return (
    <div className={l.row} data-home-ledger-row={row.ref} data-home-ledger-row-stage={r.stage}>
      <button
        type="button"
        className={l.rowHead}
        aria-expanded={open}
        aria-controls={id}
        aria-label={`${r.name}, ${r.stageLabel}, ${open ? lw.row.hide : lw.row.details}`}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={m.tx}>
          <b>{r.name}</b>
          <small>{sub}</small>
        </span>
        <Chip tone={r.tone}>{r.stageLabel}</Chip>
        <Icon icon={open ? ChevronUp : ChevronDown} size={16} />
      </button>
      {open ? (
        <div className={l.detail} id={id}>
          <dl className={l.dl}>
            <dt>{lw.row.stage}</dt>
            <dd>{r.stageLine}</dd>
            <dt>{lw.row.runs}</dt>
            <dd>{r.controller}</dd>
            <dt>{lw.row.source}</dt>
            <dd>{r.source}</dd>
            <dt>{lw.row.onOff}</dt>
            <dd>{r.enabled}</dd>
            {r.reasons.length > 0 ? (
              <>
                <dt>{lw.row.why}</dt>
                <dd>
                  <ul>
                    {r.reasons.map((reason) => (
                      <li key={`${reason.reason}:${reason.at ?? ''}`} data-home-ledger-reason={reason.reason}>
                        {reason.text}
                        {reason.at || reason.places ? (
                          <span className={l.mut}>
                            {' '}
                            {[reason.at, reason.places].filter(Boolean).join(' · ')}
                          </span>
                        ) : null}
                      </li>
                    ))}
                    {r.reasonsMore ? <li className={l.mut}>{r.reasonsMore}</li> : null}
                  </ul>
                </dd>
              </>
            ) : null}
            {r.effects.length > 0 ? (
              <>
                <dt>{lw.row.does}</dt>
                <dd>
                  <ul>
                    {r.effects.map((e) => (
                      <li key={e.key} data-home-ledger-effect={e.effect} data-home-ledger-via={e.via}>
                        {e.label} · <span className={e.via === 'home' ? l.keeps : l.partly}>{e.viaText}</span>
                        {e.counts || e.writers ? (
                          <span className={l.mut}>
                            {' '}
                            · {[e.counts, e.writers].filter(Boolean).join(' · ')}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </dd>
              </>
            ) : null}
            <dt>{lw.row.trials}</dt>
            <dd>{r.trials}</dd>
            <dt>{lw.row.routines}</dt>
            <dd>{r.rules}</dd>
          </dl>
          <Detail ctx={ctx} detail={detail} offline={here.state.phase !== 'open'} lw={lw} />
          {check || r.next.length > 0 ? (
            <div className={l.next}>
              <span className={l.nextLabel}>{lw.row.next}</span>
              {check ? <span className={l.nextText}>{check}</span> : null}
              <div className={l.acts}>
                {r.next.map((n) => (
                  <NextStep key={n.action} n={n} ctx={ctx} onAct={onAct} />
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function NextStep({
  n,
  ctx,
  onAct,
}: {
  n: HomeLedgerNextView;
  ctx: Ctx;
  onAct: (n: HomeLedgerNextView) => void;
}) {
  // The AI's suggestions sit beside what still runs in Home Assistant, once Home's AI has looked on this Home box.
  if (
    n.action === 'bind_channel' &&
    (ctx.here.state.phase !== 'open' || !homeChannelSetupOffered(ctx.here.state.api, ctx.here.role))
  )
    return null;
  if (n.kind === 'open' && !(n.action === 'review_suggestion' && !ctx.ai))
    return (
      <button
        type="button"
        className={cx(m.btn, m.sm)}
        onClick={() => onAct(n)}
        data-home-ledger-next={n.action}
      >
        {n.label}
      </button>
    );
  if (n.kind === 'open') return null;
  return (
    <span className={l.nextText} data-home-ledger-next-text={n.action}>
      {n.label}
    </span>
  );
}

function Detail({
  ctx,
  detail,
  offline,
  lw,
}: {
  ctx: Ctx;
  detail: ReturnType<typeof useHomeLedgerOriginal>;
  offline: boolean;
  lw: Words;
}) {
  const { here, o } = ctx;
  const wantsTasks = (detail.data?.tasks.length ?? 0) > 0;
  const tasks = useHomeLedgerTasks(here.app, detail.data?.revision ?? null, wantsTasks);
  const taskNames = useMemo(() => new Map(tasks.items.map((t) => [t.ref, t.name])), [tasks.items]);
  const d = useMemo(
    () => (detail.data ? homeLedgerDetailView(detail.data, { ...o, taskNames }) : null),
    [detail.data, o, taskNames],
  );
  if (offline && !d) return <p className={l.small}>{lw.detail.offline}</p>;
  if (detail.isError && !d)
    return (
      <p className={cx(l.small, l.problem)} role="alert">
        {detail.error instanceof HomeLedgerRefused
          ? homeLedgerRefusalText(detail.error.why, o)
          : lw.detail.failed}
      </p>
    );
  if (!d)
    return (
      <Chip tone="plain" busy>
        {lw.detail.loading}
      </Chip>
    );
  return (
    <dl className={l.dl} data-home-ledger-detail="">
      {d.parts.length > 0 ? (
        <>
          <dt>{lw.detail.parts}</dt>
          <dd>
            <ul>
              {d.parts.map((p) => (
                <li key={p.ref}>
                  {p.name} <span className={l.mut}>· {[p.kind, p.changed].filter(Boolean).join(' · ')}</span>
                </li>
              ))}
              {d.partsMore ? <li className={l.mut}>{d.partsMore}</li> : null}
            </ul>
          </dd>
        </>
      ) : null}
      <dt>{lw.detail.bindings}</dt>
      <dd>
        {d.noBindings ? (
          d.noBindings
        ) : (
          <ul>
            {d.bindings.map((b) => (
              <li key={b.key} data-home-ledger-binding={b.match}>
                <span className={m.mono}>{b.value}</span> · {b.use} ·{' '}
                <span className={b.match === 'exact' ? undefined : l.partly}>{b.matchText}</span>
                <span className={l.mut}> · {b.state}</span>
              </li>
            ))}
            {d.bindingsMore ? <li className={l.mut}>{d.bindingsMore}</li> : null}
          </ul>
        )}
      </dd>
      {d.tasks.length > 0 ? (
        <>
          <dt>{lw.detail.tasks}</dt>
          <dd>{d.tasks.join(', ')}</dd>
        </>
      ) : null}
    </dl>
  );
}

/* Essential tasks ------------------------------------------------------------------------------------------------ */

/** What a change's answer says, with Try again while its answer didn't come. */
function ChangeNote({
  ctx,
  change,
  lw,
  of,
}: {
  ctx: Ctx;
  change: Change;
  lw: Words;
  of: HomeLedgerChange['action'][];
}) {
  const s = change.state;
  if (s.status === 'idle' || s.status === 'sending' || !of.includes(s.change.action)) return null;
  if (s.status === 'saved')
    return (
      <p className={cx(m.rnote, l.inset)} role="status" data-home-ledger-saved={s.again ? 'again' : 'saved'}>
        <span>
          {s.again
            ? lw.savedAgain
            : s.change.action === 'task.add'
              ? lw.tasks.add.added
              : s.change.action === 'changes.accept'
                ? lw.changes.accepted
                : lw.saved}
        </span>
      </p>
    );
  if (s.status === 'lost')
    return (
      <p className={cx(m.rnote, m.warn, l.inset)} role="alert" data-home-ledger-lost="">
        <Icon icon={TriangleAlert} size={15} />
        <span className={l.grow}>{lw.lost}</span>
        <button
          type="button"
          className={cx(m.btn, m.sm)}
          onClick={change.retry}
          data-home-ledger-try-again=""
        >
          {lw.tryAgain}
        </button>
      </p>
    );
  return (
    <p
      className={cx(m.rnote, m.warn, l.inset)}
      role="alert"
      data-home-ledger-refused={s.status === 'refused' ? s.why : 'failed'}
    >
      <Icon icon={TriangleAlert} size={15} />
      <span>
        {s.status === 'refused' ? homeLedgerRefusalText(s.why, ctx.o) : homeAppErrorText(s.error, ctx.o)}
      </span>
    </p>
  );
}

function Tasks({
  ctx,
  access,
  change,
  lw,
  allNames,
}: {
  ctx: Ctx;
  access: Ledger;
  change: Change;
  lw: Words;
  allNames: ReadonlyMap<string, string>;
}) {
  const { here, o } = ctx;
  const { t } = useWebI18n();
  const pages = useHomeLedgerTasks(here.app, access.summary.revision);
  // The automations' names, from the list as read: essential ones come first.
  const rows = useHomeLedgerOriginals(here.app, {}, access.summary.revision);
  const names = useMemo(() => new Map(rows.items.map((r) => [r.ref, r.name])), [rows.items]);
  const [draft, setDraft] = useState<Map<string, boolean>>(() => new Map());
  const [adding, setAdding] = useState(false);
  const lost = change.state.status === 'lost';
  const may = choosing(access, pages.revision, change) && !lost;
  const pending = homeLedgerEssentialChange(access.summary.revision, pages.items, draft);
  // A saved choice is the list's now: the draft goes once the answer came, and stays for Try again or a refusal.
  const save = async () => {
    if (!pending.change) return;
    if ((await change.send(pending.change)).status === 'saved') setDraft(new Map());
  };
  return (
    <div data-home-ledger-tasks="">
      <p className={l.lead}>{lw.tasks.lead}</p>
      <ChangeNote ctx={ctx} change={change} lw={lw} of={['essential.set', 'task.add']} />
      <Restarted pages={pages} lw={lw} />
      <ul className={l.list}>
        {pages.items.map((task) => (
          <li key={task.ref}>
            <TaskRow
              task={task}
              names={allNames.size ? allNames : names}
              ctx={ctx}
              lw={lw}
              may={may}
              chosen={draft.get(task.ref) ?? task.essential}
              onChoose={(v) => {
                change.dismiss();
                setDraft((d) => {
                  const next = new Map(d);
                  if (v === task.essential) next.delete(task.ref);
                  else next.set(task.ref, v);
                  return next;
                });
              }}
            />
          </li>
        ))}
      </ul>
      <ListFoot
        pages={pages}
        empty={lw.tasks.empty}
        more={lw.tasks.more}
        failed={pages.error ? homeAppErrorText(pages.error, o) : null}
        loading={t('common.loading')}
        tryAgain={t('common.tryAgain')}
      />
      {pending.chosen > 0 ? (
        <div className={l.cardFoot}>
          <span>
            {pending.tooMany
              ? fillWords(lw.tasks.tooMany, { max: String(MIGRATION_LEDGER_CHOICES_MAX) })
              : lw.tasks.saveNote}
          </span>
          <div className={l.acts}>
            <button type="button" className={cx(m.btn, m.sm)} onClick={() => setDraft(new Map())}>
              {lw.tasks.cancel}
            </button>
            <button
              type="button"
              className={cx(m.btn, m.sm, m.pri)}
              disabled={!may || !pending.change}
              aria-busy={change.sending || undefined}
              onClick={() => void save()}
              data-home-ledger-save=""
            >
              {lw.tasks.save(pending.chosen, { count: String(pending.chosen) })}
            </button>
          </div>
        </div>
      ) : null}
      {access.choose || here.role === 'owner' ? (
        adding ? (
          <AddTask access={access} change={change} rows={rows} lw={lw} onClose={() => setAdding(false)} />
        ) : (
          <div className={l.cardFoot}>
            <span>{lw.tasks.add.lead}</span>
            <button
              type="button"
              className={cx(m.btn, m.sm)}
              disabled={!access.choose}
              onClick={() => setAdding(true)}
              data-home-ledger-add-open=""
            >
              {lw.tasks.add.open}
            </button>
          </div>
        )
      ) : null}
    </div>
  );
}

function TaskRow({
  task,
  names,
  ctx,
  lw,
  may,
  chosen,
  onChoose,
}: {
  task: LedgerTask;
  names: ReadonlyMap<string, string>;
  ctx: Ctx;
  lw: Words;
  may: boolean;
  chosen: boolean;
  onChoose: (v: boolean) => void;
}) {
  const v = useMemo(() => homeLedgerTaskView(task, { ...ctx.o, names }), [task, ctx.o, names]);
  const id = `ledger-task-${task.ref}`;
  const check = migrationTaskCheck(task, ctx.o);
  return (
    <div
      className={cx(m.lr, l.task, l.choice)}
      data-home-ledger-task={task.ref}
      data-home-ledger-task-result={task.result}
    >
      <span className={m.tx}>
        <b id={id}>{v.name}</b>
        <small>
          {v.kind} · {v.from}
          {v.chosen ? ` · ${v.chosen}` : ''}
        </small>
        <small>{v.needs}</small>
        {check ? <small>{check}</small> : null}
      </span>
      <Chip tone={v.tone}>{v.resultText}</Chip>
      {may ? (
        <label className={l.check}>
          <input
            type="checkbox"
            checked={chosen}
            onChange={(e) => onChoose(e.target.checked)}
            aria-describedby={id}
            data-home-ledger-essential={task.ref}
          />
          <span>{lw.tasks.essential}</span>
        </label>
      ) : v.essential ? (
        <span className={l.tag}>{lw.tasks.essential}</span>
      ) : null}
    </div>
  );
}

function AddTask({
  access,
  change,
  rows,
  lw,
  onClose,
}: {
  access: Ledger;
  change: Change;
  rows: ReturnType<typeof useHomeLedgerOriginals>;
  lw: Words;
  onClose: () => void;
}) {
  const ids = useId();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<LedgerTask['kind']>('switch');
  const [picked, setPicked] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const lost = change.state.status === 'lost' && change.state.change.action === 'task.add';
  const may = choosing(access, rows.revision, change);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    let done: Awaited<ReturnType<Change['send']>>;
    if (lost) done = await change.retry();
    else {
      const made = homeLedgerTaskAdd(access.summary.revision, { name, kind, originals: picked });
      if (!made.ok) {
        setProblem(
          made.problem === 'name'
            ? lw.tasks.add.needName
            : lw.tasks.add.picked(picked.length, {
                count: String(picked.length),
                max: String(LEDGER_TASK_ORIGINALS_MAX),
              }),
        );
        return;
      }
      setProblem(null);
      done = await change.send(made.change);
    }
    // Added: the form's job is done; the list shows the new task, essential and not tested.
    if (done.status === 'saved') onClose();
  };
  return (
    <form
      className={l.add}
      onSubmit={(e) => void submit(e)}
      aria-labelledby={`${ids}-title`}
      data-home-ledger-add=""
    >
      <h4 id={`${ids}-title`}>{lw.tasks.add.title}</h4>
      <p className={l.small}>{lw.tasks.add.lead}</p>
      <div className={hb.field}>
        <label className={hb.fieldLabel} htmlFor={`${ids}-name`}>
          {lw.tasks.add.name}
        </label>
        <Input
          id={`${ids}-name`}
          value={name}
          maxLength={80}
          placeholder={lw.tasks.add.placeholder}
          disabled={lost}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${ids}-problem` : undefined}
          onChange={(e) => {
            setName(e.target.value);
            if (problem) setProblem(null);
          }}
          data-home-ledger-add-name=""
        />
      </div>
      <div className={hb.field}>
        <label className={hb.fieldLabel} htmlFor={`${ids}-kind`}>
          {lw.tasks.add.kind}
        </label>
        <select
          id={`${ids}-kind`}
          className={l.select}
          value={kind}
          disabled={lost}
          onChange={(e) => setKind(e.target.value as LedgerTask['kind'])}
          data-home-ledger-add-kind=""
        >
          {LEDGER_TASK_KINDS.map((k) => (
            <option key={k} value={k}>
              {lw.tasks.kinds[k]}
            </option>
          ))}
        </select>
      </div>
      <fieldset className={l.originals} disabled={lost}>
        <legend className={hb.fieldLabel}>{lw.tasks.add.originals}</legend>
        <span className={hb.fieldHint} aria-live="polite">
          {lw.tasks.add.picked(picked.length, {
            count: String(picked.length),
            max: String(LEDGER_TASK_ORIGINALS_MAX),
          })}
        </span>
        <div className={l.originalList}>
          {rows.items.map((r) => {
            const on = picked.includes(r.ref);
            return (
              <label key={r.ref} className={l.check}>
                <input
                  type="checkbox"
                  checked={on}
                  disabled={!on && picked.length >= LEDGER_TASK_ORIGINALS_MAX}
                  onChange={() => setPicked((p) => (on ? p.filter((x) => x !== r.ref) : [...p, r.ref]))}
                  data-home-ledger-add-original={r.ref}
                />
                <span>{r.name}</span>
              </label>
            );
          })}
        </div>
        {rows.hasMore ? (
          <button type="button" className={cx(m.btn, m.sm)} onClick={rows.more} disabled={rows.readingMore}>
            {lw.filters.more}
          </button>
        ) : null}
      </fieldset>
      {problem ? (
        <p className={l.problem} id={`${ids}-problem`} role="alert">
          {problem}
        </p>
      ) : null}
      <p className={l.small}>{lw.tasks.add.note}</p>
      <div className={l.acts}>
        <button type="button" className={cx(m.btn, m.sm)} onClick={onClose} disabled={change.sending}>
          {lw.tasks.add.cancel}
        </button>
        <button
          type="submit"
          className={cx(m.btn, m.sm, m.pri)}
          disabled={!(may || lost) || change.sending}
          aria-busy={change.sending || undefined}
          data-home-ledger-add-submit={lost ? 'again' : ''}
        >
          {lost ? lw.tryAgain : lw.tasks.add.submit}
        </button>
      </div>
    </form>
  );
}

/* Changes -------------------------------------------------------------------------------------------------------- */

function Changes({ ctx, access, change, lw }: { ctx: Ctx; access: Ledger; change: Change; lw: Words }) {
  const { here, o } = ctx;
  const { t } = useWebI18n();
  const pages = useHomeLedgerOriginals(here.app, { changed: true }, access.summary.revision);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const lost = change.state.status === 'lost';
  const may = choosing(access, pages.revision, change) && !lost;
  const accept = homeLedgerAcceptChange(access.summary.revision, pages.items, picked);
  const count = accept?.action === 'changes.accept' ? accept.originals.length : 0;
  const send = async (c: HomeLedgerChange) => {
    if ((await change.send(c)).status === 'saved') setPicked(new Set());
  };
  return (
    <div data-home-ledger-changes="">
      <p className={l.lead}>{lw.changes.lead}</p>
      <ChangeNote ctx={ctx} change={change} lw={lw} of={['changes.accept']} />
      <Restarted pages={pages} lw={lw} />
      <ul className={l.list}>
        {pages.items.map((row) => {
          const id = `ledger-change-${row.ref}`;
          return (
            <li key={row.ref} className={cx(m.lr, l.task, l.choice)} data-home-ledger-change={row.ref}>
              <span className={m.tx}>
                <b id={id}>{row.name}</b>
                <small>
                  {row.source.baseline !== null
                    ? fillWords(lw.changes.version, {
                        version: String(row.source.version),
                        baseline: String(row.source.baseline),
                      })
                    : null}
                </small>
              </span>
              {may ? (
                <label className={l.check}>
                  <input
                    type="checkbox"
                    checked={picked.has(row.ref)}
                    onChange={(e) => {
                      change.dismiss();
                      setPicked((p) => {
                        const next = new Set(p);
                        if (e.target.checked) next.add(row.ref);
                        else next.delete(row.ref);
                        return next;
                      });
                    }}
                    aria-describedby={id}
                    data-home-ledger-accept={row.ref}
                  />
                  <span>{lw.changes.accept}</span>
                </label>
              ) : null}
            </li>
          );
        })}
      </ul>
      <ListFoot
        pages={pages}
        empty={lw.changes.none}
        more={lw.filters.more}
        failed={pages.error ? homeAppErrorText(pages.error, o) : null}
        loading={t('common.loading')}
        tryAgain={t('common.tryAgain')}
      />
      {count > 0 && accept ? (
        <div className={l.cardFoot}>
          <span>{lw.tasks.saveNote}</span>
          <button
            type="button"
            className={cx(m.btn, m.sm, m.pri)}
            disabled={!may}
            aria-busy={change.sending || undefined}
            onClick={() => void send(accept)}
            data-home-ledger-accept-submit=""
          >
            {lw.changes.submit(count, { count: String(count) })}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/* Groups --------------------------------------------------------------------------------------------------------- */

function Groups({
  ctx,
  access,
  onShow,
  lw,
}: {
  ctx: Ctx;
  access: Ledger;
  onShow: (g: LedgerGroupRef) => void;
  lw: Words;
}) {
  const { here, o } = ctx;
  const { t } = useWebI18n();
  const pages = useHomeLedgerGroups(here.app, access.summary.revision);
  return (
    <div data-home-ledger-groups="">
      <p className={l.lead}>{lw.groups.lead}</p>
      <Restarted pages={pages} lw={lw} />
      <ul className={l.list}>
        {pages.items.map((g) => {
          const v = homeLedgerGroupView(g, o);
          return (
            <li key={g.ref} className={cx(m.lr, l.task)} data-home-ledger-group={g.ref}>
              <span className={m.tx}>
                <b>{v.name}</b>
                <small>
                  {v.line} · {v.controller}
                </small>
                {v.extra ? <small>{v.extra}</small> : null}
              </span>
              <button
                type="button"
                className={cx(m.btn, m.sm)}
                onClick={() => onShow(g.ref)}
                aria-label={`${lw.groups.show}: ${v.name}`}
                data-home-ledger-group-show={g.ref}
              >
                {lw.groups.show}
              </button>
            </li>
          );
        })}
      </ul>
      <ListFoot
        pages={pages}
        empty={lw.groups.none}
        more={lw.filters.more}
        failed={pages.error ? homeAppErrorText(pages.error, o) : null}
        loading={t('common.loading')}
        tryAgain={t('common.tryAgain')}
      />
    </div>
  );
}
