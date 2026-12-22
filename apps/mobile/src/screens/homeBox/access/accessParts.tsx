/**
 * What the phone's cards of a gate, garage door or lock share (Home API 2.55): the Home box they are read from, their
 * mark, the buttons and the confirmation. An opening is confirmed in a sheet, or held where the owner chose that for at
 * home; a tap or a screen reader gets the sheet instead of the hold. Nothing moves on the screen before Home says so.
 */
import {
  ACCESS_HOLD_MS,
  type AccessAction,
  type AccessButtonView,
  type AccessCardView,
  type AccessIcon,
  type AccessMarkTone,
  homeAccessSpoken,
  homeAccessWords,
  homeRoomWords,
} from '@whombat/client/home-box-app';
import type { HomeAccessPlace, HomeDoor, HomeDoorConfirm } from '@whombat/client/home-box-app/react';
import { useMemo, useRef, useState } from 'react';
import { Animated, Easing, View } from 'react-native';
import { type HomeBoxHere, useHomeBoxScope } from '../../../homeBoxApp/here';
import { useI18n } from '../../../i18n';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { tint } from '../../../ui/glanceColors';
import { haptic } from '../../../ui/haptics';
import { Fence, Lock, LockOpen, type LucideIcon, TriangleAlert, Warehouse } from '../../../ui/icons';
import { Sheet } from '../../../ui/sheet';
import { Touchable } from '../../../ui/Touchable';
import { Frame } from '../RoomPilotSheets';
import { PilotActions, PilotButton } from '../roomPilotParts';

export const ACCESS_ICONS: Record<AccessIcon, LucideIcon> = {
  gate: Fence,
  garage: Warehouse,
  lock: Lock,
  lockOpen: LockOpen,
};

const versionOf = (here: HomeBoxHere | null) =>
  (here?.state.phase === 'open' ? here.state.api : here?.version) ?? null;

/** Where the doors are read from, in the app's language; `spoken` false below 2.55 and outside a Home box. */
export function useAccessPlace(given?: HomeBoxHere | null): HomeAccessPlace {
  const scope = useHomeBoxScope();
  const here = given ?? scope;
  const { rawLocale } = useI18n();
  return useMemo(
    () => ({
      app: here?.app ?? null,
      connected: here?.state.phase === 'open',
      spoken: homeAccessSpoken(versionOf(here)),
      owner: here?.role === 'owner',
      o: { locale: rawLocale },
    }),
    [here, rawLocale],
  );
}

/** Closed is calm, open amber, a problem red; unknown is an outline without a colour, so nobody takes it for closed. */
export function AccessMark({
  view,
  size = 40,
}: {
  view: { icon: AccessIcon; tone: AccessMarkTone };
  size?: number;
}) {
  const { colors } = useTheme();
  const Icon = ACCESS_ICONS[view.icon];
  const tone = {
    calm: { fill: tint(colors.ok, 0.14), ink: colors.okText },
    open: { fill: tint(colors.warn, 0.18), ink: colors.warnText },
    bad: { fill: tint(colors.bad, 0.14), ink: colors.bad },
    unknown: { fill: 'transparent', ink: colors.mut },
    none: { fill: colors.sf2, ink: colors.ink2 },
  }[view.tone];
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.3),
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: tone.fill,
        borderWidth: view.tone === 'unknown' ? 1.5 : 0,
        borderStyle: 'dashed',
        borderColor: colors.line2,
      }}
    >
      <Icon size={Math.round(size / 2)} color={tone.ink} strokeWidth={1.75} />
    </View>
  );
}

export function useToneColor() {
  const { colors } = useTheme();
  return (tone: AccessCardView['tone'] | 'plain' | 'warn') =>
    tone === 'bad'
      ? colors.bad
      : tone === 'open' || tone === 'warn'
        ? colors.warnText
        : tone === 'unknown'
          ? colors.ink2
          : null;
}

/**
 * Held for a moment while a bar fills. A short tap, a keyboard or a screen reader asks first instead, so nobody has to
 * hold and nothing opens by a touch.
 */
function HoldButton({
  button,
  disabled,
  wide,
  onHeld,
  onAsk,
}: {
  button: AccessButtonView;
  disabled: boolean;
  wide: boolean;
  onHeld: () => void;
  onAsk: () => void;
}) {
  const theme = useTheme();
  const [filled] = useState(() => new Animated.Value(0));
  const running = useRef<Animated.CompositeAnimation | null>(null);
  const stop = () => {
    running.current?.stop();
    running.current = null;
    filled.setValue(0);
  };
  return (
    <Touchable
      accessibilityLabel={button.spoken}
      disabled={disabled}
      feedback="none"
      ringRadius={theme.radii.button}
      delayLongPress={ACCESS_HOLD_MS}
      testID={`access-act-${button.action}`}
      onPressIn={() => {
        stop();
        running.current = Animated.timing(filled, {
          toValue: 1,
          duration: ACCESS_HOLD_MS,
          easing: Easing.linear,
          useNativeDriver: false,
        });
        running.current.start();
      }}
      onPressOut={stop}
      onLongPress={() => {
        stop();
        haptic('success');
        onHeld();
      }}
      onPress={onAsk}
      style={{
        minHeight: wide ? 50 : 44,
        minWidth: 76,
        ...(wide ? { flexGrow: 1 } : null),
        paddingHorizontal: 16,
        borderRadius: theme.radii.button,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        backgroundColor: disabled ? theme.colors.sf2 : theme.colors.btn,
      }}
    >
      <Animated.View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: 0,
          bottom: 0,
          height: 5,
          backgroundColor: theme.colors.brand,
          width: filled.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }),
        }}
      />
      <Text size={14.5} weight={600} color={disabled ? theme.colors.mut : theme.colors.btnfg}>
        {button.label}
      </Text>
    </Touchable>
  );
}

export function AccessActions({
  door,
  onPress,
  wide = false,
}: {
  door: HomeDoor;
  onPress: (action: AccessAction, held?: boolean) => void;
  wide?: boolean;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeAccessWords(rawLocale);
  const { view, asking } = door;
  if (!view.buttons.length) return null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {view.buttons.map((b) => {
        const mine = asking === b.action;
        // Stop goes past a press that still waits for its answer.
        const disabled = b.why !== null || (asking !== null && b.action !== 'stop');
        if (b.hold)
          return (
            <HoldButton
              key={b.action}
              button={mine ? { ...b, label: w.line.sending } : b}
              disabled={disabled}
              wide={wide}
              onHeld={() => onPress(b.action, true)}
              onAsk={() => onPress(b.action)}
            />
          );
        const filled = b.primary && !disabled;
        return (
          <Touchable
            key={b.action}
            accessibilityLabel={mine ? w.line.sending : b.spoken}
            accessibilityState={{ disabled, busy: mine }}
            disabled={disabled}
            feedback={filled ? 'fade' : 'wash'}
            ringRadius={theme.radii.button}
            testID={`access-act-${b.action}`}
            onPress={() => onPress(b.action)}
            style={{
              minHeight: wide ? 50 : 44,
              minWidth: 76,
              ...(wide ? { flexGrow: 1 } : null),
              paddingHorizontal: 16,
              borderRadius: theme.radii.button,
              borderWidth: filled ? 0 : 1,
              borderColor: disabled ? theme.colors.line : theme.colors.line2,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: filled ? theme.colors.btn : 'transparent',
            }}
          >
            <Text
              size={14.5}
              weight={600}
              color={disabled ? theme.colors.mut : filled ? theme.colors.btnfg : theme.colors.ink}
            >
              {mine ? w.line.sending : b.label}
            </Text>
          </Touchable>
        );
      })}
    </View>
  );
}

/** Under the buttons: why some are grey, what the door stands on, and what came of the last press. */
export function AccessNotes({ door }: { door: HomeDoor }) {
  const theme = useTheme();
  const color = useToneColor();
  const { view, result } = door;
  return (
    <>
      {[...view.whys, ...(view.standing ? [view.standing] : [])].map((text) => (
        <Text key={text} size={13} lh={1.45} color={theme.colors.mut}>
          {text}
        </Text>
      ))}
      {result ? (
        <View
          accessibilityLiveRegion="polite"
          testID="access-result"
          style={{ flexDirection: 'row', gap: 7, alignItems: 'flex-start' }}
        >
          {result.tone === 'plain' ? null : (
            <TriangleAlert
              size={15}
              color={color(result.tone) ?? theme.colors.mut}
              strokeWidth={1.9}
              style={{ marginTop: 2 }}
            />
          )}
          <Text size={13} lh={1.45} color={color(result.tone) ?? theme.colors.mut} style={{ flex: 1 }}>
            {result.text}
          </Text>
        </View>
      ) : null}
    </>
  );
}

/** What will happen, in Home's words; only its button sends anything. */
export function AccessConfirm({ confirm }: { confirm: HomeDoorConfirm | null }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  // The last question stays drawn while the sheet slides away.
  const last = useRef(confirm);
  if (confirm) last.current = confirm;
  const shown = confirm ?? last.current;
  if (!shown) return null;
  const { view, busy, yes, cancel } = shown;
  const close = homeRoomWords(rawLocale).act.close;
  return (
    <Sheet
      visible={confirm !== null}
      onClose={cancel}
      label={view.title}
      closeLabel={close}
      dismissible={!busy}
      maxHeight="90%"
    >
      <Frame
        icon={view.action === 'unlock' ? LockOpen : ACCESS_ICONS[view.kind]}
        title={view.title}
        sub={view.rows.map(([label, value]) => `${label}: ${value}`).join(' · ')}
        close={close}
        onClose={cancel}
      >
        <View style={{ gap: 12, marginTop: 20 }} testID="access-confirm">
          {view.warnings.map((text) => (
            <View key={text} style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
              <TriangleAlert
                size={17}
                color={theme.colors.warnText}
                strokeWidth={1.9}
                style={{ marginTop: 3 }}
              />
              <Text size={15.5} lh={1.45} style={{ flex: 1 }}>
                {text}
              </Text>
            </View>
          ))}
        </View>
        <PilotActions top={24}>
          <PilotButton label={view.cancel} onPress={cancel} grow disabled={busy} />
          <PilotButton
            label={view.confirm}
            spoken={[view.spoken, ...view.warnings].join('. ')}
            kind="primary"
            grow
            busy={busy}
            disabled={busy || confirm === null}
            onPress={yes}
          />
        </PilotActions>
      </Frame>
    </Sheet>
  );
}
