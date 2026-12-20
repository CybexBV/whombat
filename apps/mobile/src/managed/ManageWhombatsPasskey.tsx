/**
 * Passkey card, native Unlock sheet, and shared row button for Your Whombats (`ManageWhombatsScreen.tsx`):
 * - `PasskeyCard`: calm migration prompt or “Open all with your passkey” bar above the Whombats list.
 * - `UnlockSheet`: native bottom sheet for a locked Whombat or Home box (passkey first, guided setup, and for a
 *   Whombat: 6 letters on its screen, approval on another device, or recovery kit).
 */
import type { HomeRow } from '@whombat/client/managed';
import { unifiedWords } from '@whombat/client/unified';
import { type ReactNode, useRef } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import {
  ArrowRight,
  ChevronRight,
  KeyRound,
  LifeBuoy,
  type LucideIcon,
  Monitor,
  Smartphone,
} from '../ui/icons';
import { Sheet, useAfterSheet } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import type { PhoneRowView } from './manageWhombats';
import { ErrorLine } from './ui';

/**
 * A row's button: 44dp, radius 10; filled for the first row's Open and for Save, outlined otherwise, and without a
 * border for Cancel (`quiet`). `arrow`: Open's arrow after its word.
 */
export function RowButton({
  label,
  spoken,
  onPress,
  primary = false,
  quiet = false,
  grow = false,
  arrow = false,
  busy = false,
  icon: Icon,
  testID,
  disabled = false,
  tall = false,
}: {
  label: string;
  spoken?: string;
  onPress: () => void;
  primary?: boolean;
  quiet?: boolean;
  grow?: boolean;
  arrow?: boolean;
  busy?: boolean;
  /** A small icon before the word (Unlock's key). */
  icon?: LucideIcon;
  testID?: string;
  disabled?: boolean;
  /** 52dp, as a sheet's own buttons. */
  tall?: boolean;
}) {
  const theme = useTheme();
  const color = primary ? theme.colors.btnfg : quiet ? theme.colors.mut : theme.colors.ink;
  return (
    <Touchable
      onPress={onPress}
      disabled={busy || disabled}
      feedback={primary ? 'fade' : 'wash'}
      ringRadius={tall ? 14 : 10}
      accessibilityRole="button"
      accessibilityLabel={spoken ?? label}
      accessibilityState={{ busy }}
      testID={testID}
      style={{
        minHeight: tall ? 52 : 44,
        opacity: disabled && !busy ? 0.45 : 1,
        ...(grow ? { flex: 1 } : null),
        flexDirection: 'row',
        gap: 7,
        paddingHorizontal: 14,
        borderRadius: tall ? 14 : 10,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: primary ? theme.colors.btn : 'transparent',
        borderWidth: primary || quiet ? 0 : 1,
        borderColor: theme.colors.line2,
      }}
    >
      {busy ? (
        <ActivityIndicator color={color} />
      ) : (
        <>
          {Icon ? <Icon size={15} color={color} strokeWidth={2} /> : null}
          <Text size={13.5} weight={primary ? 600 : 500} color={color} numberOfLines={1}>
            {label}
          </Text>
          {arrow ? <ArrowRight size={15} color={color} strokeWidth={2} /> : null}
        </>
      )}
    </Touchable>
  );
}

/**
 * Above the Whombats: while older passkeys are still in use (or there is none yet), a calm card that starts the guided
 * passkey setup, with “Unlock with your passkey” beside it; otherwise, while some Whombat is still locked on this
 * phone, a quiet bar that opens them all with the one passkey.
 */
export function PasskeyCard({
  needsMigration,
  firstPasskey,
  onMigrate,
  openAll,
}: {
  needsMigration: boolean;
  firstPasskey: boolean;
  onMigrate?: () => void;
  openAll?: { busy: boolean; error: string | null; run: () => void };
}) {
  const theme = useTheme();
  const col = theme.colors;
  const { rawLocale } = useI18n();
  const words = unifiedWords(rawLocale);
  const s = words.signIn;
  const emblem = (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 40,
        height: 40,
        borderRadius: 20,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: tint(col.brand, 0.14),
      }}
    >
      <KeyRound size={19} color={col.brand} strokeWidth={2} />
    </View>
  );
  if (needsMigration && onMigrate) {
    const b = words.passkeyBanner;
    const title = firstPasskey ? b.setupTitle : s.migrateBannerTitle;
    const body = firstPasskey ? b.setupBody : s.migrateBannerBodyPhone;
    const action = firstPasskey ? b.setupAction : s.migrateBannerAction;
    return (
      <View
        testID="home-migrate-banner"
        accessibilityLiveRegion="polite"
        style={{
          padding: 16,
          gap: 14,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: tint(col.brand, 0.32),
          backgroundColor: col.sf,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}>
          {emblem}
          <View style={{ flex: 1, gap: 3 }}>
            <Text size={16} weight={600} lh={1.3} accessibilityRole="header">
              {title}
            </Text>
            <Text size={14} lh={1.45} color={col.ink2}>
              {body}
            </Text>
          </View>
        </View>
        <ErrorLine text={openAll?.error} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <RowButton label={action} primary grow arrow onPress={onMigrate} testID="home-migrate-start" />
          {openAll ? (
            <RowButton
              label={openAll.busy ? s.openAllBusy : s.unlockWithPasskey}
              icon={KeyRound}
              grow
              busy={openAll.busy}
              onPress={openAll.run}
              testID="home-migrate-unlock"
            />
          ) : null}
        </View>
      </View>
    );
  }
  if (!openAll) return null;
  return (
    <View
      testID="home-open-all-passkey"
      style={{
        padding: 14,
        gap: 12,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: col.line,
        backgroundColor: col.sf,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        {emblem}
        <Text size={14} lh={1.45} color={col.ink2} style={{ flex: 1 }}>
          {s.openAllHintPhone}
        </Text>
      </View>
      <ErrorLine text={openAll.error} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <RowButton
          label={openAll.busy ? s.openAllBusy : s.openAllPasskey}
          icon={KeyRound}
          primary
          grow
          busy={openAll.busy}
          onPress={openAll.run}
          testID="home-open-all-btn"
        />
        {onMigrate ? (
          <RowButton label={s.migrateLinkShort} quiet onPress={onMigrate} testID="home-migrate-link" />
        ) : null}
      </View>
    </View>
  );
}

/**
 * Unlock, in a sheet over the page: the one passkey first, the guided switch after it, and for a Whombat the other ways
 * in (6 letters on its screen, another device, a recovery kit). Closes by itself once the passkey let this phone in.
 */
export function UnlockSheet({
  row,
  view,
  renderMark,
  onClose,
  openAll,
  onMigrate,
  onUnlockBox,
}: {
  row: HomeRow | null;
  view: PhoneRowView | null;
  renderMark: (row: HomeRow, view: PhoneRowView) => ReactNode;
  onClose: () => void;
  openAll?: { busy: boolean; error: string | null; run: () => void };
  onMigrate?: () => void;
  onUnlockBox?: (row: HomeRow, way: 'screen' | 'pair' | 'recover') => void;
}) {
  const theme = useTheme();
  const col = theme.colors;
  const { rawLocale } = useI18n();
  const s = unifiedWords(rawLocale).signIn;
  const after = useAfterSheet();
  // The last row and its look stay while the sheet slides away, so it never goes blank on the way down.
  const shown = useRef<{ row: HomeRow; view: PhoneRowView } | null>(null);
  if (row && view) shown.current = { row, view };
  const busy = openAll?.busy === true;
  const error = openAll?.error ?? null;
  const leave = (then: () => void) => {
    onClose();
    after.later(then);
  };
  const current = shown.current;
  const title = current ? s.unlockSheetTitle(current.view.label) : '';
  const ways: { id: 'screen' | 'pair' | 'recover'; label: string; icon: LucideIcon; testID: string }[] = [
    { id: 'screen', label: s.unlockWithScreen, icon: Monitor, testID: 'unlock-screen-btn' },
    { id: 'pair', label: s.unlockWithPair, icon: Smartphone, testID: 'unlock-pair-btn' },
    { id: 'recover', label: s.unlockWithKit, icon: LifeBuoy, testID: 'unlock-kit-btn' },
  ];
  return (
    <Sheet
      visible={row !== null}
      onClose={onClose}
      onDismissed={after.onDismissed}
      label={title}
      closeLabel={s.unlockClose}
      surface="sf"
      maxHeight="85%"
    >
      {current ? (
        <View
          testID="home-unlock-sheet"
          style={{ paddingHorizontal: 20, paddingTop: 6, paddingBottom: 14, gap: 16 }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}>
            {renderMark(current.row, current.view)}
            <View style={{ flex: 1, gap: 4 }}>
              <Text size={19} weight={700} lh={1.25} accessibilityRole="header">
                {title}
              </Text>
              <Text size={14} lh={1.45} color={col.ink2}>
                {s.unlockSheetSubPhone}
              </Text>
            </View>
          </View>
          <ErrorLine text={error} />
          <View style={{ gap: 8 }}>
            {openAll ? (
              <RowButton
                label={busy ? s.unlockBusy : s.unlockWithPasskey}
                icon={KeyRound}
                primary
                tall
                busy={busy}
                onPress={openAll.run}
                testID="unlock-passkey-btn"
              />
            ) : null}
            {onMigrate ? (
              <RowButton
                label={s.unlockRunWizard}
                tall
                disabled={busy}
                onPress={() => leave(onMigrate)}
                testID="unlock-migrate-btn"
              />
            ) : null}
          </View>
          {current.row.kind !== 'homebox' && onUnlockBox ? (
            <View
              style={{
                borderRadius: 16,
                borderWidth: 1,
                borderColor: col.line,
                backgroundColor: col.bg,
                overflow: 'hidden',
              }}
            >
              {ways.map((way, i) => (
                <Touchable
                  key={way.id}
                  onPress={() => {
                    const r = current.row;
                    leave(() => onUnlockBox(r, way.id));
                  }}
                  disabled={busy}
                  feedback="wash"
                  accessibilityRole="button"
                  accessibilityLabel={way.label}
                  testID={way.testID}
                  style={{
                    minHeight: 52,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    paddingHorizontal: 14,
                    borderTopWidth: i === 0 ? 0 : 1,
                    borderTopColor: col.line,
                    opacity: busy ? 0.45 : 1,
                  }}
                >
                  <View
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 10,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: col.sf2,
                    }}
                  >
                    <way.icon size={16} color={col.ink2} strokeWidth={2} />
                  </View>
                  <Text size={15} weight={500} style={{ flex: 1 }}>
                    {way.label}
                  </Text>
                  <ChevronRight size={17} color={col.mut} strokeWidth={2} />
                </Touchable>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </Sheet>
  );
}
