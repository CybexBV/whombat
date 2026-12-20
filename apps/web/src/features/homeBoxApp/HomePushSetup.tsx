/**
 * Local MQTT and encrypted ESPHome devices on the web (Home API 2.25, `push.setup`): each family's budget, what Home
 * found with the fields it can't use, what the owner added and what to do when it stopped, and the broker connections,
 * nodes and keys the box's operator provided, by name only. Every change is previewed with the capacity it leaves and
 * confirmed once; a change that doesn't fit has nothing to confirm. An addition reads, or switches at Ask me.
 */
import {
  fillWords,
  type HomePushCapacityLine,
  type HomePushFilter,
  type HomePushNames,
  homePushAddChange,
  homePushCandidateView,
  homePushConnectionView,
  homePushDraftCapacity,
  homePushEndpointView,
  homePushKeyView,
  homePushNodeCapacities,
  homePushNodeView,
  homePushPreviewInput,
  homePushPreviewView,
  homePushRefusalText,
  homePushRemoveChange,
  homePushSavedText,
  homePushSummaryView,
  homePushWords,
  PUSH_CHANGE_MAX,
  type PushCandidate,
  type PushCandidateRef,
  type PushChange,
  type PushEndpointRef,
  type PushEndpointRow,
  type PushFamily,
  type PushSummary,
} from '@whombat/client/home-box-app';
import {
  useHomePushCandidates,
  useHomePushChange,
  useHomePushEndpoints,
  useHomePushKeys,
  useHomePushNodes,
} from '@whombat/client/home-box-app/react';
import { ChevronDown, ChevronUp, Plug } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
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

type Section = 'found' | 'added' | 'connections';
type Access = Shown<PushSummary>;
type Change = ReturnType<typeof useHomePushChange>;
type PushWords = ReturnType<typeof homePushWords>;
/** What the owner ticked to add, with what the capacity and the change need of each. */
type AddDraft = Map<
  PushCandidateRef,
  { write: boolean; canWrite: boolean; family: PushFamily; node: string | null }
>;
type RemoveDraft = Map<PushEndpointRef, { family: PushFamily; node: string | null }>;

interface PushPart {
  ctx: SetupCtx;
  pw: PushWords;
  access: Access;
  change: Change;
  names: HomePushNames;
  /** The owner may choose: current, connected at home or on the box's own Link. */
  may: boolean;
  /** A preview is open, on its way, or a confirmation waits for Try again: nothing else is asked meanwhile. */
  busy: boolean;
  mayAsk: boolean;
  ask: (change: PushChange) => void;
}

/** Local push setup, for the owner of a Home box that speaks 2.25. */
export function PushSetup({ ctx, family = null }: { ctx: SetupCtx; family?: PushFamily | null }) {
  const setup = useSetupHere(ctx.here, 'push.setup');
  const { access } = setup;
  if (access.view !== 'shown') return <SetupGate ctx={ctx} setup={setup} name="push" />;
  return (
    <div className={m.body} data-home-push="" data-home-push-revision={access.summary.revision}>
      <PushBody ctx={ctx} family={family} access={access} setup={setup} />
    </div>
  );
}

function PushBody({
  family,
  ctx,
  access,
  setup,
}: {
  ctx: SetupCtx;
  access: Access;
  family: PushFamily | null;
  setup: ReturnType<typeof useSetupHere<'push.setup'>>;
}) {
  const { here, o, cw } = ctx;
  const pw = useMemo(() => homePushWords(o.locale), [o.locale]);
  const summary = access.summary;
  const view = useMemo(() => homePushSummaryView(summary, o), [summary, o]);
  const [section, setSection] = useState<Section>(summary.candidates.ready > 0 ? 'found' : 'added');
  const change = useHomePushChange(here.app, here.box, summary.revision);
  const nodes = useHomePushNodes(here.app, summary.revision, setup.mayAsk);
  const keys = useHomePushKeys(here.app, summary.revision, setup.mayAsk);
  const names = useMemo<HomePushNames>(
    () => ({
      connections: new Map(summary.connections.map((cn) => [cn.connection, cn.name])),
      nodes: new Map(nodes.items.map((n) => [n.node, n.name])),
      keys: new Map(keys.items.map((k) => [k.key, k.name])),
    }),
    [summary.connections, nodes.items, keys.items],
  );
  const flow = change.state;
  const busy = change.sending || flow.status === 'lost' || flow.status === 'preview';
  const may = access.choose;
  const ask = (next: PushChange) => void change.preview(homePushPreviewInput(summary.revision, next));
  const ids = useId();
  const part: PushPart = { ctx, pw, access, change, names, may, busy, mayAsk: setup.mayAsk, ask };
  const nodeCaps = useMemo(() => homePushNodeCapacities(nodes.items), [nodes.items]);
  // A saved change is the list's now: what was ticked for it goes.
  const [drafts, setDrafts] = useState<{ add: AddDraft; remove: RemoveDraft }>(() => ({
    add: new Map(),
    remove: new Map(),
  }));
  const saved = flow.status === 'saved';
  useEffect(() => {
    if (saved) setDrafts({ add: new Map(), remove: new Map() });
  }, [saved]);
  return (
    <>
      <section className={m.card} data-home-push-summary="">
        <div className={m.ch}>
          <span className={m.ic} aria-hidden="true">
            <Icon icon={Plug} size={18} />
          </span>
          <div>
            <h3>{view.title}</h3>
            <small>{view.lead}</small>
          </div>
        </div>
        <div className={x.summary}>
          <Capacity lines={view.capacity} pw={pw} />
        </div>
        <div className={cx(c.stats, c.stats3)}>
          {view.stats.map((s) => (
            <div key={s.stat} className={cx(x.state, c.stat)} data-home-push-stat={s.stat}>
              <b className={s.warn ? c.warnCount : s.stat === 'live' ? x.keeps : undefined}>{s.countText}</b>
              <span>{s.label}</span>
            </div>
          ))}
        </div>
        {view.found.length > 0 || view.keys ? (
          <p className={c.counts}>{[...view.found, ...(view.keys ? [view.keys] : [])].join(' · ')}</p>
        ) : null}
      </section>
      <AccessNote ctx={ctx} access={access} setup={setup} line={`${view.checked}. ${view.noReplay}`} />
      <section className={m.card}>
        <Tabs
          label={pw.sections.label}
          idPrefix={`${ids}-tab`}
          panelId={`${ids}-panel`}
          value={section}
          onChange={setSection}
          className={c.tabs}
          tabClassName={c.tab}
          tabs={[
            { key: 'found', label: pw.sections.found, meta: view.ready },
            { key: 'added', label: pw.sections.added, meta: view.added },
            { key: 'connections', label: pw.sections.connections, meta: view.connections },
          ]}
        />
        <div id={`${ids}-panel`} role="tabpanel" aria-labelledby={`${ids}-tab-${section}`}>
          {flow.status === 'idle' ? null : flow.status === 'previewing' ? (
            <Previewing ctx={ctx} className={c.previewInCard} />
          ) : flow.status === 'preview' || flow.status === 'confirming' ? (
            <PushPreview part={part} />
          ) : (
            <ChangeNote
              ctx={ctx}
              flow={flow}
              className={c.previewInCard}
              saved={
                flow.status === 'saved' && flow.preview
                  ? homePushSavedText(flow.preview.change.kind, flow.saved.again, o)
                  : flow.status === 'saved'
                    ? cw.outcome.again
                    : null
              }
              refused={flow.status === 'refused' ? homePushRefusalText(flow.why, o) : null}
              onRetry={() => void change.retry()}
            />
          )}
          {section === 'found' ? (
            <Found
              family={family}
              part={part}
              nodes={nodeCaps}
              draft={drafts.add}
              onDraft={(add) => setDrafts((d) => ({ ...d, add }))}
            />
          ) : section === 'added' ? (
            <Added
              part={part}
              nodes={nodeCaps}
              draft={drafts.remove}
              onDraft={(remove) => setDrafts((d) => ({ ...d, remove }))}
            />
          ) : (
            <Connections part={part} nodes={nodes} keys={keys} />
          )}
        </div>
      </section>
    </>
  );
}

/** Each family's endpoints against its budget, ESPHome's nodes beside them; the bar only shows the numbers. */
function Capacity({ lines, pw }: { lines: readonly HomePushCapacityLine[]; pw: PushWords }) {
  return (
    <div className={c.capacity}>
      {lines.map((l) => (
        <div key={l.family} className={c.cap} data-home-push-capacity={l.family}>
          <div className={c.capHead}>
            <b>{l.label}</b>
            <span>{l.line}</span>
            {l.nodes ? <span>{l.nodes}</span> : null}
            {l.full ? <Chip tone="warn">{pw.summary.full}</Chip> : null}
          </div>
          <div className={cx(x.meter, l.full && c.full)} aria-hidden="true">
            <i style={{ width: `${l.share}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

function PushPreview({ part }: { part: PushPart }) {
  const { ctx, pw, change, names, access } = part;
  const { o } = ctx;
  const flow = change.state;
  const preview = flow.status === 'preview' || flow.status === 'confirming' ? flow.preview : null;
  const p = useMemo(() => (preview ? homePushPreviewView(preview, names, o) : null), [preview, names, o]);
  if (!p) return null;
  return (
    <PreviewPanel
      ctx={ctx}
      flow={flow}
      title={p.title}
      mayConfirm={change.mayConfirm && access.choose}
      expires={p.expires}
      onConfirm={() => void change.confirm()}
      onCancel={change.cancel}
      className={c.previewInCard}
      name="push"
    >
      <div>
        <p className={c.label}>{pw.preview.endpoints}</p>
        {p.noEndpoints ? (
          <p className={c.small}>{p.noEndpoints}</p>
        ) : (
          <ul className={c.changes}>
            {p.endpoints.map((e) => (
              <li key={e.key} className={c.change} data-home-push-preview-endpoint="">
                <b>{e.name}</b>
                <span className={c.mut}>{e.family}</span>
                <span className={e.warn ? c.warn : c.ok}>{e.effect}</span>
              </li>
            ))}
            {p.endpointsMore ? <li className={c.mut}>{p.endpointsMore}</li> : null}
          </ul>
        )}
      </div>
      <div>
        <p className={c.label}>{pw.preview.capacity}</p>
        <ul className={c.changes}>
          {p.capacity.map((l) => (
            <li key={l.family} className={c.change}>
              <b>{l.label}</b>
              <span className={l.full ? c.warn : undefined}>
                {[l.line, l.nodes].filter(Boolean).join(' · ')}
              </span>
            </li>
          ))}
          {p.nodes.map((line) => (
            <li key={line} className={c.change}>
              <span>{line}</span>
            </li>
          ))}
        </ul>
        <p
          className={cx(c.small, p.fits ? c.ok : c.warn)}
          role={p.fits ? undefined : 'alert'}
          data-home-push-preview-fits={p.fits ? 'yes' : 'no'}
        >
          {p.fitsText}
        </p>
      </div>
      {p.rules.length > 0 ? (
        <div>
          <p className={c.label}>{pw.preview.rules}</p>
          <ul className={c.changes}>
            {p.rules.map((r) => (
              <li key={r.rule} className={c.change}>
                <b>{r.name}</b>
                <span className={c.warn}>{r.line}</span>
              </li>
            ))}
            {p.rulesMore ? <li className={c.mut}>{p.rulesMore}</li> : null}
          </ul>
        </div>
      ) : null}
    </PreviewPanel>
  );
}

/* Found ---------------------------------------------------------------------------------------------------------- */

function Found({
  family,
  part,
  nodes,
  draft,
  onDraft,
}: {
  part: PushPart;
  nodes: ReturnType<typeof homePushNodeCapacities>;
  family: PushFamily | null;
  draft: AddDraft;
  onDraft: (d: AddDraft) => void;
}) {
  const { ctx, pw, access, names, may, busy, mayAsk, ask } = part;
  const { here, o, cw } = ctx;
  const [filter, setFilter] = useState<HomePushFilter>(family ? { family } : {});
  const pages = useHomePushCandidates(here.app, filter, access.summary.revision, mayAsk);
  const mayAdd = may && pages.revision === access.summary.revision;
  const fits = useMemo(
    () =>
      homePushDraftCapacity(
        access.summary.capacity,
        nodes,
        { add: [...draft.values()].map((d) => ({ family: d.family, node: d.node })), remove: [] },
        o,
      ),
    [access.summary.capacity, nodes, draft, o],
  );
  const tooMany = draft.size > PUSH_CHANGE_MAX;
  const change = homePushAddChange(draft, new Map([...draft].map(([k, d]) => [k, d.canWrite])));
  const tick = (cand: PushCandidate, on: boolean) => {
    const next: AddDraft = new Map(draft);
    if (on)
      next.set(cand.candidate, {
        write: false,
        canWrite: cand.canWrite,
        family: cand.family,
        node: cand.node,
      });
    else next.delete(cand.candidate);
    onDraft(next);
  };
  const askMe = (ref: PushCandidateRef, write: boolean) => {
    const d = draft.get(ref);
    if (!d) return;
    onDraft(new Map(draft).set(ref, { ...d, write }));
  };
  const filters: { key: string; label: string; f: HomePushFilter }[] = [
    { key: 'all', label: pw.filters.all, f: {} },
    { key: 'mqtt', label: pw.filters.mqtt, f: { family: 'mqtt' } },
    { key: 'esphome', label: pw.filters.esphome, f: { family: 'esphome' } },
    { key: 'ready', label: pw.filters.ready, f: { status: 'ready' } },
  ];
  return (
    <div data-home-push-found="">
      <fieldset className={c.filters} aria-label={pw.filters.legend}>
        {filters.map((fl) => (
          <button
            key={fl.key}
            type="button"
            className={x.filter}
            aria-pressed={fl.f.family === filter.family && fl.f.status === filter.status}
            onClick={() => setFilter(fl.f)}
            data-home-push-filter={fl.key}
          >
            {fl.label}
          </button>
        ))}
      </fieldset>
      <Restarted pages={pages} cw={cw} />
      <ul className={c.list} aria-label={pw.sections.found} aria-busy={pages.loading || undefined}>
        {pages.items.map((cand) => {
          const v = homePushCandidateView(cand, names, o);
          const d = draft.get(cand.candidate);
          return (
            <li
              key={cand.candidate}
              className={x.row}
              data-home-push-candidate={cand.candidate}
              data-home-push-candidate-status={cand.status}
            >
              <div className={cx(m.lr, m.first)}>
                <span className={m.tx}>
                  <b>{v.name}</b>
                  <small>
                    {v.line} · {v.fresh}
                  </small>
                </span>
                <Chip tone={v.tone}>{v.statusText}</Chip>
              </div>
              {v.why || v.unsupported.length > 0 || (v.addable && mayAdd) ? (
                <div className={c.rowActs}>
                  {v.why ? <p className={c.small}>{v.why}</p> : null}
                  {v.unsupported.length > 0 ? (
                    <div className={c.small} data-home-push-unsupported="">
                      {pw.candidate.unsupportedLead}
                      <ul className={c.unsupported}>
                        {v.unsupported.map((u) => (
                          <li key={u}>{u}</li>
                        ))}
                        {v.unsupportedMore ? <li>{v.unsupportedMore}</li> : null}
                      </ul>
                    </div>
                  ) : null}
                  {v.addable && mayAdd ? (
                    <label className={c.check}>
                      <input
                        type="checkbox"
                        checked={!!d}
                        onChange={(e) => tick(cand, e.target.checked)}
                        aria-label={fillWords(pw.candidate.addLabel, { name: v.name })}
                        data-home-push-add={cand.candidate}
                      />
                      <span>{pw.candidate.add}</span>
                    </label>
                  ) : null}
                  {d && v.canWrite && mayAdd ? (
                    <label className={c.check}>
                      <input
                        type="checkbox"
                        checked={d.write}
                        onChange={(e) => askMe(cand.candidate, e.target.checked)}
                        data-home-push-ask={cand.candidate}
                      />
                      <span>{pw.candidate.ask}</span>
                    </label>
                  ) : null}
                  {d?.write ? <p className={c.small}>{pw.candidate.askNote}</p> : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <ListFoot ctx={ctx} pages={pages} empty={pw.filters.empty} />
      {draft.size > 0 ? (
        <div className={c.foot} data-home-push-draft="add">
          <span className={cx(c.grow, !fits.fits || tooMany ? c.warn : undefined)} role="status">
            {tooMany
              ? fillWords(pw.draft.tooMany, { max: String(PUSH_CHANGE_MAX) })
              : fits.fits
                ? fits.line
                : `${fits.line} ${pw.draft.over}`}
          </span>
          <button type="button" className={cx(m.btn, m.sm, m.ghost)} onClick={() => onDraft(new Map())}>
            {pw.draft.clear}
          </button>
          <button
            type="button"
            className={cx(m.btn, m.sm, m.pri)}
            disabled={!change || !mayAdd || busy}
            onClick={() => change && ask(change)}
            data-home-push-preview-add=""
          >
            {pw.draft.add(draft.size, { count: String(draft.size) })}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/* Set up --------------------------------------------------------------------------------------------------------- */

function Added({
  part,
  nodes,
  draft,
  onDraft,
}: {
  part: PushPart;
  nodes: ReturnType<typeof homePushNodeCapacities>;
  draft: RemoveDraft;
  onDraft: (d: RemoveDraft) => void;
}) {
  const { ctx, pw, access, may, busy, mayAsk, ask } = part;
  const { here, o, cw } = ctx;
  const pages = useHomePushEndpoints(here.app, access.summary.revision, mayAsk);
  const mayRemove = may && pages.revision === access.summary.revision;
  const change = homePushRemoveChange(new Set(draft.keys()));
  const after = useMemo(
    () => homePushDraftCapacity(access.summary.capacity, nodes, { add: [], remove: [...draft.values()] }, o),
    [access.summary.capacity, nodes, draft, o],
  );
  const tick = (e: PushEndpointRow, on: boolean) => {
    const next: RemoveDraft = new Map(draft);
    if (on) next.set(e.endpoint, { family: e.family, node: e.node });
    else next.delete(e.endpoint);
    onDraft(next);
  };
  return (
    <div data-home-push-added="">
      <Restarted pages={pages} cw={cw} />
      <ul className={c.list} aria-label={pw.sections.added} aria-busy={pages.loading || undefined}>
        {pages.items.map((e) => (
          <li key={e.endpoint}>
            <EndpointRow
              part={part}
              e={e}
              ticked={draft.has(e.endpoint)}
              mayRemove={mayRemove}
              onTick={tick}
            />
          </li>
        ))}
      </ul>
      <ListFoot ctx={ctx} pages={pages} empty={pw.endpoint.empty} />
      {draft.size > 0 ? (
        <div className={c.foot} data-home-push-draft="remove">
          <span className={c.grow} role="status">
            {draft.size > PUSH_CHANGE_MAX
              ? fillWords(pw.draft.tooMany, { max: String(PUSH_CHANGE_MAX) })
              : after.line}
          </span>
          <button type="button" className={cx(m.btn, m.sm, m.ghost)} onClick={() => onDraft(new Map())}>
            {pw.draft.clear}
          </button>
          <button
            type="button"
            className={cx(m.btn, m.sm, m.pri)}
            disabled={!change || !mayRemove || busy}
            onClick={() => change && ask(change)}
            data-home-push-preview-remove=""
          >
            {pw.draft.remove(draft.size, { count: String(draft.size) })}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function EndpointRow({
  part,
  e,
  ticked,
  mayRemove,
  onTick,
}: {
  part: PushPart;
  e: PushEndpointRow;
  ticked: boolean;
  mayRemove: boolean;
  onTick: (e: PushEndpointRow, on: boolean) => void;
}) {
  const { ctx, pw, names } = part;
  const { o, cw } = ctx;
  const [open, setOpen] = useState(e.status !== 'live' && e.status !== 'waiting' && e.status !== 'settling');
  const v = homePushEndpointView(e, names, o);
  const id = `endpoint-${e.endpoint}`;
  return (
    <div className={x.row} data-home-push-endpoint={e.endpoint} data-home-push-endpoint-status={e.status}>
      <button
        type="button"
        className={x.rowHead}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((s) => !s)}
      >
        <span className={m.tx}>
          <b>{v.name}</b>
          <small>
            {v.line} · {v.write}
          </small>
        </span>
        <Chip tone={v.tone}>{v.statusText}</Chip>
        <span className={x.srOnly}>{open ? cw.row.hide : cw.row.details}</span>
        <Icon icon={open ? ChevronUp : ChevronDown} size={16} />
      </button>
      {open ? (
        <div className={x.detail} id={id}>
          {v.repair ? (
            <p className={cx(m.rnote, v.stopped ? m.warn : undefined)} data-home-push-repair={e.status}>
              <span>{v.repair}</span>
            </p>
          ) : null}
          <dl className={x.dl}>
            <dt>{cw.row.fresh}</dt>
            <dd>{v.fresh}</dd>
            <dt>{pw.endpoint.labels.switching}</dt>
            <dd>{v.write}</dd>
            {v.ignored.length > 0 ? (
              <>
                <dt>{pw.endpoint.labels.ignored}</dt>
                <dd>{v.ignored.join(' · ')}</dd>
              </>
            ) : null}
            {v.commands ? (
              <>
                <dt>{pw.endpoint.labels.commands}</dt>
                <dd>{v.commands}</dd>
              </>
            ) : null}
          </dl>
          <p className={c.small}>{v.added}</p>
        </div>
      ) : null}
      {mayRemove ? (
        <div className={c.rowActs}>
          <label className={c.check}>
            <input
              type="checkbox"
              checked={ticked}
              onChange={(ev) => onTick(e, ev.target.checked)}
              aria-label={fillWords(pw.endpoint.removeLabel, { name: v.name })}
              data-home-push-remove={e.endpoint}
            />
            <span>{pw.endpoint.remove}</span>
          </label>
        </div>
      ) : null}
    </div>
  );
}

/* Connections, nodes and keys ------------------------------------------------------------------------------------ */

function Connections({
  part,
  nodes,
  keys,
}: {
  part: PushPart;
  nodes: ReturnType<typeof useHomePushNodes>;
  keys: ReturnType<typeof useHomePushKeys>;
}) {
  const { ctx, pw, access, names, may, busy, ask } = part;
  const { o, cw } = ctx;
  const mayChange = may && nodes.revision === access.summary.revision;
  return (
    <div data-home-push-connections="">
      <div className={c.part}>
        <h4>{pw.connection.title}</h4>
        <p className={c.lead}>{pw.connection.lead}</p>
        <ul className={c.list} aria-label={pw.connection.title}>
          {access.summary.connections.map((cn) => {
            const v = homePushConnectionView(cn, o);
            return (
              <li key={cn.connection} className={c.tie} data-home-push-connection={cn.connection}>
                <div className={c.tieHead}>
                  <span className={m.tx}>
                    <b>{v.name}</b>
                    <small>{[v.line, v.since].filter(Boolean).join(' · ')}</small>
                  </span>
                  <Chip tone={v.tone}>{v.stateText}</Chip>
                </div>
                {v.repair ? <p className={c.small}>{v.repair}</p> : null}
                {v.mayRevoke && may ? (
                  <div className={c.acts}>
                    <button
                      type="button"
                      className={cx(m.btn, m.sm, m.ghost)}
                      disabled={busy}
                      onClick={() => ask({ kind: 'connection.revoke', connection: cn.connection })}
                      aria-label={fillWords(pw.connection.revokeLabel, { name: v.name })}
                      data-home-push-revoke-connection={cn.connection}
                    >
                      {pw.connection.revoke}
                    </button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
        {access.summary.connections.length === 0 ? (
          <div className={m.lr}>
            <span className={m.tx}>
              <small>{pw.connection.empty}</small>
            </span>
          </div>
        ) : null}
      </div>
      <div className={c.part}>
        <h4>{pw.node.title}</h4>
        <p className={c.lead}>{pw.node.lead}</p>
        <Restarted pages={nodes} cw={cw} />
        <ul className={c.list} aria-label={pw.node.title} aria-busy={nodes.loading || undefined}>
          {nodes.items.map((n) => (
            <li key={n.node}>
              <NodeRow
                part={part}
                node={n}
                keys={keys.items}
                may={mayChange && keys.revision === nodes.revision}
              />
            </li>
          ))}
        </ul>
        <ListFoot ctx={ctx} pages={nodes} empty={pw.node.empty} />
      </div>
      <div className={c.part}>
        <h4>{pw.keys.title}</h4>
        <ul className={c.list} aria-label={pw.keys.title} aria-busy={keys.loading || undefined}>
          {keys.items.map((k) => {
            const v = homePushKeyView(k, names, o);
            return (
              <li key={k.key} className={cx(m.lr)} data-home-push-key={k.key}>
                <span className={m.tx}>
                  <b>{v.name}</b>
                  <small>{v.line}</small>
                </span>
                {v.free ? <Chip tone="plain">{pw.keys.free}</Chip> : null}
              </li>
            );
          })}
        </ul>
        <ListFoot ctx={ctx} pages={keys} empty={pw.keys.empty} />
      </div>
    </div>
  );
}

function NodeRow({
  part,
  node,
  keys,
  may,
}: {
  part: PushPart;
  node: ReturnType<typeof useHomePushNodes>['items'][number];
  keys: ReturnType<typeof useHomePushKeys>['items'];
  may: boolean;
}) {
  const { ctx, pw, busy, ask } = part;
  const { o } = ctx;
  const v = homePushNodeView(node, keys, o);
  const [key, setKey] = useState('');
  const pickId = useId();
  const chosen = v.keyChoices.some((k) => k.key === key) ? key : '';
  return (
    <div className={c.tie} data-home-push-node={node.node} data-home-push-node-state={node.state}>
      <div className={c.tieHead}>
        <span className={m.tx}>
          <b>{v.name}</b>
          <small>{[v.key, v.entities, v.found].join(' · ')}</small>
        </span>
        <Chip tone={v.tone}>{v.stateText}</Chip>
      </div>
      {v.repair ? <p className={c.small}>{v.repair}</p> : null}
      {may && v.mayKey ? (
        v.keyChoices.length > 0 ? (
          <div className={c.keyPick}>
            <label htmlFor={pickId} className={x.srOnly}>
              {fillWords(pw.node.keyLabel, { name: v.name })}
            </label>
            <select
              id={pickId}
              className={x.select}
              value={chosen}
              onChange={(e) => setKey(e.target.value)}
              data-home-push-key-pick={node.node}
            >
              <option value="">{pw.node.keyPick}</option>
              {v.keyChoices.map((k) => (
                <option key={k.key} value={k.key}>
                  {k.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={cx(m.btn, m.sm)}
              disabled={!chosen || busy}
              onClick={() => chosen && ask({ kind: 'key.set', node: node.node, key: chosen })}
              data-home-push-key-set={node.node}
            >
              {v.keyLabel}
            </button>
          </div>
        ) : (
          <p className={c.small}>{pw.node.noKeys}</p>
        )
      ) : null}
      {may && v.mayRevokeKey ? (
        <div className={c.acts}>
          <button
            type="button"
            className={cx(m.btn, m.sm, m.ghost)}
            disabled={busy}
            onClick={() => ask({ kind: 'key.revoke', node: node.node })}
            data-home-push-key-revoke={node.node}
          >
            {pw.node.revokeKey}
          </button>
        </div>
      ) : null}
    </div>
  );
}
