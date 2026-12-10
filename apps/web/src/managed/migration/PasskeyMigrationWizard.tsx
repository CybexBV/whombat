/**
 * `/migrate`: the guided move to one app (app.whombat.com) and one passkey. Four steps in the onboarding's frame —
 * what changes and why, the one key, each Whombat brought over, and tidying the password manager — each told with a
 * picture first, so someone who never thought about passkeys sees what happens before anything is asked of them.
 * All live work happens in `usePasskeyMigration`; this file only shows its state and calls its actions.
 */
import type { FaceState } from '@whombat/avatars';
import { WhombatAvatar } from '@whombat/avatars/react';
import { WhombatLogo } from '@whombat/brand/logo';
import type {
  CleanupDomainEntry,
  CleanupHoldDetail,
  CleanupHoldEntry,
  MigrationBoxPlan,
  MigrationSummary,
} from '@whombat/client/managed';
import { unifiedWords } from '@whombat/client/unified';
import { BurrowAccent, BurrowPurpose, burrowAccentOf } from '@whombat/core';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CloudOff,
  Fingerprint,
  Info,
  KeyRound,
  LifeBuoy,
  Loader2,
  Lock,
  Monitor,
  RefreshCw,
  Shield,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/Button/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { WhombatMark } from '../../features/unified/WhombatMark';
import { useWebI18n } from '../../i18n/provider';
import {
  BeforeNowDiagram,
  BoxStageTrack,
  CompletionSeal,
  KeyVaultHero,
  PasswordManagerPreview,
} from './MigrationVisuals';
import s from './PasskeyMigrationWizard.module.css';
import type { MigrationStep, PasskeyMigrationController } from './types';

type Words = ReturnType<typeof unifiedWords>;
type MigrationWords = Words['migration'];

const STEPS: readonly MigrationStep[] = ['welcome', 'key', 'boxes', 'tidy'];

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

/** The accent a Whombat's mark is drawn in: its own pick, else its purpose's; none for something unknown. */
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
      return m.boxStatusLocked;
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

/** The tone a status badge takes: green when finished, amber when it waits on the person, quiet when it just waits. */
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
  if (entry.details && entry.details.length > 0) {
    return entry.details.map((d) => holdDetailWords(m, d)).join(' · ');
  }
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

/** What Dusty says beside each step, and how he looks saying it. */
function dustyTip(words: Words, c: PasskeyMigrationController): { text: string; face: FaceState } {
  const tip = stepTip(words, c);
  // The banner above the step says what went wrong or what the browser asks; Dusty only looks the part.
  if (c.error) return { ...tip, face: 'sorry' };
  if (c.prompt) return { ...tip, face: 'needs' };
  return tip;
}

function stepTip(words: Words, c: PasskeyMigrationController): { text: string; face: FaceState } {
  const m = words.migration;
  const { counts, cleanup } = c.summary;
  switch (c.step) {
    case 'welcome':
      return { text: words.signIn.migrateBannerBody, face: 'welcome' };
    case 'key':
      return { text: m.dustyKey, face: 'listening' };
    case 'boxes':
      if (c.busyAction) return { text: m.boxesProgress(counts.done, counts.total), face: 'working' };
      if (counts.locked > 0) return { text: m.dustyBoxesLocked, face: 'idle' };
      if (counts.open > 0) return { text: m.dustyBoxesReady, face: 'idle' };
      return { text: m.boxesProgress(counts.done, counts.total), face: 'idle' };
    case 'tidy':
      return cleanup.keepForNow.length > 0 || counts.remaining > 0
        ? { text: m.dustyTidyHold, face: 'idle' }
        : { text: m.dustyTidyDone, face: 'celebrate' };
  }
}

export function PasskeyMigrationWizard({ controller }: { controller: PasskeyMigrationController }) {
  const c = controller;
  const { t, tag } = useWebI18n();
  const words = useMemo(() => unifiedWords(tag), [tag]);
  const m = words.migration;
  const stepIndex = STEPS.indexOf(c.step);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const firstStep = useRef(true);

  // A new step starts at its top with its heading in focus, so a keyboard or screen reader lands where the page did.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on each step change only.
  useEffect(() => {
    if (firstStep.current) {
      firstStep.current = false;
      return;
    }
    mainRef.current?.scrollTo?.({ top: 0 });
    headingRef.current?.focus({ preventScroll: true });
  }, [c.step]);

  const tip = dustyTip(words, c);
  const { counts } = c.summary;

  const go = (step: MigrationStep) => c.setStep(step);
  const stepState = (step: MigrationStep, i: number): 'done' | 'current' | 'todo' => {
    if (i === stepIndex) return 'current';
    if (step === 'boxes' && counts.total > 0) return counts.remaining === 0 ? 'done' : 'todo';
    return i < stepIndex ? 'done' : 'todo';
  };

  return (
    <div className={s.shell} data-testid="passkey-migration-wizard" data-step={c.step}>
      {/* Desktop: the onboarding's side rail. */}
      <aside className={s.rail}>
        <WhombatLogo variant="lockup" height={23} label="Whombat" />
        <button type="button" className={s.exit} onClick={c.exit} data-testid="migration-exit">
          <Icon icon={ArrowLeft} size={15} />
          {m.backToWhombats}
        </button>
        <ol className={s.railSteps} aria-label={t('common.steps')}>
          {STEPS.map((step, i) => {
            const state = stepState(step, i);
            return (
              <li key={step}>
                <button
                  type="button"
                  className={s.railStep}
                  data-state={state}
                  aria-current={state === 'current' ? 'step' : undefined}
                  onClick={() => go(step)}
                  data-testid={`migration-rail-step-${step}`}
                >
                  <span className={s.railDot} aria-hidden="true">
                    {state === 'done' ? <Icon icon={Check} size={14} /> : i + 1}
                  </span>
                  <span className={s.railText}>
                    <span className={s.railTitle}>{stepTitle(m, step)}</span>
                    {step === 'boxes' && counts.total > 0 ? (
                      <span className={s.railMeta}>{m.boxesProgress(counts.done, counts.total)}</span>
                    ) : null}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
        {counts.total > 0 ? <ProgressPill done={counts.done} total={counts.total} words={m} /> : null}
        <div className={s.tip}>
          <span className={s.tipAvatar}>
            <WhombatAvatar size={64} state={tip.face} eager />
          </span>
          <p className={s.bubble} data-testid="migration-dusty-tip">
            {tip.text}
          </p>
        </div>
      </aside>

      {/* Phone: a compact bar with the four steps as segments. */}
      <header className={s.topBar}>
        <div className={s.topRow}>
          <WhombatLogo variant="symbol" height={26} label="Whombat" />
          <span className={s.topStep}>{stepTitle(m, c.step)}</span>
          <button
            type="button"
            className={s.topExit}
            onClick={c.exit}
            aria-label={m.backToWhombats}
            data-testid="migration-exit-mobile"
          >
            <Icon icon={X} size={18} />
          </button>
        </div>
        <ol className={s.segments} aria-label={t('common.steps')}>
          {STEPS.map((step, i) => (
            <li key={step}>
              <button
                type="button"
                className={s.segment}
                data-state={stepState(step, i)}
                aria-current={i === stepIndex ? 'step' : undefined}
                aria-label={stepTitle(m, step)}
                onClick={() => go(step)}
                data-testid={`migration-tab-step-${step}`}
              >
                <span className={s.segmentFill} />
              </button>
            </li>
          ))}
        </ol>
      </header>

      <main className={s.main} ref={mainRef}>
        <div className={s.column}>
          <Banners controller={c} dismissLabel={t('common.dismiss')} />
          <section key={c.step} className={s.stage} aria-labelledby="migration-step-title">
            <div className={s.intro}>
              <span className={s.kicker}>
                {m.kicker} · {stepIndex + 1}/{STEPS.length}
              </span>
              <StepHeading step={c.step} summary={c.summary} words={m} headingRef={headingRef} />
            </div>
            {c.step === 'welcome' ? <WelcomeStep c={c} m={m} /> : null}
            {c.step === 'key' ? <KeyStep c={c} m={m} backLabel={t('common.back')} /> : null}
            {c.step === 'boxes' ? (
              <BoxesStep
                c={c}
                m={m}
                words={words}
                backLabel={t('common.back')}
                loadingLabel={t('common.loading')}
              />
            ) : null}
            {c.step === 'tidy' ? <TidyStep c={c} m={m} /> : null}
          </section>
        </div>
      </main>
    </div>
  );
}

function ProgressPill({ done, total, words }: { done: number; total: number; words: MigrationWords }) {
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <div className={s.railProgress} data-testid="migration-rail-progress">
      <span className={s.railProgressText}>{words.boxesProgress(done, total)}</span>
      <span className={s.meter} aria-hidden="true">
        <span className={s.meterFill} style={{ width: `${pct}%` }} />
      </span>
    </div>
  );
}

function StepHeading({
  step,
  summary,
  words: m,
  headingRef,
}: {
  step: MigrationStep;
  summary: MigrationSummary;
  words: MigrationWords;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  let title: string;
  let sub: string;
  switch (step) {
    case 'welcome':
      title = m.welcomeTitle;
      sub = m.welcomeSub;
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
      title = m.boxesTitle;
      sub = m.boxesSub;
      break;
    case 'tidy':
      title = m.tidyTitle;
      sub = summary.counts.remaining === 0 ? m.tidySub : m.tidySubPending;
      break;
  }
  return (
    <>
      <h1 id="migration-step-title" className={s.title} ref={headingRef} tabIndex={-1}>
        {title}
      </h1>
      <p className={s.sub}>{sub}</p>
    </>
  );
}

/* ───────────────────────────── Banners ───────────────────────────── */

function Banners({
  controller: c,
  dismissLabel,
}: {
  controller: PasskeyMigrationController;
  dismissLabel: string;
}) {
  return (
    <div className={s.banners}>
      {c.error ? (
        <div className={cx(s.banner, s.bannerBad)} role="alert" data-testid="migration-error">
          <Icon icon={TriangleAlert} size={18} />
          <p className={s.bannerText}>{c.error}</p>
          <button
            type="button"
            className={s.bannerClose}
            onClick={c.clearError}
            aria-label={dismissLabel}
            data-testid="migration-error-dismiss"
          >
            <Icon icon={X} size={16} />
          </button>
        </div>
      ) : null}
      <div aria-live="polite" className={s.liveRegion}>
        {c.prompt ? (
          <div className={cx(s.banner, s.bannerPrompt)} data-testid="migration-prompt">
            <span className={s.promptRing} aria-hidden="true">
              <Icon icon={Fingerprint} size={20} />
            </span>
            <p className={s.bannerText}>{c.prompt}</p>
          </div>
        ) : null}
        {c.notice ? (
          <div className={cx(s.banner, s.bannerOk)} data-testid="migration-notice">
            <Icon icon={Check} size={18} />
            <p className={s.bannerText}>{c.notice}</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Footer({ children }: { children: ReactNode }) {
  return <div className={s.footer}>{children}</div>;
}

function BackButton({ label, onClick, testId }: { label: string; onClick: () => void; testId: string }) {
  return (
    <Button
      variant="ghost"
      size="xl"
      className={s.touch}
      onClick={onClick}
      iconStart={<Icon icon={ArrowLeft} size={16} />}
      data-testid={testId}
    >
      {label}
    </Button>
  );
}

/* ───────────────────────────── Step 1 ───────────────────────────── */

function WelcomeStep({ c, m }: { c: PasskeyMigrationController; m: MigrationWords }) {
  return (
    <>
      <BeforeNowDiagram words={m} />
      <div className={s.privacy} data-testid="migration-privacy">
        <span className={s.privacyIcon} aria-hidden="true">
          <Icon icon={ShieldCheck} size={20} />
        </span>
        <p className={s.privacyText}>{m.privacyNote}</p>
      </div>
      <Footer>
        <Button
          variant="ghost"
          size="xl"
          className={s.touch}
          onClick={c.exit}
          data-testid="migration-welcome-skip"
        >
          {m.welcomeSkip}
        </Button>
        <Button
          variant="primary"
          size="xl"
          className={s.touch}
          onClick={() => c.setStep('key')}
          iconEnd={<Icon icon={ArrowRight} size={16} />}
          data-testid="migration-welcome-start"
        >
          {m.welcomeCta}
        </Button>
      </Footer>
    </>
  );
}

/* ───────────────────────────── Step 2 ───────────────────────────── */

function KeyStep({
  c,
  m,
  backLabel,
}: {
  c: PasskeyMigrationController;
  m: MigrationWords;
  backLabel: string;
}) {
  const action = c.summary.keyAction;
  const cta = action === 'reuse' ? m.keyCtaReuse : action === 'adopt' ? m.keyCtaAdopt : m.keyCtaCreate;
  return (
    <>
      <KeyVaultHero
        action={action}
        domain={m.keyBadgeDomain}
        name={m.keyBadgeName}
        email={c.accountEmail}
        scopes={{ web: m.keyScopeWeb, mobile: m.keyScopeMobile, backups: m.keyScopeBackups }}
      />
      <p className={s.hint}>
        <Icon icon={Fingerprint} size={16} />
        <span>{m.keyHint}</span>
      </p>
      <Footer>
        <BackButton label={backLabel} onClick={() => c.setStep('welcome')} testId="migration-back" />
        <Button
          variant="primary"
          size="xl"
          className={s.touch}
          onClick={() => c.setStep('boxes')}
          iconEnd={<Icon icon={ArrowRight} size={16} />}
          data-testid="migration-key-continue"
        >
          {cta}
        </Button>
      </Footer>
    </>
  );
}

/* ───────────────────────────── Step 3 ───────────────────────────── */

function Spinner({ size = 15 }: { size?: number }) {
  return <Icon icon={Loader2} size={size} className={s.spin} />;
}

function BoxesStep({
  c,
  m,
  words,
  backLabel,
  loadingLabel,
}: {
  c: PasskeyMigrationController;
  m: MigrationWords;
  words: Words;
  backLabel: string;
  loadingLabel: string;
}) {
  const { counts, boxes } = c.summary;
  const busy = c.busyAction !== null;
  const pct = counts.total === 0 ? 0 : Math.round((counts.done / counts.total) * 100);
  const anyRetire = boxes.some((b) => b.canRetireLegacy);
  const anyLocked = boxes.some((b) => b.status === 'locked');

  return (
    <>
      <div className={s.progressHead} data-testid="migration-boxes-progress">
        <div className={s.progressBar} aria-hidden="true">
          <span className={s.progressFill} style={{ width: `${pct}%` }} />
        </div>
        <span className={s.progressPill}>{m.boxesProgress(counts.done, counts.total)}</span>
        <Button
          variant="secondary"
          size="md"
          className={s.touch}
          onClick={() => void c.refresh()}
          disabled={c.loading}
          aria-busy={c.loading || undefined}
          iconStart={<Icon icon={RefreshCw} size={15} className={c.loading ? s.spin : undefined} />}
          data-testid="migration-refresh"
        >
          {m.boxRefresh}
        </Button>
      </div>

      {counts.open > 0 ? (
        <div className={s.bulk} data-testid="migration-bulk">
          <span className={s.bulkIcon} aria-hidden="true">
            <Icon icon={KeyRound} size={20} />
          </span>
          <div className={s.bulkBody}>
            <Button
              variant="primary"
              size="xl"
              className={s.touch}
              onClick={() => void c.linkAllConnected()}
              disabled={busy}
              aria-busy={c.busyAction === 'link-all' || undefined}
              iconStart={c.busyAction === 'link-all' ? <Spinner /> : <Icon icon={Fingerprint} size={16} />}
              data-testid="migration-link-all"
            >
              {c.busyAction === 'link-all' ? m.boxesLinking : m.boxesLinkAll}
            </Button>
            {c.hintMissingOffer && (c.summary.keyAction === 'reuse' || c.summary.keyAction === 'adopt') ? (
              <Button
                variant="secondary"
                size="md"
                className={s.touch}
                onClick={() => void c.replaceMissingKey()}
                disabled={busy}
                data-testid="migration-replace-missing-key"
              >
                {m.boxesReplaceMissingKey}
              </Button>
            ) : null}
          </div>
        </div>
      ) : anyRetire ? (
        <div className={s.bulk} data-testid="migration-bulk">
          <span className={s.bulkIcon} aria-hidden="true">
            <Icon icon={Sparkles} size={20} />
          </span>
          <Button
            variant="primary"
            size="xl"
            className={s.touch}
            onClick={() => void c.retireAllReady()}
            disabled={busy}
            aria-busy={c.busyAction === 'retire-all' || undefined}
            iconStart={c.busyAction === 'retire-all' ? <Spinner /> : <Icon icon={Trash2} size={16} />}
            data-testid="migration-retire-all"
          >
            {c.busyAction === 'retire-all' ? m.boxesRetiring : m.boxesRetireAll}
          </Button>
        </div>
      ) : null}

      {boxes.length === 0 && c.loading ? (
        <ul className={s.boxes} aria-busy="true" aria-label={loadingLabel}>
          <li className={cx(s.box, s.boxSkeleton)} />
          <li className={cx(s.box, s.boxSkeleton)} />
        </ul>
      ) : (
        <ul className={s.boxes} data-testid="migration-boxes">
          {boxes.map((box) => (
            <BoxCard key={box.device} box={box} c={c} m={m} words={words} />
          ))}
        </ul>
      )}

      {anyLocked ? (
        <div className={s.phoneTip} data-testid="migration-phone-tip">
          <span className={s.phoneTipIcon} aria-hidden="true">
            <Icon icon={Smartphone} size={22} />
          </span>
          <div className={s.phoneTipText}>
            <strong>{m.boxPhoneTipTitle}</strong>
            <span>{m.boxPhoneTipBody}</span>
          </div>
          <Button
            variant="secondary"
            size="md"
            className={s.touch}
            onClick={() => void c.unlockWithPasskey()}
            disabled={busy}
            aria-busy={c.busyAction === 'unlock-passkey' || undefined}
            iconStart={c.busyAction === 'unlock-passkey' ? <Spinner /> : <Icon icon={KeyRound} size={15} />}
            data-testid="migration-phone-tip-unlock"
          >
            {c.busyAction === 'unlock-passkey' ? m.boxUnlockingPasskey : m.boxUnlockPasskey}
          </Button>
          <Button
            variant="secondary"
            size="md"
            className={s.touch}
            onClick={() => void c.refresh()}
            disabled={c.loading}
            iconStart={<Icon icon={RefreshCw} size={15} className={c.loading ? s.spin : undefined} />}
            data-testid="migration-phone-tip-refresh"
          >
            {m.boxRefresh}
          </Button>
        </div>
      ) : null}

      <Footer>
        <BackButton label={backLabel} onClick={() => c.setStep('key')} testId="migration-back" />
        <Button
          variant="primary"
          size="xl"
          className={s.touch}
          onClick={() => c.setStep('tidy')}
          iconEnd={<Icon icon={ArrowRight} size={16} />}
          data-testid="migration-boxes-continue"
        >
          {counts.remaining === 0 ? m.boxesContinue : m.boxesContinuePartial}
        </Button>
      </Footer>
    </>
  );
}

function BoxCard({
  box,
  c,
  m,
  words,
}: {
  box: MigrationBoxPlan;
  c: PasskeyMigrationController;
  m: MigrationWords;
  words: Words;
}) {
  const busy = c.busyAction !== null;
  const tone = statusTone(box.status);
  const connecting = c.busyAction === `connect:${box.device}`;
  const verifying = c.busyAction === `verify:${box.device}`;
  const retiring = c.busyAction === `retire:${box.device}`;
  const nameId = useId();
  const statusIcon =
    box.status === 'done'
      ? ShieldCheck
      : box.status === 'offline'
        ? CloudOff
        : tone === 'calm'
          ? Shield
          : null;

  return (
    <li
      className={s.box}
      data-status={box.status}
      data-tone={tone}
      aria-labelledby={nameId}
      data-testid={`migration-box-${box.device}`}
    >
      <div className={s.boxHead}>
        <WhombatMark
          name={box.name}
          accent={accentOf(box)}
          online={box.reachable}
          home={box.kind === 'homebox'}
          large
        />
        <div className={s.boxId}>
          <span className={s.boxName} id={nameId}>
            {box.name || words.signIn.unnamedWhombat}
          </span>
          {box.host && box.kind !== 'homebox' ? <span className={s.boxHost}>{box.host}</span> : null}
        </div>
        <span className={s.status} data-tone={tone} data-testid="migration-box-status">
          {statusIcon ? <Icon icon={statusIcon} size={13} /> : <span className={s.statusDot} />}
          {statusWords(m, box.status)}
        </span>
      </div>

      <BoxStageTrack
        box={box}
        labels={{
          connect: m.stageConnect,
          key: m.stageKey,
          backups: m.stageBackups,
          clean: m.stageTidy,
        }}
      />

      {box.status === 'locked' && box.kind === 'homebox' ? (
        <div className={s.boxActions}>
          <div className={s.boxActionRow}>
            <Button
              variant="primary"
              size="lg"
              className={s.touch}
              onClick={() => void c.unlockWithPasskey()}
              disabled={busy}
              aria-busy={c.busyAction === 'unlock-passkey' || undefined}
              iconStart={c.busyAction === 'unlock-passkey' ? <Spinner /> : <Icon icon={KeyRound} size={15} />}
              data-testid={`migration-box-unlock-${box.device}`}
            >
              {c.busyAction === 'unlock-passkey' ? m.boxUnlockingPasskey : m.boxUnlockPasskey}
            </Button>
          </div>
          <p className={s.boxHint}>{m.boxPhoneTipBody}</p>
        </div>
      ) : null}

      {box.status === 'locked' && box.kind !== 'homebox' ? (
        <div className={s.boxActions}>
          <div className={s.boxActionRow}>
            <Button
              variant="primary"
              size="lg"
              className={s.touch}
              onClick={() => void c.connectBoxViaBridge(box.device)}
              disabled={busy || !box.host}
              aria-busy={connecting || undefined}
              iconStart={connecting ? <Spinner /> : <Icon icon={Lock} size={15} />}
              data-testid={`migration-box-bridge-${box.device}`}
            >
              {m.boxConnectBridge}
            </Button>
            <button
              type="button"
              className={s.chip}
              onClick={() => c.connectBoxViaScreen(box.device)}
              disabled={busy || !box.host}
              data-testid={`migration-box-screen-${box.device}`}
            >
              <Icon icon={Monitor} size={14} />
              {m.boxConnectScreen}
            </button>
            <button
              type="button"
              className={s.chip}
              onClick={() => c.connectBoxViaKit(box.device)}
              disabled={busy || !box.host}
              data-testid={`migration-box-kit-${box.device}`}
            >
              <Icon icon={LifeBuoy} size={14} />
              {m.boxConnectKit}
            </button>
          </div>
          <p className={s.boxHint}>
            {connecting ? words.signIn.handoffConnecting(box.name) : m.boxPopupHint}
          </p>
        </div>
      ) : null}

      {box.status === 'backups_pending' ? (
        <div className={s.boxActionRow}>
          <Button
            variant="primary"
            size="lg"
            className={s.touch}
            onClick={() => void c.verifyBackups(box.device)}
            disabled={busy}
            aria-busy={verifying || undefined}
            iconStart={verifying ? <Spinner /> : <Icon icon={ShieldCheck} size={15} />}
            data-testid={`migration-box-verify-${box.device}`}
          >
            {verifying ? m.boxVerifyingBackups : m.boxVerifyBackups}
          </Button>
        </div>
      ) : null}

      {box.status === 'ready_to_retire' ? (
        <div className={s.boxActionRow}>
          <Button
            variant="secondary"
            size="lg"
            className={s.touch}
            onClick={() => void c.retireLegacyOnBox(box.device)}
            disabled={busy || !box.canRetireLegacy}
            aria-busy={retiring || undefined}
            iconStart={retiring ? <Spinner /> : <Icon icon={Trash2} size={15} />}
            data-testid={`migration-box-retire-${box.device}`}
          >
            {m.boxRetireOld}
          </Button>
        </div>
      ) : null}
    </li>
  );
}

/* ───────────────────────────── Step 4 ───────────────────────────── */

function TidyStep({ c, m }: { c: PasskeyMigrationController; m: MigrationWords }) {
  const { cleanup, counts } = c.summary;
  const allDone = counts.remaining === 0;
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set());
  const [guide, setGuide] = useState(0);
  const tabIds = useId();
  const guides = m.guides;
  const active = guides[guide] ?? guides[0];
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const toggle = (key: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? guides.length - 1 : null;
    if (delta === 0 && to === null) return;
    e.preventDefault();
    const next = to ?? (guide + delta + guides.length) % guides.length;
    setGuide(next);
    tabRefs.current[next]?.focus();
  };

  const checkedCount = cleanup.safeToDelete.filter((e) => checked.has(safeKey(e))).length;

  return (
    <>
      <div className={s.done} data-all-done={allDone || undefined} data-testid="migration-tidy-summary">
        {allDone ? (
          <CompletionSeal />
        ) : (
          <span className={s.doneIcon} aria-hidden="true">
            <Icon icon={Shield} size={26} />
          </span>
        )}
        <div className={s.doneText}>
          <strong className={s.doneTitle}>{allDone ? m.tidyDoneTitle : m.tidyDonePartialTitle}</strong>
          <span className={s.doneSub}>{allDone ? m.tidyDoneSub : m.tidyDonePartialSub}</span>
        </div>
      </div>

      <div className={s.zones}>
        <section
          className={cx(s.zone, s.zoneKeep)}
          aria-labelledby="migration-keep-title"
          data-testid="migration-keep"
        >
          <div className={s.zoneHead}>
            <span className={s.zoneIcon} aria-hidden="true">
              <Icon icon={KeyRound} size={18} />
            </span>
            <h2 className={s.zoneTitle} id="migration-keep-title">
              {m.tidyKeepTitle}
            </h2>
            <span className={s.keepBadge}>
              {cleanup.keep.credentialId ? <Icon icon={Check} size={12} /> : null}
              {cleanup.keep.credentialId ? m.tidyKeepBadge : m.tidyKeepPendingBadge}
            </span>
          </div>
          <div className={s.keepEntry}>
            <span className={s.keepDomain}>{cleanup.keep.domain}</span>
            <span className={s.keepLabel}>{cleanup.keep.label}</span>
          </div>
          <p className={s.zoneBody}>{cleanup.keep.credentialId ? m.tidyKeepBody : m.tidyKeepPendingBody}</p>
        </section>

        {cleanup.keepForNow.length > 0 ? (
          <section
            className={cx(s.zone, s.zoneHold)}
            aria-labelledby="migration-hold-title"
            data-testid="migration-hold"
          >
            <div className={s.zoneHead}>
              <span className={s.zoneIcon} aria-hidden="true">
                <Icon icon={Shield} size={18} />
              </span>
              <h2 className={s.zoneTitle} id="migration-hold-title">
                {m.tidyHoldTitle}
              </h2>
            </div>
            <p className={s.zoneBody}>{counts.remaining === 0 ? m.tidyHoldSubArchived : m.tidyHoldSub}</p>
            <ul className={s.holdList}>
              {cleanup.keepForNow.map((entry) => (
                <li
                  key={`${entry.reason}:${entry.domain}`}
                  className={s.holdItem}
                  data-testid={`migration-hold-${entry.domain}`}
                >
                  <span className={s.domainPill}>{entry.domain}</span>
                  <span className={s.holdReason}>{holdWords(m, entry)}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section
          className={cx(s.zone, s.zoneSafe)}
          aria-labelledby="migration-safe-title"
          data-testid="migration-safe"
        >
          <div className={s.zoneHead}>
            <span className={s.zoneIcon} aria-hidden="true">
              <Icon icon={Trash2} size={18} />
            </span>
            <h2 className={s.zoneTitle} id="migration-safe-title">
              {m.tidySafeTitle}
            </h2>
            {cleanup.safeToDelete.length > 0 ? (
              <span className={s.safeCount} aria-hidden="true">
                {checkedCount}/{cleanup.safeToDelete.length}
              </span>
            ) : null}
          </div>
          {cleanup.safeToDelete.length === 0 ? (
            <p className={s.zoneBody} data-testid="migration-safe-empty">
              {m.tidySafeEmpty}
            </p>
          ) : (
            <ul className={s.safeList}>
              {cleanup.safeToDelete.map((entry) => {
                const key = safeKey(entry);
                const on = checked.has(key);
                const invitedNote = cleanup.whombatAppInviteWarning && entry.reason === 'whombat_app_legacy';
                return (
                  <li key={key}>
                    <button
                      type="button"
                      className={s.safeItem}
                      aria-pressed={on}
                      onClick={() => toggle(key)}
                      data-testid={`migration-safe-item-${entry.domain}`}
                    >
                      <span className={s.check} data-on={on || undefined} aria-hidden="true">
                        {on ? <Icon icon={Check} size={13} /> : null}
                      </span>
                      <span className={s.safeText}>
                        <span className={s.safeDomain}>{entry.domain}</span>
                        <span className={s.safeWhy}>{safeWords(m, entry)}</span>
                      </span>
                    </button>
                    {invitedNote ? (
                      <p className={s.safeNote} data-testid="migration-invited-note">
                        <Icon icon={Info} size={14} />
                        <span>{m.tidyInvitedNote}</span>
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          {c.summary.canRemoveLegacyControl ? (
            <Button
              variant="secondary"
              size="lg"
              className={s.touch}
              onClick={() => void c.removeLegacyControlPasskeys()}
              disabled={c.busyAction !== null}
              aria-busy={c.busyAction === 'control-legacy' || undefined}
              iconStart={c.busyAction === 'control-legacy' ? <Spinner /> : <Icon icon={Trash2} size={15} />}
              data-testid="migration-remove-control"
            >
              {m.tidyRemoveControlLegacy}
            </Button>
          ) : null}
        </section>
      </div>

      <section className={s.guide} aria-labelledby="migration-guide-title" data-testid="migration-guide">
        <h2 className={s.guideTitle} id="migration-guide-title">
          {m.tidyGuidesTitle}
        </h2>
        <div className={s.tabs} role="tablist" aria-labelledby="migration-guide-title">
          {guides.map((g, i) => (
            <button
              key={g.id}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${tabIds}-tab-${g.id}`}
              aria-selected={i === guide}
              aria-controls={`${tabIds}-panel`}
              tabIndex={i === guide ? 0 : -1}
              className={s.tab}
              onClick={() => setGuide(i)}
              onKeyDown={onTabKey}
              data-testid={`migration-guide-tab-${g.id}`}
            >
              {g.name}
            </button>
          ))}
        </div>
        {active ? (
          <div
            className={s.guidePanel}
            role="tabpanel"
            id={`${tabIds}-panel`}
            aria-labelledby={`${tabIds}-tab-${active.id}`}
            data-testid="migration-guide-panel"
            data-guide={active.id}
          >
            <ol className={s.guideSteps}>
              {active.steps.map((text, i) => (
                <li key={text} className={s.guideStep}>
                  <span className={s.guideNum} aria-hidden="true">
                    {i + 1}
                  </span>
                  <span>{text}</span>
                </li>
              ))}
            </ol>
            <PasswordManagerPreview
              manager={active.id}
              managerName={active.name}
              keepName={cleanup.keep.label}
              safe={cleanup.safeToDelete}
              held={cleanup.keepForNow}
            />
          </div>
        ) : null}
      </section>

      <Footer>
        <BackButton label={m.tidyGoBack} onClick={() => c.setStep('boxes')} testId="migration-tidy-back" />
        <Button
          variant="primary"
          size="xl"
          className={s.touch}
          onClick={c.finish}
          iconEnd={<Icon icon={ArrowRight} size={16} />}
          data-testid="migration-finish"
        >
          {m.tidyFinish}
        </Button>
      </Footer>
    </>
  );
}
