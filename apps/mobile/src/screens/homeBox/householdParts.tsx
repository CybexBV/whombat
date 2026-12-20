/**
 * The pieces of the household tabs on the phone (docs/design-handoff/home-everywhere/, its 390 px drawings): a card
 * with its heading, a row with its picture in a tone (a link with its chevron where it leads somewhere), a notice with
 * its next action, a tag, the bare “more” button, and the line at the top of each tab: Home's time, or why there is
 * nothing to show yet, the session away with the last read's date and time, and the pause. Every control is at least
 * 48 tall, nothing has a fixed height, so larger text wraps, and pictures never carry a state alone. Colours only from
 * the theme.
 */
import {
  fillHousehold,
  type HouseholdGlyph,
  type HouseholdLink,
  type HouseholdNotice,
  type HouseholdRow,
  type HouseholdTone,
  type HouseholdWords,
} from '@whombat/client/home-box-app';
import { type ReactNode, useRef } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import {
  Activity,
  Armchair,
  BatteryLow,
  Blinds,
  CalendarClock,
  Car,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CirclePause,
  Clock3,
  Fan,
  Gauge,
  History,
  House,
  LampFloor,
  LockKeyhole,
  type LucideIcon,
  Minus,
  MoonStar,
  Plug,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Thermometer,
  Users,
  WifiOff,
  Zap,
} from '../../ui/icons';
import { Sheet } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import type { HouseholdBase, HouseholdState } from './householdHere';
import { Frame } from './RoomPilotSheets';
import { announce, PILOT_TARGET, PilotActions, PilotButton } from './roomPilotParts';

/** The shared view's pictures as the phone draws them (the reference's Lucide icons). */
export const HOUSEHOLD_ICONS: Record<HouseholdGlyph, LucideIcon> = {
  house: House,
  armchair: Armchair,
  calendar: CalendarClock,
  zap: Zap,
  history: History,
  settings: Settings,
  lamp: LampFloor,
  blinds: Blinds,
  thermometer: Thermometer,
  car: Car,
  battery: BatteryLow,
  gauge: Gauge,
  plug: Plug,
  clock: Clock3,
  moon: MoonStar,
  sliders: SlidersHorizontal,
  users: Users,
  shield: ShieldCheck,
  activity: Activity,
  lock: LockKeyhole,
  wifiOff: WifiOff,
  pause: CirclePause,
  help: CircleHelp,
  check: CircleCheck,
  alert: CircleAlert,
  fan: Fan,
};

/** A link's picture on its button: where it goes. */
export function householdLinkIcon(to: HouseholdLink): LucideIcon {
  if (!to) return ChevronRight;
  if (to.kind === 'room') return Armchair;
  if (to.kind === 'advanced') return SlidersHorizontal;
  switch (to.place) {
    case 'energy':
      return Zap;
    case 'routines':
      return CalendarClock;
    case 'activity':
      return History;
    case 'settings':
      return Settings;
    case 'rooms':
      return Armchair;
    default:
      return House;
  }
}

/** A picture in its tile: amber in the chart orange, sage in the good green, lilac in the mark's wash. Decorative. */
export function HouseholdMark({
  glyph,
  icon,
  tone = null,
  size = 40,
  round = false,
}: {
  glyph: HouseholdGlyph;
  /** A picture the shared view has no word for (this phone's widgets). */
  icon?: LucideIcon;
  tone?: HouseholdTone;
  size?: number;
  round?: boolean;
}) {
  const theme = useTheme();
  const Icon = icon ?? HOUSEHOLD_ICONS[glyph];
  const background =
    tone === 'amber'
      ? tint(theme.chart.chart2, 0.12)
      : tone === 'sage'
        ? tint(theme.colors.ok, 0.1)
        : tone === 'lilac'
          ? theme.colors.mark
          : theme.colors.sf2;
  const color =
    tone === 'amber' ? theme.chart.chart2 : tone === 'sage' ? theme.colors.okText : theme.colors.ink2;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: round ? size / 2 : theme.radii.buttonLarge,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: background,
      }}
    >
      <Icon size={Math.round(size / 2)} color={color} strokeWidth={1.75} />
    </View>
  );
}

/** A card of a household tab: its heading (and what sits beside it), then what it holds. */
export function HouseholdCard({
  title,
  right,
  children,
  lit = false,
}: {
  title?: string;
  right?: ReactNode;
  children: ReactNode;
  /** Washed in the room's wall colour, as the reference's hero and choice cards are. */
  lit?: boolean;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        backgroundColor: theme.colors.sf,
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderRadius: theme.radii.card,
        overflow: 'hidden',
      }}
    >
      <View
        style={{
          paddingTop: title ? 15 : 20,
          paddingBottom: title ? 8 : 20,
          paddingHorizontal: title ? 16 : 20,
          backgroundColor: lit ? tint(theme.room.roomWall, 0.12) : 'transparent',
        }}
      >
        {title ? (
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              minHeight: 34,
              marginBottom: 4,
            }}
          >
            <Text
              size={19}
              weight={700}
              lh={1.15}
              tracking={-0.01}
              accessibilityRole="header"
              style={{ flexShrink: 1 }}
            >
              {title}
            </Text>
            {right}
          </View>
        ) : null}
        {children}
      </View>
    </View>
  );
}

/** A pill beside a card's heading (Private, On, Off). */
export function HouseholdTag({ text, tone = null }: { text: string; tone?: HouseholdTone }) {
  const theme = useTheme();
  const background =
    tone === 'sage' ? tint(theme.colors.ok, 0.1) : tone === 'lilac' ? theme.colors.mark : theme.colors.sf2;
  const color = tone === 'sage' ? theme.colors.okText : theme.colors.ink2;
  return (
    <View
      style={{
        paddingVertical: 5,
        paddingHorizontal: 10,
        borderRadius: theme.radii.pill,
        backgroundColor: background,
      }}
    >
      <Text size={13.5} weight={600} lh={1.3} color={color}>
        {text}
      </Text>
    </View>
  );
}

/**
 * A row: its picture, its title and line, and the chevron when it leads somewhere (then the whole row is one button,
 * read as its title and line). `end` sits at its right instead (a button of its own).
 */
export function HouseholdRowView({
  row,
  icon,
  first = false,
  onOpen,
  end,
}: {
  row: Pick<HouseholdRow, 'glyph' | 'tone' | 'title' | 'detail' | 'to'>;
  icon?: LucideIcon;
  first?: boolean;
  onOpen?: (to: HouseholdLink) => void;
  end?: ReactNode;
}) {
  const theme = useTheme();
  const link = row.to !== null && onOpen !== undefined && !end;
  const body = (
    <>
      <HouseholdMark glyph={row.glyph} tone={row.tone} {...(icon && { icon })} />
      <View style={{ flex: 1, minWidth: 0, flexBasis: end ? 190 : undefined }}>
        <Text size={15.5} weight={600} lh={1.4}>
          {row.title}
        </Text>
        {row.detail ? (
          <Text size={14.5} lh={1.4} color={theme.colors.mut} style={{ marginTop: 3 }}>
            {row.detail}
          </Text>
        ) : null}
      </View>
      {link ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <ChevronRight size={16} color={theme.colors.mut} strokeWidth={1.75} />
        </View>
      ) : null}
      {end ? <View style={{ marginLeft: 'auto' }}>{end}</View> : null}
    </>
  );
  const style = {
    flexDirection: 'row' as const,
    flexWrap: end ? ('wrap' as const) : ('nowrap' as const),
    alignItems: 'center' as const,
    gap: 10,
    minHeight: 64,
    paddingVertical: 14,
    borderTopWidth: first ? 0 : 1,
    borderTopColor: theme.colors.line,
  };
  const spoken = [row.title, row.detail].filter(Boolean).join(', ');
  if (link)
    return (
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={spoken}
        feedback="wash"
        ringRadius={theme.radii.button}
        onPress={() => onOpen(row.to)}
        style={style}
      >
        {body}
      </Touchable>
    );
  return (
    <View accessible={!end} accessibilityLabel={end ? undefined : spoken} style={style}>
      {body}
    </View>
  );
}

/** Rows one under the other, the first without its hairline. */
export function HouseholdRows({
  rows,
  onOpen,
}: {
  rows: readonly HouseholdRow[];
  onOpen?: (to: HouseholdLink) => void;
}) {
  return (
    <>
      {rows.map((row, i) => (
        <HouseholdRowView key={row.id} row={row} first={i === 0} {...(onOpen && { onOpen })} />
      ))}
    </>
  );
}

/** A quiet line in a card where it has nothing yet (“Nothing planned for now.”). */
export function HouseholdQuiet({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={15} lh={1.5} color={theme.colors.ink2} style={{ paddingVertical: 10 }}>
      {text}
    </Text>
  );
}

/** The reference's bare link to another place (Rooms →, Routines →), 48 tall. */
export function HouseholdMore({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <View style={{ flexDirection: 'row', marginTop: 2 }}>
      <PilotButton label={label} icon={ChevronRight} kind="bare" after onPress={onPress} />
    </View>
  );
}

/** A notice: what needs the person or how the page stands, with the button that helps next. */
export function HouseholdNoticeView({
  icon: Icon,
  text,
  detail,
  action,
  tone = 'plain',
}: {
  icon: LucideIcon;
  text: string;
  detail?: string | null;
  action?: { label: string; spoken?: string; icon?: LucideIcon; onPress: () => void } | null;
  tone?: 'plain' | 'warn';
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 14,
        paddingHorizontal: 18,
        borderWidth: 1,
        borderColor: tone === 'warn' ? theme.colors.warn : theme.colors.line2,
        borderRadius: theme.radii.card,
        backgroundColor: theme.colors.sf,
      }}
    >
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Icon
          size={20}
          color={tone === 'warn' ? theme.colors.warnText : theme.colors.brand}
          strokeWidth={1.75}
        />
      </View>
      <View style={{ flex: 1, flexBasis: 160, minWidth: 0 }}>
        <Text
          size={15}
          weight={detail ? 600 : 400}
          lh={1.45}
          color={detail ? theme.colors.ink : theme.colors.ink2}
        >
          {text}
        </Text>
        {detail ? (
          <Text size={14.5} lh={1.45} color={theme.colors.ink2} style={{ marginTop: 3 }}>
            {detail}
          </Text>
        ) : null}
      </View>
      {action ? (
        <PilotButton
          label={action.label}
          {...(action.spoken !== undefined && { spoken: action.spoken })}
          {...(action.icon && { icon: action.icon })}
          onPress={action.onPress}
        />
      ) : null}
    </View>
  );
}

/** A notice from the shared view (a goal out of reach, a light not replying), with its next action. */
export function HouseholdNoticeRow({
  notice,
  onOpen,
}: {
  notice: HouseholdNotice;
  onOpen: (to: HouseholdLink) => void;
}) {
  const action = notice.action;
  return (
    <HouseholdNoticeView
      icon={HOUSEHOLD_ICONS[notice.glyph]}
      text={notice.title}
      detail={notice.detail}
      tone="warn"
      action={
        action
          ? {
              label: action.label,
              spoken: `${action.label} · ${notice.title}`,
              icon: householdLinkIcon(action.to),
              onPress: () => onOpen(action.to),
            }
          : null
      }
    />
  );
}

/**
 * The top of a household tab. With a problem: why, and Try again where reading again helps (never after access ended).
 * Otherwise Home's time (or the last read's date and time while the session is away, with Try again), the pause, and
 * `empty` when the tab has nothing to show.
 */
export function HouseholdTop({
  base,
  state,
  w,
  stamp,
  empty,
}: {
  base: Pick<HouseholdBase, 'pauseShown'>;
  state: HouseholdState;
  w: HouseholdWords;
  /** “Live · 22:01”, when it is read. */
  stamp: string | null;
  /** What the tab says when it has nothing yet. */
  empty?: string | null;
}) {
  const theme = useTheme();
  if (state.problem === 'lost') return <HouseholdNoticeView icon={LockKeyhole} text={w.state.lost} />;
  if (state.problem === 'loading') return <HouseholdNoticeView icon={RefreshCw} text={w.state.loading} />;
  if (state.problem === 'error')
    return (
      <HouseholdNoticeView
        icon={WifiOff}
        text={w.state.error}
        action={{ label: w.act.retry, icon: RefreshCw, onPress: state.retry }}
      />
    );
  const line = state.cached ? state.asOf : stamp;
  return (
    <>
      {line && !empty ? (
        <View
          accessible
          accessibilityLabel={line}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 24 }}
        >
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {state.cached ? (
              <WifiOff size={16} color={theme.colors.mut} strokeWidth={1.75} />
            ) : (
              <CircleCheck size={16} color={theme.colors.okText} strokeWidth={1.75} />
            )}
          </View>
          <Text size={12.5} mono lh={1.45} color={theme.colors.mut} style={{ flexShrink: 1 }}>
            {line}
          </Text>
        </View>
      ) : null}
      {/* While the session is being set up the connection line says so; the stamp says when this was read. */}
      {state.cached && !state.connecting ? (
        <HouseholdNoticeView
          icon={WifiOff}
          text={fillHousehold(w.state.offline, { stamp: state.asOf ?? '' })}
          action={{ label: w.act.retry, icon: RefreshCw, onPress: state.retry }}
        />
      ) : null}
      {state.pause && !base.pauseShown ? (
        <HouseholdNoticeView
          icon={CirclePause}
          text={state.pause === 'restore' ? w.state.restore : w.state.paused}
        />
      ) : null}
      {empty ? (
        <HouseholdNoticeView
          icon={CircleHelp}
          text={empty}
          action={{ label: w.act.check, icon: RefreshCw, onPress: state.retry }}
        />
      ) : null}
    </>
  );
}

/** The −/+ picker of a whole number, 48 square buttons around the value, adjustable by a screen reader too. */
export function HouseholdStepper({
  label,
  value,
  lower,
  higher,
  onStep,
}: {
  label: string;
  value: string;
  lower: string;
  higher: string;
  onStep: (by: 1 | -1) => void;
}) {
  const theme = useTheme();
  const square = {
    width: PILOT_TARGET,
    height: PILOT_TARGET,
    borderRadius: theme.radii.button,
    borderWidth: 1,
    borderColor: theme.colors.line2,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  };
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        paddingVertical: 18,
      }}
    >
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={lower}
        feedback="wash"
        ringRadius={theme.radii.button}
        onPress={() => onStep(-1)}
        style={square}
      >
        <Minus size={22} color={theme.colors.ink} strokeWidth={1.9} />
      </Touchable>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ text: value }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === 'increment') onStep(1);
          if (e.nativeEvent.actionName === 'decrement') onStep(-1);
        }}
        accessibilityLiveRegion="polite"
      >
        <Text size={24} weight={500} mono lh={1.3}>
          {value}
        </Text>
      </View>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={higher}
        feedback="wash"
        ringRadius={theme.radii.button}
        onPress={() => onStep(1)}
        style={square}
      >
        <Plus size={22} color={theme.colors.ink} strokeWidth={1.9} />
      </Touchable>
    </View>
  );
}

/** A paragraph in a card or sheet. */
export function HouseholdText({
  text,
  strong = false,
  top = 0,
}: {
  text: string;
  strong?: boolean;
  top?: number;
}) {
  const theme = useTheme();
  return (
    <Text
      size={15.5}
      weight={strong ? 600 : 400}
      lh={1.5}
      color={strong ? theme.colors.ink : theme.colors.ink2}
      style={{ marginTop: top }}
    >
      {text}
    </Text>
  );
}

/**
 * A bottom sheet of a household tab: its picture and Close, the title and the line under it, what it holds, then its
 * buttons. A preview's sheet has only Done: nothing in it is saved.
 */
export function HouseholdSheet({
  visible,
  icon,
  title,
  sub,
  close,
  onClose,
  children,
  actions,
}: {
  visible: boolean;
  icon: LucideIcon;
  title: string;
  sub?: string | null;
  close: string;
  onClose: () => void;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <Sheet visible={visible} onClose={onClose} label={title} closeLabel={close} maxHeight="90%">
      <Frame icon={icon} title={title} sub={sub ?? null} close={close} onClose={onClose}>
        {children}
        {actions ? <PilotActions top={24}>{actions}</PilotActions> : null}
      </Frame>
    </Sheet>
  );
}

/** The sheet to draw: the open one, or the last one while it slides away. */
export function useShownSheet<T>(sheet: T | null): T | null {
  const last = useRef(sheet);
  if (sheet !== null) last.current = sheet;
  return sheet ?? last.current;
}

export { announce, PilotActions as HouseholdActions, PilotButton as HouseholdButton };
