/**
 * The everyday cards on the phone, on a Home box's own pages: the first ten minutes' steps (find a lamp, choose its
 * room right here, switch it, make a routine), a device's Now and lately and its repair path, the manual path while
 * the app can't reach the home, and how a Bluetooth-only Matter device gets in with the phone's own home app first.
 * Words, and who may do what, come from the shared everyday views (`@whombat/client/home-box-app`); colours only from
 * the theme, and every target here is 48 tall, the household reference's phone target. On a Whombat's own Home there
 * are none of these.
 */
import {
  type DevicePage,
  type DeviceRow,
  type HomeControlContext,
  type HomeSwitchView,
  type HomeViewOptions,
  homeRowControls,
  homeRulesSpoken,
} from '@whombat/client/home-box';
import {
  type EverydayHistory,
  type EverydayMatterGuideView,
  type EverydayNowView,
  type EverydayOfflineView,
  type EverydayPhone,
  type EverydayRepairView,
  type EverydaySetupInput,
  type EverydaySetupView,
  type EverydayStep,
  everydayAccess,
  everydayAwaySavedAt,
  everydayMatterGuideOpens,
  everydayMatterGuideView,
  everydayNowView,
  everydayOfflineView,
  everydayRepairView,
  everydaySetupShown,
  everydaySetupView,
  type HomeOverview,
  homeAppErrorText,
  homeDiscoverySpoken,
  homeEverydayWords,
  type MatterCommissionProblem,
} from '@whombat/client/home-box-app';
import {
  useEverydayCopyShown,
  useEverydaySetupReads,
  useEverydaySetupWorth,
  useHomeDeviceChanges,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, useWindowDimensions, View } from 'react-native';
import { type HomeBoxHere, useHomeBoxScope } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import { Bluetooth, Check, CircleAlert, Clock, ListChecks, WifiOff, Wrench } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { type HomeControls, HomeSwitch, warnWash } from './controls';
import { HomeCard, HomeCardHead } from './parts';

/** The phone's target for everything here (docs/design-handoff/home-everywhere/: 48 on phones). */
const TARGET = 48;
/** How far the app's text grows with the phone's text size (`Text`'s cap): the step's number grows as far. */
const LARGEST_TEXT = 1.6;

/** Words that appear on screen as they change, said on an iPhone too: TalkBack reads the live region on its own. */
export function useSaidOnIphone(text: string | null | undefined) {
  const was = useRef(text);
  useEffect(() => {
    const before = was.current;
    was.current = text;
    if (Platform.OS === 'ios' && text && text !== before) AccessibilityInfo.announceForAccessibility(text);
  }, [text]);
}

/** A button of the everyday cards: 48 tall, bordered, or filled in the brand colour for the step to do now. */
export function EverydayButton({
  label,
  onPress,
  primary = false,
  disabled = false,
  busy = false,
}: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
  busy?: boolean;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      feedback={primary ? 'fade' : 'wash'}
      ringRadius={12}
      onPress={onPress}
      style={{
        minHeight: TARGET,
        paddingHorizontal: 16,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: primary ? theme.colors.btn : theme.colors.line2,
        backgroundColor: primary ? theme.colors.btn : theme.colors.sf,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text
        size={14.5}
        weight={600}
        color={primary ? theme.colors.btnfg : theme.colors.ink}
        style={{ textAlign: 'center' }}
      >
        {label}
      </Text>
    </Touchable>
  );
}

/**
 * The person's role for the everyday cards: the session's, else the one the last open session said, so a saved copy
 * keeps its history, checks and the owner's own advice while the phone can't reach the home.
 */
function everydayRole(here: HomeBoxHere) {
  return here.role ?? here.away?.role ?? null;
}

/** The everyday cards' reach and role on the Home box open now; null on a Whombat's own Home. */
function useEverydayHere(paused = false) {
  const here = useHomeBoxScope();
  if (!here) return null;
  const reach = here.state.phase === 'open' ? ('live' as const) : ('saved' as const);
  const role = everydayRole(here);
  return {
    here,
    reach,
    role,
    access: everydayAccess({ role, surface: 'phone', reach, paused }),
  };
}

/* The first ten minutes ------------------------------------------------------------------------------------------ */

/** Where a step's button leads, from the page that draws the card; null where the page can't go there. */
export interface EverydayGo {
  people: (() => void) | null;
  discover: (() => void) | null;
  rooms: () => void;
  /** A new routine in the editor (`rule` null), or that routine's page, to switch the lamp's routine on. */
  routine: ((rule: string | null) => void) | null;
}

export interface EverydayRoomSave {
  save: (device: string, room: string) => void;
  saving: boolean;
  /** Saved, or why not. */
  said: string | null;
  /** `said` is why it wasn't saved: an alert in the warning's colour, not a quiet line. */
  failed?: boolean;
}

/** The steps on the Home box open now, while they help: nothing for a home already set up, or once hidden. */
export function EverydaySetupPart({
  here,
  overview,
  ctx,
  controls,
  go,
  o,
}: {
  here: HomeBoxHere;
  overview: HomeOverview | undefined;
  ctx: HomeControlContext;
  controls: HomeControls;
  go: EverydayGo;
  o: HomeViewOptions;
}) {
  const [hidden, setHidden] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const version = here.state.phase === 'open' ? here.state.api : (here.version ?? null);
  const spoken = homeDiscoverySpoken(version);
  const access = everydayAccess({
    role: everydayRole(here),
    surface: 'phone',
    reach: here.state.phase === 'open' ? 'live' : 'saved',
    paused: ctx.paused,
  });
  // A home already set up asks the Home box for nothing more than the page does.
  const worth = useEverydaySetupWorth(here.box, overview ?? null);
  const reads = useEverydaySetupReads(here.app, {
    enabled: spoken && worth && access.setupSteps && !hidden,
    rules: homeRulesSpoken(version),
  });
  const changes = useHomeDeviceChanges(here.app);
  if (!spoken || !worth || hidden || !reads.ready || !overview) return null;
  const input: EverydaySetupInput = {
    surface: 'phone',
    access,
    owner: here.role === 'owner',
    you: reads.you,
    overview,
    devices: reads.devices,
    rules: reads.rules,
    paused: ctx.paused,
    locale: o.locale ?? null,
  };
  if (!everydaySetupShown(input)) return null;
  const w = homeEverydayWords(o.locale).setup;
  return (
    <EverydaySetupSteps
      view={everydaySetupView(input)}
      hideLabel={w.hide}
      onHide={() => setHidden(true)}
      go={go}
      switchOf={(row) => homeRowControls(row, ctx, o)?.toggle ?? null}
      controls={controls}
      room={{
        saving: changes.update.isPending,
        said: changes.update.isError
          ? homeAppErrorText(changes.update.error, { locale: o.locale ?? null })
          : saved,
        failed: changes.update.isError,
        save: (device, room) => {
          setSaved(null);
          changes.update.mutate({ device, room }, { onSuccess: () => setSaved(w.room.saved) });
        },
      }}
    />
  );
}

/** The card itself, from its view: what the page and a test draw alike. */
export function EverydaySetupSteps({
  view,
  hideLabel,
  onHide,
  go,
  switchOf,
  controls,
  room,
}: {
  view: EverydaySetupView;
  hideLabel: string;
  onHide: () => void;
  go: EverydayGo;
  /** The lamp's switch as its row draws it; null when the Home box only watches it. */
  switchOf: (row: DeviceRow) => HomeSwitchView | null;
  controls: HomeControls;
  room: EverydayRoomSave;
}) {
  const theme = useTheme();
  return (
    <HomeCard>
      <HomeCardHead
        icon={ListChecks}
        title={view.title}
        right={<EverydayButton label={hideLabel} onPress={onHide} />}
      />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
        <Text size={14} lh={1.45} color={theme.colors.ink2}>
          {view.lead}
        </Text>
        <View style={{ gap: 6 }}>
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={view.title}
            accessibilityValue={{ min: 0, max: view.count, now: view.done, text: view.progress }}
            style={{ height: 6, borderRadius: 3, backgroundColor: theme.colors.sf2, overflow: 'hidden' }}
          >
            <View
              style={{
                width: `${Math.round((view.done / view.count) * 100)}%`,
                height: 6,
                borderRadius: 3,
                backgroundColor: theme.colors.ok,
              }}
            />
          </View>
          <Text size={13} color={theme.colors.mut} accessibilityElementsHidden importantForAccessibility="no">
            {view.progress}
          </Text>
        </View>
        <View style={{ gap: 4 }}>
          {view.steps.map((step, i) => (
            <SetupStep
              key={step.id}
              step={step}
              first={i === 0}
              go={go}
              switchOf={switchOf}
              controls={controls}
              room={room}
            />
          ))}
        </View>
      </View>
    </HomeCard>
  );
}

function SetupStep({
  step,
  first,
  go,
  switchOf,
  controls,
  room,
}: {
  step: EverydayStep;
  first: boolean;
  go: EverydayGo;
  switchOf: (row: DeviceRow) => HomeSwitchView | null;
  controls: HomeControls;
  room: EverydayRoomSave;
}) {
  const theme = useTheme();
  const done = step.state === 'done';
  const now = step.state === 'now';
  const wash = warnWash(theme);
  // The number's circle grows with the phone's text size, as the number in it does, and the actions line up under
  // the title beside it.
  const { fontScale } = useWindowDimensions();
  const badge = Math.round(28 * Math.min(Math.max(fontScale, 1), LARGEST_TEXT));
  const indent = badge + 12;
  // What the lamp said after its switch, on an iPhone too (TalkBack reads the note's live region).
  useSaidOnIphone(step.note?.text);
  // A step done here loses its control (the room's chips, the lamp's switch): say the step's new line once, so a screen
  // reader hears it was ticked (TalkBack through the live region below, VoiceOver here).
  const said = `${step.spoken}. ${step.line}`;
  const was = useRef(step.state);
  useEffect(() => {
    const before = was.current;
    was.current = step.state;
    if (Platform.OS === 'ios' && before !== 'done' && step.state === 'done')
      AccessibilityInfo.announceForAccessibility(said);
  }, [step.state, said]);
  return (
    <View
      style={{
        gap: 10,
        paddingTop: first ? 4 : 12,
        paddingBottom: 8,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      {/* The step in one sentence for a screen reader: its number, title and state. */}
      <View
        accessible
        accessibilityLabel={said}
        accessibilityLiveRegion="polite"
        style={{ flexDirection: 'row', gap: 12 }}
      >
        <View
          style={{
            width: badge,
            height: badge,
            borderRadius: badge / 2,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: done ? tint(theme.colors.ok, 0.14) : now ? theme.colors.btn : theme.colors.sf2,
          }}
        >
          {done ? (
            <Check size={15} color={theme.colors.okText} strokeWidth={2.25} />
          ) : (
            <Text size={13} weight={700} color={now ? theme.colors.btnfg : theme.colors.ink2}>
              {String(step.n)}
            </Text>
          )}
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
            <Text size={15} weight={600} style={{ flexShrink: 1 }}>
              {step.title}
            </Text>
            <Text
              size={12.5}
              weight={600}
              color={done ? theme.colors.okText : now ? theme.colors.brand : theme.colors.mut}
            >
              {step.stateLabel}
            </Text>
          </View>
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {step.line}
          </Text>
        </View>
      </View>
      {step.act ? (
        <View style={{ paddingLeft: indent }}>
          <StepAct act={step.act} primary={now} go={go} switchOf={switchOf} controls={controls} room={room} />
        </View>
      ) : null}
      {step.note ? (
        <View
          accessibilityLiveRegion="polite"
          style={{
            marginLeft: indent,
            padding: 10,
            borderRadius: 10,
            backgroundColor: step.note.warn ? wash.bg : theme.colors.sf2,
          }}
        >
          <Text size={13} lh={1.45} color={step.note.warn ? theme.colors.warnText : theme.colors.ink2}>
            {step.note.text}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function StepAct({
  act,
  primary,
  go,
  switchOf,
  controls,
  room,
}: {
  act: NonNullable<EverydayStep['act']>;
  primary: boolean;
  go: EverydayGo;
  switchOf: (row: DeviceRow) => HomeSwitchView | null;
  controls: HomeControls;
  room: EverydayRoomSave;
}) {
  switch (act.kind) {
    case 'people':
      return go.people ? <EverydayButton label={act.label} primary={primary} onPress={go.people} /> : null;
    case 'discover':
      return go.discover ? (
        <EverydayButton label={act.label} primary={primary} onPress={go.discover} />
      ) : null;
    case 'addRoom':
      return <EverydayButton label={act.label} primary={primary} onPress={go.rooms} />;
    case 'routine': {
      const open = go.routine;
      return open ? (
        <EverydayButton label={act.label} primary={primary} onPress={() => open(act.rule)} />
      ) : null;
    }
    case 'room':
      return <RoomPick act={act} room={room} />;
    case 'switch': {
      const toggle = switchOf(act.row);
      return toggle ? (
        <View style={{ minHeight: TARGET, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <HomeSwitch view={toggle} controls={controls} />
          <Text size={14} weight={500} style={{ flex: 1 }}>
            {act.row.name}
          </Text>
        </View>
      ) : null;
    }
  }
}

/** The lamp's room, chosen here: a room per chip, 48 tall, then Save. */
function RoomPick({
  act,
  room,
}: {
  act: Extract<NonNullable<EverydayStep['act']>, { kind: 'room' }>;
  room: EverydayRoomSave;
}) {
  const theme = useTheme();
  const [picked, setPicked] = useState('');
  // Saved, or why not: on an iPhone too, as TalkBack reads the line's live region.
  useSaidOnIphone(room.said);
  return (
    <View style={{ gap: 10 }}>
      <View accessibilityRole="radiogroup" accessibilityLabel={act.pick} style={{ gap: 6 }}>
        <Text size={13} weight={500} color={theme.colors.ink2}>
          {act.pick}
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {act.rooms.map((r) => {
            const chosen = r.id === picked;
            return (
              <Touchable
                key={r.id}
                accessibilityRole="radio"
                accessibilityLabel={r.name}
                accessibilityState={{ checked: chosen, disabled: room.saving }}
                disabled={room.saving}
                feedback="wash"
                ringRadius={10}
                onPress={() => setPicked(r.id)}
                style={{
                  minHeight: TARGET,
                  justifyContent: 'center',
                  paddingHorizontal: 14,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: chosen ? theme.colors.ink : theme.colors.line2,
                  backgroundColor: chosen ? theme.colors.sf2 : theme.colors.sf,
                }}
              >
                <Text size={14} weight={chosen ? 600 : 400}>
                  {r.name}
                </Text>
              </Touchable>
            );
          })}
        </View>
      </View>
      <EverydayButton
        label={act.save}
        primary
        disabled={!picked}
        busy={room.saving}
        onPress={() => room.save(act.device, picked)}
      />
      {room.said ? (
        <Text
          size={13}
          color={room.failed ? theme.colors.warnText : theme.colors.mut}
          accessibilityRole={room.failed ? 'alert' : 'text'}
          accessibilityLiveRegion={room.failed ? 'assertive' : 'polite'}
        >
          {room.said}
        </Text>
      ) : null}
    </View>
  );
}

/* A device: Now and lately ---------------------------------------------------------------------------------------- */

/** Now and lately on a device's page; never on a shared screen or a Whombat's own Home. */
export function EverydayNowPart({
  page,
  history,
  savedAt,
  o,
}: {
  page: DevicePage;
  history: EverydayHistory | null | undefined;
  /** When the page's copy was read (ms). */
  savedAt: number | null;
  o: HomeViewOptions;
}) {
  const ours = useEverydayHere();
  if (!ours?.access.history) return null;
  return (
    <EverydayNowCard
      view={everydayNowView({ page, history: history ?? null, reach: ours.reach, savedAt }, o)}
    />
  );
}

function Fact({ label, first, children }: { label: string; first: boolean; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      style={{
        paddingVertical: 10,
        gap: 2,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <Text size={12.5} weight={500} color={theme.colors.mut}>
        {label}
      </Text>
      {children}
    </View>
  );
}

export function EverydayNowCard({ view }: { view: EverydayNowView }) {
  const theme = useTheme();
  const tone = (t: 'ok' | 'wait' | 'warn') =>
    t === 'ok' ? theme.colors.okText : t === 'warn' ? theme.colors.warnText : theme.colors.ink2;
  const wash = warnWash(theme);
  return (
    <HomeCard>
      <HomeCardHead icon={Clock} title={view.title} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
        {view.freshness ? (
          <View
            accessible
            accessibilityLiveRegion="polite"
            style={{
              flexDirection: 'row',
              gap: 8,
              padding: 10,
              borderRadius: 10,
              backgroundColor: wash.bg,
              marginBottom: 4,
            }}
          >
            <CircleAlert size={16} color={theme.colors.warnText} />
            <Text size={13} lh={1.45} color={theme.colors.warnText} style={{ flex: 1 }}>
              {view.freshness.text}
            </Text>
          </View>
        ) : null}
        <Fact label={view.now.label} first>
          <Text size={16} weight={600} mono>
            {view.now.value}
          </Text>
          {view.now.updated ? (
            <Text size={13} color={theme.colors.mut}>
              {view.now.updated}
            </Text>
          ) : null}
          {view.lastHeard ? (
            <Text size={13} color={theme.colors.mut}>
              {view.lastHeard}
            </Text>
          ) : null}
        </Fact>
        {view.lastSet ? (
          <Fact label={view.lastSet.label} first={false}>
            {'never' in view.lastSet ? (
              <Text size={13.5} color={theme.colors.mut}>
                {view.lastSet.never}
              </Text>
            ) : (
              <>
                <Text size={13} color={theme.colors.mut}>
                  {view.lastSet.who}
                </Text>
                <Text size={14.5} weight={600} color={tone(view.lastSet.tone)}>
                  {view.lastSet.outcome}
                </Text>
              </>
            )}
          </Fact>
        ) : null}
        {view.today ? (
          <Fact label={view.today.label} first={false}>
            {view.today.rows.map((r) => (
              <Text key={r.name ?? ''} size={14} mono>
                {r.name ? `${r.name} ${r.range}` : r.range}
              </Text>
            ))}
            {view.today.none ? (
              <Text size={13} color={theme.colors.mut}>
                {view.today.none}
              </Text>
            ) : null}
          </Fact>
        ) : null}
      </View>
    </HomeCard>
  );
}

/* A device: fix it from here ------------------------------------------------------------------------------------- */

/** Fix it from here on a device's page, while it needs a look. */
export function EverydayRepairPart({
  page,
  o,
  onCheckAgain,
  checking,
  onAgain,
  onHelp,
}: {
  page: DevicePage;
  o: HomeViewOptions;
  onCheckAgain: () => void;
  checking: boolean;
  /** Opens adding a device; null where this page can't. */
  onAgain: (() => void) | null;
  /** Opens the Home box's Settings, where remote help is. */
  onHelp: () => void;
}) {
  const ours = useEverydayHere();
  if (!ours) return null;
  const view = everydayRepairView(
    {
      device: { name: page.device.name, maker: page.device.maker, kind: page.device.kind },
      health: page.health ?? page.device.health,
      access: ours.access,
      role: ours.role,
    },
    o.locale,
  );
  if (!view) return null;
  return (
    <EverydayRepairCard
      view={view}
      onCheckAgain={onCheckAgain}
      checking={checking}
      onAgain={onAgain}
      onHelp={onHelp}
    />
  );
}

/** A numbered list, its numbers in the muted colour; a screen reader reads each line with its number. */
function Numbered({ lines }: { lines: readonly string[] }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 8 }}>
      {lines.map((line, i) => (
        <View
          key={line}
          accessible
          accessibilityLabel={`${i + 1}. ${line}`}
          style={{ flexDirection: 'row', gap: 10 }}
        >
          <Text size={14} weight={600} mono color={theme.colors.mut} style={{ minWidth: 16 }}>
            {`${i + 1}.`}
          </Text>
          <Text size={14} lh={1.45} style={{ flex: 1 }}>
            {line}
          </Text>
        </View>
      ))}
    </View>
  );
}

export function EverydayRepairCard({
  view,
  onCheckAgain,
  checking,
  onAgain,
  onHelp,
}: {
  view: EverydayRepairView;
  onCheckAgain: () => void;
  checking: boolean;
  onAgain: (() => void) | null;
  onHelp: () => void;
}) {
  const theme = useTheme();
  const lines = [...view.checks, ...(view.again ? [view.again.text] : [])];
  return (
    <HomeCard>
      <HomeCardHead icon={Wrench} warn title={view.title} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
        <Text size={14} lh={1.45} color={theme.colors.ink2}>
          {view.lead}
        </Text>
        <Numbered lines={lines} />
        {view.replace ? (
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {view.replace}
          </Text>
        ) : null}
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          {view.help.text}
        </Text>
        <View style={{ gap: 8 }}>
          <EverydayButton label={view.checkAgain} primary busy={checking} onPress={onCheckAgain} />
          {view.again && onAgain ? (
            <EverydayButton label={view.again.action.label} onPress={onAgain} />
          ) : null}
          {view.help.action ? <EverydayButton label={view.help.action} onPress={onHelp} /> : null}
        </View>
      </View>
    </HomeCard>
  );
}

/* Can't reach the home ------------------------------------------------------------------------------------------- */

/**
 * The manual path while the app can't reach the Home box: what keeps working without it, how old the page's copy is
 * and how to get back in. Under the connection line, which has Try again. It shows once a try failed and stays through
 * the tries after it (not only between them), with the time the copy is from, which doesn't move with each try. It
 * speaks of a saved copy only while the Home box's cache holds one.
 */
export function EverydayOfflinePart({ here, o }: { here: HomeBoxHere; o: HomeViewOptions }) {
  const state = here.state;
  const away = here.away;
  const showing = away ? away.failed && state.phase !== 'open' : state.phase === 'closed';
  const shown = useEverydayCopyShown(showing);
  if (!showing) return null;
  const view = everydayOfflineView(
    {
      home: here.name,
      surface: 'phone',
      role: everydayRole(here),
      savedAt: away ? everydayAwaySavedAt(away) : state.phase === 'closed' ? state.since : null,
      shown,
      retryAt: state.phase === 'closed' ? state.retryAt : null,
    },
    o,
  );
  return <EverydayOfflineCard view={view} />;
}

export function EverydayOfflineCard({ view, onRetry }: { view: EverydayOfflineView; onRetry?: () => void }) {
  const theme = useTheme();
  const wash = warnWash(theme);
  return (
    <View
      style={{
        borderRadius: 16,
        borderWidth: 1,
        borderColor: wash.line,
        backgroundColor: theme.colors.sf,
        overflow: 'hidden',
      }}
    >
      <HomeCardHead icon={WifiOff} warn title={view.title} sub={view.lead} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
        <View style={{ gap: 6 }}>
          {view.keeps.map((k) => (
            <View key={k} style={{ flexDirection: 'row', gap: 10 }}>
              <Check size={16} color={theme.colors.okText} strokeWidth={2.25} />
              <Text size={14} lh={1.45} style={{ flex: 1 }}>
                {k}
              </Text>
            </View>
          ))}
        </View>
        {view.saved ? (
          <Text size={13.5} lh={1.45} color={theme.colors.warnText} accessibilityLiveRegion="polite">
            {view.saved}
          </Text>
        ) : null}
        {view.back ? (
          <View style={{ gap: 8 }}>
            <Text size={15} weight={700} accessibilityRole="header">
              {view.back.title}
            </Text>
            <Numbered lines={view.back.steps} />
          </View>
        ) : null}
        {onRetry ? <EverydayButton label={view.retry} primary onPress={onRetry} /> : null}
        {view.nextTry ? (
          <Text size={13} color={theme.colors.mut}>
            {view.nextTry}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/* Matter with the phone first ------------------------------------------------------------------------------------ */

/**
 * How a Matter device that pairs only over Bluetooth gets in: set it up in the phone's own home app first, share it
 * with another app there, and type that code here. With what a Thread device needs. Closed until asked, or open by
 * itself once the Home box said the device needs Bluetooth or wasn't found.
 */
export function EverydayMatterGuide({
  locale,
  problem,
}: {
  locale?: string | null;
  problem: MatterCommissionProblem | null;
}) {
  const [open, setOpen] = useState(() => everydayMatterGuideOpens(problem));
  const [phone, setPhone] = useState<EverydayPhone>(Platform.OS === 'android' ? 'android' : 'iphone');
  useEffect(() => {
    if (everydayMatterGuideOpens(problem)) setOpen(true);
  }, [problem]);
  return (
    <EverydayMatterGuideCard
      view={everydayMatterGuideView({ phone, problem }, locale)}
      open={open}
      onToggle={() => setOpen((v) => !v)}
      phone={phone}
      onPhone={setPhone}
    />
  );
}

/** Which phone the steps are for: a choice each, side by side and 48 tall like every target here. */
function PhoneChoice({
  choice,
  phone,
  onPhone,
}: {
  choice: EverydayMatterGuideView['phone'];
  phone: EverydayPhone;
  onPhone: (phone: EverydayPhone) => void;
}) {
  const theme = useTheme();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={choice.label} style={{ gap: 6 }}>
      <Text size={13} weight={500} color={theme.colors.ink2}>
        {choice.label}
      </Text>
      <View style={{ flexDirection: 'row', gap: 6 }}>
        {choice.choices.map((c) => {
          const chosen = c.id === phone;
          return (
            <Touchable
              key={c.id}
              accessibilityRole="radio"
              accessibilityLabel={c.label}
              accessibilityState={{ checked: chosen }}
              feedback="wash"
              ringRadius={10}
              onPress={() => onPhone(c.id)}
              style={{
                flex: 1,
                minHeight: TARGET,
                alignItems: 'center',
                justifyContent: 'center',
                paddingHorizontal: 14,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: chosen ? theme.colors.ink : theme.colors.line2,
                backgroundColor: chosen ? theme.colors.sf2 : theme.colors.sf,
              }}
            >
              <Text size={14} weight={chosen ? 600 : 400}>
                {c.label}
              </Text>
            </Touchable>
          );
        })}
      </View>
    </View>
  );
}

export function EverydayMatterGuideCard({
  view,
  open,
  onToggle,
  phone,
  onPhone,
}: {
  view: EverydayMatterGuideView;
  open: boolean;
  onToggle: () => void;
  phone: EverydayPhone;
  onPhone: (phone: EverydayPhone) => void;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={open ? view.hide : view.open}
        accessibilityState={{ expanded: open }}
        feedback="wash"
        ringRadius={10}
        onPress={onToggle}
        style={{ minHeight: TARGET, flexDirection: 'row', alignItems: 'center', gap: 10 }}
      >
        <Bluetooth size={18} color={theme.colors.brand} />
        <Text size={14.5} weight={600} color={theme.colors.brand} style={{ flex: 1 }}>
          {open ? view.hide : view.open}
        </Text>
      </Touchable>
      {open ? (
        <View style={{ gap: 12 }}>
          <Text size={15} weight={700} accessibilityRole="header">
            {view.title}
          </Text>
          <Text size={14} lh={1.45} color={theme.colors.ink2}>
            {view.lead}
          </Text>
          <PhoneChoice choice={view.phone} phone={phone} onPhone={onPhone} />
          <Numbered lines={view.steps} />
          <Text size={13.5} lh={1.45} color={theme.colors.mut}>
            {view.codeLasts}
          </Text>
          <View style={{ gap: 6, padding: 12, borderRadius: 12, backgroundColor: theme.colors.sf2 }}>
            <Text size={14} weight={700}>
              {view.thread.title}
            </Text>
            <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
              {view.thread.text}
            </Text>
            <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
              {view.thread.keep}
            </Text>
            {view.thread.notFound ? (
              <Text size={13.5} lh={1.45} color={theme.colors.warnText}>
                {view.thread.notFound}
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}
