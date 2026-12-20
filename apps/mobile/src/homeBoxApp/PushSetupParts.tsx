/**
 * Local MQTT and encrypted ESPHome devices on the phone (Home API 2.25, `push.setup`): each family's budget, what Home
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
import { useEffect, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { HomeCard, HomeCardHead, HomeSmallButton } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Plug } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Pill, Tick } from './HomeChoices';
import { MoveChip } from './moveParts';
import {
  AccessNote,
  ChangeLine,
  ChangeNote,
  Foot,
  Label,
  PreviewCard,
  Previewing,
  type SetupCtx,
  SetupGate,
  type Shown,
  useSetupHere,
} from './setupParts';

type Section = 'found' | 'added' | 'connections';
type Access = Shown<PushSummary>;
type Change = ReturnType<typeof useHomePushChange>;
type PushWords = ReturnType<typeof homePushWords>;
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
  return <PushBody family={family} ctx={ctx} access={access} setup={setup} />;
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
  const theme = useTheme();
  const pw = useMemo(() => homePushWords(o.locale), [o.locale]);
  const summary = access.summary;
  const view = useMemo(() => homePushSummaryView(summary, o), [summary, o]);
  const [section, setSection] = useState<Section>(family || summary.candidates.ready > 0 ? 'found' : 'added');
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
  const nodeCaps = useMemo(() => homePushNodeCapacities(nodes.items), [nodes.items]);
  const flow = change.state;
  const busy = change.sending || flow.status === 'lost' || flow.status === 'preview';
  const ask = (next: PushChange) => void change.preview(homePushPreviewInput(summary.revision, next));
  const part: PushPart = {
    ctx,
    pw,
    access,
    change,
    names,
    may: access.choose,
    busy,
    mayAsk: setup.mayAsk,
    ask,
  };
  const [drafts, setDrafts] = useState<{ add: AddDraft; remove: RemoveDraft }>(() => ({
    add: new Map(),
    remove: new Map(),
  }));
  const saved = flow.status === 'saved';
  // A saved change is the list's now: what was ticked for it goes.
  useEffect(() => {
    if (saved) setDrafts({ add: new Map(), remove: new Map() });
  }, [saved]);
  return (
    <>
      <HomeCard>
        <HomeCardHead icon={Plug} title={view.title} sub={view.lead} />
        <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 12 }} testID="home-push-summary">
          {view.capacity.map((l) => (
            <CapacityLine key={l.family} line={l} pw={pw} />
          ))}
        </View>
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            borderTopWidth: 1,
            borderColor: theme.colors.line,
          }}
        >
          {view.stats.map((s, i) => (
            <View
              key={s.stat}
              accessible
              accessibilityLabel={`${s.label}: ${s.countText}`}
              testID={`home-push-stat-${s.stat}`}
              style={{
                width: i === 2 ? '100%' : '50%',
                minHeight: 60,
                padding: 14,
                gap: 2,
                borderLeftWidth: i === 1 ? 1 : 0,
                borderTopWidth: i === 2 ? 1 : 0,
                borderColor: theme.colors.line,
              }}
            >
              <Text
                size={20}
                mono
                color={
                  s.warn ? theme.colors.warnText : s.stat === 'live' ? theme.colors.okText : theme.colors.ink
                }
              >
                {s.countText}
              </Text>
              <Text size={12.5} lh={1.35} color={theme.colors.mut}>
                {s.label}
              </Text>
            </View>
          ))}
        </View>
        {view.found.length > 0 || view.keys ? (
          <Text
            size={13}
            lh={1.45}
            color={theme.colors.ink2}
            style={{ padding: 16, borderTopWidth: 1, borderTopColor: theme.colors.line }}
          >
            {[...view.found, ...(view.keys ? [view.keys] : [])].join(' · ')}
          </Text>
        ) : null}
      </HomeCard>
      <AccessNote ctx={ctx} access={access} setup={setup} text={`${view.checked}. ${view.noReplay}`} />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8 }}
        accessibilityRole="tablist"
        accessibilityLabel={pw.sections.label}
      >
        {(
          [
            ['found', pw.sections.found, view.ready],
            ['added', pw.sections.added, view.added],
            ['connections', pw.sections.connections, view.connections],
          ] as const
        ).map(([key, label, n]) => (
          <Pill
            key={key}
            label={`${label} · ${n}`}
            chosen={section === key}
            onPress={() => setSection(key)}
            role="tab"
            testID={`home-push-section-${key}`}
          />
        ))}
      </ScrollView>
      {flow.status === 'idle' ? null : flow.status === 'previewing' ? (
        <Previewing ctx={ctx} />
      ) : flow.status === 'preview' || flow.status === 'confirming' ? (
        <PushPreview part={part} />
      ) : (
        <ChangeNote
          ctx={ctx}
          flow={flow}
          saved={
            flow.status === 'saved'
              ? flow.preview
                ? homePushSavedText(flow.preview.change.kind, flow.saved.again, o)
                : cw.outcome.again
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
    </>
  );
}

/** A family's endpoints against its budget, ESPHome's nodes beside them; the bar only shows the numbers. */
function CapacityLine({ line: l, pw }: { line: HomePushCapacityLine; pw: PushWords }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 6 }} testID={`home-push-capacity-${l.family}`}>
      <Text size={14} lh={1.4} color={theme.colors.ink2}>
        <Text size={14} weight={600} color={theme.colors.ink}>
          {l.label}
        </Text>
        {` · ${[l.line, l.nodes].filter(Boolean).join(' · ')}`}
      </Text>
      {l.full ? <MoveChip tone="warn" text={pw.summary.full} /> : null}
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ height: 6, borderRadius: 3, backgroundColor: theme.colors.line }}
      >
        <View
          style={{
            width: `${l.share}%`,
            height: 6,
            borderRadius: 3,
            backgroundColor: l.full ? theme.colors.warn : theme.colors.ok,
          }}
        />
      </View>
    </View>
  );
}

function PushPreview({ part }: { part: PushPart }) {
  const { ctx, pw, change, names, access } = part;
  const { o } = ctx;
  const theme = useTheme();
  const flow = change.state;
  const preview = flow.status === 'preview' || flow.status === 'confirming' ? flow.preview : null;
  const p = useMemo(() => (preview ? homePushPreviewView(preview, names, o) : null), [preview, names, o]);
  if (!p) return null;
  return (
    <PreviewCard
      ctx={ctx}
      flow={flow}
      title={p.title}
      mayConfirm={change.mayConfirm && access.choose}
      expires={p.expires}
      onConfirm={() => void change.confirm()}
      onCancel={change.cancel}
      name="push"
    >
      <View style={{ gap: 6 }}>
        <Label>{pw.preview.endpoints}</Label>
        {p.noEndpoints ? (
          <Text size={13.5} color={theme.colors.mut}>
            {p.noEndpoints}
          </Text>
        ) : (
          p.endpoints.map((e) => (
            <ChangeLine
              key={e.key}
              name={e.name}
              quiet={e.family}
              effect={e.effect}
              tone={e.warn ? 'warn' : 'ok'}
            />
          ))
        )}
        {p.endpointsMore ? (
          <Text size={13} color={theme.colors.mut}>
            {p.endpointsMore}
          </Text>
        ) : null}
      </View>
      <View style={{ gap: 6 }}>
        <Label>{pw.preview.capacity}</Label>
        {p.capacity.map((l) => (
          <ChangeLine
            key={l.family}
            name={l.label}
            effect={[l.line, l.nodes].filter(Boolean).join(' · ')}
            tone={l.full ? 'warn' : 'plain'}
          />
        ))}
        {p.nodes.map((n) => (
          <Text key={n} size={13.5} color={theme.colors.ink2}>
            {n}
          </Text>
        ))}
        <Text
          size={13.5}
          lh={1.45}
          color={p.fits ? theme.colors.okText : theme.colors.warnText}
          testID={`home-push-preview-fits-${p.fits ? 'yes' : 'no'}`}
        >
          {p.fitsText}
        </Text>
      </View>
      {p.rules.length > 0 ? (
        <View style={{ gap: 6 }}>
          <Label>{pw.preview.rules}</Label>
          {p.rules.map((r) => (
            <ChangeLine key={r.rule} name={r.name} effect={r.line} tone="warn" />
          ))}
          {p.rulesMore ? (
            <Text size={13} color={theme.colors.mut}>
              {p.rulesMore}
            </Text>
          ) : null}
        </View>
      ) : null}
    </PreviewCard>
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
  const { here, o } = ctx;
  const theme = useTheme();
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
  const filters: { key: string; label: string; f: HomePushFilter }[] = [
    { key: 'all', label: pw.filters.all, f: {} },
    { key: 'mqtt', label: pw.filters.mqtt, f: { family: 'mqtt' } },
    { key: 'esphome', label: pw.filters.esphome, f: { family: 'esphome' } },
    { key: 'ready', label: pw.filters.ready, f: { status: 'ready' } },
  ];
  return (
    <>
      <View accessibilityLabel={pw.filters.legend} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {filters.map((fl) => (
          <Pill
            key={fl.key}
            label={fl.label}
            chosen={fl.f.family === filter.family && fl.f.status === filter.status}
            onPress={() => setFilter(fl.f)}
            testID={`home-push-filter-${fl.key}`}
          />
        ))}
      </View>
      <HomeCard>
        {pages.items.map((cand, i) => {
          const v = homePushCandidateView(cand, names, o);
          const d = draft.get(cand.candidate);
          return (
            <View
              key={cand.candidate}
              testID={`home-push-candidate-${cand.candidate}`}
              style={{
                padding: 14,
                gap: 6,
                borderTopWidth: i > 0 ? 1 : 0,
                borderTopColor: theme.colors.line,
              }}
            >
              <Text size={14.5} weight={600}>
                {v.name}
              </Text>
              <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                {`${v.line} · ${v.fresh}`}
              </Text>
              <MoveChip tone={v.tone} text={v.statusText} />
              {v.why ? (
                <Text size={13} lh={1.45} color={theme.colors.ink2}>
                  {v.why}
                </Text>
              ) : null}
              {v.unsupported.length > 0 ? (
                <Text size={13} lh={1.45} color={theme.colors.ink2} testID="home-push-unsupported">
                  {`${pw.candidate.unsupportedLead} ${[...v.unsupported, ...(v.unsupportedMore ? [v.unsupportedMore] : [])].join(', ')}`}
                </Text>
              ) : null}
              {v.addable && mayAdd ? (
                <Tick
                  label={fillWords(pw.candidate.addLabel, { name: v.name })}
                  checked={!!d}
                  onChange={(on) => tick(cand, on)}
                  testID={`home-push-add-${cand.candidate}`}
                >
                  <Text size={13.5} color={theme.colors.ink2}>
                    {pw.candidate.add}
                  </Text>
                </Tick>
              ) : null}
              {d && v.canWrite && mayAdd ? (
                <Tick
                  label={pw.candidate.ask}
                  checked={d.write}
                  onChange={(write) => onDraft(new Map(draft).set(cand.candidate, { ...d, write }))}
                  testID={`home-push-ask-${cand.candidate}`}
                />
              ) : null}
              {d?.write ? (
                <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                  {pw.candidate.askNote}
                </Text>
              ) : null}
            </View>
          );
        })}
        <Foot ctx={ctx} pages={pages} empty={pw.filters.empty} />
        {draft.size > 0 ? (
          <View
            style={{ padding: 14, gap: 8, borderTopWidth: 1, borderTopColor: theme.colors.line }}
            testID="home-push-draft-add"
          >
            <Text
              size={13.5}
              lh={1.45}
              color={!fits.fits || tooMany ? theme.colors.warnText : theme.colors.ink2}
              accessibilityLiveRegion="polite"
            >
              {tooMany
                ? fillWords(pw.draft.tooMany, { max: String(PUSH_CHANGE_MAX) })
                : fits.fits
                  ? fits.line
                  : `${fits.line} ${pw.draft.over}`}
            </Text>
            <View testID="home-push-preview-add">
              <Button
                label={pw.draft.add(draft.size, { count: String(draft.size) })}
                disabled={!change || !mayAdd || busy}
                onPress={() => change && ask(change)}
              />
            </View>
            <Button label={pw.draft.clear} variant="secondary" onPress={() => onDraft(new Map())} />
          </View>
        ) : null}
      </HomeCard>
    </>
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
  const { ctx, pw, access, names, may, busy, mayAsk, ask } = part;
  const { here, o, cw } = ctx;
  const theme = useTheme();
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
    <HomeCard>
      {pages.items.map((e, i) => {
        const v = homePushEndpointView(e, names, o);
        return (
          <View
            key={e.endpoint}
            testID={`home-push-endpoint-${e.endpoint}`}
            style={{ padding: 14, gap: 6, borderTopWidth: i > 0 ? 1 : 0, borderTopColor: theme.colors.line }}
          >
            <Text size={14.5} weight={600}>
              {v.name}
            </Text>
            <Text size={12.5} lh={1.4} color={theme.colors.mut}>
              {`${v.line} · ${v.write}`}
            </Text>
            <MoveChip tone={v.tone} text={v.statusText} />
            {v.repair ? (
              <Text size={13} lh={1.45} color={v.stopped ? theme.colors.warnText : theme.colors.ink2}>
                {v.repair}
              </Text>
            ) : null}
            <Text size={12.5} lh={1.4} color={theme.colors.mut}>
              {[`${cw.row.fresh}: ${v.fresh}`, ...v.ignored, v.commands, v.added].filter(Boolean).join(' · ')}
            </Text>
            {mayRemove ? (
              <Tick
                label={fillWords(pw.endpoint.removeLabel, { name: v.name })}
                checked={draft.has(e.endpoint)}
                onChange={(on) => tick(e, on)}
                testID={`home-push-remove-${e.endpoint}`}
              >
                <Text size={13.5} color={theme.colors.ink2}>
                  {pw.endpoint.remove}
                </Text>
              </Tick>
            ) : null}
          </View>
        );
      })}
      <Foot ctx={ctx} pages={pages} empty={pw.endpoint.empty} />
      {draft.size > 0 ? (
        <View
          style={{ padding: 14, gap: 8, borderTopWidth: 1, borderTopColor: theme.colors.line }}
          testID="home-push-draft-remove"
        >
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {draft.size > PUSH_CHANGE_MAX
              ? fillWords(pw.draft.tooMany, { max: String(PUSH_CHANGE_MAX) })
              : after.line}
          </Text>
          <View testID="home-push-preview-remove">
            <Button
              label={pw.draft.remove(draft.size, { count: String(draft.size) })}
              disabled={!change || !mayRemove || busy}
              onPress={() => change && ask(change)}
            />
          </View>
          <Button label={pw.draft.clear} variant="secondary" onPress={() => onDraft(new Map())} />
        </View>
      ) : null}
    </HomeCard>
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
  const { o } = ctx;
  const theme = useTheme();
  const mayChange = may && nodes.revision === access.summary.revision && keys.revision === nodes.revision;
  const head = (title: string, lead?: string) => (
    <View style={{ padding: 16, gap: 4 }}>
      <Text size={15} weight={700} accessibilityRole="header">
        {title}
      </Text>
      {lead ? (
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {lead}
        </Text>
      ) : null}
    </View>
  );
  const row = { padding: 14, gap: 6, borderTopWidth: 1, borderTopColor: theme.colors.line } as const;
  return (
    <>
      <HomeCard>
        {head(pw.connection.title, pw.connection.lead)}
        {access.summary.connections.map((cn) => {
          const v = homePushConnectionView(cn, o);
          return (
            <View key={cn.connection} style={row} testID={`home-push-connection-${cn.connection}`}>
              <Text size={14.5} weight={600}>
                {v.name}
              </Text>
              <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                {[v.line, v.since].filter(Boolean).join(' · ')}
              </Text>
              <MoveChip tone={v.tone} text={v.stateText} />
              {v.repair ? (
                <Text size={13} lh={1.45} color={theme.colors.ink2}>
                  {v.repair}
                </Text>
              ) : null}
              {v.mayRevoke && may ? (
                <HomeSmallButton
                  label={pw.connection.revoke}
                  accessibilityLabel={fillWords(pw.connection.revokeLabel, { name: v.name })}
                  ghost
                  disabled={busy}
                  onPress={() => ask({ kind: 'connection.revoke', connection: cn.connection })}
                />
              ) : null}
            </View>
          );
        })}
        {access.summary.connections.length === 0 ? (
          <Text size={13.5} color={theme.colors.mut} style={row}>
            {pw.connection.empty}
          </Text>
        ) : null}
      </HomeCard>
      <HomeCard>
        {head(pw.node.title, pw.node.lead)}
        {nodes.items.map((n) => (
          <NodeRow key={n.node} part={part} node={n} keys={keys.items} may={mayChange} />
        ))}
        <Foot ctx={ctx} pages={nodes} empty={pw.node.empty} />
      </HomeCard>
      <HomeCard>
        {head(pw.keys.title)}
        {keys.items.map((k) => {
          const v = homePushKeyView(k, names, o);
          return (
            <View key={k.key} style={row} testID={`home-push-key-${k.key}`}>
              <Text size={14.5} weight={600}>
                {v.name}
              </Text>
              <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                {v.line}
              </Text>
              {v.free ? <MoveChip tone="plain" text={pw.keys.free} /> : null}
            </View>
          );
        })}
        <Foot ctx={ctx} pages={keys} empty={pw.keys.empty} />
      </HomeCard>
    </>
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
  const theme = useTheme();
  const v = homePushNodeView(node, keys, ctx.o);
  const [key, setKey] = useState<string | null>(null);
  const chosen = v.keyChoices.some((k) => k.key === key) ? key : null;
  return (
    <View
      style={{ padding: 14, gap: 6, borderTopWidth: 1, borderTopColor: theme.colors.line }}
      testID={`home-push-node-${node.node}`}
    >
      <Text size={14.5} weight={600}>
        {v.name}
      </Text>
      <Text size={12.5} lh={1.4} color={theme.colors.mut}>
        {[v.key, v.entities, v.found].join(' · ')}
      </Text>
      <MoveChip tone={v.tone} text={v.stateText} />
      {v.repair ? (
        <Text size={13} lh={1.45} color={theme.colors.ink2}>
          {v.repair}
        </Text>
      ) : null}
      {may && v.mayKey ? (
        v.keyChoices.length > 0 ? (
          <View style={{ gap: 6 }}>
            <Label>{fillWords(pw.node.keyLabel, { name: v.name })}</Label>
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel={fillWords(pw.node.keyLabel, { name: v.name })}
              style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
            >
              {v.keyChoices.map((k) => (
                <Pill
                  key={k.key}
                  label={k.name}
                  chosen={chosen === k.key}
                  onPress={() => setKey(k.key)}
                  role="radio"
                  testID={`home-push-key-pick-${k.key}`}
                />
              ))}
            </View>
            <View testID={`home-push-key-set-${node.node}`}>
              <HomeSmallButton
                label={v.keyLabel}
                disabled={!chosen || busy}
                onPress={() => chosen && ask({ kind: 'key.set', node: node.node, key: chosen })}
              />
            </View>
          </View>
        ) : (
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {pw.node.noKeys}
          </Text>
        )
      ) : null}
      {may && v.mayRevokeKey ? (
        <View testID={`home-push-key-revoke-${node.node}`}>
          <HomeSmallButton
            label={pw.node.revokeKey}
            ghost
            disabled={busy}
            onPress={() => ask({ kind: 'key.revoke', node: node.node })}
          />
        </View>
      ) : null}
    </View>
  );
}
