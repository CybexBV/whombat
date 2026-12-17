/**
 * Entity coverage of the move on the phone (Home API 2.27, `migration.entities`): Home Assistant's entries by what each
 * needs, inside where the move stands. The summary with the fixed list's score worked out from its counts (an exact
 * percentage, none for a list not read whole) and the one before it, the parallel tracks, what Home can't support kept
 * apart by kind, then the work left in order and, for the owner on the household's own routes, every entry a page at a
 * time with its checks read when opened, and the next fixed list previewed and confirmed once. Nothing here records
 * proof, links a value, switches a device or hands control over.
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
  homeEntitiesBucketView,
  homeEntitiesFiltered,
  homeEntitiesOffered,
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
  homeMigrateProblemText,
} from '@whombat/client/home-box-app';
import {
  HomeEntitiesRefused,
  useHomeEntities,
  useHomeEntity,
  useHomeEntityBaseline,
  useHomeEntityEntries,
  useHomeEntityQueue,
} from '@whombat/client/home-box-app/react';
import { useEffect, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { ErrorLine } from '../managed/ui';
import { HomeCard, HomeCardHead, HomeSmallButton } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import {
  ChevronDown,
  ChevronUp,
  Gauge,
  History,
  Layers,
  ListChecks,
  RefreshCw,
  TriangleAlert,
} from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { Pill, Tick } from './MigrateLedger';
import type { MoveCtx } from './migrateFrame';
import { MoveChip } from './migrateParts';

type Section = 'queue' | 'entries' | 'changes';
type Words = ReturnType<typeof homeEntitiesWords>;
type Coverage = Extract<HomeEntitiesAccess, { view: 'coverage' }>;
type Baseline = ReturnType<typeof useHomeEntityBaseline>;
type Pages = {
  restarted: boolean;
  items: readonly unknown[];
  loading: boolean;
  hasMore: boolean;
  readingMore: boolean;
  more: () => void;
  refetch: () => void;
};

/** The API a Home box speaks: from its open session, else as last known. */
function versionOf(ctx: MoveCtx) {
  const s = ctx.here.state;
  return s.phase === 'open' ? s.api : (ctx.here.version ?? null);
}

/** Whether a page offers entity coverage at all: from 2.27, to owners and admins. */
export function entitiesOffered(ctx: MoveCtx): boolean {
  return homeEntitiesOffered(versionOf(ctx), ctx.here.role);
}

/** Entity coverage, for a Home box that speaks 2.27, to its owner and admins. */
export function EntitiesBody({ ctx }: { ctx: MoveCtx }) {
  const { here, o } = ctx;
  const theme = useTheme();
  const ew = useMemo(() => homeEntitiesWords(o.locale), [o.locale]);
  const coverage = useHomeEntities(here.app, {
    version: versionOf(ctx),
    role: here.role,
    route: here.state.phase === 'open' ? here.state.route : null,
    connected: here.state.phase === 'open',
  });
  const { access } = coverage;
  if (access.view === 'older') return null;
  if (access.view === 'unavailable' && !coverage.loading && !coverage.error)
    return (
      <HomeCard>
        <View style={{ padding: 16, gap: 12 }} testID="home-entities-unavailable">
          <Text size={14} lh={1.5} color={theme.colors.ink2}>
            {homeEntitiesUnavailableText(access.why, o)}
          </Text>
          {access.why !== 'member' ? (
            <HomeSmallButton label={ew.access.readAgain} onPress={coverage.readAgain} />
          ) : null}
        </View>
      </HomeCard>
    );
  if (access.view !== 'coverage')
    return (
      <HomeCard>
        <View
          style={{ padding: 16, gap: 12 }}
          testID={coverage.error ? 'home-entities-failed' : 'home-entities-loading'}
        >
          {coverage.error ? (
            <>
              <ErrorLine text={homeMigrateProblemText(coverage.error, o)} />
              <HomeSmallButton label={ew.access.readAgain} onPress={coverage.readAgain} />
            </>
          ) : (
            <MoveChip tone="plain" text={ew.access.loading} busy />
          )}
        </View>
      </HomeCard>
    );
  return (
    <Body
      key={here.box}
      ctx={ctx}
      access={access}
      reading={coverage.reading}
      readAgain={coverage.readAgain}
      ew={ew}
    />
  );
}

function Body({
  ctx,
  access,
  reading,
  readAgain,
  ew,
}: {
  ctx: MoveCtx;
  access: Coverage;
  reading: boolean;
  readAgain: () => void;
  ew: Words;
}) {
  const { o } = ctx;
  const theme = useTheme();
  const view = useMemo(() => homeEntitiesSummaryView(access.summary, o), [access.summary, o]);
  const [section, setSection] = useState<Section>('queue');
  const [filter, setFilter] = useState<HomeEntityFilter>({});
  const readOnly = homeEntitiesReadOnlyText(access, o);
  const showStage = (stage: EntityStage) => {
    setFilter((f) => (f.stage === stage ? { ...f, stage: undefined } : { ...f, stage }));
    setSection('entries');
  };
  // Entries and the fixed list are the owner's, on the household's own routes: everyone else sees the queue.
  const sections = (
    access.entries
      ? [
          ['queue', ew.sections.queue, view.queue],
          ['entries', ew.sections.entries, view.total],
          ['changes', ew.sections.changes, view.waiting],
        ]
      : [['queue', ew.sections.queue, view.queue]]
  ) as [Section, string, number][];
  const shown: Section = access.entries ? section : 'queue';
  return (
    <>
      <Summary view={view} ew={ew} filter={filter} onStage={access.entries ? showStage : null} />
      <Note
        warn={access.readOnly === 'offline' || access.readOnly === 'stale'}
        testID="home-entities-checked"
      >
        {[`${view.checked}.`, view.inventory, readOnly, view.nothingChanges].filter(Boolean).join(' ')}
      </Note>
      <View testID="home-entities-read-again">
        <Button
          label={ew.access.readAgain}
          variant="secondary"
          icon={RefreshCw}
          busy={reading}
          onPress={readAgain}
        />
      </View>
      <Tracks view={view} ew={ew} />
      <Unsupported view={view} ew={ew} />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8 }}
        accessibilityRole="tablist"
        accessibilityLabel={ew.sections.label}
      >
        {sections.map(([key, label, n]) => (
          <Pill
            key={key}
            label={`${label} · ${n}`}
            chosen={shown === key}
            onPress={() => setSection(key)}
            role="tab"
            testID={`home-entities-section-${key}`}
          />
        ))}
      </ScrollView>
      {shown === 'queue' ? (
        <Queue ctx={ctx} access={access} ew={ew} />
      ) : shown === 'entries' ? (
        <Entries ctx={ctx} access={access} filter={filter} onFilter={setFilter} ew={ew} />
      ) : (
        <Changes ctx={ctx} access={access} view={view} ew={ew} />
      )}
      {access.readOnly === 'admin' || access.readOnly === 'relay' ? (
        <Text size={13} lh={1.45} color={theme.colors.mut} testID="home-entities-owner-only">
          {ew.baseline.ownerOnly}
        </Text>
      ) : null}
    </>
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
  const theme = useTheme();
  const s = view.score;
  const small = (text: string, testID?: string) => (
    <Text size={12.5} lh={1.4} color={theme.colors.mut} testID={testID}>
      {text}
    </Text>
  );
  return (
    <HomeCard>
      <HomeCardHead icon={Gauge} lit={!!s?.met} title={view.title} sub={view.lead} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 8 }} testID="home-entities-summary">
        {s ? (
          <>
            <Text
              size={21}
              weight={700}
              lh={1.25}
              tracking={-0.01}
              color={s.met ? theme.colors.okText : theme.colors.ink}
              accessibilityRole="header"
              testID="home-entities-score"
            >
              {s.headline}
            </Text>
            <Text
              size={13.5}
              lh={1.45}
              color={theme.colors.ink2}
              testID={s.percent ? 'home-entities-percent' : 'home-entities-no-percent'}
            >
              {s.percentLine}
            </Text>
            <MoveChip tone={s.met ? 'ok' : 'plain'} text={s.target} />
            {/* The numbers are written beside it; the bar only shows them, with a mark where the target is. */}
            {s.share !== null && s.neededShare !== null ? (
              <View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={{ height: 6, borderRadius: 3, backgroundColor: theme.colors.line, marginTop: 4 }}
              >
                <View
                  style={{
                    width: `${s.share}%`,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: theme.colors.ok,
                  }}
                />
                <View
                  style={{
                    position: 'absolute',
                    left: `${s.neededShare}%`,
                    top: -3,
                    width: 2,
                    height: 12,
                    marginLeft: -1,
                    backgroundColor: theme.colors.ink,
                  }}
                />
              </View>
            ) : null}
            {small(
              [s.needed, s.remaining].filter(Boolean).join(' · ') + (s.targetLine ? ` ${s.targetLine}` : ''),
            )}
            {small(s.baseline)}
            {s.where ? small(s.where, 'home-entities-where') : null}
          </>
        ) : (
          <Text size={14} lh={1.5} color={theme.colors.ink2} testID="home-entities-no-score">
            {view.none ?? ''}
          </Text>
        )}
        {view.earlier ? (
          <Note testID="home-entities-earlier">{`${view.earlier.title}. ${view.earlier.line}`}</Note>
        ) : null}
        {view.observer ? (
          <Note warn testID="home-entities-observer">
            {view.observer}
          </Note>
        ) : null}
      </View>
      <View
        accessibilityLabel={ew.stagesLegend}
        style={{ flexDirection: 'row', flexWrap: 'wrap', borderTopWidth: 1, borderColor: theme.colors.line }}
      >
        {view.stages.map((st, i) => {
          const cell = {
            width: i === 4 ? '100%' : '50%',
            minHeight: 60,
            padding: 14,
            gap: 2,
            borderLeftWidth: i % 2 === 1 ? 1 : 0,
            borderTopWidth: i >= 2 ? 1 : 0,
            borderColor: theme.colors.line,
            backgroundColor: filter.stage === st.stage ? theme.colors.sf2 : undefined,
          } as const;
          const inner = (
            <>
              <Text
                size={20}
                mono
                color={st.stage === 'independent' ? theme.colors.okText : theme.colors.ink}
              >
                {st.countText}
              </Text>
              <Text size={12.5} lh={1.35} color={theme.colors.mut}>
                {st.label}
              </Text>
            </>
          );
          return onStage ? (
            <Touchable
              key={st.stage}
              onPress={() => onStage(st.stage)}
              feedback="wash"
              accessibilityRole="button"
              accessibilityLabel={`${st.label}: ${st.countText}`}
              accessibilityState={{ selected: filter.stage === st.stage }}
              testID={`home-entities-stage-${st.stage}`}
              style={cell}
            >
              {inner}
            </Touchable>
          ) : (
            <View
              key={st.stage}
              accessible
              accessibilityLabel={`${st.label}: ${st.countText}`}
              testID={`home-entities-stage-${st.stage}`}
              style={cell}
            >
              {inner}
            </View>
          );
        })}
      </View>
      <View style={{ padding: 16, gap: 4, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
        <Text size={13} lh={1.45} color={theme.colors.ink2} testID="home-entities-now">
          {view.now}
        </Text>
        {view.quality.length > 0 ? (
          <Text size={13} lh={1.45} color={theme.colors.ink2} testID="home-entities-quality">
            {`${ew.quality.label}: ${view.quality.join(' · ')}`}
          </Text>
        ) : null}
        <Text size={13} lh={1.45} color={theme.colors.mut} testID="home-entities-compatibility-note">
          {view.compatibility}
        </Text>
      </View>
    </HomeCard>
  );
}

function Tracks({ view, ew }: { view: HomeEntitiesSummaryView; ew: Words }) {
  const theme = useTheme();
  const shown = view.tracks.filter((t) => t.share !== null);
  if (shown.length === 0) return null;
  return (
    <HomeCard>
      <HomeCardHead icon={Layers} title={ew.tracks.label} sub={ew.tracks.lead} />
      {shown.map((t) => (
        <View
          key={t.track}
          style={{
            paddingHorizontal: 16,
            paddingVertical: 12,
            gap: 4,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
          testID={`home-entities-track-${t.track}`}
        >
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}>
            <Text size={14.5} weight={600} style={{ flex: 1 }}>
              {t.name}
            </Text>
            <Text size={12.5} mono color={theme.colors.ink2}>
              {t.line}
            </Text>
          </View>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{ height: 4, borderRadius: 2, backgroundColor: theme.colors.line, marginVertical: 2 }}
          >
            <View
              style={{
                width: `${t.share ?? 0}%`,
                height: 4,
                borderRadius: 2,
                backgroundColor: theme.colors.ok,
              }}
            />
          </View>
          {t.extra ? (
            <Text size={12.5} lh={1.4} color={theme.colors.ink2}>
              {t.extra}
            </Text>
          ) : null}
          {t.gaps.length > 0 ? (
            <Text size={12.5} lh={1.4} color={theme.colors.ink2}>
              {t.gaps.join(' · ')}
            </Text>
          ) : null}
          {t.blockers.length > 0 ? (
            <Text size={12.5} lh={1.4} color={theme.colors.mut}>
              {t.blockers.join(' · ')}
            </Text>
          ) : null}
        </View>
      ))}
    </HomeCard>
  );
}

/** What Home can't support, each kind apart: hardware, accounts, kinds of value and what only Home Assistant has. */
function Unsupported({ view, ew }: { view: HomeEntitiesSummaryView; ew: Words }) {
  const theme = useTheme();
  const u = view.unsupported;
  return (
    <HomeCard>
      <HomeCardHead
        icon={TriangleAlert}
        warn={u.any > 0}
        title={ew.unsupported.title}
        sub={u.any > 0 ? ew.unsupported.lead : u.line}
      />
      {u.kinds.length > 0 ? (
        <View testID="home-entities-unsupported">
          <Text
            size={13}
            lh={1.45}
            color={theme.colors.ink2}
            style={{ paddingHorizontal: 16, paddingBottom: 10 }}
          >
            {u.line}
          </Text>
          {u.kinds.map((k) => (
            <View
              key={k.kind}
              style={{
                paddingHorizontal: 16,
                paddingVertical: 12,
                gap: 4,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
              }}
              testID={`home-entities-unsupported-${k.kind}`}
            >
              <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}>
                <Text size={14.5} weight={600} style={{ flex: 1 }}>
                  {k.label}
                </Text>
                <Text size={12.5} mono color={theme.colors.ink2}>
                  {k.countText}
                </Text>
              </View>
              <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                {k.first}
              </Text>
              {k.items.map((i) => (
                <View key={i.key} style={{ flexDirection: 'row', gap: 10 }}>
                  <Text size={13} color={theme.colors.ink2} style={{ flex: 1 }}>
                    {i.label}
                  </Text>
                  <Text size={12.5} mono color={theme.colors.ink2}>
                    {i.countText}
                  </Text>
                </View>
              ))}
            </View>
          ))}
          {u.platformsMore ? (
            <Text size={12.5} color={theme.colors.mut} style={{ padding: 16 }}>
              {u.platformsMore}
            </Text>
          ) : null}
        </View>
      ) : null}
    </HomeCard>
  );
}

/* Small parts ---------------------------------------------------------------------------------------------------- */

function Note({ children, warn = false, testID }: { children: string; warn?: boolean; testID?: string }) {
  const theme = useTheme();
  const Glyph = warn ? TriangleAlert : History;
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        gap: 10,
        padding: 12,
        borderRadius: 12,
        backgroundColor: warn ? tint(theme.colors.warn, 0.1) : theme.colors.sf2,
      }}
    >
      <Glyph
        size={16}
        color={warn ? theme.colors.warnText : theme.colors.mut}
        strokeWidth={1.75}
        style={{ marginTop: 1 }}
      />
      <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
        {children}
      </Text>
    </View>
  );
}

function failedText(error: unknown, ctx: MoveCtx): string | null {
  if (!error) return null;
  return error instanceof HomeEntitiesRefused
    ? homeEntityRefusalText(error.why, ctx.o)
    : homeMigrateProblemText(error, ctx.o);
}

function Foot({
  pages,
  empty,
  more,
  failed,
  ew,
}: {
  pages: Pages;
  empty: string;
  more: string;
  failed: string | null;
  ew: Words;
}) {
  const theme = useTheme();
  const line = { borderTopWidth: 1, borderTopColor: theme.colors.line } as const;
  if (pages.loading)
    return (
      <View style={[{ padding: 16 }, line]}>
        <MoveChip tone="plain" text={ew.access.loading} busy />
      </View>
    );
  return (
    <>
      {failed ? (
        <View style={[{ padding: 16, gap: 8 }, line]}>
          <ErrorLine text={failed} />
          <HomeSmallButton label={ew.access.readAgain} onPress={pages.refetch} />
        </View>
      ) : null}
      {!failed && pages.items.length === 0 ? (
        <Text
          size={13.5}
          color={theme.colors.mut}
          style={[{ padding: 16 }, line]}
          testID="home-entities-empty"
        >
          {empty}
        </Text>
      ) : null}
      {pages.hasMore ? (
        <View style={[{ padding: 12 }, line]} testID="home-entities-more">
          <Button label={more} variant="secondary" busy={pages.readingMore} onPress={pages.more} />
        </View>
      ) : null}
    </>
  );
}

/** One filter as a pill naming its choice; pressed, its choices open below the row as a set of radios. */
interface Choice<T extends string> {
  name: string;
  label: string;
  all: string;
  value: T | undefined;
  options: readonly { value: T; label: string }[];
  onChange: (v: T | undefined) => void;
}

function Choices({
  choices,
  opened,
  onOpen,
}: {
  choices: Choice<string>[];
  opened: string | null;
  onOpen: (name: string | null) => void;
}) {
  const open = choices.find((c) => c.name === opened) ?? null;
  return (
    <>
      {choices.map((c) => (
        <Pill
          key={c.name}
          label={`${c.label}: ${c.value ? (c.options.find((op) => op.value === c.value)?.label ?? c.value) : c.all}`}
          chosen={!!c.value || opened === c.name}
          onPress={() => onOpen(opened === c.name ? null : c.name)}
          testID={`home-entities-filter-${c.name}`}
        />
      ))}
      {open ? (
        <View accessibilityRole="radiogroup" accessibilityLabel={open.label} style={{ width: '100%' }}>
          <HomeCard>
            <View style={{ padding: 12, gap: 4 }}>
              {[{ value: undefined as string | undefined, label: open.all }, ...open.options].map((op) => (
                <Pill
                  key={op.value ?? 'any'}
                  label={op.label}
                  role="radio"
                  chosen={open.value === op.value}
                  onPress={() => {
                    open.onChange(op.value);
                    onOpen(null);
                  }}
                  testID={`home-entities-choice-${open.name}-${op.value ?? 'any'}`}
                />
              ))}
            </View>
          </HomeCard>
        </View>
      ) : null}
    </>
  );
}

/* The work left ------------------------------------------------------------------------------------------------- */

function Queue({ ctx, access, ew }: { ctx: MoveCtx; access: Coverage; ew: Words }) {
  const { here, o } = ctx;
  const theme = useTheme();
  const [filter, setFilter] = useState<HomeEntityQueueFilter>({});
  const [opened, setOpened] = useState<string | null>(null);
  // Asked only while connected: offline the page keeps the summary it read and asks nothing.
  const pages = useHomeEntityQueue(here.app, filter, access.summary.revision, here.state.phase === 'open');
  const options = useMemo(() => homeEntityFilterOptions(o), [o]);
  const choices: Choice<string>[] = [
    {
      name: 'queue-tier',
      label: ew.filters.tier,
      all: ew.filters.tierAll,
      value: filter.tier,
      options: options.tiers,
      onChange: (tier) => setFilter((f) => ({ ...f, tier: tier as HomeEntityQueueFilter['tier'] })),
    },
    {
      name: 'queue-track',
      label: ew.filters.track,
      all: ew.filters.trackAll,
      value: filter.track,
      options: options.tracks,
      onChange: (track) => setFilter((f) => ({ ...f, track: track as HomeEntityQueueFilter['track'] })),
    },
  ];
  return (
    <>
      <Text size={14} lh={1.5} color={theme.colors.ink2}>
        {ew.queue.lead}
      </Text>
      <View accessibilityLabel={ew.filters.legend} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Choices choices={choices} opened={opened} onOpen={setOpened} />
      </View>
      {pages.restarted ? <Note testID="home-entities-restarted">{ew.access.listChanged}</Note> : null}
      <HomeCard>
        <HomeCardHead icon={ListChecks} title={ew.sections.queue} />
        {pages.items.map((b) => (
          <Bucket key={bucketKey(b)} b={b} ctx={ctx} />
        ))}
        <Foot
          pages={pages}
          empty={ew.queue.empty}
          more={ew.queue.more}
          failed={failedText(pages.error, ctx)}
          ew={ew}
        />
      </HomeCard>
    </>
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

function Bucket({ b, ctx }: { b: EntityQueueBucket; ctx: MoveCtx }) {
  const theme = useTheme();
  const v = useMemo(() => homeEntitiesBucketView(b, ctx.o), [b, ctx.o]);
  const small = (text: string, color = theme.colors.ink2) => (
    <Text size={12.5} lh={1.4} color={color}>
      {text}
    </Text>
  );
  return (
    <View
      style={{
        paddingHorizontal: 16,
        paddingVertical: 12,
        gap: 4,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
      testID={`home-entities-bucket-${v.tier}`}
    >
      <Text size={14.5} weight={600}>
        {v.title}
      </Text>
      {small(`${v.entries} · ${v.gap} · ${v.blocker}`)}
      {small(v.meta, theme.colors.mut)}
      {v.reach.length > 0 ? small(v.reach.join(' · ')) : null}
      {v.missing ? small(v.missing, theme.colors.mut) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
        <MoveChip tone={v.safety || v.essential ? 'warn' : 'plain'} text={v.tierLabel} />
        {v.unsupported.map((u) => (
          <MoveChip key={u} tone="plain" text={u} />
        ))}
      </View>
    </View>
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
  ctx: MoveCtx;
  access: Coverage;
  filter: HomeEntityFilter;
  onFilter: (f: HomeEntityFilter) => void;
  ew: Words;
}) {
  const { here, o } = ctx;
  const open = here.state.phase === 'open';
  const pages = useHomeEntityEntries(here.app, filter, access.summary.revision, access.entries && open);
  const options = useMemo(() => homeEntityFilterOptions(o), [o]);
  const [opened, setOpened] = useState<string | null>(null);
  const [row, setRow] = useState<string | null>(null);
  const filtered = homeEntitiesFiltered(filter);
  const set = <K extends keyof HomeEntityFilter>(key: K, value: string | undefined) =>
    onFilter({ ...filter, [key]: value as HomeEntityFilter[K] });
  const toggle = (key: 'essential' | 'changed') =>
    onFilter({ ...filter, [key]: filter[key] ? undefined : true });
  const choices: Choice<string>[] = [
    {
      name: 'stage',
      label: ew.filters.stage,
      all: ew.filters.stageAll,
      value: filter.stage,
      options: options.stages,
      onChange: (v) => set('stage', v),
    },
    {
      name: 'track',
      label: ew.filters.track,
      all: ew.filters.trackAll,
      value: filter.track,
      options: options.tracks,
      onChange: (v) => set('track', v),
    },
    {
      name: 'family',
      label: ew.filters.family,
      all: ew.filters.familyAll,
      value: filter.family,
      options: options.families,
      onChange: (v) => set('family', v),
    },
    {
      name: 'gap',
      label: ew.filters.gap,
      all: ew.filters.gapAll,
      value: filter.gap,
      options: options.gaps,
      onChange: (v) => set('gap', v),
    },
    {
      name: 'unsupported',
      label: ew.filters.unsupported,
      all: ew.filters.unsupportedAll,
      value: filter.unsupported,
      options: options.unsupported,
      onChange: (v) => set('unsupported', v),
    },
  ];
  return (
    <>
      <View accessibilityLabel={ew.filters.legend} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Pill
          label={ew.filters.all}
          chosen={!filtered}
          onPress={() => onFilter({})}
          testID="home-entities-filter-all"
        />
        <Pill
          label={ew.filters.essential}
          chosen={!!filter.essential}
          onPress={() => toggle('essential')}
          testID="home-entities-filter-essential"
        />
        <Pill
          label={ew.filters.changed}
          chosen={!!filter.changed}
          onPress={() => toggle('changed')}
          testID="home-entities-filter-changed"
        />
        <Choices choices={choices} opened={opened} onOpen={setOpened} />
      </View>
      {pages.restarted ? <Note testID="home-entities-restarted">{ew.access.listChanged}</Note> : null}
      <HomeCard>
        <HomeCardHead icon={ListChecks} title={ew.sections.entries} />
        {pages.items.map((r) => (
          <EntryRow
            key={r.entry}
            ctx={ctx}
            row={r}
            open={row === r.entry}
            onToggle={() => setRow(row === r.entry ? null : r.entry)}
            ew={ew}
          />
        ))}
        <Foot
          pages={pages}
          empty={ew.filters.empty}
          more={ew.filters.more}
          failed={failedText(pages.error, ctx)}
          ew={ew}
        />
      </HomeCard>
      {filtered ? (
        <View>
          <Button label={ew.filters.clear} variant="quiet" onPress={() => onFilter({})} />
        </View>
      ) : null}
    </>
  );
}

/** One entry: its name, kind and how far it got; the rest when opened, its checks read then. */
function EntryRow({
  ctx,
  row,
  open,
  onToggle,
  ew,
}: {
  ctx: MoveCtx;
  row: EntityRow;
  open: boolean;
  onToggle: () => void;
  ew: Words;
}) {
  const { here, o } = ctx;
  const theme = useTheme();
  const r = useMemo(() => homeEntityRowView(row, o), [row, o]);
  const Chevron = open ? ChevronUp : ChevronDown;
  const label = (text: string) => (
    <Text size={12.5} weight={600} color={theme.colors.mut} style={{ marginTop: 6 }}>
      {text}
    </Text>
  );
  const line = (text: string, key?: string, color = theme.colors.ink2) => (
    <Text key={key ?? text} size={13} lh={1.45} color={color}>
      {text}
    </Text>
  );
  return (
    <View
      style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}
      testID={`home-entities-row-${row.entry}`}
    >
      <Touchable
        onPress={onToggle}
        feedback="wash"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={[r.name, r.stageLabel].join(', ')}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          minHeight: 56,
          paddingHorizontal: 16,
          paddingVertical: 10,
        }}
      >
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text size={14.5} weight={600} numberOfLines={2}>
            {r.name}
          </Text>
          <Text size={12.5} color={theme.colors.mut} numberOfLines={2}>
            {[r.kind, ...r.marks].join(' · ')}
          </Text>
        </View>
        <View testID={`home-entities-row-${row.entry}-${r.counts ? 'counts' : 'not-counted'}`}>
          <MoveChip tone={r.tone} text={r.stageLabel} />
        </View>
        <Chevron size={16} color={theme.colors.mut} />
      </Touchable>
      {open ? (
        <View
          style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 2 }}
          testID={`home-entities-open-${row.entry}`}
        >
          {line(r.stageLine)}
          {label(ew.row.why)}
          {line(r.gap)}
          {r.blockers.map((b) => line(`· ${b}`, b))}
          {r.blockersMore ? line(r.blockersMore, 'more', theme.colors.mut) : null}
          {r.unsupported.length > 0 ? (
            <>
              {label(ew.unsupported.title)}
              {line(r.unsupported.join(' · '))}
            </>
          ) : null}
          {label(ew.row.needs)}
          {r.needs.map((n) => line(n.line, n.cls, n.done ? theme.colors.okText : theme.colors.ink2))}
          {label(ew.row.works)}
          {line(`${r.works} · ${r.runs}`)}
          {label(ew.row.values)}
          {r.noValues
            ? line(r.noValues)
            : line([r.values.join(', '), r.valuesMore].filter(Boolean).join(' '))}
          {r.reach ? (
            <>
              {label(ew.row.usedBy)}
              {line(r.reach)}
            </>
          ) : null}
          {label(ew.row.source)}
          {line(r.source)}
          {label(ew.row.onOff)}
          {line(r.enabled)}
          {label(ew.row.proofLabel)}
          {line(r.proof)}
          <Detail ctx={ctx} entry={row.entry} offline={here.state.phase !== 'open'} ew={ew} />
        </View>
      ) : null}
    </View>
  );
}

function Detail({ ctx, entry, offline, ew }: { ctx: MoveCtx; entry: string; offline: boolean; ew: Words }) {
  const { here, o } = ctx;
  const theme = useTheme();
  const detail = useHomeEntity(here.app, offline ? null : entry);
  const d = useMemo(
    () => (detail.data && detail.data.row.entry === entry ? homeEntityDetailView(detail.data, o) : null),
    [detail.data, entry, o],
  );
  if (offline && !d)
    return (
      <Text size={12.5} color={theme.colors.mut} style={{ marginTop: 8 }}>
        {ew.detail.offline}
      </Text>
    );
  if (detail.isError && !d)
    return (
      <View style={{ marginTop: 8 }}>
        <ErrorLine
          text={
            detail.error instanceof HomeEntitiesRefused
              ? homeEntityRefusalText(detail.error.why, o)
              : ew.detail.failed
          }
        />
      </View>
    );
  if (!d)
    return (
      <View style={{ marginTop: 8 }}>
        <MoveChip tone="plain" text={ew.detail.loading} busy />
      </View>
    );
  return (
    <View style={{ marginTop: 8, gap: 8 }} testID={`home-entities-detail-${entry}`}>
      {d.requirements.map((r) => (
        <View
          key={r.key}
          style={{ gap: 4, padding: 10, borderRadius: 10, backgroundColor: theme.colors.sf2 }}
          testID={`home-entities-requirement-${r.cls}`}
        >
          <Text size={13} weight={600}>{`${r.classLabel} · ${r.what}`}</Text>
          {r.limits ? (
            <Text size={12.5} color={theme.colors.mut}>
              {r.limits}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            <MoveChip tone={r.localOk ? 'ok' : 'warn'} text={r.local} />
            <MoveChip tone={r.proven ? 'ok' : 'plain'} text={r.proof} />
          </View>
        </View>
      ))}
      {d.requirementsMore ? (
        <Text size={12.5} color={theme.colors.mut}>
          {d.requirementsMore}
        </Text>
      ) : null}
    </View>
  );
}

/* The fixed list ------------------------------------------------------------------------------------------------- */

function Changes({
  ctx,
  access,
  view,
  ew,
}: {
  ctx: MoveCtx;
  access: Coverage;
  view: HomeEntitiesSummaryView;
  ew: Words;
}) {
  const { here, o } = ctx;
  const theme = useTheme();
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
  const previewing = base.state.status === 'preview' || base.state.status === 'confirming';
  return (
    <>
      <Text size={14} lh={1.5} color={theme.colors.ink2}>
        {ew.baseline.lead}
      </Text>
      <BaselineNote ctx={ctx} base={base} ew={ew} />
      {view.hasBaseline ? (
        <>
          {pages.restarted ? <Note testID="home-entities-restarted">{ew.access.listChanged}</Note> : null}
          <HomeCard>
            <HomeCardHead icon={ListChecks} title={ew.sections.changes} sub={ew.baseline.pickLead} />
            {pages.items.map((row) => {
              const r = homeEntityRowView(row, o);
              return (
                <View
                  key={row.entry}
                  style={{
                    paddingHorizontal: 16,
                    paddingVertical: 12,
                    gap: 4,
                    borderTopWidth: 1,
                    borderTopColor: theme.colors.line,
                  }}
                  testID={`home-entities-change-${row.entry}`}
                >
                  <Text size={14.5} weight={600}>
                    {r.name}
                  </Text>
                  <Text size={12.5} color={theme.colors.mut}>
                    {r.source}
                  </Text>
                  {may && !previewing && homeEntityPickable(row, view.hasBaseline) ? (
                    <Tick
                      label={`${ew.row.pick}: ${r.name}`}
                      checked={picked.has(row.entry)}
                      onChange={(on) =>
                        setPicked((p) => {
                          const next = new Set(p);
                          if (on) next.add(row.entry);
                          else next.delete(row.entry);
                          return next;
                        })
                      }
                      testID={`home-entities-pick-${row.entry}`}
                    >
                      <Text size={13.5} color={theme.colors.ink2}>
                        {ew.row.pick}
                      </Text>
                    </Tick>
                  ) : null}
                </View>
              );
            })}
            <Foot
              pages={pages}
              empty={ew.baseline.nothingWaiting}
              more={ew.filters.more}
              failed={failedText(pages.error, ctx)}
              ew={ew}
            />
          </HomeCard>
        </>
      ) : (
        <Text size={13.5} lh={1.45} color={theme.colors.mut}>
          {ew.baseline.first}
        </Text>
      )}
      {previewing ? (
        <Preview ctx={ctx} base={base} may={access.accept} ew={ew} />
      ) : (
        <View style={{ gap: 8 }}>
          {choice.tooMany || choice.picked > 0 ? (
            <Text size={13} lh={1.45} color={theme.colors.mut} accessibilityLiveRegion="polite">
              {choice.tooMany
                ? ew.baseline.tooMany
                : ew.baseline.picked(choice.picked, { count: String(choice.picked) })}
            </Text>
          ) : null}
          {view.hasBaseline ? (
            <View testID="home-entities-accept">
              <Button
                label={ew.baseline.accept}
                disabled={!may || !choice.accept}
                busy={base.state.status === 'previewing'}
                onPress={() => choice.accept && preview(choice.accept)}
              />
            </View>
          ) : null}
          {/* Nothing brought in yet: there is nothing to fix as a list. */}
          {access.summary.inventory ? (
            <View testID="home-entities-freeze">
              <Button
                label={ew.baseline.freeze}
                variant={view.hasBaseline ? 'secondary' : 'primary'}
                disabled={!may}
                busy={!view.hasBaseline && base.state.status === 'previewing'}
                onPress={() => preview({ kind: 'freeze' })}
              />
            </View>
          ) : null}
        </View>
      )}
    </>
  );
}

/** What the next fixed list would be, with Confirm while its token holds and nothing moved since. */
function Preview({ ctx, base, may, ew }: { ctx: MoveCtx; base: Baseline; may: boolean; ew: Words }) {
  const theme = useTheme();
  const s = base.state;
  const p = s.status === 'preview' || s.status === 'confirming' ? s.preview : null;
  const v = useMemo(() => (p ? homeEntityPreviewView(p, ctx.o) : null), [p, ctx.o]);
  if (!p || !v) return null;
  const lapsed = s.status === 'preview' ? s.lapsed : null;
  return (
    <HomeCard>
      <HomeCardHead icon={ListChecks} title={ew.baseline.previewTitle} sub={v.title} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 6 }} testID="home-entities-preview">
        {v.lines.map((line) => (
          <Text key={line} size={13.5} lh={1.45} color={theme.colors.ink2}>
            {`· ${line}`}
          </Text>
        ))}
        <Text
          size={13}
          lh={1.45}
          color={v.whole ? theme.colors.mut : theme.colors.warnText}
          testID={`home-entities-preview-${v.whole ? 'whole' : 'partial'}`}
        >
          {v.wholeLine}
        </Text>
        {v.keeps ? (
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {v.keeps}
          </Text>
        ) : null}
        {lapsed ? (
          <Note warn testID={`home-entities-lapsed-${lapsed}`}>
            {lapsed === 'expired' ? ew.baseline.expired : ew.refused.stale}
          </Note>
        ) : (
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {v.holds}
          </Text>
        )}
        <View style={{ gap: 8, marginTop: 6 }}>
          <View testID="home-entities-confirm">
            <Button
              label={s.status === 'confirming' ? ew.baseline.sending : ew.baseline.confirm}
              disabled={!may || !base.mayConfirm}
              busy={s.status === 'confirming'}
              onPress={() => void base.confirm()}
            />
          </View>
          <Button
            label={ew.baseline.cancel}
            variant="secondary"
            disabled={base.sending}
            onPress={base.cancel}
          />
        </View>
      </View>
    </HomeCard>
  );
}

/** What happened to the owner's last choice: saved, refused, lost (with Try again) or unknown. */
function BaselineNote({ ctx, base, ew }: { ctx: MoveCtx; base: Baseline; ew: Words }) {
  const s = base.state;
  if (s.status === 'saved')
    return (
      <Note testID={`home-entities-saved-${s.saved.again ? 'again' : 'new'}`}>
        {fillWords(s.saved.again ? ew.baseline.savedAgain : ew.baseline.saved, {
          version: String(s.saved.baseline),
        })}
      </Note>
    );
  if (s.status === 'refused' || s.status === 'failed' || s.status === 'unknown')
    return (
      <View accessibilityRole="alert">
        <Note warn testID={`home-entities-refused-${s.status === 'refused' ? s.why : s.status}`}>
          {s.status === 'refused'
            ? homeEntityRefusalText(s.why, ctx.o)
            : s.status === 'failed'
              ? homeMigrateProblemText(s.error, ctx.o)
              : ew.baseline.unknown}
        </Note>
      </View>
    );
  if (s.status === 'lost')
    return (
      <View style={{ gap: 8 }} accessibilityRole="alert">
        <Note warn testID="home-entities-lost">
          {ew.baseline.lost}
        </Note>
        <View testID="home-entities-try-again">
          <Button
            label={ew.baseline.tryAgain}
            variant="secondary"
            disabled={base.sending}
            onPress={() => void base.retry()}
          />
        </View>
      </View>
    );
  return null;
}
