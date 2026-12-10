/**
 * The move to one passkey, as one calm card in a Whombat's notice slot on the phone (above the screen, where the older
 * passkey nudge sits). It shows for the Whombat's person while this Whombat or the account still has older passkeys
 * (“switch”), the one passkey is here but older ones or a backup check remain (“finish”), or there is no passkey at all
 * yet (“setup”). Gone by itself once everything is on one passkey; never for an invited member. “Later” hides it for
 * this run of the app, across the account. While it shows, or is still checking, the older passkey nudges wait, so two
 * never stack or flash.
 */
import {
  type ControlApi,
  type PasskeyBannerMode,
  passkeyBannerMode,
  type YourKeyHint,
} from '@whombat/client/managed';
import { type ApplianceSession, sessionOps } from '@whombat/client/session';
import { unifiedWords } from '@whombat/client/unified';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import { ArrowRight, KeyRound } from '../ui/icons';
import { Touchable } from '../ui/Touchable';
import { PASSKEYS } from './passkeyEnv';

/** The modes the phone shows: it is always inside the one app, never on a Whombat's older own address. */
export type MobilePasskeyBannerMode = Extract<PasskeyBannerMode, 'switch' | 'finish' | 'setup'>;

/** A hung check never keeps the older nudges waiting longer than this. */
const BANNER_CHECK_TIMEOUT_MS = 10_000;
/** Coming back to the app reads again, at most this often. */
const FOREGROUND_RECHECK_MIN_MS = 60_000;

/** “Later”, for this run of the app: the move to one passkey is the whole account's, so it is kept account-wide. */
const laterThisRun = new Set<string>();
const laterKey = (mode: MobilePasskeyBannerMode) => `account|${mode}`;

export interface MobilePasskeyBannerState {
  /** The card to show now; null while checking, when done, or after “Later”. */
  mode: MobilePasskeyBannerMode | null;
  /** Still reading. */
  checking: boolean;
  /** The action is working. */
  busy: boolean;
  onAction: () => void;
  onLater: () => void;
  /** True while checking, while the card applies (even after “Later”): the older passkey nudges stay away then. */
  suppressOlderNudges: boolean;
}

function accountOf(session: ApplianceSession): string | null {
  const s = session.state();
  return s.status === 'open' ? (s.info.account?.id ?? null) : null;
}

function asPhoneMode(mode: PasskeyBannerMode | null): MobilePasskeyBannerMode | null {
  return mode === 'switch' || mode === 'finish' || mode === 'setup' ? mode : null;
}

/**
 * Reads this Whombat's own passkeys, its backups and the account's one-passkey facts, and decides the card with the
 * shared `passkeyBannerMode`. Null when it doesn't apply here at all (the session isn't open, an invited member, no
 * control behind this Whombat, or a phone without passkeys).
 */
export function useMobilePasskeyMigrationBanner({
  session,
  control,
  appliancePeerId,
  protocolMinor,
  member,
  open,
  onMigrate,
}: {
  session: ApplianceSession;
  /** Null on a community box: its passkeys don't go through control. */
  control: ControlApi | null | undefined;
  appliancePeerId: string | null;
  protocolMinor: number | null;
  member: boolean;
  /** The session is open. */
  open: boolean;
  /** Opens the guided passkey setup. */
  onMigrate: () => void | Promise<void>;
}): MobilePasskeyBannerState | null {
  const skip = !open || member || !control || !PASSKEYS;
  // The mode is tagged with the session it was read for, so switching Whombats never shows the previous one's card
  // and flips `checking` on at once.
  const [checked, setChecked] = useState<{
    session: ApplianceSession;
    mode: PasskeyBannerMode | null;
  } | null>(null);
  const [look, setLook] = useState(0);
  const [, setLaterTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const lastCheckAt = useRef(0);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Coming back to the app reads again (throttled), so a switch finished elsewhere hides the card.
  useEffect(() => {
    if (skip) return;
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      if (Date.now() - lastCheckAt.current < FOREGROUND_RECHECK_MIN_MS) return;
      setLook((n) => n + 1);
    });
    return () => sub.remove();
  }, [skip]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `look` only reads again.
  useEffect(() => {
    if (skip || !control) {
      setChecked(null);
      return;
    }
    let live = true;
    // A check that hangs settles as “nothing to show”, so the older nudges aren't held back for ever.
    const timeout = setTimeout(() => {
      if (!live) return;
      live = false;
      setChecked((prev) => (prev && prev.session === session ? prev : { session, mode: null }));
    }, BANNER_CHECK_TIMEOUT_MS);
    void (async () => {
      const [list, backup, yourKey, controlPasskeys, kitEnvelopes] = await Promise.all([
        sessionOps.passkeysList(session).catch(() => null),
        sessionOps.backupStatus(session).catch(() => null),
        control.yourKey
          ? control.yourKey().then(
              (k): YourKeyHint | null => k ?? null,
              () => undefined,
            )
          : Promise.resolve(undefined),
        control.passkeys().catch(() => null),
        control.kitEnvelopes().catch(() => null),
      ]);
      if (!live) return;
      live = false;
      clearTimeout(timeout);
      lastCheckAt.current = Date.now();
      const me = accountOf(session);
      const mine = list ? list.passkeys.filter((p) => !me || p.accountId === me) : null;
      const mode = passkeyBannerMode({
        place: 'unified',
        member,
        mine,
        backup,
        yourKey,
        controlPasskeys,
        kitEnvelopes,
        peerId: appliancePeerId,
        protocolMinor,
      });
      setChecked({ session, mode });
    })();
    return () => {
      live = false;
      clearTimeout(timeout);
    };
  }, [skip, session, control, member, appliancePeerId, protocolMinor, look]);

  const onAction = useCallback(() => {
    if (busy) return;
    const done = onMigrate();
    if (!done) return;
    setBusy(true);
    void Promise.resolve(done).finally(() => {
      if (alive.current) setBusy(false);
    });
  }, [busy, onMigrate]);

  const current = checked && checked.session === session ? asPhoneMode(checked.mode) : undefined;
  const onLater = useCallback(() => {
    if (!current) return;
    laterThisRun.add(laterKey(current));
    setLaterTick((n) => n + 1);
  }, [current]);

  if (skip) return null;
  const checking = current === undefined;
  const mode = current ?? null;
  const dismissed = mode !== null && laterThisRun.has(laterKey(mode));
  return {
    mode: dismissed ? null : mode,
    checking,
    busy,
    onAction,
    onLater,
    suppressOlderNudges: checking || mode !== null || dismissed,
  };
}

/** The card itself: a key, its title and line, the way on and “Later”, each 44dp. Nothing when there is no mode. */
export function MobilePasskeyMigrationBanner({
  mode,
  busy = false,
  onAction,
  onLater,
}: {
  mode: MobilePasskeyBannerMode | null;
  busy?: boolean;
  onAction: () => void;
  onLater: () => void;
}) {
  const theme = useTheme();
  const col = theme.colors;
  const { rawLocale } = useI18n();
  if (!mode) return null;
  const W = unifiedWords(rawLocale).passkeyBanner;
  const words: Record<MobilePasskeyBannerMode, { title: string; body: string; action: string }> = {
    switch: { title: W.switchTitle, body: W.switchBody, action: W.switchAction },
    finish: { title: W.finishTitle, body: W.finishBody, action: W.finishAction },
    setup: { title: W.setupTitle, body: W.setupBody, action: W.setupAction },
  };
  const w = words[mode];
  return (
    <View
      testID="passkey-migration-banner"
      accessibilityLiveRegion="polite"
      style={{
        marginTop: 4,
        marginHorizontal: 12,
        paddingLeft: 14,
        paddingRight: 4,
        paddingTop: 12,
        paddingBottom: 4,
        gap: 6,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: col.line2,
        backgroundColor: col.sf,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingRight: 10 }}>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            width: 32,
            height: 32,
            borderRadius: 16,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: tint(col.brand, 0.14),
          }}
        >
          <KeyRound size={16} color={col.brand} strokeWidth={2} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text size={14.5} weight={600} lh={1.3} accessibilityRole="header">
            {w.title}
          </Text>
          <Text size={13.5} lh={1.4} color={col.ink2}>
            {w.body}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, justifyContent: 'flex-end' }}>
        <Touchable
          onPress={onAction}
          disabled={busy}
          feedback="wash"
          ringRadius={12}
          accessibilityRole="button"
          accessibilityLabel={w.action}
          accessibilityState={{ busy }}
          testID="passkey-migration-banner-action"
          style={{
            minHeight: 44,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 7,
            paddingHorizontal: 14,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: col.line2,
          }}
        >
          {busy ? (
            <ActivityIndicator color={col.ink} />
          ) : (
            <>
              <Text size={14.5} weight={600} numberOfLines={1}>
                {w.action}
              </Text>
              <ArrowRight size={15} color={col.ink} strokeWidth={2} />
            </>
          )}
        </Touchable>
        <Touchable
          onPress={onLater}
          disabled={busy}
          feedback="wash"
          ringRadius={12}
          accessibilityRole="button"
          accessibilityLabel={W.later}
          testID="passkey-migration-banner-later"
          style={{
            minHeight: 44,
            alignItems: 'center',
            justifyContent: 'center',
            paddingHorizontal: 14,
            borderRadius: 12,
          }}
        >
          <Text size={14.5} weight={500} color={col.mut}>
            {W.later}
          </Text>
        </Touchable>
      </View>
    </View>
  );
}
