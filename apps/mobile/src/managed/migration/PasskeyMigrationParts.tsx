/**
 * Shared UI pieces for mobile Guided Passkey Setup (`PasskeyMigrationScreen.tsx`): Dusty tip bubble, cards, pills,
 * footer buttons, choice chips, and the native confirmation sheet naming every passkey before removal.
 */
import type { FaceState } from '@whombat/avatars';
import type { unifiedWords } from '@whombat/client/unified';
import { type ReactNode, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { WhombatAvatar } from '../../avatars/Avatars';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import { ArrowRight, type LucideIcon, Trash } from '../../ui/icons';
import { Sheet } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import type { MigrationConfirmAction, MobilePasskeyMigrationController } from './types';

type MigrationWords = ReturnType<typeof unifiedWords>['migration'];
type Controller = MobilePasskeyMigrationController;

/** Dusty beside his bubble, inside the step's column. Decorative: the bubble says it. */
export function DustyTip({ tip }: { tip: { text: string; face: FaceState } }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 10 }}>
      <WhombatAvatar size={44} state={tip.face} />
      <View
        style={{
          flex: 1,
          paddingVertical: 10,
          paddingHorizontal: 14,
          borderRadius: 16,
          borderBottomLeftRadius: 6,
          backgroundColor: theme.colors.sf2,
        }}
      >
        <Text size={13.5} lh={1.45} color={theme.colors.ink2} testID="migration-dusty-tip">
          {tip.text}
        </Text>
      </View>
    </View>
  );
}

/** A card with an icon, a heading and an optional badge on the right (Step 4's Keep / Safe / Hold). */
export function Panel({
  icon: Icon,
  tone = 'plain',
  title,
  badge,
  testID,
  children,
}: {
  icon: LucideIcon;
  tone?: 'plain' | 'ok' | 'warn' | 'bad';
  title: string;
  badge?: ReactNode;
  testID?: string;
  children?: ReactNode;
}) {
  const theme = useTheme();
  const col = theme.colors;
  const accent = tone === 'ok' ? col.ok : tone === 'warn' ? col.warn : tone === 'bad' ? col.bad : col.ink2;
  const glyph =
    tone === 'ok' ? col.okText : tone === 'warn' ? col.warnText : tone === 'bad' ? col.bad : col.ink2;
  return (
    <View
      testID={testID}
      style={{
        padding: 16,
        gap: 12,
        borderRadius: 18,
        borderWidth: 1,
        borderColor: tone === 'plain' ? col.line : tint(accent, 0.35),
        backgroundColor: col.sf,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 11,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: tone === 'plain' ? col.sf2 : tint(accent, 0.14),
          }}
        >
          <Icon size={18} color={glyph} strokeWidth={2} />
        </View>
        <Text size={16} weight={600} lh={1.3} accessibilityRole="header" style={{ flex: 1 }}>
          {title}
        </Text>
        {badge}
      </View>
      {children}
    </View>
  );
}

/** A small rounded word: a status, a badge, a count. */
export function Pill({
  label,
  tone,
  icon: Icon,
  testID,
}: {
  label: string;
  tone: 'ok' | 'act' | 'calm';
  icon?: LucideIcon | null;
  testID?: string;
}) {
  const theme = useTheme();
  const col = theme.colors;
  const fg = tone === 'ok' ? col.okText : tone === 'act' ? col.warnText : col.mut;
  const bg = tone === 'ok' ? tint(col.ok, 0.13) : tone === 'act' ? tint(col.warn, 0.14) : col.sf2;
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        alignSelf: 'flex-start',
        paddingVertical: 3,
        paddingHorizontal: 9,
        borderRadius: 999,
        backgroundColor: bg,
      }}
    >
      {Icon ? (
        <Icon size={12} color={fg} strokeWidth={2.2} />
      ) : (
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: fg }} />
      )}
      <Text size={12} weight={500} color={fg} lh={1.3} style={{ flexShrink: 1 }}>
        {label}
      </Text>
    </View>
  );
}

/** The step's buttons at its foot: the way on first, full width; the quiet way back under it. */
export function Footer({ children }: { children: ReactNode }) {
  return <View style={{ gap: 8, paddingTop: 4 }}>{children}</View>;
}

/** A small outlined choice under a Whombat (6 letters, another device, recovery kit): 44dp, wraps on narrow phones. */
export function ChoiceChip({
  label,
  icon: Icon,
  onPress,
  disabled,
  busy,
  testID,
}: {
  label: string;
  icon: LucideIcon;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  testID: string;
}) {
  const theme = useTheme();
  const col = theme.colors;
  return (
    <Touchable
      onPress={onPress}
      disabled={disabled || busy}
      feedback="wash"
      ringRadius={12}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: !!busy }}
      testID={testID}
      style={{
        minHeight: 44,
        flexGrow: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 7,
        paddingHorizontal: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: col.line2,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      {busy ? (
        <ActivityIndicator color={col.ink} />
      ) : (
        <>
          <Icon size={15} color={col.ink2} strokeWidth={2} />
          <Text size={13.5} weight={500} numberOfLines={1}>
            {label}
          </Text>
        </>
      )}
    </Touchable>
  );
}

function confirmWords(m: MigrationWords, action: MigrationConfirmAction): { question: string; yes: string } {
  switch (action.kind) {
    case 'retire-box':
      return { question: m.boxRetireConfirm(action.names), yes: m.boxRetireOld };
    case 'retire-all':
      return { question: m.boxRetireConfirm(action.names), yes: m.boxesRetireAll };
    case 'remove-control':
      return { question: m.tidyRemoveControlConfirm(action.names), yes: m.tidyRemoveControlLegacy };
  }
}

/** Removing older passkeys is asked first, in a native sheet that names every one of them. */
export function ConfirmSheet({ c, m, cancel }: { c: Controller; m: MigrationWords; cancel: string }) {
  const theme = useTheme();
  const col = theme.colors;
  const [busy, setBusy] = useState(false);
  const action = c.confirmAction;
  // Keep the last words while the sheet slides away, so it never goes blank on the way down.
  const last = useRef<{ question: string; yes: string; names: readonly string[] } | null>(null);
  if (action) last.current = { ...confirmWords(m, action), names: action.names };
  const shown = last.current;
  const close = () => {
    if (busy) return;
    c.confirmCancel();
  };
  const yes = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await c.confirmProceed();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      visible={action !== null}
      onClose={close}
      label={shown?.question ?? ''}
      surface="sf"
      maxHeight="70%"
    >
      <View
        testID="migration-confirm-sheet"
        style={{ paddingHorizontal: 20, paddingTop: 6, paddingBottom: 12, gap: 14 }}
      >
        <View
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: tint(col.bad, 0.12),
          }}
        >
          <Trash size={20} color={col.bad} strokeWidth={2} />
        </View>
        <Text size={15.5} lh={1.5} color={col.ink} testID="migration-confirm-question">
          {shown?.question ?? ''}
        </Text>
        {shown && shown.names.length > 0 ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }} accessibilityElementsHidden>
            {shown.names.map((name) => (
              <View
                key={name}
                style={{
                  paddingVertical: 3,
                  paddingHorizontal: 9,
                  borderRadius: 8,
                  backgroundColor: col.sf2,
                }}
              >
                <Text size={12.5} weight={500} mono color={col.ink2}>
                  {name}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        <View style={{ gap: 8, marginTop: 4 }}>
          <Touchable
            onPress={() => void yes()}
            disabled={busy}
            feedback="fade"
            ringRadius={14}
            accessibilityRole="button"
            accessibilityLabel={shown?.yes ?? ''}
            accessibilityState={{ busy }}
            testID="migration-confirm-yes"
            style={{
              minHeight: 52,
              borderRadius: 14,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              paddingHorizontal: 14,
              backgroundColor: col.bad,
            }}
          >
            {busy ? (
              <ActivityIndicator color={col.sf} />
            ) : (
              <>
                <Trash size={17} color={col.sf} strokeWidth={2} />
                <Text size={16} weight={600} color={col.sf} numberOfLines={1}>
                  {shown?.yes ?? ''}
                </Text>
              </>
            )}
          </Touchable>
          <QuietButton label={cancel} onPress={close} testID="migration-confirm-cancel" disabled={busy} />
        </View>
      </View>
    </Sheet>
  );
}

/** The step's way on: 52dp, filled, its icon or arrow beside the word. */
export function PrimaryButton({
  label,
  onPress,
  testID,
  icon: Icon,
  arrow = false,
  busy = false,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  testID: string;
  icon?: LucideIcon;
  arrow?: boolean;
  busy?: boolean;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const col = theme.colors;
  return (
    <Touchable
      onPress={onPress}
      disabled={disabled || busy}
      feedback="fade"
      ringRadius={14}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled: disabled || busy }}
      testID={testID}
      style={{
        minHeight: 52,
        borderRadius: 14,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingHorizontal: 16,
        backgroundColor: col.btn,
        opacity: disabled && !busy ? 0.45 : 1,
      }}
    >
      {busy ? <ActivityIndicator color={col.btnfg} /> : null}
      {!busy && Icon ? <Icon size={18} color={col.btnfg} strokeWidth={2} /> : null}
      <Text
        size={16}
        weight={600}
        color={col.btnfg}
        lh={1.3}
        style={{ textAlign: 'center', flexShrink: 1, paddingVertical: 8 }}
      >
        {label}
      </Text>
      {arrow && !busy ? <ArrowRight size={17} color={col.btnfg} strokeWidth={2} /> : null}
    </Touchable>
  );
}

/** An outlined button: one Whombat's own step, or a second way. */
export function SecondaryButton({
  label,
  onPress,
  testID,
  icon: Icon,
  busy = false,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  testID: string;
  icon?: LucideIcon;
  busy?: boolean;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const col = theme.colors;
  return (
    <Touchable
      onPress={onPress}
      disabled={disabled || busy}
      feedback="wash"
      ringRadius={12}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled: disabled || busy }}
      testID={testID}
      style={{
        minHeight: 46,
        borderRadius: 12,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingHorizontal: 14,
        borderWidth: 1,
        borderColor: col.line2,
        opacity: disabled && !busy ? 0.45 : 1,
      }}
    >
      {busy ? (
        <ActivityIndicator color={col.ink} />
      ) : Icon ? (
        <Icon size={16} color={col.ink2} strokeWidth={2} />
      ) : null}
      <Text
        size={14.5}
        weight={500}
        lh={1.3}
        style={{ textAlign: 'center', flexShrink: 1, paddingVertical: 6 }}
      >
        {label}
      </Text>
    </Touchable>
  );
}

/** The quiet way back: no border, muted. */
export function QuietButton({
  label,
  onPress,
  testID,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  testID: string;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      disabled={disabled}
      feedback="wash"
      ringRadius={14}
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={testID}
      style={{
        minHeight: 48,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 14,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text size={15} weight={500} color={theme.colors.mut} style={{ textAlign: 'center' }}>
        {label}
      </Text>
    </Touchable>
  );
}
