/**
 * What still needs Home Assistant, on the phone (Home API 2.22, `migration.status`; owners and admins): how much keeps
 * working without it, what still blocks switching it off and what to do about each, the owner's switch for lights
 * through Home Assistant while the home moves (off until they say yes), and each thing of the house a page at a time,
 * filtered by where it stands, opened for its reasons, its last reading, how it is switched and what can be done. Home
 * reads its last import and its own evidence: nothing here asks Home Assistant, and nothing waits on a score. Letting
 * Home reach a thing itself is native discovery's (`HomeDiscoverySheet`); the rest goes back to the move's own steps.
 */
import {
  type HomeMoveInAction,
  type HomeMoveInRowView,
  homeEntitiesWords,
  homeLedgerWords,
  homeMaintenanceReviewWords,
  homeMigrateProblemText,
  homeMoveInCompatibilityView,
  homeMoveInStatusView,
  homeMoveInStops,
  homeMoveInWords,
} from '@whombat/client/home-box-app';
import { useHomeMoveInCompatibility, useHomeMoveInStatus } from '@whombat/client/home-box-app/react';
import { type ReactNode, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useMobileT } from '../i18n';
import { ErrorLine } from '../managed/ui';
import { HomeDiscoverySheet } from '../screens/homeBox/HomeDiscoverySheet';
import { HomeCard, HomeCardHead, HomeSmallButton } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import {
  Check,
  ChevronDown,
  ChevronUp,
  History,
  Lightbulb,
  ListChecks,
  Pause,
  TriangleAlert,
} from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { hitSlopFor } from '../ui/touchTarget';
import { EntitiesBody, entitiesOffered } from './MigrateEntities';
import { LedgerBody, ledgerOffered } from './MigrateLedger';
import { MaintenanceBody, maintenanceOffered } from './MigrateMaintenance';
import { MoveAsk } from './MoveQuestion';
import { Kicker, type MoveCtx, MoveFrame, MoveTitle } from './migrateFrame';
import { MoveChip } from './migrateParts';

type MoveInState = HomeMoveInRowView['state'];

const STATE_TONE: Record<MoveInState, 'ok' | 'warn' | 'plain'> = {
  native: 'ok',
  connected: 'plain',
  read_only: 'plain',
  attention: 'warn',
};

/** What the page does itself; the move's own steps take the rest (`onAction`). */
const OWN_ACTIONS = new Set<HomeMoveInAction['kind']>([
  'filter',
  'stops',
  'compatibility',
  'replace',
  'connector',
]);

export function StartCompatibility({ ctx }: { ctx: MoveCtx }) {
  const { here, o } = ctx;
  const status = useHomeMoveInStatus(here.app, {}, here.role === 'owner');
  const compat = useHomeMoveInCompatibility(here.app);
  const [asking, setAsking] = useState(false);
  const current = status.data?.pages[0]?.compatibility;
  if (!current || here.role !== 'owner' || (!current.available && !current.enabled)) return null;
  return (
    <Compatibility
      view={homeMoveInCompatibilityView(current, here.role, o)}
      asking={asking}
      busy={compat.isPending}
      problem={compat.isError ? homeMigrateProblemText(compat.error, o) : null}
      onAsk={setAsking}
      onSet={(on) => compat.mutate(on, { onSuccess: () => setAsking(false) })}
    />
  );
}

type ShownView = 'things' | 'automations' | 'entries' | 'maintenance';

export function StatusScreen({
  ctx,
  backLabel,
  onBack,
  onAction,
  onSort,
  ledger = false,
  entities = false,
  maintenance = false,
}: {
  ctx: MoveCtx;
  backLabel: string;
  onBack: () => void;
  /** Bring in, Check the guesses, Take over and Check routines: the move's own steps and pages. */
  onAction: (action: HomeMoveInAction) => void;
  /** Sort it out, where the AI move is a step of the move: a ledger row's suggestion opens it. */
  onSort?: () => void;
  /** From 2.24, owners and admins: open on Home Assistant's automations one by one. */
  ledger?: boolean;
  /** From 2.27, owners and admins: open on Home Assistant's entries by what each needs. */
  entities?: boolean;
  /** From 2.35, owners and admins: open on Home Assistant's maintenance jobs. */
  maintenance?: boolean;
}) {
  const { here, o, w } = ctx;
  const theme = useTheme();
  const { t } = useMobileT();
  const mw = homeMoveInWords(o.locale);
  const lw = homeLedgerWords(o.locale);
  const ew = homeEntitiesWords(o.locale);
  const rw = homeMaintenanceReviewWords(o.locale);
  const ledgerOn = ledgerOffered(ctx);
  const entitiesOn = entitiesOffered(ctx);
  const maintenanceOn = maintenanceOffered(ctx);
  const views: ShownView[] = [
    'things',
    ...(ledgerOn ? (['automations'] as const) : []),
    ...(entitiesOn ? (['entries'] as const) : []),
    ...(maintenanceOn ? (['maintenance'] as const) : []),
  ];
  const [chosenView, setView] = useState<ShownView>(
    maintenance ? 'maintenance' : entities ? 'entries' : ledger ? 'automations' : 'things',
  );
  // A view the Home box doesn't offer (an older one, or a member) falls back to the things of the house.
  const shownView: ShownView = views.includes(chosenView) ? chosenView : 'things';
  const labels: Record<ShownView, string> = {
    things: lw.views.things,
    automations: lw.views.automations,
    entries: ew.view,
    maintenance: rw.view,
  };
  const [filter, setFilter] = useState<MoveInState | null>(null);
  const [stopsOnly, setStopsOnly] = useState(false);
  const [discover, setDiscover] = useState(false);
  const [asking, setAsking] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const status = useHomeMoveInStatus(here.app, filter ? { state: filter } : {});
  const compat = useHomeMoveInCompatibility(here.app);
  const pages = status.data?.pages ?? [];
  const view = homeMoveInStatusView(pages, here.role, o, filter);
  // What stops without Home Assistant, of the rows read so far (Show more reads on).
  const stopKeys = stopsOnly
    ? new Set(homeMoveInStops(pages.flatMap((p) => p.rows)).map((r) => r.key))
    : null;
  const rows = (view?.rows ?? []).filter((r) => !stopKeys || stopKeys.has(r.key));
  // The list's count says what it shows: every thing, those of the chosen state, or those that stop.
  const chosen = filter ? view?.byState.find((s) => s.state === filter) : null;
  const shownSub = stopsOnly
    ? mw.status.without.stops
    : chosen
      ? `${chosen.label} · ${chosen.countText}`
      : view?.things;

  const act = (a: HomeMoveInAction) => {
    if (!OWN_ACTIONS.has(a.kind)) return onAction(a);
    if (a.kind === 'filter') {
      setStopsOnly(false);
      setFilter(a.state);
    } else if (a.kind === 'stops') {
      setFilter(null);
      setStopsOnly(true);
    } else if (a.kind === 'compatibility') setAsking(true);
    // Home reaches it itself once it is added from the network; its key and values stay, so nothing else changes.
    else setDiscover(true);
  };

  return (
    <MoveFrame ctx={ctx} backLabel={backLabel} onBack={onBack} testID="home-move-in-status">
      <View style={{ gap: 12 }}>
        <Kicker w={w} />
        <MoveTitle title={mw.status.title} lead={mw.status.lead} />
      </View>
      {views.length > 1 ? (
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={lw.views.label}
          style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}
          testID="home-move-in-view"
        >
          {views.map((v) => (
            <Pill
              key={v}
              label={labels[v]}
              role="radio"
              chosen={shownView === v}
              onPress={() => setView(v)}
              testID={`home-move-in-view-${v}`}
            />
          ))}
        </View>
      ) : null}
      {shownView === 'maintenance' ? (
        <MaintenanceBody key={here.box} ctx={ctx} />
      ) : shownView === 'entries' ? (
        <EntitiesBody ctx={ctx} />
      ) : shownView === 'automations' ? (
        <LedgerBody ctx={ctx} acts={{ onAction: act, ...(onSort && ctx.sort ? { onSort } : {}) }} />
      ) : !view ? (
        <HomeCard>
          <View style={{ padding: 16, gap: 12 }}>
            {status.isError ? (
              <>
                <ErrorLine text={homeMigrateProblemText(status.error, o)} />
                <Button
                  label={t('homeMoveIn.tryAgain')}
                  variant="secondary"
                  onPress={() => void status.refetch()}
                />
              </>
            ) : (
              <MoveChip tone="plain" text={t('homeMoveIn.status.reading')} busy />
            )}
          </View>
        </HomeCard>
      ) : (
        <>
          <View
            testID="home-move-in-evidence"
            style={{
              flexDirection: 'row',
              gap: 10,
              padding: 12,
              borderRadius: 12,
              backgroundColor: theme.colors.sf2,
            }}
          >
            <History size={16} color={theme.colors.mut} strokeWidth={1.75} style={{ marginTop: 1 }} />
            <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
              {view.evidence}
            </Text>
          </View>
          <HomeCard>
            <View style={{ padding: 16, gap: 8 }} testID="home-move-in-summary">
              <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                {`${view.broughtIn} ${view.checked}.`}
              </Text>
              <Text size={21} weight={700} lh={1.25} tracking={-0.01} accessibilityRole="header">
                {view.keepsWorking}
              </Text>
              <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                {[view.things, view.partly, view.stops].filter(Boolean).join(' · ')}
              </Text>
              <View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={{ height: 6, borderRadius: 3, backgroundColor: theme.colors.line, marginTop: 4 }}
              >
                <View
                  style={{
                    width: `${view.keepsShare}%`,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: theme.colors.ok,
                  }}
                />
              </View>
            </View>
            <View
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                borderTopWidth: 1,
                borderColor: theme.colors.line,
              }}
            >
              {view.byState.map((s, i) => (
                <Touchable
                  key={s.state}
                  onPress={() => act({ kind: 'filter', state: s.state })}
                  feedback="wash"
                  accessibilityRole="button"
                  accessibilityLabel={`${s.label}: ${s.countText}`}
                  accessibilityState={{ selected: filter === s.state }}
                  testID={`home-move-in-count-${s.state}`}
                  style={{
                    width: '50%',
                    minHeight: 64,
                    padding: 14,
                    gap: 2,
                    borderLeftWidth: i % 2 === 1 ? 1 : 0,
                    borderTopWidth: i >= 2 ? 1 : 0,
                    borderColor: theme.colors.line,
                  }}
                >
                  <Text
                    size={20}
                    mono
                    color={
                      s.state === 'attention' && s.count > 0
                        ? theme.colors.warnText
                        : s.state === 'native'
                          ? theme.colors.okText
                          : theme.colors.ink
                    }
                  >
                    {s.countText}
                  </Text>
                  <Text size={12.5} lh={1.35} color={theme.colors.mut}>
                    {s.label}
                  </Text>
                </Touchable>
              ))}
            </View>
          </HomeCard>
          {view.ready ? (
            <View
              accessibilityRole="alert"
              testID="home-move-in-ready"
              style={{
                flexDirection: 'row',
                gap: 12,
                padding: 16,
                borderRadius: 16,
                borderWidth: 1,
                borderColor: tint(theme.colors.ok, 0.35),
                backgroundColor: tint(theme.colors.ok, 0.1),
              }}
            >
              <Check size={18} color={theme.colors.okText} strokeWidth={2} style={{ marginTop: 2 }} />
              <Text size={15} weight={600} lh={1.45} style={{ flex: 1 }}>
                {view.readiness}
              </Text>
            </View>
          ) : (
            <HomeCard>
              <HomeCardHead icon={TriangleAlert} warn title={view.readiness} />
              {view.blockers.map((b) => (
                <View
                  key={b.blocker}
                  testID={`home-move-in-blocker-${b.blocker}`}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    paddingHorizontal: 16,
                    paddingVertical: 10,
                    borderTopWidth: 1,
                    borderTopColor: theme.colors.line,
                  }}
                >
                  <Text size={14} lh={1.45} style={{ flex: 1 }}>
                    {b.text}
                  </Text>
                  <HomeSmallButton
                    label={b.action.label}
                    accessibilityLabel={`${b.action.label}: ${b.text}`}
                    onPress={() => act(b.action.action)}
                  />
                </View>
              ))}
              <View style={{ padding: 16, gap: 4, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
                <Text size={13} lh={1.45} color={theme.colors.mut}>
                  {view.routines}
                </Text>
                <Text size={13} lh={1.45} color={theme.colors.mut}>
                  {view.review}
                </Text>
              </View>
            </HomeCard>
          )}
          <MoveAsk start={{ kind: 'needs' }} />
          <Compatibility
            view={view.compatibility}
            asking={asking}
            busy={compat.isPending}
            problem={compat.isError ? homeMigrateProblemText(compat.error, o) : null}
            onAsk={setAsking}
            onSet={(on) => compat.mutate(on, { onSuccess: () => setAsking(false) })}
          />
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 8 }}
            accessibilityRole="tablist"
          >
            {stopsOnly ? (
              <Pill
                label={`${mw.status.without.stops} ×`}
                chosen
                onPress={() => setStopsOnly(false)}
                testID="home-move-in-filter-stops"
              />
            ) : null}
            {view.filters.map((f) => (
              <Pill
                key={f.state ?? 'all'}
                label={
                  f.state
                    ? `${f.label} · ${view.byState.find((s) => s.state === f.state)?.countText ?? ''}`
                    : f.label
                }
                chosen={f.chosen && !stopsOnly}
                onPress={() => {
                  setStopsOnly(false);
                  setFilter(f.state);
                }}
                testID={`home-move-in-filter-${f.state ?? 'all'}`}
              />
            ))}
          </ScrollView>
          <HomeCard>
            <HomeCardHead icon={ListChecks} title={t('homeMoveIn.status.things')} sub={shownSub} />
            {rows.map((r) => (
              <Row
                key={r.key}
                r={r}
                open={opened === r.key}
                onToggle={() => setOpened(opened === r.key ? null : r.key)}
                onAction={act}
              />
            ))}
            {view.empty || rows.length === 0 ? (
              <Text
                size={13.5}
                color={theme.colors.mut}
                style={{ padding: 16, borderTopWidth: 1, borderTopColor: theme.colors.line }}
              >
                {view.empty ?? mw.status.empty}
              </Text>
            ) : null}
            {view.more ? (
              <View style={{ padding: 12, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
                <Button
                  label={view.more}
                  variant="secondary"
                  busy={status.isFetchingNextPage}
                  onPress={() => void status.fetchNextPage()}
                />
              </View>
            ) : null}
          </HomeCard>
        </>
      )}
      <HomeDiscoverySheet visible={discover} onClose={() => setDiscover(false)} here={here} o={o} />
    </MoveFrame>
  );
}

/** A filter: the state's word and its count, the one read now filled. */
function Pill({
  label,
  chosen,
  onPress,
  role = 'tab',
  testID,
}: {
  label: string;
  chosen: boolean;
  onPress: () => void;
  role?: 'tab' | 'radio';
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole={role}
      accessibilityState={role === 'radio' ? { checked: chosen } : { selected: chosen }}
      accessibilityLabel={label}
      onPress={onPress}
      feedback="wash"
      ringRadius={18}
      testID={testID}
      hitSlop={hitSlopFor(36)}
      style={{
        minHeight: 36,
        paddingHorizontal: 14,
        borderRadius: 18,
        justifyContent: 'center',
        borderWidth: 1,
        borderColor: chosen ? theme.colors.ink : theme.colors.line2,
        backgroundColor: chosen ? theme.colors.ink : theme.colors.sf,
        // The hitSlop tops the pill up to 44; the margin (and the row's gap) leaves room for it.
        marginVertical: 4,
      }}
    >
      <Text size={13} weight={600} color={chosen ? theme.colors.bg : theme.colors.ink2}>
        {label}
      </Text>
    </Touchable>
  );
}

/**
 * Switching lights through Home Assistant while the home moves: off until the owner says yes, which they agree to
 * after reading exactly what it does; on, it can be paused at any time. Admins read it and who switches it.
 */
function Compatibility({
  view: c,
  asking,
  busy,
  problem,
  onAsk,
  onSet,
}: {
  view: NonNullable<ReturnType<typeof homeMoveInStatusView>>['compatibility'];
  asking: boolean;
  busy: boolean;
  problem: string | null;
  onAsk: (asking: boolean) => void;
  onSet: (on: boolean) => void;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  return (
    <HomeCard>
      <HomeCardHead
        icon={Lightbulb}
        title={c.title}
        right={<MoveChip tone={c.on ? 'ok' : 'plain'} text={c.label} />}
      />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 8 }} testID="home-move-in-compatibility">
        <Text size={14} lh={1.5} color={theme.colors.ink2}>
          {c.line}
        </Text>
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {t('homeMoveIn.compat.oneByOne')}
        </Text>
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {c.state}
        </Text>
        {c.renew ? (
          <Text size={13} lh={1.45} color={theme.colors.mut} testID="home-move-in-compatibility-renew">
            {c.renew}
          </Text>
        ) : null}
        {c.why ? (
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TriangleAlert size={14} color={theme.colors.warnText} strokeWidth={2} style={{ marginTop: 3 }} />
            <Text size={13.5} lh={1.45} color={theme.colors.warnText} style={{ flex: 1 }}>
              {c.why}
            </Text>
          </View>
        ) : null}
        {c.ownerNote ? (
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {c.ownerNote}
          </Text>
        ) : null}
        {asking && c.mayTurnOn ? (
          <AskPanel>
            <Text size={15} weight={600}>
              {c.ask.title}
            </Text>
            <Text size={14} lh={1.5} color={theme.colors.ink2}>
              {c.ask.line}
            </Text>
            <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
              {c.ask.renew}
            </Text>
            <Button label={c.ask.yes} busy={busy} onPress={() => onSet(true)} />
            <Button label={c.ask.no} variant="secondary" disabled={busy} onPress={() => onAsk(false)} />
          </AskPanel>
        ) : c.mayTurnOn ? (
          <Button label={c.ask.yes} variant="secondary" onPress={() => onAsk(true)} />
        ) : c.mayTurnOff ? (
          <Button
            label={t('homeMoveIn.compat.off')}
            variant="secondary"
            icon={Pause}
            busy={busy}
            onPress={() => onSet(false)}
          />
        ) : null}
        <ErrorLine text={problem} />
      </View>
    </HomeCard>
  );
}

function AskPanel({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="alert"
      testID="home-move-in-compatibility-ask"
      style={{ padding: 14, gap: 10, borderRadius: 12, backgroundColor: theme.colors.sf2, marginTop: 4 }}
    >
      {children}
    </View>
  );
}

/** One thing of the house: its name, room and where it stands; opened, why, its reading, its controls and what to do. */
function Row({
  r,
  open,
  onToggle,
  onAction,
}: {
  r: HomeMoveInRowView;
  open: boolean;
  onToggle: () => void;
  onAction: (a: HomeMoveInAction) => void;
}) {
  const theme = useTheme();
  const Chevron = open ? ChevronUp : ChevronDown;
  const without =
    r.withoutTone === 'keeps'
      ? theme.colors.okText
      : r.withoutTone === 'partly'
        ? theme.colors.ink2
        : theme.colors.warnText;
  return (
    <View
      style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}
      testID={`home-move-in-row-${r.key}`}
    >
      <Touchable
        onPress={onToggle}
        feedback="wash"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={[r.name, r.room, r.stateLabel].join(', ')}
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
          <Text size={14.5} weight={600} numberOfLines={1}>
            {r.name}
          </Text>
          <Text size={12.5} color={theme.colors.mut} numberOfLines={1}>
            {r.room}
          </Text>
        </View>
        <MoveChip tone={STATE_TONE[r.state]} text={r.stateLabel} />
        <Chevron size={16} color={theme.colors.mut} />
      </Touchable>
      {open ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 8 }}>
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {r.stateLine}
          </Text>
          {r.reasons.map((reason) => (
            <View key={reason} style={{ flexDirection: 'row', gap: 8 }}>
              <Text size={13} color={theme.colors.mut}>
                ·
              </Text>
              <Text size={13} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
                {reason}
              </Text>
            </View>
          ))}
          <Text size={13.5} weight={600} lh={1.45} color={without}>
            {r.without}
          </Text>
          {r.reading ? (
            <Text size={13} lh={1.45} color={theme.colors.ink2}>
              <Text size={13} weight={600}>
                {r.reading.value}
              </Text>
              {` · ${r.reading.line}`}
            </Text>
          ) : null}
          {r.controls.map((c) => (
            <Text key={c.control} size={13} lh={1.45} color={c.now ? theme.colors.ink2 : theme.colors.mut}>
              {`${c.label}: ${c.line}`}
            </Text>
          ))}
          {[r.verification, r.usedBy, r.review].filter(Boolean).map((line) => (
            <Text key={line} size={13} lh={1.45} color={theme.colors.mut}>
              {line}
            </Text>
          ))}
          {r.actions.length > 0 ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 2 }}>
              {r.actions.map((a) => (
                <HomeSmallButton
                  key={a.action.kind}
                  label={a.label}
                  accessibilityLabel={`${a.label}: ${r.name}`}
                  onPress={() => onAction(a.action)}
                />
              ))}
            </View>
          ) : null}
          {r.state !== 'native' ? <MoveAsk start={{ kind: 'gap', key: r.key }} /> : null}
        </View>
      ) : null}
    </View>
  );
}
