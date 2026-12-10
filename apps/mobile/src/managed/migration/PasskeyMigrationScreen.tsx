/**
 * Guided passkey setup on the phone: the move to one passkey in four steps — what changes and why, the one key, each
 * Whombat brought over, and tidying the password manager — each told with a picture first, as the web's `/migrate`
 * does. A compact bar on top with the step and four tappable segments; the step scrolls under it. All live work is in
 * `useMobilePasskeyMigration`; this screen only shows its state and calls its actions, and asks first (a native sheet)
 * before anything older is removed.
 */
import type { FaceState } from '@whombat/avatars';
import type {
  CleanupDomainEntry,
  CleanupHoldDetail,
  CleanupHoldEntry,
  MigrationBoxPlan,
} from '@whombat/client/managed';
import { homeText } from '@whombat/client/managed';
import { unifiedWords } from '@whombat/client/unified';
import { BurrowAccent, BurrowPurpose, burrowAccentOf } from '@whombat/core';
import CloudOff from 'lucide-react-native/icons/cloud-off';
import Fingerprint from 'lucide-react-native/icons/fingerprint-pattern';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { HomeMark } from '../../homeBoxApp/parts';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import { Screen } from '../../ui/headers';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Info,
  KeyRound,
  LifeBuoy,
  Lock,
  type LucideIcon,
  Monitor,
  RefreshCw,
  Shield,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash,
  TriangleAlert,
  X,
} from '../../ui/icons';
import { KeyboardAvoidingView } from '../../ui/keyboard';
import { useBottomRoom } from '../../ui/screenBottom';
import { Touchable } from '../../ui/Touchable';
import { WhombatLogo } from '../../ui/WhombatLogo';
import { Mark } from '../../ui/whombatButton';
import type { MobileDirectEnrollIntent } from '../MobileDirectEnroll';
import { BeforeAfterDiagram, CompletionSeal, FourStageTrack, PasskeyWalletCard } from './MigrationVisuals';
import {
  ChoiceChip,
  ConfirmSheet,
  DustyTip,
  Footer,
  Panel,
  Pill,
  PrimaryButton,
  QuietButton,
  SecondaryButton,
} from './PasskeyMigrationParts';
import type { MigrationStep, MobilePasskeyMigrationController } from './types';

type Words = ReturnType<typeof unifiedWords>;
type MigrationWords = Words['migration'];
type Controller = MobilePasskeyMigrationController;

const STEPS: readonly MigrationStep[] = ['welcome', 'key', 'boxes', 'tidy'];
/** The widest the step's column gets on a tablet. */
const COLUMN = 640;

function stepTitle(m: MigrationWords, step: MigrationStep): string {
  switch (step) {
    case 'welcome':
      return m.stepWelcome;
    case 'key':
      return m.stepKey;
    case 'boxes':
      return m.stepBoxes;
    case 'tidy':
      return m.stepTidy;
  }
}

/** The colour a Whombat's mark is drawn in: its own pick, else its purpose's; none for something unknown. */
function accentOf(box: MigrationBoxPlan): BurrowAccent | null {
  const accent = BurrowAccent.safeParse(box.accent);
  const purpose = BurrowPurpose.safeParse(box.purpose);
  if (!accent.success && !purpose.success) return null;
  return burrowAccentOf({
    accent: accent.success ? accent.data : null,
    purpose: purpose.success ? purpose.data : null,
  });
}

function statusWords(m: MigrationWords, status: MigrationBoxPlan['status']): string {
  switch (status) {
    case 'done':
      return m.boxStatusDone;
    case 'locked':
      return m.boxStatusLockedPhone;
    case 'open':
      return m.boxStatusOpen;
    case 'backups_pending':
      return m.boxStatusBackups;
    case 'ready_to_retire':
      return m.boxStatusRetire;
    case 'offline':
      return m.boxStatusOffline;
    case 'needs_update':
      return m.boxStatusUpdate;
  }
}

/** Green when finished, amber when it waits on the person, quiet when it just waits. */
function statusTone(status: MigrationBoxPlan['status']): 'ok' | 'act' | 'calm' {
  if (status === 'done') return 'ok';
  if (status === 'offline' || status === 'needs_update') return 'calm';
  return 'act';
}

function holdDetailWords(m: MigrationWords, detail: CleanupHoldDetail): string {
  switch (detail.reason) {
    case 'box_offline':
      return m.tidyHoldOffline(detail.boxNames);
    case 'box_locked':
      return m.tidyHoldLocked(detail.boxNames);
    case 'backups_unverified':
      return m.tidyHoldBackups(detail.boxNames);
    case 'legacy_not_retired':
      return m.tidyHoldRetire(detail.boxNames);
    case 'needs_update':
      return m.tidyHoldUpdate(detail.boxNames);
    case 'retired_backup_kit':
      return m.tidyHoldRetiredKit(detail.boxNames);
    case 'invited_or_other_browser':
      return m.tidyHoldInvited;
  }
}

function holdWords(m: MigrationWords, entry: CleanupHoldEntry): string {
  if (entry.details && entry.details.length > 0)
    return entry.details.map((d) => holdDetailWords(m, d)).join(' · ');
  return holdDetailWords(m, { reason: entry.reason, boxNames: entry.boxNames });
}

function safeWords(m: MigrationWords, entry: CleanupDomainEntry): string {
  switch (entry.reason) {
    case 'whombat_app_legacy':
      return m.tidySafeItemLegacy;
    case 'box_subdomain':
      return m.tidySafeItemBox(entry.boxNames);
    case 'older_account_passkey':
      return m.tidySafeItemControl(entry.olderNames ?? []);
  }
}

const safeKey = (entry: CleanupDomainEntry) => `${entry.reason}:${entry.domain}`;

/** What Dusty says on each step, and how he looks saying it. */
function dustyTip(c: Controller, m: MigrationWords): { text: string; face: FaceState } {
  const { counts, cleanup } = c.summary;
  let tip: { text: string; face: FaceState };
  switch (c.step) {
    case 'welcome':
      tip = { text: m.dustyKey, face: 'welcome' };
      break;
    case 'key':
      tip = { text: m.dustyKey, face: 'listening' };
      break;
    case 'boxes':
      tip = c.busyAction
        ? { text: m.boxesProgress(counts.done, counts.total), face: 'working' }
        : counts.locked > 0
          ? { text: m.dustyBoxesLockedPhone, face: 'idle' }
          : { text: m.dustyBoxesReady, face: 'idle' };
      break;
    case 'tidy':
      tip =
        cleanup.keepForNow.length > 0 || counts.remaining > 0
          ? { text: m.dustyTidyHold, face: 'idle' }
          : { text: m.dustyTidyDonePhone, face: 'celebrate' };
      break;
  }
  // The banner above says what went wrong or what the phone asks; Dusty only looks the part.
  if (c.error) return { ...tip, face: 'sorry' };
  if (c.prompt) return { ...tip, face: 'needs' };
  return tip;
}

export function PasskeyMigrationScreen({
  controller: c,
  renderInlineEnroll,
}: {
  controller: Controller;
  renderInlineEnroll?: (
    intent: MobileDirectEnrollIntent,
    close: () => void,
    onEnrolled: (device: string) => void,
  ) => ReactNode;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t: tMobile } = useMobileT();
  const words = useMemo(() => unifiedWords(rawLocale), [rawLocale]);
  const m = words.migration;
  const bottomRoom = useBottomRoom();
  const scroll = useRef<ScrollView>(null);
  const stepIndex = Math.max(0, STEPS.indexOf(c.step));
  const { counts } = c.summary;

  // A new step starts at its top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on each step change only.
  useEffect(() => {
    scroll.current?.scrollTo?.({ y: 0, animated: false });
  }, [c.step]);

  if (c.inlineEnroll && renderInlineEnroll)
    return <>{renderInlineEnroll(c.inlineEnroll, c.closeInlineEnroll, c.onInlineEnrolled)}</>;

  const stepState = (step: MigrationStep, i: number): 'done' | 'current' | 'todo' => {
    if (i === stepIndex) return 'current';
    if (step === 'boxes' && counts.total > 0) return counts.remaining === 0 ? 'done' : 'todo';
    return i < stepIndex ? 'done' : 'todo';
  };
  const tip = dustyTip(c, m);
  const back = tMobile('screens2.common.back');

  return (
    <Screen>
      <KeyboardAvoidingView style={{ flex: 1 }}>
        <View testID="passkey-migration-screen" style={{ flex: 1 }}>
          {/* The compact bar: logo, step, close; then the four steps as segments. */}
          <View
            style={{
              paddingHorizontal: 12,
              paddingTop: 6,
              borderBottomWidth: 1,
              borderBottomColor: theme.colors.line,
              backgroundColor: theme.colors.bg,
            }}
          >
            <View style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ paddingLeft: 4 }}>
                <WhombatLogo variant="symbol" height={26} label="Whombat" />
              </View>
              <Text
                size={15}
                weight={600}
                numberOfLines={1}
                accessibilityRole="header"
                style={{ flex: 1 }}
                testID="migration-step-label"
              >
                <Text size={13} weight={500} mono color={theme.colors.mut}>
                  {`${stepIndex + 1}/${STEPS.length} · `}
                </Text>
                {stepTitle(m, c.step)}
              </Text>
              <Touchable
                onPress={c.exit}
                feedback="wash"
                ringRadius={22}
                accessibilityRole="button"
                accessibilityLabel={m.backToWhombats}
                testID="migration-exit"
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 22,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <X size={20} color={theme.colors.ink} strokeWidth={2} />
              </Touchable>
            </View>
            <View style={{ flexDirection: 'row', gap: 6 }} accessibilityRole="tablist">
              {STEPS.map((step, i) => {
                const state = stepState(step, i);
                return (
                  <Touchable
                    key={step}
                    onPress={() => c.setStep(step)}
                    feedback="none"
                    ringRadius={8}
                    accessibilityRole="tab"
                    accessibilityLabel={`${i + 1}/${STEPS.length} · ${stepTitle(m, step)}`}
                    accessibilityState={{ selected: state === 'current' }}
                    testID={`migration-tab-step-${step}`}
                    style={{ flex: 1, minHeight: 44, justifyContent: 'center' }}
                  >
                    <View
                      style={{
                        height: 5,
                        borderRadius: 3,
                        backgroundColor:
                          state === 'current'
                            ? theme.colors.btn
                            : state === 'done'
                              ? theme.colors.ok
                              : theme.colors.line2,
                      }}
                    />
                  </Touchable>
                );
              })}
            </View>
          </View>

          <ScrollView
            ref={scroll}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingBottom: 32 + bottomRoom }}
          >
            <View
              testID={`migration-step-${c.step}`}
              style={{
                width: '100%',
                maxWidth: COLUMN,
                alignSelf: 'center',
                paddingHorizontal: 18,
                paddingTop: 18,
                gap: 18,
              }}
            >
              <Banners c={c} dismiss={words.signIn.unlockClose} />
              <Intro c={c} m={m} />
              {c.step === 'welcome' ? <WelcomeStep c={c} m={m} /> : null}
              {c.step === 'key' ? <KeyStep c={c} m={m} tip={tip} back={back} /> : null}
              {c.step === 'boxes' ? <BoxesStep c={c} words={words} tip={tip} back={back} /> : null}
              {c.step === 'tidy' ? <TidyStep c={c} m={m} tip={tip} /> : null}
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
      <ConfirmSheet c={c} m={m} cancel={homeText(rawLocale).rename.cancel} />
    </Screen>
  );
}

/* ───────────────────────────── Shared pieces ───────────────────────────── */

function Intro({ c, m }: { c: Controller; m: MigrationWords }) {
  const theme = useTheme();
  const { summary } = c;
  let title: string;
  let sub: string;
  switch (c.step) {
    case 'welcome':
      title = m.welcomeTitle;
      sub = m.welcomeSubPhone;
      break;
    case 'key':
      title =
        summary.keyAction === 'reuse'
          ? m.keyTitleReuse
          : summary.keyAction === 'adopt'
            ? m.keyTitleAdopt
            : m.keyTitleCreate;
      sub =
        summary.keyAction === 'reuse'
          ? m.keySubReuse
          : summary.keyAction === 'adopt'
            ? m.keySubAdopt
            : m.keySubCreate;
      break;
    case 'boxes':
      title = m.boxesTitlePhone;
      sub = m.boxesSub;
      break;
    case 'tidy':
      title = m.tidyTitle;
      sub = summary.counts.remaining === 0 ? m.tidySubPhone : m.tidySubPending;
      break;
  }
  return (
    <View style={{ gap: 8 }}>
      <Text size={11} weight={500} mono tracking={0.05} color={theme.colors.mut}>
        {m.kicker}
      </Text>
      <Text
        size={26}
        weight={700}
        tracking={-0.02}
        lh={1.18}
        accessibilityRole="header"
        testID="migration-title"
      >
        {title}
      </Text>
      <Text size={15} lh={1.5} color={theme.colors.ink2}>
        {sub}
      </Text>
    </View>
  );
}

function Banners({ c, dismiss }: { c: Controller; dismiss: string }) {
  const theme = useTheme();
  const col = theme.colors;
  if (!c.error && !c.prompt && !c.notice) return null;
  return (
    <View style={{ gap: 10 }}>
      {c.error ? (
        <View
          testID="migration-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          style={bannerStyle(tint(col.bad, 0.08), tint(col.bad, 0.35))}
        >
          <TriangleAlert size={18} color={col.bad} strokeWidth={2} style={{ marginTop: 1 }} />
          <Text size={14} lh={1.45} color={col.ink} style={{ flex: 1, paddingVertical: 1 }}>
            {c.error}
          </Text>
          <Touchable
            onPress={c.clearError}
            feedback="wash"
            ringRadius={22}
            accessibilityRole="button"
            accessibilityLabel={dismiss}
            testID="migration-error-dismiss"
            style={{
              width: 44,
              height: 44,
              margin: -12,
              marginLeft: 0,
              borderRadius: 22,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <X size={16} color={col.mut} strokeWidth={2} />
          </Touchable>
        </View>
      ) : null}
      {c.prompt ? (
        <View
          testID="migration-prompt"
          accessibilityLiveRegion="polite"
          style={[bannerStyle(tint(col.brand, 0.1), tint(col.brand, 0.35)), { alignItems: 'center' }]}
        >
          <View
            style={{
              width: 36,
              height: 36,
              borderRadius: 18,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: tint(col.brand, 0.16),
              borderWidth: 1.5,
              borderColor: tint(col.brand, 0.5),
            }}
          >
            <Fingerprint size={19} color={col.brand} strokeWidth={1.9} />
          </View>
          <Text size={14} weight={500} lh={1.45} style={{ flex: 1 }}>
            {c.prompt}
          </Text>
        </View>
      ) : null}
      {c.notice ? (
        <View
          testID="migration-notice"
          accessibilityLiveRegion="polite"
          style={bannerStyle(tint(col.ok, 0.08), tint(col.ok, 0.35))}
        >
          <Check size={18} color={col.okText} strokeWidth={2.4} style={{ marginTop: 1 }} />
          <Text size={14} lh={1.45} style={{ flex: 1, paddingVertical: 1 }}>
            {c.notice}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function bannerStyle(background: string, border: string) {
  return {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: border,
    backgroundColor: background,
  } as const;
}

/* ───────────────────────────── Step 1 ───────────────────────────── */

function WelcomeStep({ c, m }: { c: Controller; m: MigrationWords }) {
  const theme = useTheme();
  const col = theme.colors;
  return (
    <>
      <BeforeAfterDiagram
        words={{
          beforeLabel: m.beforeLabel,
          beforeTitle: m.beforeTitle,
          beforeCaption: m.beforeCaption,
          afterLabel: m.afterLabel,
          afterTitle: m.afterTitle,
          afterCaption: m.afterCaptionPhone,
        }}
      />
      <View
        testID="migration-privacy"
        style={{
          flexDirection: 'row',
          alignItems: 'flex-start',
          gap: 12,
          padding: 14,
          borderRadius: 16,
          backgroundColor: tint(col.ok, 0.07),
          borderWidth: 1,
          borderColor: tint(col.ok, 0.25),
        }}
      >
        <View
          style={{
            width: 34,
            height: 34,
            borderRadius: 17,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: tint(col.ok, 0.14),
          }}
        >
          <ShieldCheck size={18} color={col.okText} strokeWidth={2} />
        </View>
        <Text size={14} lh={1.5} color={col.ink2} style={{ flex: 1 }}>
          {m.privacyNote}
        </Text>
      </View>
      <Footer>
        <PrimaryButton
          label={m.welcomeCta}
          onPress={() => c.setStep('key')}
          testID="migration-welcome-start"
          arrow
        />
        <QuietButton label={m.welcomeSkip} onPress={c.exit} testID="migration-welcome-skip" />
      </Footer>
    </>
  );
}

/* ───────────────────────────── Step 2 ───────────────────────────── */

function KeyStep({
  c,
  m,
  tip,
  back,
}: {
  c: Controller;
  m: MigrationWords;
  tip: { text: string; face: FaceState };
  back: string;
}) {
  const theme = useTheme();
  const action = c.summary.keyAction;
  const cta = action === 'reuse' ? m.keyCtaReuse : action === 'adopt' ? m.keyCtaAdopt : m.keyCtaCreate;
  return (
    <>
      <PasskeyWalletCard
        action={action}
        domain={m.keyBadgeDomain}
        name={m.keyBadgeName}
        email={c.accountEmail}
        scopes={{ web: m.keyScopeWeb, mobile: m.keyScopeMobile, backups: m.keyScopeBackups }}
      />
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: 2 }}>
        <Fingerprint size={17} color={theme.colors.mut} strokeWidth={1.9} style={{ marginTop: 1 }} />
        <Text size={13.5} lh={1.45} color={theme.colors.mut} style={{ flex: 1 }}>
          {m.keyHintPhone}
        </Text>
      </View>
      <DustyTip tip={tip} />
      <Footer>
        <PrimaryButton label={cta} onPress={() => c.setStep('boxes')} testID="migration-key-continue" arrow />
        <QuietButton label={back} onPress={() => c.setStep('welcome')} testID="migration-back" />
      </Footer>
    </>
  );
}

/* ───────────────────────────── Step 3 ───────────────────────────── */

function BoxesStep({
  c,
  words,
  tip,
  back,
}: {
  c: Controller;
  words: Words;
  tip: { text: string; face: FaceState };
  back: string;
}) {
  const theme = useTheme();
  const col = theme.colors;
  const m = words.migration;
  const { counts, boxes } = c.summary;
  const busy = c.busyAction !== null;
  const pct = counts.total === 0 ? 0 : Math.round((counts.done / counts.total) * 100);
  const anyRetire = counts.readyToRetire > 0 && boxes.some((b) => b.canRetireLegacy);
  const anyLocked = boxes.some((b) => b.status === 'locked');
  const unlocking = c.busyAction === 'unlock-passkey';

  return (
    <>
      <View
        testID="migration-boxes-progress"
        style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}
      >
        <View style={{ flex: 1, minWidth: 140, gap: 8 }}>
          <View style={{ height: 6, borderRadius: 3, backgroundColor: col.sf2, overflow: 'hidden' }}>
            <View style={{ width: `${pct}%`, height: 6, borderRadius: 3, backgroundColor: col.ok }} />
          </View>
          <Pill
            label={m.boxesProgress(counts.done, counts.total)}
            tone={counts.remaining === 0 ? 'ok' : 'calm'}
          />
        </View>
        <ChoiceChip
          label={m.boxRefresh}
          icon={RefreshCw}
          onPress={() => void c.refresh()}
          disabled={c.loading}
          testID="migration-refresh"
        />
      </View>

      <DustyTip tip={tip} />

      {counts.open > 0 ? (
        <View testID="migration-bulk" style={{ gap: 8 }}>
          <PrimaryButton
            label={c.busyAction === 'link-all' ? m.boxesLinking : m.boxesLinkAll}
            icon={Fingerprint}
            busy={c.busyAction === 'link-all'}
            disabled={busy}
            onPress={() => void c.linkAllConnected()}
            testID="migration-link-all"
          />
        </View>
      ) : anyRetire ? (
        <View testID="migration-bulk" style={{ gap: 8 }}>
          <PrimaryButton
            label={c.busyAction === 'retire-all' ? m.boxesRetiring : m.boxesRetireAll}
            icon={Sparkles}
            busy={c.busyAction === 'retire-all'}
            disabled={busy}
            onPress={c.retireAllReady}
            testID="migration-retire-all"
          />
        </View>
      ) : null}
      {c.hintMissingOffer ? (
        <SecondaryButton
          label={m.boxesReplaceMissingKey}
          icon={KeyRound}
          disabled={busy}
          onPress={() => void c.replaceMissingKey()}
          testID="migration-replace-missing-key"
        />
      ) : null}

      {boxes.length === 0 && c.loading ? (
        <View
          accessibilityState={{ busy: true }}
          style={{
            minHeight: 140,
            borderRadius: 18,
            borderWidth: 1,
            borderColor: col.line,
            backgroundColor: col.sf,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <ActivityIndicator color={col.mut} />
        </View>
      ) : (
        <View testID="migration-boxes" style={{ gap: 12 }}>
          {boxes.map((box) => (
            <BoxCard key={box.device} box={box} c={c} words={words} />
          ))}
        </View>
      )}

      {anyLocked ? (
        <View
          testID="migration-web-tip"
          style={{
            padding: 16,
            gap: 12,
            borderRadius: 18,
            borderWidth: 1,
            borderStyle: 'dashed',
            borderColor: col.line2,
            backgroundColor: col.bg,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
            <View
              style={{
                width: 36,
                height: 36,
                borderRadius: 11,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: col.sf2,
              }}
            >
              <Monitor size={18} color={col.ink2} strokeWidth={2} />
            </View>
            <View style={{ flex: 1, gap: 3 }}>
              <Text size={15} weight={600} lh={1.3}>
                {m.boxWebTipTitle}
              </Text>
              <Text size={13.5} lh={1.45} color={col.ink2}>
                {m.boxWebTipBody}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <ChoiceChip
              label={unlocking ? m.boxUnlockingPasskey : m.boxUnlockPasskey}
              icon={KeyRound}
              onPress={() => void c.unlockWithPasskey()}
              disabled={busy && !unlocking}
              busy={unlocking}
              testID="migration-web-tip-unlock"
            />
            <ChoiceChip
              label={m.boxRefresh}
              icon={RefreshCw}
              onPress={() => void c.refresh()}
              disabled={c.loading}
              testID="migration-web-tip-refresh"
            />
          </View>
        </View>
      ) : null}

      <Footer>
        <PrimaryButton
          label={counts.remaining === 0 ? m.boxesContinue : m.boxesContinuePartial}
          onPress={() => c.setStep('tidy')}
          testID="migration-boxes-continue"
          arrow
        />
        <QuietButton label={back} onPress={() => c.setStep('key')} testID="migration-back" />
      </Footer>
    </>
  );
}

function BoxCard({ box, c, words }: { box: MigrationBoxPlan; c: Controller; words: Words }) {
  const theme = useTheme();
  const col = theme.colors;
  const m = words.migration;
  const busy = c.busyAction !== null;
  const tone = statusTone(box.status);
  const verifying = c.busyAction === `verify:${box.device}`;
  const retiring = c.busyAction === `retire:${box.device}`;
  const unlocking = c.busyAction === 'unlock-passkey';
  const home = box.kind === 'homebox';
  const name = box.name || words.signIn.unnamedWhombat;
  const statusIcon: LucideIcon | null =
    box.status === 'done'
      ? ShieldCheck
      : box.status === 'offline'
        ? CloudOff
        : box.status === 'locked'
          ? Lock
          : tone === 'calm'
            ? Shield
            : null;
  const noHost = !box.host;

  return (
    <View
      testID={`migration-box-${box.device}`}
      style={{
        padding: 14,
        gap: 14,
        borderRadius: 18,
        borderWidth: 1,
        borderColor: tone === 'ok' ? tint(col.ok, 0.35) : col.line,
        backgroundColor: col.sf,
      }}
    >
      <View
        accessible
        accessibilityLabel={`${name}, ${statusWords(m, box.status)}`}
        style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}
      >
        {home ? (
          <HomeMark size={44} dot={box.reachable ? 'on' : 'off'} ring={col.sf} />
        ) : (
          <Mark name={name} accent={accentOf(box)} size={44} soft online={box.reachable} ring={col.sf} />
        )}
        <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
          <View style={{ gap: 2 }}>
            <Text size={15.5} weight={600} numberOfLines={1}>
              {name}
            </Text>
            {box.host && !home ? (
              <Text size={12.5} mono color={col.mut} numberOfLines={1}>
                {box.host}
              </Text>
            ) : null}
          </View>
          <Pill
            label={statusWords(m, box.status)}
            tone={tone}
            icon={statusIcon}
            testID={`migration-box-status-${box.device}`}
          />
        </View>
      </View>

      <FourStageTrack
        box={box}
        labels={{ connect: m.stageConnect, key: m.stageKey, backups: m.stageBackups, tidy: m.stageTidy }}
      />

      {box.status === 'locked' && home ? (
        <SecondaryButton
          label={unlocking ? m.boxUnlockingPasskey : m.boxUnlockPasskey}
          icon={KeyRound}
          busy={unlocking}
          disabled={busy && !unlocking}
          onPress={() => void c.unlockWithPasskey()}
          testID={`migration-box-unlock-${box.device}`}
        />
      ) : null}

      {box.status === 'locked' && !home ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <ChoiceChip
            label={m.boxConnectScreen}
            icon={Monitor}
            onPress={() => c.connectBoxViaScreen(box.device)}
            disabled={busy || noHost}
            testID={`migration-box-screen-${box.device}`}
          />
          <ChoiceChip
            label={m.boxConnectPair}
            icon={Smartphone}
            onPress={() => c.connectBoxViaPair(box.device)}
            disabled={busy || noHost}
            testID={`migration-box-pair-${box.device}`}
          />
          <ChoiceChip
            label={m.boxConnectKit}
            icon={LifeBuoy}
            onPress={() => c.connectBoxViaKit(box.device)}
            disabled={busy || noHost}
            testID={`migration-box-kit-${box.device}`}
          />
        </View>
      ) : null}

      {box.status === 'backups_pending' ? (
        <PrimaryButton
          label={verifying ? m.boxVerifyingBackups : m.boxVerifyBackups}
          icon={ShieldCheck}
          busy={verifying}
          disabled={busy}
          onPress={() => void c.verifyBackups(box.device)}
          testID={`migration-box-verify-${box.device}`}
        />
      ) : null}

      {box.status === 'ready_to_retire' ? (
        <SecondaryButton
          label={m.boxRetireOld}
          icon={Trash}
          busy={retiring}
          disabled={busy || !box.canRetireLegacy}
          onPress={() => c.retireLegacyOnBox(box.device)}
          testID={`migration-box-retire-${box.device}`}
        />
      ) : null}
    </View>
  );
}

/* ───────────────────────────── Step 4 ───────────────────────────── */

function TidyStep({
  c,
  m,
  tip,
}: {
  c: Controller;
  m: MigrationWords;
  tip: { text: string; face: FaceState };
}) {
  const theme = useTheme();
  const col = theme.colors;
  const { cleanup, counts } = c.summary;
  const allDone = counts.remaining === 0;
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set());
  const [openGuide, setOpenGuide] = useState<string | null>(null);
  const keyActive = cleanup.keep.credentialId !== null;
  const legacyControl = c.summary.legacyControlPasskeys;
  const removing = c.busyAction === 'control-legacy';

  const toggle = (key: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const checkedCount = cleanup.safeToDelete.filter((e) => checked.has(safeKey(e))).length;

  return (
    <>
      <View
        testID="migration-tidy-summary"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 14,
          padding: 16,
          borderRadius: 18,
          borderWidth: 1,
          borderColor: allDone ? tint(col.ok, 0.35) : tint(col.warn, 0.35),
          backgroundColor: allDone ? tint(col.ok, 0.06) : tint(col.warn, 0.06),
        }}
      >
        {allDone ? (
          <CompletionSeal size={60} />
        ) : (
          <View
            style={{
              width: 52,
              height: 52,
              borderRadius: 26,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: tint(col.warn, 0.16),
            }}
          >
            <Shield size={24} color={col.warnText} strokeWidth={2} />
          </View>
        )}
        <View style={{ flex: 1, gap: 3 }}>
          <Text size={17} weight={700} lh={1.25}>
            {allDone ? m.tidyDoneTitle : m.tidyDonePartialTitle}
          </Text>
          <Text size={13.5} lh={1.45} color={col.ink2}>
            {allDone ? m.tidyDoneSubPhone : m.tidyDonePartialSub}
          </Text>
        </View>
      </View>

      <DustyTip tip={tip} />

      <Panel
        icon={KeyRound}
        tone="ok"
        title={m.tidyKeepTitle}
        testID="migration-keep"
        badge={
          <Pill
            label={keyActive ? m.tidyKeepBadge : m.tidyKeepPendingBadge}
            tone={keyActive ? 'ok' : 'act'}
            icon={keyActive ? Check : null}
          />
        }
      >
        <View
          style={{
            paddingVertical: 10,
            paddingHorizontal: 12,
            gap: 2,
            borderRadius: 12,
            backgroundColor: col.sf2,
          }}
        >
          <Text size={13} weight={500} mono color={col.okText} numberOfLines={1}>
            {cleanup.keep.domain}
          </Text>
          <Text size={14.5} weight={600} numberOfLines={1}>
            {cleanup.keep.label}
          </Text>
        </View>
        <Text size={13.5} lh={1.45} color={col.ink2}>
          {keyActive ? m.tidyKeepBody : m.tidyKeepPendingBody}
        </Text>
      </Panel>

      {legacyControl.length > 0 ? (
        <Panel icon={Trash} tone="warn" title={m.tidyRemoveControlLegacy} testID="migration-control-legacy">
          <Text size={13.5} lh={1.45} color={col.ink2}>
            {m.tidySafeItemControl(legacyControl.map((p) => p.name))}
          </Text>
          <SecondaryButton
            label={m.tidyRemoveControlLegacy}
            icon={Trash}
            busy={removing}
            disabled={!c.summary.canRemoveLegacyControl || c.busyAction !== null}
            onPress={c.removeLegacyControlPasskeys}
            testID="migration-remove-control"
          />
        </Panel>
      ) : null}

      <Panel
        icon={Trash}
        title={m.tidySafeTitle}
        testID="migration-safe"
        badge={
          cleanup.safeToDelete.length > 0 ? (
            <Text size={12.5} weight={500} mono color={col.mut} accessibilityElementsHidden>
              {checkedCount}/{cleanup.safeToDelete.length}
            </Text>
          ) : null
        }
      >
        {cleanup.safeToDelete.length === 0 ? (
          <Text size={13.5} lh={1.45} color={col.ink2} testID="migration-safe-empty">
            {m.tidySafeEmpty}
          </Text>
        ) : (
          <View style={{ gap: 6 }}>
            {cleanup.safeToDelete.map((entry) => {
              const key = safeKey(entry);
              const on = checked.has(key);
              const invitedNote = cleanup.whombatAppInviteWarning && entry.reason === 'whombat_app_legacy';
              return (
                <View key={key} style={{ gap: 6 }}>
                  <Touchable
                    onPress={() => toggle(key)}
                    feedback="wash"
                    ringRadius={12}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    accessibilityLabel={`${entry.domain}, ${safeWords(m, entry)}`}
                    testID={`migration-safe-item-${entry.domain}`}
                    style={{
                      minHeight: 52,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 12,
                      paddingVertical: 8,
                      paddingHorizontal: 10,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: on ? tint(col.ok, 0.4) : col.line,
                    }}
                  >
                    <View
                      style={{
                        width: 22,
                        height: 22,
                        borderRadius: 7,
                        alignItems: 'center',
                        justifyContent: 'center',
                        borderWidth: on ? 0 : 1.5,
                        borderColor: col.line2,
                        backgroundColor: on ? col.ok : 'transparent',
                      }}
                    >
                      {on ? <Check size={13} color={col.sf} strokeWidth={3} /> : null}
                    </View>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text
                        size={13.5}
                        weight={500}
                        mono
                        numberOfLines={1}
                        color={on ? col.mut : col.ink}
                        style={on ? { textDecorationLine: 'line-through' } : undefined}
                      >
                        {entry.domain}
                      </Text>
                      <Text size={12.5} lh={1.4} color={col.mut}>
                        {safeWords(m, entry)}
                      </Text>
                    </View>
                  </Touchable>
                  {invitedNote ? (
                    <View
                      testID="migration-invited-note"
                      style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 4 }}
                    >
                      <Info size={14} color={col.mut} strokeWidth={2} style={{ marginTop: 2 }} />
                      <Text size={12.5} lh={1.45} color={col.mut} style={{ flex: 1 }}>
                        {m.tidyInvitedNote}
                      </Text>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        )}
        {cleanup.safeToDelete.length === 0 && cleanup.whombatAppInviteWarning ? (
          <Text size={12.5} lh={1.45} color={col.mut}>
            {m.tidyInvitedNote}
          </Text>
        ) : null}
      </Panel>

      {cleanup.keepForNow.length > 0 ? (
        <Panel icon={Shield} tone="warn" title={m.tidyHoldTitle} testID="migration-hold">
          <Text size={13.5} lh={1.45} color={col.ink2}>
            {counts.remaining === 0 ? m.tidyHoldSubArchived : m.tidyHoldSub}
          </Text>
          <View style={{ gap: 8 }}>
            {cleanup.keepForNow.map((entry) => (
              <View
                key={`${entry.reason}:${entry.domain}`}
                testID={`migration-hold-${entry.domain}`}
                style={{ gap: 6, paddingTop: 8, borderTopWidth: 1, borderTopColor: col.line }}
              >
                <View
                  style={{
                    alignSelf: 'flex-start',
                    paddingVertical: 2,
                    paddingHorizontal: 8,
                    borderRadius: 7,
                    backgroundColor: col.sf2,
                  }}
                >
                  <Text size={12.5} weight={500} mono numberOfLines={1}>
                    {entry.domain}
                  </Text>
                </View>
                <Text size={13} lh={1.45} color={col.ink2}>
                  {holdWords(m, entry)}
                </Text>
              </View>
            ))}
          </View>
        </Panel>
      ) : null}

      <View testID="migration-guide" style={{ gap: 10 }}>
        <Text
          size={11}
          weight={500}
          mono
          tracking={0.05}
          uppercase
          color={col.mut}
          accessibilityRole="header"
        >
          {m.tidyGuidesTitle}
        </Text>
        <View
          style={{
            borderRadius: 18,
            borderWidth: 1,
            borderColor: col.line,
            backgroundColor: col.sf,
            overflow: 'hidden',
          }}
        >
          {m.guides.map((g, i) => {
            const open = openGuide === g.id;
            const Chevron = open ? ChevronUp : ChevronDown;
            return (
              <View key={g.id} style={{ borderTopWidth: i === 0 ? 0 : 1, borderTopColor: col.line }}>
                <Touchable
                  onPress={() => setOpenGuide(open ? null : g.id)}
                  feedback="wash"
                  accessibilityRole="button"
                  accessibilityState={{ expanded: open }}
                  accessibilityLabel={g.name}
                  testID={`migration-guide-${g.id}`}
                  style={{
                    minHeight: 52,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    paddingHorizontal: 16,
                  }}
                >
                  <Text size={15} weight={500} style={{ flex: 1 }}>
                    {g.name}
                  </Text>
                  <Chevron size={18} color={col.mut} strokeWidth={2} />
                </Touchable>
                {open ? (
                  <View
                    testID={`migration-guide-panel-${g.id}`}
                    style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 10 }}
                  >
                    {g.steps.map((text, n) => (
                      <View key={text} style={{ flexDirection: 'row', gap: 10 }}>
                        <View
                          style={{
                            width: 22,
                            height: 22,
                            borderRadius: 11,
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: col.sf2,
                          }}
                        >
                          <Text size={12} weight={600} mono color={col.ink2}>
                            {n + 1}
                          </Text>
                        </View>
                        <Text size={13.5} lh={1.5} color={col.ink2} style={{ flex: 1 }}>
                          {text}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      </View>

      <Footer>
        <PrimaryButton label={m.tidyFinish} onPress={c.finish} testID="migration-finish" arrow />
        <QuietButton label={m.tidyGoBack} onPress={() => c.setStep('boxes')} testID="migration-tidy-back" />
      </Footer>
    </>
  );
}
