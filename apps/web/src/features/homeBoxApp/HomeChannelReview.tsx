/**
 * Channel review on the web (Home API 2.25, `devices.channels`): who switches each value Home may switch, the ties only
 * the owner settles, and the routines held until someone checks them. The owner previews a writer choice and confirms
 * it once; nothing here switches a device or turns a routine on. Held routines lead to the pages that already exist.
 */
import { useNavigate } from '@tanstack/react-router';
import {
  type ChannelRow,
  type ChannelSummary,
  type ChannelWriterState,
  HOME_CHANNEL_STATS,
  type HomeApprovalStep,
  type HomeChannelFilter,
  homeApprovalView,
  homeChannelRefusalText,
  homeChannelRowView,
  homeChannelRulesView,
  homeChannelSummaryView,
  homeSetupCheckedText,
  homeTieView,
  homeWriterPreviewInput,
  homeWriterPreviewView,
  homeWriterSavedText,
  type WriterChoice,
  type WriterTie,
  type WriterTieRef,
} from '@whombat/client/home-box-app';
import {
  useHomeChannelApprovals,
  useHomeChannelDetail,
  useHomeChannelTies,
  useHomeChannelValues,
  useHomeChannelWriter,
} from '@whombat/client/home-box-app/react';
import { Cable, ChevronDown, ChevronUp } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Tabs } from '../../components/Tabs';
import x from './HomeChannelRows.module.css';
import c from './HomeChannelSetup.module.css';
import {
  AccessNote,
  ChangeNote,
  ListFoot,
  Previewing,
  PreviewPanel,
  Restarted,
  type SetupCtx,
  SetupGate,
  type Shown,
  useSetupHere,
} from './HomeChannelSetupBits';
import m from './HomeMigrate.module.css';
import { Chip } from './HomeMigrateBits';

type Section = 'ties' | 'approvals' | 'values';
type Access = Shown<ChannelSummary>;
type Writer = ReturnType<typeof useHomeChannelWriter>;

/** Channel review, for the owner of a Home box that speaks 2.25. */
export function ChannelReview({ ctx }: { ctx: SetupCtx }) {
  const setup = useSetupHere(ctx.here, 'devices.channels');
  const { access } = setup;
  if (access.view !== 'shown') return <SetupGate ctx={ctx} setup={setup} name="channels" />;
  return (
    <div className={m.body} data-home-channels="" data-home-channels-revision={access.summary.revision}>
      <ChannelBody ctx={ctx} access={access} setup={setup} />
    </div>
  );
}

function ChannelBody({
  ctx,
  access,
  setup,
}: {
  ctx: SetupCtx;
  access: Access;
  setup: ReturnType<typeof useSetupHere<'devices.channels'>>;
}) {
  const { here, o, cw } = ctx;
  const view = useMemo(() => homeChannelSummaryView(access.summary, o), [access.summary, o]);
  const initial: Section =
    access.summary.ties.waiting > 0 ? 'ties' : access.summary.held > 0 ? 'approvals' : 'values';
  const [section, setSection] = useState<Section>(initial);
  const [filter, setFilter] = useState<HomeChannelFilter>({});
  const writer = useHomeChannelWriter(here.app, here.box, access.summary.revision);
  const ids = useId();
  const onStat = (writerState: ChannelWriterState) => {
    setFilter((f) => (f.writer === writerState ? {} : { writer: writerState }));
    setSection('values');
  };
  return (
    <>
      <section className={m.card} data-home-channels-summary="">
        <div className={m.ch}>
          <span className={m.ic} aria-hidden="true">
            <Icon icon={Cable} size={18} />
          </span>
          <div>
            <h3>{view.title}</h3>
            <small>{view.lead}</small>
          </div>
        </div>
        <div className={x.summary}>
          <div className={x.big}>
            <b>{view.values}</b>
          </div>
        </div>
        <fieldset className={c.stats} aria-label={cw.filters.legend}>
          {view.stats.map((s) => (
            <button
              key={s.stat}
              type="button"
              className={x.state}
              aria-pressed={filter.writer === s.stat}
              onClick={() => onStat(s.stat)}
              data-home-channels-stat={s.stat}
            >
              <b className={s.warn ? c.warnCount : s.stat === 'writes' ? x.keeps : undefined}>
                {s.countText}
              </b>
              <span>{s.label}</span>
            </button>
          ))}
        </fieldset>
        {view.counts.length > 0 ? <p className={c.counts}>{view.counts.join(' · ')}</p> : null}
      </section>
      <AccessNote
        ctx={ctx}
        access={access}
        setup={setup}
        line={`${homeSetupCheckedText(access.summary, o)}. ${view.nothingSwitches}`}
      />
      <section className={m.card}>
        <Tabs
          label={cw.sections.label}
          idPrefix={`${ids}-tab`}
          panelId={`${ids}-panel`}
          value={section}
          onChange={setSection}
          className={c.tabs}
          tabClassName={c.tab}
          tabs={[
            { key: 'ties', label: cw.sections.ties, meta: view.ties },
            { key: 'approvals', label: cw.sections.approvals, meta: view.held },
            { key: 'values', label: cw.sections.values, meta: view.total },
          ]}
        />
        <div id={`${ids}-panel`} role="tabpanel" aria-labelledby={`${ids}-tab-${section}`}>
          {section === 'ties' ? (
            <Ties ctx={ctx} access={access} writer={writer} mayAsk={setup.mayAsk} />
          ) : section === 'approvals' ? (
            <Approvals ctx={ctx} access={access} onTies={() => setSection('ties')} mayAsk={setup.mayAsk} />
          ) : (
            <Values
              ctx={ctx}
              access={access}
              filter={filter}
              onFilter={setFilter}
              onTies={() => setSection('ties')}
              mayAsk={setup.mayAsk}
            />
          )}
        </div>
      </section>
    </>
  );
}

/* Ties ----------------------------------------------------------------------------------------------------------- */

function Ties({
  ctx,
  access,
  writer,
  mayAsk,
}: {
  ctx: SetupCtx;
  access: Access;
  writer: Writer;
  mayAsk: boolean;
}) {
  const { here, cw } = ctx;
  const pages = useHomeChannelTies(here.app, access.summary.revision, mayAsk);
  // The tie whose choice the owner asked about: a preview, or what its confirmation came to, shows under it.
  const [asked, setAsked] = useState<{ tie: WriterTieRef; choose: WriterChoice } | null>(null);
  const names = useMemo(
    () => new Map(pages.items.flatMap((t) => t.claimants.map((cl) => [cl.device, cl.name] as const))),
    [pages.items],
  );
  // Choices show to the owner while they may choose; one change at a time, so they wait while another is open.
  const busy = writer.sending || writer.state.status === 'lost' || writer.state.status === 'preview';
  const may = access.choose && pages.revision === access.summary.revision;
  const ask = (tie: WriterTieRef, choose: WriterChoice) => {
    setAsked({ tie, choose });
    void writer.preview(homeWriterPreviewInput(tie, access.summary.revision, choose));
  };
  return (
    <div data-home-channels-ties="">
      <p className={c.lead}>{cw.ties.lead}</p>
      <Restarted pages={pages} cw={cw} />
      <ul className={c.list} aria-label={cw.sections.ties} aria-busy={pages.loading || undefined}>
        {pages.items.map((tie) => (
          <li key={tie.tie}>
            <TieBlock
              ctx={ctx}
              tie={tie}
              may={may}
              busy={busy}
              onAsk={ask}
              writer={asked?.tie === tie.tie ? writer : null}
              choose={asked?.tie === tie.tie ? asked.choose : null}
              names={names}
              onDone={() => {
                writer.cancel();
                setAsked(null);
              }}
              mayConfirm={writer.mayConfirm && access.choose}
            />
          </li>
        ))}
      </ul>
      <ListFoot ctx={ctx} pages={pages} empty={cw.ties.empty} />
    </div>
  );
}

function TieBlock({
  ctx,
  tie,
  may,
  busy,
  onAsk,
  writer,
  choose,
  names,
  onDone,
  mayConfirm,
}: {
  ctx: SetupCtx;
  tie: WriterTie;
  may: boolean;
  busy: boolean;
  onAsk: (tie: WriterTieRef, choose: WriterChoice) => void;
  writer: Writer | null;
  choose: WriterChoice | null;
  names: ReadonlyMap<string, string>;
  onDone: () => void;
  mayConfirm: boolean;
}) {
  const { o, cw } = ctx;
  const t = useMemo(() => homeTieView(tie, o), [tie, o]);
  const flow = writer?.state ?? null;
  return (
    <div className={c.tie} data-home-channels-tie={tie.tie} data-home-channels-tie-state={tie.state}>
      <div className={c.tieHead}>
        <span className={m.tx}>
          <b>{t.title}</b>
          <small>
            {t.scope} · {t.covers}
          </small>
        </span>
        <Chip tone={t.tone}>{tie.state === 'chosen' ? cw.writer.chosen : cw.writer.tie}</Chip>
      </div>
      <p className={cx(c.small, t.lapsed ? c.warn : undefined)}>{t.line}</p>
      <ul className={c.claimants} aria-label={t.title}>
        {t.claimants.map((cl) => (
          <li
            key={cl.device}
            className={cx(c.claimant, cl.chosen && c.chosen)}
            data-home-channels-claimant={cl.device}
          >
            <span className={m.tx}>
              <b>{cl.name}</b>
              <small>{cl.line}</small>
            </span>
            {cl.chosen ? <Chip tone="ok">{cw.ties.writerNow}</Chip> : null}
            {cl.choice && may ? (
              <button
                type="button"
                className={cx(m.btn, m.sm)}
                disabled={busy}
                onClick={() => cl.choice && onAsk(tie.tie, cl.choice.choose)}
                aria-label={`${cl.choice.label}: ${cl.name}`}
                data-home-channels-choose={cl.device}
              >
                {cl.choice.label}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {t.revoke && may ? (
        <div className={c.acts}>
          <button
            type="button"
            className={cx(m.btn, m.sm, m.ghost)}
            disabled={busy}
            onClick={() => t.revoke && onAsk(tie.tie, t.revoke.choose)}
            data-home-channels-revoke={tie.tie}
          >
            {t.revoke.label}
          </button>
        </div>
      ) : null}
      {writer && flow ? (
        flow.status === 'previewing' ? (
          <Previewing ctx={ctx} />
        ) : flow.status === 'preview' || flow.status === 'confirming' ? (
          <WriterPreview ctx={ctx} writer={writer} names={names} onCancel={onDone} mayConfirm={mayConfirm} />
        ) : (
          <ChangeNote
            ctx={ctx}
            flow={flow}
            saved={flow.status === 'saved' ? homeWriterSavedText(flow.saved, choose, o) : null}
            refused={flow.status === 'refused' ? homeChannelRefusalText(flow.why, o) : null}
            onRetry={() => void writer.retry()}
          />
        )
      ) : null}
    </div>
  );
}

function WriterPreview({
  ctx,
  writer,
  names,
  onCancel,
  mayConfirm,
}: {
  ctx: SetupCtx;
  writer: Writer;
  names: ReadonlyMap<string, string>;
  onCancel: () => void;
  mayConfirm: boolean;
}) {
  const { o, cw } = ctx;
  const flow = writer.state;
  const preview = flow.status === 'preview' || flow.status === 'confirming' ? flow.preview : null;
  const p = useMemo(
    () => (preview ? homeWriterPreviewView(preview, { ...o, names }) : null),
    [preview, o, names],
  );
  if (!p) return null;
  return (
    <PreviewPanel
      ctx={ctx}
      flow={flow}
      title={p.title}
      mayConfirm={mayConfirm}
      expires={p.expires}
      onConfirm={() => void writer.confirm()}
      onCancel={onCancel}
      name="writer"
    >
      <div>
        <p className={c.label}>{cw.preview.values}</p>
        <ul className={c.changes}>
          {p.values.map((v) => (
            <li key={v.key} className={c.change} data-home-channels-preview-value={v.value}>
              <b>{v.name}</b>
              {v.gang ? <span className={c.mut}>{v.gang}</span> : null}
              <span>
                {v.before} <span className={c.arrow}>→</span>{' '}
                <span className={v.writes ? c.ok : undefined}>{v.after}</span>
              </span>
            </li>
          ))}
          {p.valuesMore ? <li className={c.mut}>{p.valuesMore}</li> : null}
        </ul>
      </div>
      <div>
        <p className={c.label}>{cw.preview.rules}</p>
        {p.noRules ? (
          <p className={c.small}>{p.noRules}</p>
        ) : (
          <ul className={c.changes}>
            {p.rules.map((r) => (
              <li key={r.rule} className={c.change} data-home-channels-preview-rule={r.effect}>
                <b>{r.name}</b>
                <span className={c.warn}>{r.line}</span>
              </li>
            ))}
            {p.rulesMore ? <li className={c.mut}>{p.rulesMore}</li> : null}
          </ul>
        )}
        <p className={c.small}>{p.rulesNote}</p>
      </div>
    </PreviewPanel>
  );
}

/* Held routines -------------------------------------------------------------------------------------------------- */

function Approvals({
  ctx,
  access,
  onTies,
  mayAsk,
}: {
  ctx: SetupCtx;
  access: Access;
  onTies: () => void;
  mayAsk: boolean;
}) {
  const { here, o, cw } = ctx;
  const navigate = useNavigate();
  const pages = useHomeChannelApprovals(here.app, access.summary.revision, mayAsk);
  const go = (rule: string, step: HomeApprovalStep) => {
    const base = here.base;
    switch (step.action) {
      case 'choose_writer':
        return onTies();
      case 'edit_rule':
        return void navigate({ to: `${base}/automations/${encodeURIComponent(rule)}/edit` as never });
      case 'check_rule':
      case 'reapprove':
        return void navigate({ to: `${base}/automations/${encodeURIComponent(rule)}` as never });
      case 'add_device':
        return void navigate({ to: `${base}/discover` as never });
      default:
        return undefined;
    }
  };
  return (
    <div data-home-channels-approvals="">
      <p className={c.lead}>{cw.approvals.lead}</p>
      <Restarted pages={pages} cw={cw} />
      <ul className={c.list} aria-label={cw.sections.approvals} aria-busy={pages.loading || undefined}>
        {pages.items.map((a) => {
          const v = homeApprovalView(a, o);
          return (
            <li key={a.rule} className={c.tie} data-home-channels-approval={a.rule}>
              <div className={c.tieHead}>
                <span className={m.tx}>
                  <b>{v.name}</b>
                </span>
                <Chip tone="warn">{cw.row.held}</Chip>
              </div>
              <ul className={c.changes} aria-label={cw.approvals.values}>
                {v.values.map((val) => (
                  <li key={val.key} className={c.change}>
                    <b>{val.value}</b>
                    {val.scene ? <span className={c.mut}>{val.scene}</span> : null}
                    <span>{val.why}</span>
                  </li>
                ))}
                {v.valuesMore ? <li className={c.mut}>{v.valuesMore}</li> : null}
              </ul>
              {v.next.length > 0 ? (
                <div className={c.acts}>
                  <span className={c.label}>{cw.approvals.next}</span>
                  {v.next.map((step) => (
                    <button
                      key={step.action}
                      type="button"
                      className={cx(m.btn, m.sm)}
                      onClick={() => go(a.rule, step)}
                      data-home-channels-next={step.action}
                    >
                      {step.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <ListFoot ctx={ctx} pages={pages} empty={cw.approvals.empty} />
    </div>
  );
}

/* Values --------------------------------------------------------------------------------------------------------- */

function Values({
  ctx,
  access,
  filter,
  onFilter,
  onTies,
  mayAsk,
}: {
  ctx: SetupCtx;
  access: Access;
  filter: HomeChannelFilter;
  onFilter: (f: HomeChannelFilter) => void;
  onTies: () => void;
  mayAsk: boolean;
}) {
  const { here, cw } = ctx;
  const pages = useHomeChannelValues(here.app, filter, access.summary.revision, mayAsk);
  const names = useMemo(() => new Map(pages.items.map((r) => [r.device, r.name] as const)), [pages.items]);
  const filtered = !!filter.writer || !!filter.attention;
  return (
    <div data-home-channels-values="">
      <fieldset className={c.filters} aria-label={cw.filters.legend}>
        <button
          type="button"
          className={x.filter}
          aria-pressed={!filtered}
          onClick={() => onFilter({})}
          data-home-channels-filter="all"
        >
          {cw.filters.all}
        </button>
        <button
          type="button"
          className={x.filter}
          aria-pressed={!!filter.attention}
          onClick={() => onFilter(filter.attention ? {} : { attention: true })}
          data-home-channels-filter="attention"
        >
          {cw.filters.attention}
        </button>
        {HOME_CHANNEL_STATS.map((s) => (
          <button
            key={s}
            type="button"
            className={x.filter}
            aria-pressed={filter.writer === s}
            onClick={() => onFilter(filter.writer === s ? {} : { writer: s })}
            data-home-channels-filter={s}
          >
            {cw.writer[s]}
          </button>
        ))}
      </fieldset>
      <Restarted pages={pages} cw={cw} />
      <ul className={c.list} aria-label={cw.sections.values} aria-busy={pages.loading || undefined}>
        {pages.items.map((row) => (
          <li key={row.value}>
            <ValueRow ctx={ctx} row={row} names={names} onTies={onTies} />
          </li>
        ))}
      </ul>
      <ListFoot ctx={ctx} pages={pages} empty={filtered ? cw.filters.empty : cw.access.empty} />
    </div>
  );
}

/** One value: its device, who switches it and why; its hardware, terms and routines behind Details. */
function ValueRow({
  ctx,
  row,
  names,
  onTies,
}: {
  ctx: SetupCtx;
  row: ChannelRow;
  names: ReadonlyMap<string, string>;
  onTies: () => void;
}) {
  const { here, o, cw } = ctx;
  const [open, setOpen] = useState(false);
  const r = useMemo(() => homeChannelRowView(row, { ...o, names }), [row, o, names]);
  const detail = useHomeChannelDetail(here.app, open && here.state.phase === 'open' ? row.value : null);
  const rules = detail.data?.channel.value === row.value ? homeChannelRulesView(detail.data, o) : null;
  const id = `channel-${row.value}`;
  return (
    <div className={x.row} data-home-channels-value={row.value} data-home-channels-writer={r.writer}>
      <button
        type="button"
        className={x.rowHead}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={m.tx}>
          <b>{r.name}</b>
          <small>{r.sub}</small>
        </span>
        <Chip tone={r.tone}>{r.writerText}</Chip>
        <span className={x.srOnly}>{open ? cw.row.hide : cw.row.details}</span>
        <Icon icon={open ? ChevronUp : ChevronDown} size={16} />
      </button>
      {open ? (
        <div className={x.detail} id={id}>
          <dl className={x.dl}>
            <dt>{cw.row.writer}</dt>
            <dd>{r.writerLine}</dd>
            <dt>{cw.row.identity}</dt>
            <dd>{r.identity}</dd>
            <dt>{cw.row.terms}</dt>
            <dd>{r.terms}</dd>
            <dt>{cw.row.feedback}</dt>
            <dd>{r.feedback}</dd>
            <dt>{cw.row.fresh}</dt>
            <dd className={r.freshWarn ? c.warn : undefined}>{r.fresh}</dd>
            <dt>{cw.row.rules}</dt>
            <dd>
              {r.rules}
              {rules && rules.rules.length > 0 ? (
                <ul>
                  {rules.rules.map((rule) => (
                    <li key={rule.rule} data-home-channels-value-rule={rule.rule}>
                      {rule.name}
                      {rule.line ? <span className={c.mut}> · {rule.line}</span> : null}
                      {rule.held ? <span className={c.warn}> · {cw.row.held}</span> : null}
                    </li>
                  ))}
                  {rules.more ? <li className={c.mut}>{rules.more}</li> : null}
                </ul>
              ) : null}
              {row.rules > 0 && !rules ? (
                <span className={c.mut}>
                  {' '}
                  {here.state.phase !== 'open'
                    ? cw.row.offline
                    : detail.isError
                      ? cw.row.failed
                      : cw.row.loading}
                </span>
              ) : null}
            </dd>
          </dl>
          {r.tie ? (
            <div className={c.acts}>
              <button
                type="button"
                className={cx(m.btn, m.sm)}
                onClick={onTies}
                data-home-channels-show-tie=""
              >
                {cw.row.showTie}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
