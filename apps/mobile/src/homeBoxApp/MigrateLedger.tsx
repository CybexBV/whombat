/**
 * The move's ledger on the phone (Home API 2.24, `migration.ledger`): Home Assistant's automations one by one, a tab of
 * What still needs Home Assistant. The versioned summary with the score of the fixed list and the one before it, then
 * four parts: every automation (filters, a page at a time, details read when opened), the household's essential tasks,
 * changed automations for the owner to accept, and the groups that move together. Next steps open pages that exist
 * today (`LedgerActs`); nothing here switches a rule, a device or who runs the home. Owners choose only on their own
 * routes, connected and with a list read in the last two minutes; everyone else reads.
 */
import {
  fillWords,
  type HomeLedgerAccess,
  type HomeLedgerChange,
  type HomeLedgerFilter,
  type HomeLedgerNextView,
  homeLedgerAcceptChange,
  homeLedgerDetailView,
  homeLedgerEssentialChange,
  homeLedgerFiltered,
  homeLedgerGroupView,
  homeLedgerMayRead,
  homeLedgerReadOnlyText,
  homeLedgerReasonOptions,
  homeLedgerRefusalText,
  homeLedgerRowView,
  homeLedgerSpoken,
  homeLedgerSummaryView,
  homeLedgerTaskAdd,
  homeLedgerTaskView,
  homeLedgerUnavailableText,
  homeLedgerWords,
  homeMigrateProblemText,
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
import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { ErrorLine, Field } from '../managed/ui';
import { HomeCard, HomeCardHead, HomeSmallButton } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import { ChevronDown, ChevronUp, History, ListChecks, RefreshCw, TriangleAlert } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { Pill, Tick } from './HomeChoices';
import { MoveChip, type MoveCtx } from './moveParts';

type Section = 'originals' | 'tasks' | 'changes' | 'groups';
type Words = ReturnType<typeof homeLedgerWords>;
type Change = ReturnType<typeof useHomeLedgerChange>;
type Ledger = Extract<HomeLedgerAccess, { view: 'ledger' }>;
type Pages = {
  restarted: boolean;
  items: readonly unknown[];
  loading: boolean;
  hasMore: boolean;
  readingMore: boolean;
  more: () => void;
  refetch: () => void;
};

/**
 * Where a row's next step leads on the phone, each to a page that exists today. A step whose page isn't given here is
 * not offered: the person never gets a button that leads nowhere.
 */
export interface LedgerActs {
  /** Bring in again: Home reads Home Assistant again and adds what is new. */
  bringIn?: () => void;
  /** Brought in, with Home's guesses in place and Change beside each. */
  guesses?: () => void;
  /** Open the owner’s channel review for this Home box. */
  channels?: () => void;
  /** Add a device Home found on the network. */
  addDevice?: () => void;
  /** The Home box's routines, where one is built or checked. */
  routines?: () => void;
  /** Home's AI's suggestions, where What still needs Home Assistant shows them. */
  suggestions?: () => void;
}

/** What pressing a next step does here, or null where it leads nowhere here (`show` opens a part of this page). */
export function ledgerNextPress(
  action: HomeLedgerNextView['action'],
  acts: LedgerActs,
  show: (section: 'tasks' | 'changes') => void,
): (() => void) | null {
  switch (action) {
    case 'bring_in_again':
      return acts.bringIn ?? null;
    case 'review_guess':
      return acts.guesses ?? null;
    case 'bind_channel':
      return acts.channels ?? null;
    case 'add_device':
      return acts.addDevice ?? null;
    case 'build_routine':
    case 'check_rule':
      return acts.routines ?? null;
    case 'review_suggestion':
      return acts.suggestions ?? null;
    case 'review_change':
      return () => show('changes');
    case 'choose_essential':
      return () => show('tasks');
    default:
      return null;
  }
}

/** The API a Home box speaks: from its open session, else as last known. */
function versionOf(ctx: MoveCtx) {
  const s = ctx.here.state;
  return s.phase === 'open' ? s.api : (ctx.here.version ?? null);
}

/** Whether a page offers the ledger at all: from 2.24, to owners and admins. */
export function ledgerOffered(ctx: MoveCtx): boolean {
  return homeLedgerSpoken(versionOf(ctx)) && homeLedgerMayRead(ctx.here.role);
}

function choosing(access: Ledger, revision: number | null, change: Change): boolean {
  return access.choose && revision === access.summary.revision && change.state.status !== 'sending';
}

export function LedgerBody({ ctx, acts }: { ctx: MoveCtx; acts: LedgerActs }) {
  const { here, o } = ctx;
  const theme = useTheme();
  const lw = useMemo(() => homeLedgerWords(o.locale), [o.locale]);
  const ledger = useHomeLedger(here.app, {
    version: versionOf(ctx),
    role: here.role,
    route: here.state.phase === 'open' ? here.state.route : null,
    connected: here.state.phase === 'open',
  });
  const { access } = ledger;
  if (access.view === 'older') return null;
  if (access.view === 'unavailable' && !ledger.loading && !ledger.error)
    return (
      <HomeCard>
        <View style={{ padding: 16, gap: 12 }} testID="home-ledger-unavailable">
          <Text size={14} lh={1.5} color={theme.colors.ink2} accessibilityRole="text">
            {homeLedgerUnavailableText(access.why, o)}
          </Text>
          {access.why !== 'member' ? (
            <HomeSmallButton label={lw.access.readAgain} onPress={ledger.readAgain} />
          ) : null}
        </View>
      </HomeCard>
    );
  if (access.view !== 'ledger')
    return (
      <HomeCard>
        <View
          style={{ padding: 16, gap: 12 }}
          testID={ledger.error ? 'home-ledger-failed' : 'home-ledger-loading'}
        >
          {ledger.error ? (
            <>
              <ErrorLine text={homeMigrateProblemText(ledger.error, o)} />
              <HomeSmallButton label={lw.access.readAgain} onPress={ledger.readAgain} />
            </>
          ) : (
            <MoveChip tone="plain" text={lw.access.loading} busy />
          )}
        </View>
      </HomeCard>
    );
  return (
    <Body
      key={here.box}
      ctx={ctx}
      access={access}
      reading={ledger.reading}
      readAgain={ledger.readAgain}
      acts={acts}
      lw={lw}
    />
  );
}

function Body({
  ctx,
  access,
  reading,
  readAgain,
  acts,
  lw,
}: {
  ctx: MoveCtx;
  access: Ledger;
  reading: boolean;
  readAgain: () => void;
  acts: LedgerActs;
  lw: Words;
}) {
  const { here, o } = ctx;
  const theme = useTheme();
  const view = useMemo(() => homeLedgerSummaryView(access.summary, o), [access.summary, o]);
  const [section, setSection] = useState<Section>('originals');
  const [filter, setFilter] = useState<HomeLedgerFilter>({});
  const plan = useMigrationReadiness(here.app, access, o);
  const chooseFilter = (next: HomeLedgerFilter) => {
    plan.show(null);
    setFilter(next);
  };
  const change = useHomeLedgerChange(here.app, here.box);
  const readOnly = homeLedgerReadOnlyText(access, o);
  const s = view.score;
  const onNext = (n: HomeLedgerNextView) => ledgerNextPress(n.action, acts, setSection);
  const onStage = (stage: LedgerStage) => {
    chooseFilter({ ...filter, stage: filter.stage === stage ? undefined : stage });
    setSection('originals');
  };
  return (
    <>
      <HomeCard>
        <HomeCardHead
          icon={ListChecks}
          lit={!!s?.met}
          title={view.title}
          sub={s ? plan.w.caution : view.lead}
        />
        <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 8 }} testID="home-ledger-summary">
          {s ? (
            <>
              <Text
                size={21}
                weight={700}
                lh={1.25}
                tracking={-0.01}
                color={s.met ? theme.colors.okText : theme.colors.ink}
                accessibilityRole="header"
                testID="home-ledger-score"
              >
                {s.headline}
              </Text>
              <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                {`${s.needed} · ${s.essentials}`}
              </Text>
              <MoveChip tone={s.met ? 'ok' : 'plain'} text={s.target} />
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
              <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                {[plan.goal, s.baseline].filter(Boolean).join(' ')}
              </Text>
            </>
          ) : (
            <Text size={14} lh={1.5} color={theme.colors.ink2} testID="home-ledger-no-score">
              {plan.goal ?? ''}
            </Text>
          )}
          {view.earlier ? (
            <Note warn={view.earlier.failed} testID="home-ledger-earlier">
              {`${view.earlier.title}. ${view.earlier.line}`}
            </Note>
          ) : null}
        </View>
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            borderTopWidth: 1,
            borderColor: theme.colors.line,
          }}
        >
          {view.stages.map((st, i) => (
            <Touchable
              key={st.stage}
              onPress={() => onStage(st.stage)}
              feedback="wash"
              accessibilityRole="button"
              accessibilityLabel={`${st.label}: ${st.countText}`}
              accessibilityState={{ selected: filter.stage === st.stage }}
              testID={`home-ledger-stage-${st.stage}`}
              style={{
                width: i === 4 ? '100%' : '50%',
                minHeight: 60,
                padding: 14,
                gap: 2,
                borderLeftWidth: i % 2 === 1 ? 1 : 0,
                borderTopWidth: i >= 2 ? 1 : 0,
                borderColor: theme.colors.line,
                backgroundColor: filter.stage === st.stage ? theme.colors.sf2 : undefined,
              }}
            >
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
            </Touchable>
          ))}
        </View>
        <View style={{ padding: 16, gap: 4, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
          {plan.reliance ? (
            <Text size={13.5} lh={1.45} color={theme.colors.ink2} testID="home-ledger-reliance">
              {plan.reliance}
            </Text>
          ) : null}
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {plan.w.verified}
          </Text>
          {view.counts.length > 0 ? (
            <Text size={13} lh={1.45} color={theme.colors.ink2}>
              {view.counts.join(' · ')}
            </Text>
          ) : null}
          {view.compatibility ? (
            <Text size={13} lh={1.45} color={theme.colors.mut} testID="home-ledger-compatibility-note">
              {view.compatibility}
            </Text>
          ) : null}
        </View>
      </HomeCard>
      {section === 'originals' && !homeLedgerFiltered(filter) ? (
        <NextChecks plan={plan} lw={lw} tasks={() => setSection('tasks')} />
      ) : null}
      <Note warn={access.readOnly === 'offline' || access.readOnly === 'stale'} testID="home-ledger-checked">
        {[`${view.checked}.`, view.homeAssistant, readOnly, view.nothingSwitches].filter(Boolean).join(' ')}
      </Note>
      <View testID="home-ledger-read-again">
        <Button
          label={lw.access.readAgain}
          variant="secondary"
          icon={RefreshCw}
          busy={reading}
          onPress={readAgain}
        />
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8 }}
        accessibilityRole="tablist"
        accessibilityLabel={lw.sections.label}
      >
        {(
          [
            ['originals', lw.sections.originals, view.total],
            ['tasks', lw.sections.tasks, view.tasks],
            ['changes', lw.sections.changes, view.changes],
            ['groups', lw.sections.groups, view.groups],
          ] as const
        ).map(([key, label, n]) => (
          <Pill
            key={key}
            label={`${label} · ${n}`}
            chosen={section === key}
            onPress={() => setSection(key)}
            role="tab"
            testID={`home-ledger-section-${key}`}
          />
        ))}
      </ScrollView>
      {section === 'originals' ? (
        <Originals
          ctx={ctx}
          access={access}
          focused={plan.focus}
          filter={filter}
          onFilter={chooseFilter}
          onNext={onNext}
          lw={lw}
        />
      ) : section === 'tasks' ? (
        <Tasks ctx={ctx} access={access} change={change} lw={lw} allNames={plan.names} />
      ) : section === 'changes' ? (
        <Changes ctx={ctx} access={access} change={change} lw={lw} />
      ) : (
        <Groups
          ctx={ctx}
          access={access}
          lw={lw}
          onShow={(group) => {
            chooseFilter({ group });
            setSection('originals');
          }}
        />
      )}
    </>
  );
}

type Plan = ReturnType<typeof useMigrationReadiness>;

function NextChecks({ plan, lw, tasks }: { plan: Plan; lw: Words; tasks: () => void }) {
  const { w, checks, focus, expand } = plan;
  const theme = useTheme();
  if (!plan.tasks && !plan.nextTask && !plan.note && !checks.length) return null;
  const row = {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 5,
    borderTopWidth: 1,
    borderTopColor: theme.colors.line,
  };
  return (
    <HomeCard>
      <HomeCardHead
        icon={ListChecks}
        title={w.next}
        sub={[plan.note ?? (checks.length ? w.rank : null), plan.limited ? w.limited : null]
          .filter(Boolean)
          .join(' ')}
      />
      {!focus && (plan.tasks || plan.nextTask) ? (
        <View style={row} testID="home-ledger-check-tasks">
          <Text weight={600} size={14} lh={1.45}>
            {plan.tasks ?? lw.sections.tasks}
          </Text>
          {plan.nextTask ? (
            <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
              {plan.nextTask}
            </Text>
          ) : null}
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {w.proof}
          </Text>
          <HomeSmallButton label={lw.sections.tasks} onPress={tasks} />
        </View>
      ) : null}
      {checks.map((p) => (
        <View style={row} key={p.key} testID={`home-ledger-priority-${p.key}`}>
          <Text weight={600} size={14.5} lh={1.4}>
            {p.title} · {p.impact}
          </Text>
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {p.names}
          </Text>
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {p.check}
          </Text>
          <HomeSmallButton
            label={focus ? lw.filters.clear : lw.groups.show}
            accessibilityLabel={`${focus ? lw.filters.clear : lw.groups.show}, ${p.title}`}
            onPress={() => plan.show(focus ? null : p.key)}
          />
        </View>
      ))}
      {expand ? (
        <View style={row}>
          <Button label={expand.label} variant="quiet" onPress={expand.toggle} />
        </View>
      ) : null}
    </HomeCard>
  );
}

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

function Foot({
  pages,
  empty,
  more,
  failed,
  lw,
}: {
  pages: Pages;
  empty: string;
  more: string;
  failed: string | null;
  lw: Words;
}) {
  const theme = useTheme();
  const line = { borderTopWidth: 1, borderTopColor: theme.colors.line } as const;
  if (pages.loading)
    return (
      <View style={[{ padding: 16 }, line]}>
        <MoveChip tone="plain" text={lw.access.loading} busy />
      </View>
    );
  return (
    <>
      {failed ? (
        <View style={[{ padding: 16, gap: 8 }, line]}>
          <ErrorLine text={failed} />
          <HomeSmallButton label={lw.access.readAgain} onPress={pages.refetch} />
        </View>
      ) : null}
      {!failed && pages.items.length === 0 ? (
        <Text size={13.5} color={theme.colors.mut} style={[{ padding: 16 }, line]} testID="home-ledger-empty">
          {empty}
        </Text>
      ) : null}
      {pages.hasMore ? (
        <View style={[{ padding: 12 }, line]} testID="home-ledger-more">
          <Button label={more} variant="secondary" busy={pages.readingMore} onPress={pages.more} />
        </View>
      ) : null}
    </>
  );
}

/* The automations ------------------------------------------------------------------------------------------------ */

function Originals({
  ctx,
  focused,
  access,
  filter,
  onFilter,
  onNext,
  lw,
}: {
  ctx: MoveCtx;
  access: Ledger;
  focused?: Plan['focus'];
  filter: HomeLedgerFilter;
  onFilter: (f: HomeLedgerFilter) => void;
  onNext: (n: HomeLedgerNextView) => (() => void) | null;
  lw: Words;
}) {
  const { here, o } = ctx;
  const list = useHomeLedgerOriginals(here.app, filter, access.summary.revision);
  const pages = focused ?? list;
  const groups = useHomeLedgerGroups(here.app, access.summary.revision, !!filter.group);
  const [opened, setOpened] = useState<string | null>(null);
  const [reasons, setReasons] = useState(false);
  const options = useMemo(() => homeLedgerReasonOptions(o), [o]);
  const filtered = !!focused || homeLedgerFiltered(filter);
  const reasonLabel = filter.reason ? options.find((r) => r.reason === filter.reason)?.label : null;
  const groupName = filter.group ? groups.items.find((g) => g.ref === filter.group)?.name : null;
  const toggle = (key: 'essential' | 'changed') =>
    onFilter({ ...filter, [key]: filter[key] ? undefined : true });
  return (
    <>
      <View accessibilityLabel={lw.filters.legend} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Pill
          label={lw.filters.all}
          chosen={!filtered}
          onPress={() => onFilter({})}
          testID="home-ledger-filter-all"
        />
        <Pill
          label={lw.filters.essential}
          chosen={!!filter.essential}
          onPress={() => toggle('essential')}
          testID="home-ledger-filter-essential"
        />
        <Pill
          label={lw.filters.changed}
          chosen={!!filter.changed}
          onPress={() => toggle('changed')}
          testID="home-ledger-filter-changed"
        />
        <Pill
          label={`${lw.filters.reason}: ${reasonLabel ?? lw.filters.reasonAll}`}
          chosen={!!filter.reason || reasons}
          onPress={() => setReasons((v) => !v)}
          testID="home-ledger-filter-reason"
        />
        {filter.group ? (
          <Pill
            label={`${lw.filters.group}: ${groupName ?? lw.filters.group} ×`}
            chosen
            onPress={() => onFilter({ ...filter, group: undefined })}
            testID="home-ledger-filter-group"
          />
        ) : null}
      </View>
      {reasons ? (
        <HomeCard>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={lw.filters.reason}
            style={{ padding: 12, gap: 4 }}
          >
            {[{ reason: null as LedgerReasonCode | null, label: lw.filters.reasonAll }, ...options].map(
              (r) => (
                <Pill
                  key={r.reason ?? 'any'}
                  label={r.label}
                  role="radio"
                  chosen={(filter.reason ?? null) === r.reason}
                  onPress={() => {
                    onFilter({ ...filter, reason: r.reason ?? undefined });
                    setReasons(false);
                  }}
                  testID={`home-ledger-reason-${r.reason ?? 'any'}`}
                />
              ),
            )}
          </View>
        </HomeCard>
      ) : null}
      {pages.restarted ? <Note testID="home-ledger-restarted">{lw.access.listChanged}</Note> : null}
      <HomeCard>
        <HomeCardHead icon={ListChecks} title={lw.sections.originals} />
        {pages.items.map((row) => (
          <Row
            key={row.ref}
            ctx={ctx}
            row={row}
            open={opened === row.ref}
            onToggle={() => setOpened(opened === row.ref ? null : row.ref)}
            onNext={onNext}
            lw={lw}
          />
        ))}
        <Foot
          pages={pages}
          empty={lw.filters.empty}
          more={lw.filters.more}
          failed={pages.error ? homeMigrateProblemText(pages.error, o) : null}
          lw={lw}
        />
      </HomeCard>
      {filtered ? (
        <View>
          <Button label={lw.filters.clear} variant="quiet" onPress={() => onFilter({})} />
        </View>
      ) : null}
    </>
  );
}

function Row({
  ctx,
  row,
  open,
  onToggle,
  onNext,
  lw,
}: {
  ctx: MoveCtx;
  row: LedgerOriginal;
  open: boolean;
  onToggle: () => void;
  /** The press for a next step, or null where it leads nowhere here: then it isn't offered. */
  onNext: (n: HomeLedgerNextView) => (() => void) | null;
  lw: Words;
}) {
  const { here, o } = ctx;
  const theme = useTheme();
  const connected = here.state.phase === 'open';
  const detail = useHomeLedgerOriginal(here.app, open && connected ? row.ref : null);
  const parts = detail.data?.original.ref === row.ref ? detail.data.parts : null;
  const r = useMemo(() => homeLedgerRowView(row, here.role, { ...o, parts }), [row, here.role, o, parts]);
  const d = useMemo(() => (detail.data ? homeLedgerDetailView(detail.data, o) : null), [detail.data, o]);
  // A step that opens a page is offered only where that page is at hand; the owner's and the outside ones are words.
  const next = r.next.flatMap((n): { n: HomeLedgerNextView; press: (() => void) | null }[] => {
    if (n.kind !== 'open') return [{ n, press: null }];
    const press = onNext(n);
    return press ? [{ n, press }] : [];
  });
  const check = open ? migrationOriginalCheck(row, o) : null;
  const Chevron = open ? ChevronUp : ChevronDown;
  const line = (text: string, key?: string, color = theme.colors.ink2) => (
    <Text key={key ?? text} size={13} lh={1.45} color={color}>
      {text}
    </Text>
  );
  const label = (text: string) => (
    <Text size={12.5} weight={600} color={theme.colors.mut} style={{ marginTop: 4 }}>
      {text}
    </Text>
  );
  return (
    <View
      style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}
      testID={`home-ledger-row-${row.ref}`}
    >
      <Touchable
        onPress={onToggle}
        feedback="wash"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={[r.name, r.stageLabel, r.controller].join(', ')}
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
            {[r.controller, r.essential, r.changed].filter(Boolean).join(' · ')}
          </Text>
        </View>
        <MoveChip tone={r.tone} text={r.stageLabel} />
        <Chevron size={16} color={theme.colors.mut} />
      </Touchable>
      {open ? (
        <View
          style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 4 }}
          testID={`home-ledger-detail-${row.ref}`}
        >
          {line(r.stageLine)}
          {line(r.source, 'source', theme.colors.mut)}
          {line(r.enabled, 'enabled', theme.colors.mut)}
          {r.reasons.length > 0 ? label(lw.row.why) : null}
          {r.reasons.map((reason) =>
            line(
              [reason.text, reason.at, reason.places].filter(Boolean).join(' · '),
              `${reason.reason}:${reason.at ?? ''}`,
            ),
          )}
          {r.reasonsMore ? line(r.reasonsMore, 'more', theme.colors.mut) : null}
          {r.effects.length > 0 ? label(lw.row.does) : null}
          {r.effects.map((e) => (
            <Text
              key={e.key}
              size={13}
              lh={1.45}
              color={theme.colors.ink2}
              testID={`home-ledger-effect-${e.effect}-${e.via}`}
            >
              {`${e.label} · `}
              <Text
                size={13}
                weight={600}
                color={e.via === 'home' ? theme.colors.okText : theme.colors.warnText}
              >
                {e.viaText}
              </Text>
              {[e.counts, e.writers].filter(Boolean).length > 0
                ? ` · ${[e.counts, e.writers].filter(Boolean).join(' · ')}`
                : ''}
            </Text>
          ))}
          {label(lw.row.trials)}
          {line(r.trials, 'trials')}
          {line(r.rules, 'rules', theme.colors.mut)}
          {!connected && !d ? line(lw.detail.offline, 'offline', theme.colors.mut) : null}
          {connected && detail.isError && !d ? (
            <ErrorLine
              text={
                detail.error instanceof HomeLedgerRefused
                  ? homeLedgerRefusalText(detail.error.why, o)
                  : lw.detail.failed
              }
            />
          ) : null}
          {connected && detail.isPending ? <MoveChip tone="plain" text={lw.detail.loading} busy /> : null}
          {d ? (
            <>
              {d.parts.length > 0 ? label(lw.detail.parts) : null}
              {d.parts.map((p) => line([p.name, p.kind, p.changed].filter(Boolean).join(' · '), p.ref))}
              {d.partsMore ? line(d.partsMore, 'parts-more', theme.colors.mut) : null}
              {label(lw.detail.bindings)}
              {d.noBindings ? line(d.noBindings, 'none', theme.colors.mut) : null}
              {d.bindings.map((b) => (
                <Text
                  key={b.key}
                  size={13}
                  lh={1.45}
                  color={theme.colors.ink2}
                  testID={`home-ledger-binding-${b.match}`}
                >
                  <Text size={12.5} mono>
                    {b.value}
                  </Text>
                  {` · ${b.use} · `}
                  <Text size={13} color={b.match === 'exact' ? theme.colors.ink2 : theme.colors.warnText}>
                    {b.matchText}
                  </Text>
                  {` · ${b.state}`}
                </Text>
              ))}
              {d.bindingsMore ? line(d.bindingsMore, 'bindings-more', theme.colors.mut) : null}
            </>
          ) : null}
          {check || next.length > 0 ? label(lw.row.next) : null}
          {check ? line(check, 'check') : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 2 }}>
            {next.map(({ n, press }) =>
              press ? (
                <HomeSmallButton
                  key={n.action}
                  label={n.label}
                  accessibilityLabel={`${n.label}: ${r.name}`}
                  onPress={press}
                />
              ) : (
                <Text
                  key={n.action}
                  size={13}
                  lh={1.45}
                  color={theme.colors.mut}
                  testID={`home-ledger-next-text-${n.action}`}
                >
                  {n.label}
                </Text>
              ),
            )}
          </View>
        </View>
      ) : null}
    </View>
  );
}

/* The owner's changes -------------------------------------------------------------------------------------------- */

function ChangeNote({
  ctx,
  change,
  lw,
  of,
}: {
  ctx: MoveCtx;
  change: Change;
  lw: Words;
  of: HomeLedgerChange['action'][];
}) {
  const s = change.state;
  if (s.status === 'idle' || s.status === 'sending' || !of.includes(s.change.action)) return null;
  if (s.status === 'saved')
    return (
      <Note testID={`home-ledger-saved-${s.again ? 'again' : 'new'}`}>
        {s.again
          ? lw.savedAgain
          : s.change.action === 'task.add'
            ? lw.tasks.add.added
            : s.change.action === 'changes.accept'
              ? lw.changes.accepted
              : lw.saved}
      </Note>
    );
  if (s.status === 'lost')
    return (
      <View style={{ gap: 8 }} accessibilityRole="alert">
        <Note warn testID="home-ledger-lost">
          {lw.lost}
        </Note>
        <View testID="home-ledger-try-again">
          <Button label={lw.tryAgain} variant="secondary" onPress={() => void change.retry()} />
        </View>
      </View>
    );
  return (
    <View accessibilityRole="alert">
      <Note warn testID={`home-ledger-refused-${s.status === 'refused' ? s.why : 'failed'}`}>
        {s.status === 'refused'
          ? homeLedgerRefusalText(s.why, ctx.o)
          : homeMigrateProblemText(s.error, ctx.o)}
      </Note>
    </View>
  );
}

function Tasks({
  ctx,
  access,
  change,
  lw,
  allNames,
}: {
  ctx: MoveCtx;
  access: Ledger;
  change: Change;
  lw: Words;
  allNames: ReadonlyMap<string, string>;
}) {
  const { here, o } = ctx;
  const theme = useTheme();
  const pages = useHomeLedgerTasks(here.app, access.summary.revision);
  const rows = useHomeLedgerOriginals(here.app, {}, access.summary.revision);
  const names = useMemo(() => new Map(rows.items.map((r) => [r.ref, r.name])), [rows.items]);
  const [draft, setDraft] = useState<Map<string, boolean>>(() => new Map());
  const [adding, setAdding] = useState(false);
  const lost = change.state.status === 'lost';
  const may = choosing(access, pages.revision, change) && !lost;
  const pending = homeLedgerEssentialChange(access.summary.revision, pages.items, draft);
  const save = async () => {
    if (!pending.change) return;
    if ((await change.send(pending.change)).status === 'saved') setDraft(new Map());
  };
  return (
    <>
      <Text size={14} lh={1.5} color={theme.colors.ink2}>
        {lw.tasks.lead}
      </Text>
      <ChangeNote ctx={ctx} change={change} lw={lw} of={['essential.set', 'task.add']} />
      {pages.restarted ? <Note testID="home-ledger-restarted">{lw.access.listChanged}</Note> : null}
      <HomeCard>
        <HomeCardHead icon={ListChecks} title={lw.sections.tasks} />
        {pages.items.map((task) => (
          <TaskRow
            key={task.ref}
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
        ))}
        <Foot
          pages={pages}
          empty={lw.tasks.empty}
          more={lw.tasks.more}
          failed={pages.error ? homeMigrateProblemText(pages.error, o) : null}
          lw={lw}
        />
      </HomeCard>
      {pending.chosen > 0 ? (
        <View style={{ gap: 8 }}>
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {pending.tooMany
              ? fillWords(lw.tasks.tooMany, { max: String(MIGRATION_LEDGER_CHOICES_MAX) })
              : lw.tasks.saveNote}
          </Text>
          <View testID="home-ledger-save">
            <Button
              label={lw.tasks.save(pending.chosen, { count: String(pending.chosen) })}
              disabled={!may || !pending.change}
              busy={change.sending}
              onPress={() => void save()}
            />
          </View>
          <Button label={lw.tasks.cancel} variant="secondary" onPress={() => setDraft(new Map())} />
        </View>
      ) : null}
      {here.role === 'owner' ? (
        adding ? (
          <AddTask access={access} change={change} rows={rows} lw={lw} onClose={() => setAdding(false)} />
        ) : (
          <View style={{ gap: 6 }} testID="home-ledger-add-open">
            <Text size={13} lh={1.45} color={theme.colors.mut}>
              {lw.tasks.add.lead}
            </Text>
            <Button
              label={lw.tasks.add.open}
              variant="secondary"
              disabled={!access.choose}
              onPress={() => setAdding(true)}
            />
          </View>
        )
      ) : null}
    </>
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
  ctx: MoveCtx;
  lw: Words;
  may: boolean;
  chosen: boolean;
  onChoose: (v: boolean) => void;
}) {
  const theme = useTheme();
  const check = migrationTaskCheck(task, ctx.o);
  const v = useMemo(() => homeLedgerTaskView(task, { ...ctx.o, names }), [task, ctx.o, names]);
  return (
    <View
      style={{
        paddingHorizontal: 16,
        paddingVertical: 12,
        gap: 6,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
      testID={`home-ledger-task-${task.ref}`}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text size={14.5} weight={600}>
            {v.name}
          </Text>
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {[v.kind, v.from, v.chosen].filter(Boolean).join(' · ')}
          </Text>
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {v.needs}
          </Text>
          {check ? (
            <Text size={13} lh={1.45} color={theme.colors.ink2}>
              {check}
            </Text>
          ) : null}
        </View>
        <MoveChip tone={v.tone} text={v.resultText} />
      </View>
      {may ? (
        <Tick
          label={`${lw.tasks.essential}: ${v.name}`}
          checked={chosen}
          onChange={onChoose}
          testID={`home-ledger-essential-${task.ref}`}
        >
          <Text size={13.5} color={theme.colors.ink2}>
            {lw.tasks.essential}
          </Text>
        </Tick>
      ) : v.essential ? (
        <MoveChip tone="plain" text={lw.tasks.essential} />
      ) : null}
    </View>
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
  const theme = useTheme();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<LedgerTask['kind']>('switch');
  const [picked, setPicked] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const lost = change.state.status === 'lost' && change.state.change.action === 'task.add';
  const may = choosing(access, rows.revision, change);
  const pickedText = lw.tasks.add.picked(picked.length, {
    count: String(picked.length),
    max: String(LEDGER_TASK_ORIGINALS_MAX),
  });
  const submit = async () => {
    let done: Awaited<ReturnType<Change['send']>>;
    if (lost) done = await change.retry();
    else {
      const made = homeLedgerTaskAdd(access.summary.revision, { name, kind, originals: picked });
      if (!made.ok) return setProblem(made.problem === 'name' ? lw.tasks.add.needName : pickedText);
      setProblem(null);
      done = await change.send(made.change);
    }
    if (done.status === 'saved') onClose();
  };
  return (
    <HomeCard>
      <HomeCardHead title={lw.tasks.add.title} sub={lw.tasks.add.lead} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }} testID="home-ledger-add">
        <Field
          label={lw.tasks.add.name}
          value={name}
          maxLength={80}
          editable={!lost}
          placeholder={lw.tasks.add.placeholder}
          onChangeText={(v) => {
            setName(v);
            if (problem) setProblem(null);
          }}
          testID="home-ledger-add-name"
        />
        <View accessibilityRole="radiogroup" accessibilityLabel={lw.tasks.add.kind} style={{ gap: 4 }}>
          <Text size={12.5} weight={600} color={theme.colors.mut}>
            {lw.tasks.add.kind}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {LEDGER_TASK_KINDS.map((k) => (
              <Pill
                key={k}
                label={lw.tasks.kinds[k]}
                role="radio"
                chosen={kind === k}
                onPress={() => !lost && setKind(k)}
                testID={`home-ledger-add-kind-${k}`}
              />
            ))}
          </View>
        </View>
        <View style={{ gap: 2 }}>
          <Text size={12.5} weight={600} color={theme.colors.mut}>
            {lw.tasks.add.originals}
          </Text>
          <Text size={12.5} color={theme.colors.mut} accessibilityLiveRegion="polite">
            {pickedText}
          </Text>
          {rows.items.map((r) => {
            const on = picked.includes(r.ref);
            return (
              <Tick
                key={r.ref}
                label={r.name}
                checked={on}
                disabled={lost || (!on && picked.length >= LEDGER_TASK_ORIGINALS_MAX)}
                onChange={() => setPicked((p) => (on ? p.filter((x) => x !== r.ref) : [...p, r.ref]))}
                testID={`home-ledger-add-original-${r.ref}`}
              />
            );
          })}
          {rows.hasMore ? <HomeSmallButton label={lw.filters.more} onPress={rows.more} /> : null}
        </View>
        <ErrorLine text={problem} />
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {lw.tasks.add.note}
        </Text>
        <View testID={lost ? 'home-ledger-add-again' : 'home-ledger-add-submit'}>
          <Button
            label={lost ? lw.tryAgain : lw.tasks.add.submit}
            disabled={!(may || lost)}
            busy={change.sending}
            onPress={() => void submit()}
          />
        </View>
        <Button label={lw.tasks.add.cancel} variant="secondary" disabled={change.sending} onPress={onClose} />
      </View>
    </HomeCard>
  );
}

function Changes({ ctx, access, change, lw }: { ctx: MoveCtx; access: Ledger; change: Change; lw: Words }) {
  const { here, o } = ctx;
  const theme = useTheme();
  const pages = useHomeLedgerOriginals(here.app, { changed: true }, access.summary.revision);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const lost = change.state.status === 'lost';
  const may = choosing(access, pages.revision, change) && !lost;
  const accept = homeLedgerAcceptChange(access.summary.revision, pages.items, picked);
  const count = accept?.action === 'changes.accept' ? accept.originals.length : 0;
  const send = async () => {
    if (!accept) return;
    if ((await change.send(accept)).status === 'saved') setPicked(new Set());
  };
  return (
    <>
      <Text size={14} lh={1.5} color={theme.colors.ink2}>
        {lw.changes.lead}
      </Text>
      <ChangeNote ctx={ctx} change={change} lw={lw} of={['changes.accept']} />
      {pages.restarted ? <Note testID="home-ledger-restarted">{lw.access.listChanged}</Note> : null}
      <HomeCard>
        <HomeCardHead icon={ListChecks} title={lw.sections.changes} />
        {pages.items.map((row) => (
          <View
            key={row.ref}
            style={{
              paddingHorizontal: 16,
              paddingVertical: 12,
              gap: 4,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
            testID={`home-ledger-change-${row.ref}`}
          >
            <Text size={14.5} weight={600}>
              {row.name}
            </Text>
            {row.source.baseline !== null ? (
              <Text size={12.5} color={theme.colors.mut}>
                {fillWords(lw.changes.version, {
                  version: String(row.source.version),
                  baseline: String(row.source.baseline),
                })}
              </Text>
            ) : null}
            {may ? (
              <Tick
                label={`${lw.changes.accept}: ${row.name}`}
                checked={picked.has(row.ref)}
                onChange={(on) => {
                  change.dismiss();
                  setPicked((p) => {
                    const next = new Set(p);
                    if (on) next.add(row.ref);
                    else next.delete(row.ref);
                    return next;
                  });
                }}
                testID={`home-ledger-accept-${row.ref}`}
              >
                <Text size={13.5} color={theme.colors.ink2}>
                  {lw.changes.accept}
                </Text>
              </Tick>
            ) : null}
          </View>
        ))}
        <Foot
          pages={pages}
          empty={lw.changes.none}
          more={lw.filters.more}
          failed={pages.error ? homeMigrateProblemText(pages.error, o) : null}
          lw={lw}
        />
      </HomeCard>
      {count > 0 ? (
        <View style={{ gap: 8 }} testID="home-ledger-accept-submit">
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {lw.tasks.saveNote}
          </Text>
          <Button
            label={lw.changes.submit(count, { count: String(count) })}
            disabled={!may}
            busy={change.sending}
            onPress={() => void send()}
          />
        </View>
      ) : null}
    </>
  );
}

function Groups({
  ctx,
  access,
  lw,
  onShow,
}: {
  ctx: MoveCtx;
  access: Ledger;
  lw: Words;
  onShow: (g: LedgerGroupRef) => void;
}) {
  const { here, o } = ctx;
  const theme = useTheme();
  const pages = useHomeLedgerGroups(here.app, access.summary.revision);
  return (
    <>
      <Text size={14} lh={1.5} color={theme.colors.ink2}>
        {lw.groups.lead}
      </Text>
      {pages.restarted ? <Note testID="home-ledger-restarted">{lw.access.listChanged}</Note> : null}
      <HomeCard>
        <HomeCardHead icon={ListChecks} title={lw.sections.groups} />
        {pages.items.map((g) => {
          const v = homeLedgerGroupView(g, o);
          return (
            <View
              key={g.ref}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                paddingHorizontal: 16,
                paddingVertical: 12,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
              }}
              testID={`home-ledger-group-${g.ref}`}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text size={14.5} weight={600}>
                  {v.name}
                </Text>
                <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                  {`${v.line} · ${v.controller}`}
                </Text>
                {v.extra ? (
                  <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                    {v.extra}
                  </Text>
                ) : null}
              </View>
              <HomeSmallButton
                label={lw.groups.show}
                accessibilityLabel={`${lw.groups.show}: ${v.name}`}
                onPress={() => onShow(g.ref)}
              />
            </View>
          );
        })}
        <Foot
          pages={pages}
          empty={lw.groups.none}
          more={lw.filters.more}
          failed={pages.error ? homeMigrateProblemText(pages.error, o) : null}
          lw={lw}
        />
      </HomeCard>
    </>
  );
}
