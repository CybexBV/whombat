/**
 * The owner's Control handover on the phone (docs/design-handoff/home-handover/, its 390 px drawings): a simulated
 * rehearsal of handing three groups of equipment from the household's previous routines to Whombat Home and back.
 * The simulation label stays at the top, then the three groups, what controls the chosen one now with the only actions
 * the report offers (Check again, Review handback, Check result, Pause rehearsal), the equipment from its routine to
 * the other, the week's comparison and the lock that says a real transfer isn't possible here. Review handback asks
 * first in a sheet that says it is a simulation; the review is single-use, and any change to the report closes it.
 * The room's own line (`HandoverRoomLine`) is for everyone who may see the room and never reads the owner's report.
 *
 * Home API 2.13 has no call for any of this: the page is drawn only where the app was handed a rehearsal (the demo
 * world's made-up Home box, `useHomeHandover`), and there is no button for a real transfer. Words, values and what is
 * offered come from the shared view (`@whombat/client/home-box-app`), so the phone and the web say the same.
 */
import {
  type HandoverAction,
  type HandoverAskView,
  type HandoverComparisonView,
  type HandoverDifferenceView,
  type HandoverGlyph,
  type HandoverGroupKey,
  type HandoverReview,
  type HandoverStatusView,
  type HandoverView,
  type HandoverWords,
  handoverAccessEnded,
  handoverAskView,
  handoverDefaultGroup,
  handoverReview,
  handoverRoomChecked,
  handoverRoomView,
  handoverView,
  homeHandoverWords,
} from '@whombat/client/home-box-app';
import { useHandoverRehearsal, useHandoverRoomNotice } from '@whombat/client/home-box-app/react';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, findNodeHandle, ScrollView, View } from 'react-native';
import { useHomeHandover } from '../../homeBoxApp/device';
import { type HomeRole, useHomeBoxScope } from '../../homeBoxApp/here';
import { useI18n } from '../../i18n';
import { useAppNavigation } from '../../navigation/appNavigation';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import { BackBar, Screen } from '../../ui/headers';
import {
  ArrowRight,
  Blinds,
  Car,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CirclePause,
  Clock3,
  LampFloor,
  LockKeyhole,
  type LucideIcon,
  RefreshCw,
  Settings,
  ShieldCheck,
  Thermometer,
  Undo2,
  WifiOff,
  Zap,
} from '../../ui/icons';
import { useBottomRoom } from '../../ui/screenBottom';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import { HouseholdCard, HouseholdNoticeView, HouseholdText } from './householdParts';
import { HOME_SIDE, HomeTitle } from './parts';
import { announce, PILOT_TARGET, PilotActions, PilotButton, PilotEyebrow } from './roomPilotParts';

/** The report's pictures as the phone draws them (the reference's Lucide icons). */
const GLYPHS: Record<HandoverGlyph | 'zap', LucideIcon> = {
  lamp: LampFloor,
  blinds: Blinds,
  car: Car,
  thermometer: Thermometer,
  settings: Settings,
  zap: Zap,
};

const ACTION_ICONS: Record<HandoverAction, LucideIcon> = {
  check: RefreshCw,
  review: Undo2,
  result: RefreshCw,
  pause: CirclePause,
};

/** How long a sheet takes to come up before a screen reader's focus can land on its Cancel. */
const SHEET_UP_MS = 450;

/** What the session allows the rehearsal: actions only while it is open; nothing once Home ended the person's access. */
function useHandoverSession() {
  const here = useHomeBoxScope();
  const state = here?.state ?? null;
  return { online: state?.phase === 'open', ended: handoverAccessEnded(state) };
}

/**
 * The owner's page. Only the owner reads the report: the role is known once the session opens and remembered while it
 * is away, so a dropped connection keeps the page (without its actions) rather than closing it.
 */
export function HouseholdHandoverPage({ box, back }: { box: string; back?: string }) {
  const here = useHomeBoxScope();
  const source = useHomeHandover();
  const { rawLocale } = useI18n();
  const w = homeHandoverWords(rawLocale);
  const navigation = useAppNavigation();
  const bottomRoom = useBottomRoom();
  const session = useHandoverSession();
  const role = useRef<HomeRole | null>(null);
  if (here?.role) role.current = here.role;
  const refused = role.current !== null && role.current !== 'owner';
  const handle = useHandoverRehearsal(source && !refused ? source : null, session);
  const { page, busy, online } = handle;
  const report = page.status === 'ready' ? page.report : null;

  // The group the page opens on, once the first report is in; the person's choice after that.
  const [chosen, setChosen] = useState<HandoverGroupKey | null>(null);
  if (report && chosen === null) setChosen(handoverDefaultGroup(report));
  const group = chosen ?? (report ? handoverDefaultGroup(report) : null);
  const view = report && group ? handoverView(report, group, { locale: rawLocale }) : null;

  const [said, setSaid] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ review: HandoverReview; view: HandoverAskView } | null>(null);
  const cancelRef = useRef<View>(null);

  // The review is single-use: any change to the report, a lost contact or ended access closes it, and nothing is sent.
  useEffect(() => {
    void report;
    setAsk(null);
  }, [report]);
  useEffect(() => {
    if (!online) setAsk(null);
  }, [online]);
  // Ended access drops what the page said too.
  useEffect(() => {
    if (page.status === 'lost') setSaid(null);
  }, [page.status]);

  // A new status, or another group, is said once it shows.
  const summary = view?.summary ?? null;
  useEffect(() => {
    announce(summary);
  }, [summary]);

  // A screen reader starts the review on its Cancel.
  useEffect(() => {
    if (!ask) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void AccessibilityInfo.isScreenReaderEnabled().then((on) => {
      if (!on || !alive) return;
      timer = setTimeout(() => {
        const node = findNodeHandle(cancelRef.current);
        if (node) AccessibilityInfo.setAccessibilityFocus(node);
      }, SHEET_UP_MS);
    });
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [ask]);

  const say = (text: string) => {
    setSaid(text);
    announce(text);
  };

  const choose = (key: HandoverGroupKey) => {
    setSaid(null);
    setChosen(key);
  };

  const act = async (action: HandoverAction) => {
    if (!report || !group || busy) return;
    setSaid(null);
    if (action === 'review') {
      const review = handoverReview(report, group, Date.now());
      const askView = handoverAskView(report, group, { locale: rawLocale });
      if (review && askView) setAsk({ review, view: askView });
      return;
    }
    const out = await handle.act(action, group);
    if (out === 'unresolved') say(w.said.stillPaused);
  };

  const confirm = async () => {
    if (!ask || busy) return;
    const out = await handle.act('review', ask.review.group, ask.review);
    if (out === 'ignored') return;
    setAsk(null);
    if (out === 'stale') say(w.said.outOfDate);
  };

  const goBack = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('HomeBoxSettings', { box });

  return (
    <Screen>
      <BackBar label={back ?? w.act.settings} onPress={goBack} />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: HOME_SIDE,
          paddingTop: 2,
          paddingBottom: 28 + bottomRoom,
          gap: 14,
        }}
      >
        {source && !refused && page.status !== 'lost' ? <SimulationLine text={w.simulation} /> : null}
        <HomeTitle title={!source ? w.state.unsupportedTitle : w.title} />
        {!source ? (
          <HouseholdNoticeView icon={CircleHelp} text={w.state.unsupported} />
        ) : refused ? (
          <HouseholdNoticeView icon={LockKeyhole} text={w.state.notAvailable} />
        ) : page.status === 'loading' ? (
          <HouseholdNoticeView icon={RefreshCw} text={w.state.loading} />
        ) : page.status === 'error' ? (
          <HouseholdNoticeView
            icon={WifiOff}
            text={w.state.error}
            action={{ label: w.act.retry, icon: RefreshCw, onPress: handle.retry }}
          />
        ) : page.status === 'invalid' ? (
          <HouseholdNoticeView icon={WifiOff} text={w.state.error} />
        ) : page.status === 'empty' ? (
          <HouseholdNoticeView
            icon={CircleHelp}
            text={w.state.empty}
            action={{ label: w.act.check, icon: RefreshCw, onPress: handle.retry }}
          />
        ) : page.status === 'lost' || !view ? (
          <HouseholdNoticeView icon={LockKeyhole} text={w.state.lost} />
        ) : (
          <>
            <GroupPicker view={view} w={w} onChoose={choose} />
            {!online ? <HouseholdNoticeView icon={WifiOff} text={w.state.offline} /> : null}
            {said ? <HouseholdNoticeView icon={CircleAlert} text={said} /> : null}
            <StatusCard
              status={view.status}
              actions={online ? view.actions : []}
              busy={busy}
              w={w}
              onAct={(a) => void act(a)}
            />
            <EquipmentCard equipment={view.equipment} w={w} />
            <ComparisonCard comparison={view.comparison} w={w} />
            <LockCard w={w} />
          </>
        )}
      </ScrollView>
      <ReviewSheet
        ask={ask}
        w={w}
        busy={busy === 'review'}
        cancelRef={cancelRef}
        onCancel={() => {
          if (!busy) setAsk(null);
        }}
        onConfirm={() => void confirm()}
      />
    </Screen>
  );
}

/** The label that says it is all a simulation, at the top of a simulated page (the rehearsal, optional help). */
export function SimulationLine({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={text}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 24 }}
    >
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <ShieldCheck size={16} color={theme.colors.okText} strokeWidth={1.75} />
      </View>
      <Text size={12.5} mono lh={1.45} color={theme.colors.mut} style={{ flexShrink: 1 }}>
        {text}
      </Text>
    </View>
  );
}

/** The three groups side by side, each only its name on the phone (what controls it shows in the card under them). */
function GroupPicker({
  view,
  w,
  onChoose,
}: {
  view: HandoverView;
  w: HandoverWords;
  onChoose: (key: HandoverGroupKey) => void;
}) {
  const theme = useTheme();
  return (
    <View accessibilityLabel={w.groupsLabel} style={{ flexDirection: 'row', gap: 6 }}>
      {view.picker.map((item) => {
        const Icon = GLYPHS[item.glyph];
        const color = item.selected ? theme.colors.btnfg : theme.colors.ink;
        return (
          <Touchable
            key={item.key}
            accessibilityRole="button"
            accessibilityLabel={item.name}
            accessibilityState={{ selected: item.selected }}
            feedback={item.selected ? 'none' : 'wash'}
            ringRadius={theme.radii.panel}
            onPress={() => onChoose(item.key)}
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: PILOT_TARGET,
              alignItems: 'center',
              justifyContent: 'flex-start',
              gap: 6,
              paddingVertical: 10,
              paddingHorizontal: 4,
              borderRadius: theme.radii.panel,
              borderWidth: 1,
              borderColor: item.selected ? theme.colors.btn : theme.colors.line2,
              backgroundColor: item.selected ? theme.colors.btn : theme.colors.sf,
            }}
          >
            <Icon size={18} color={color} strokeWidth={1.75} />
            <Text size={14.5} weight={600} lh={1.25} color={color} style={{ textAlign: 'center' }}>
              {item.name}
            </Text>
          </Touchable>
        );
      })}
    </View>
  );
}

/** A quiet line under a hairline: what still works, or that the dashboard only shows status. */
function QuietLine({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        marginTop: 16,
        paddingTop: 14,
        paddingBottom: 4,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Icon size={16} color={theme.colors.mut} strokeWidth={1.75} />
      </View>
      <Text size={14} lh={1.45} color={theme.colors.mut} style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  );
}

/** What controls the chosen group now, why it waits, and the actions the report offers for it. */
function StatusCard({
  status,
  actions,
  busy,
  w,
  onAct,
}: {
  status: HandoverStatusView;
  actions: readonly HandoverAction[];
  busy: HandoverAction | null;
  w: HandoverWords;
  onAct: (action: HandoverAction) => void;
}) {
  const theme = useTheme();
  const waiting = status.kind === 'paused' || status.kind === 'waiting';
  const kicker = status.kind === 'paused' ? CirclePause : status.kind === 'waiting' ? Clock3 : CircleCheck;
  return (
    <HouseholdCard lit>
      <PilotEyebrow
        icon={kicker}
        text={status.kicker}
        color={waiting ? theme.colors.warnText : theme.colors.okText}
      />
      <Text
        size={22}
        weight={700}
        lh={1.2}
        tracking={-0.01}
        accessibilityRole="header"
        style={{ marginTop: 10 }}
      >
        {status.title}
      </Text>
      <HouseholdText text={status.detail} top={8} />
      {status.onRecord ? (
        <Text size={14} lh={1.45} color={theme.colors.mut} style={{ marginTop: 10 }}>
          {status.onRecord}
        </Text>
      ) : null}
      {status.order ? <HouseholdText text={status.order} strong top={10} /> : null}
      {actions.length ? (
        <PilotActions top={14}>
          {actions.map((action) => (
            <PilotButton
              key={action}
              label={w.act[action]}
              icon={ACTION_ICONS[action]}
              kind={action === 'pause' ? 'plain' : 'primary'}
              grow
              busy={busy === action}
              disabled={busy !== null}
              onPress={() => onAct(action)}
            />
          ))}
        </PilotActions>
      ) : null}
      {status.quiet ? <QuietLine icon={ShieldCheck} text={status.quiet} /> : null}
    </HouseholdCard>
  );
}

/** Each device from the routine that controls it to the one that would (back again for a handback). */
function EquipmentCard({ equipment, w }: { equipment: HandoverView['equipment']; w: HandoverWords }) {
  const theme = useTheme();
  return (
    <HouseholdCard title={equipment.title}>
      {equipment.rows.map((row, i) => {
        const Icon = GLYPHS[row.glyph];
        return (
          <View
            key={row.target}
            accessible
            accessibilityLabel={`${row.name}, ${row.from} ${w.equipment.to} ${row.to}`}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingVertical: 12,
              borderTopWidth: i === 0 ? 0 : 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={{
                width: 40,
                height: 40,
                borderRadius: theme.radii.buttonLarge,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: theme.colors.sf2,
              }}
            >
              <Icon size={20} color={theme.colors.ink2} strokeWidth={1.75} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text size={15.5} weight={600} lh={1.4}>
                {row.name}
              </Text>
              <View
                style={{
                  flexDirection: 'row',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  columnGap: 8,
                  rowGap: 2,
                  marginTop: 3,
                }}
              >
                <Text size={14.5} lh={1.4} color={theme.colors.mut}>
                  {row.from}
                </Text>
                <ArrowRight size={14} color={theme.colors.mut} strokeWidth={1.9} />
                <Text size={14.5} lh={1.4} color={theme.colors.mut}>
                  {row.to}
                </Text>
              </View>
            </View>
          </View>
        );
      })}
      <HouseholdText text={equipment.path} top={8} />
      <QuietLine icon={CircleHelp} text={equipment.dashboard} />
    </HouseholdCard>
  );
}

/** The week's comparison: each difference with its times and the three results, then the verdict. */
function ComparisonCard({ comparison, w }: { comparison: HandoverComparisonView; w: HandoverWords }) {
  const theme = useTheme();
  if (comparison.kind !== 'week')
    return (
      <HouseholdCard title={comparison.title}>
        <HouseholdText text={comparison.text} />
      </HouseholdCard>
    );
  const sage = comparison.verdict.tone === 'sage';
  const Verdict = sage ? CircleCheck : CircleAlert;
  const tone = sage ? theme.colors.okText : theme.colors.warnText;
  return (
    <HouseholdCard title={comparison.title}>
      <HouseholdText text={comparison.week} />
      <View style={{ marginTop: 14 }}>
        {comparison.differences.map((d) => (
          // A device differs once per outcome and reason: its times tell two of its rows apart.
          <Difference key={`${d.target} ${d.when}`} d={d} w={w} />
        ))}
      </View>
      <View
        accessible
        accessibilityLabel={comparison.verdict.text}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          marginTop: 4,
          marginBottom: 10,
          paddingVertical: 12,
          paddingHorizontal: 14,
          borderRadius: theme.radii.button,
          backgroundColor: sage ? tint(theme.colors.ok, 0.1) : tint(theme.colors.warn, 0.12),
        }}
      >
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Verdict size={18} color={tone} strokeWidth={1.75} />
        </View>
        <Text size={14.5} weight={600} lh={1.4} color={tone} style={{ flex: 1 }}>
          {comparison.verdict.text}
        </Text>
      </View>
    </HouseholdCard>
  );
}

function Difference({ d, w }: { d: HandoverDifferenceView; w: HandoverWords }) {
  const theme = useTheme();
  const results: [string, string, boolean][] = [
    [w.compare.previous, d.previous, false],
    [w.compare.home, d.home, true],
    [w.compare.expected, d.expected, false],
  ];
  return (
    <View style={{ paddingTop: 16, paddingBottom: 18, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
      <Text size={16} weight={600} lh={1.35}>
        {d.name}
      </Text>
      <Text size={13} mono lh={1.5} color={theme.colors.mut} style={{ marginTop: 4 }}>
        {d.when}
      </Text>
      <View
        accessible
        accessibilityLabel={results.map(([label, value]) => `${label}: ${value}`).join(', ')}
        style={{
          flexDirection: 'row',
          marginVertical: 14,
          paddingVertical: 12,
          borderRadius: theme.radii.buttonLarge,
          backgroundColor: theme.colors.sf2,
        }}
      >
        {results.map(([label, value, home], i) => (
          <View
            key={label}
            style={{
              flex: 1,
              minWidth: 0,
              paddingHorizontal: 10,
              borderLeftWidth: i === 0 ? 0 : 1,
              borderLeftColor: theme.colors.line2,
            }}
          >
            <Text size={13} lh={1.35} color={theme.colors.ink2} style={{ marginBottom: 4 }}>
              {label}
            </Text>
            <Text size={16.5} weight={600} lh={1.3} color={home ? theme.colors.okText : theme.colors.ink}>
              {value}
            </Text>
          </View>
        ))}
      </View>
      <HouseholdText text={d.why} />
    </View>
  );
}

/** Real transfer unavailable: a simulation never offers one. */
function LockCard({ w }: { w: HandoverWords }) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={`${w.lock.title}, ${w.lock.detail}`}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 16,
        paddingHorizontal: 18,
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderRadius: theme.radii.card,
        backgroundColor: theme.colors.sf,
      }}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          width: 40,
          height: 40,
          borderRadius: theme.radii.buttonLarge,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: theme.colors.sf2,
        }}
      >
        <LockKeyhole size={20} color={theme.colors.ink2} strokeWidth={1.75} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={15.5} weight={600} lh={1.4}>
          {w.lock.title}
        </Text>
        <Text size={14.5} lh={1.45} color={theme.colors.mut} style={{ marginTop: 3 }}>
          {w.lock.detail}
        </Text>
      </View>
    </View>
  );
}

/**
 * Review handback, as a bottom sheet: the simulation label, each device with the routine that would restart for it,
 * what stays, then Cancel (where a screen reader starts) and Simulate handback. Back and the backdrop close it without
 * acting.
 */
function ReviewSheet({
  ask,
  w,
  busy,
  cancelRef,
  onCancel,
  onConfirm,
}: {
  ask: { view: HandoverAskView } | null;
  w: HandoverWords;
  busy: boolean;
  cancelRef: RefObject<View | null>;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const theme = useTheme();
  const view = ask?.view ?? null;
  return (
    <Sheet
      visible={view !== null}
      onClose={onCancel}
      label={view?.title ?? w.act.review}
      dismissible={!busy}
      maxHeight="90%"
    >
      {view ? (
        <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: 12 }}>
          <Text size={23} weight={700} lh={1.15} tracking={-0.02} accessibilityRole="header">
            {view.title}
          </Text>
          <View style={{ marginTop: 10 }}>
            <SimulationLine text={view.simulation} />
          </View>
          <View style={{ marginTop: 10 }}>
            {view.rows.map((row) => {
              const Icon = GLYPHS[row.glyph];
              return (
                <View
                  key={row.target}
                  accessible
                  accessibilityLabel={`${row.name}, ${row.routine}`}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    paddingVertical: 12,
                    borderBottomWidth: 1,
                    borderBottomColor: theme.colors.line,
                  }}
                >
                  <View
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: theme.radii.buttonLarge,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: theme.colors.sf2,
                    }}
                  >
                    <Icon size={20} color={theme.colors.ink2} strokeWidth={1.75} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text size={15.5} weight={600} lh={1.4}>
                      {row.name}
                    </Text>
                    <Text size={14.5} lh={1.4} color={theme.colors.mut} style={{ marginTop: 2 }}>
                      {row.routine}
                    </Text>
                  </View>
                </View>
              );
            })}
          </View>
          <HouseholdText text={view.only} top={16} />
          <HouseholdText text={view.kept} top={8} />
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              gap: 8,
              marginTop: 18,
              paddingTop: 16,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <Touchable
              ref={cancelRef}
              accessibilityRole="button"
              accessibilityLabel={w.act.cancel}
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              feedback="wash"
              ringRadius={theme.radii.button}
              onPress={onCancel}
              style={{
                flexGrow: 1,
                minHeight: PILOT_TARGET,
                minWidth: PILOT_TARGET,
                alignItems: 'center',
                justifyContent: 'center',
                paddingVertical: 9,
                paddingHorizontal: 16,
                borderRadius: theme.radii.button,
                borderWidth: 1,
                borderColor: theme.colors.line2,
                opacity: busy ? 0.55 : 1,
              }}
            >
              <Text size={15} weight={600} lh={1.25}>
                {w.act.cancel}
              </Text>
            </Touchable>
            <PilotButton label={w.act.simulate} kind="primary" grow busy={busy} onPress={onConfirm} />
          </View>
        </SheetScrollView>
      ) : null}
    </Sheet>
  );
}

/**
 * A room's line about its light routines, for everyone who may see the room: nothing while they run as usual; paused
 * or unknown with what still works, and Check again, which only reads (never resumes a routine). It reads the room's
 * own line, never the owner's report, and only where the app was handed a rehearsal.
 */
export function HandoverRoomLine({ room }: { room: string }) {
  const theme = useTheme();
  const source = useHomeHandover();
  const { rawLocale } = useI18n();
  const w = homeHandoverWords(rawLocale);
  const session = useHandoverSession();
  const handle = useHandoverRoomNotice(source, room, session);
  const [said, setSaid] = useState<string | null>(null);
  const view = handoverRoomView(handle.notice, { locale: rawLocale });
  if (!view) return null;
  const check = async () => {
    setSaid(null);
    const result = await handle.check();
    if (result === 'ignored') return;
    const line = handoverRoomChecked(result, { locale: rawLocale });
    setSaid(line);
    announce(line);
  };
  return (
    <View style={{ gap: 14 }}>
      <HouseholdCard lit>
        <PilotEyebrow icon={LampFloor} text={view.device} color={theme.colors.brand} />
        <Text
          size={22}
          weight={700}
          lh={1.2}
          tracking={-0.01}
          accessibilityRole="header"
          style={{ marginTop: 10 }}
        >
          {view.title}
        </Text>
        <HouseholdText text={view.detail} top={8} />
        <HouseholdText text={view.physical} strong top={12} />
        {session.online ? (
          <PilotActions top={16}>
            <PilotButton
              label={w.act.check}
              spoken={`${w.act.check} · ${view.device}`}
              icon={RefreshCw}
              busy={handle.checking}
              onPress={() => void check()}
            />
          </PilotActions>
        ) : null}
      </HouseholdCard>
      {said ? <HouseholdNoticeView icon={Clock3} text={said} /> : null}
    </View>
  );
}
