import { ACCOUNT_SITE_URL } from '@whombat/client/managed';
import {
  purposeCards,
  type SplitNudgeTarget,
  splitNudgeFor,
  unifiedWords,
  whyMultipleWhombats,
} from '@whombat/client/unified';
import { BURROW_ACCENTS, type BurrowAccent, type BurrowPurpose, purposePreset } from '@whombat/core';
import { ExternalLink, Layers, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { AuthLayout } from '../../app/auth/AuthLayout';
import { Button, ButtonLink } from '../../components/Button';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './unified.module.css';
import { accentClassName, PurposeGlyph } from './WhombatPill';

export interface PurposePickerProps {
  value: BurrowPurpose | null;
  accent: BurrowAccent | null;
  onChange: (next: { purpose: BurrowPurpose; accent: BurrowAccent }) => void;
  applyDefaults?: boolean;
  onApplyDefaultsChange?: (apply: boolean) => void;
  showHeading?: boolean;
  disabled?: boolean;
}

/**
 * Interactive picker for a Whombat's purpose (Home, Homelab, Helpdesk, Software development, Finance, General)
 * and accent colour, showing each purpose's starting defaults in plain English.
 */
export function PurposePicker({
  value,
  accent,
  onChange,
  applyDefaults,
  onApplyDefaultsChange,
  showHeading = true,
  disabled = false,
}: PurposePickerProps) {
  const { locale } = useWebI18n();
  const w = unifiedWords(locale);
  const cards = purposeCards(locale);
  const effectiveAccent = accent ?? (value ? purposePreset(value).defaultAccent : 'slate');

  return (
    <div className={styles.purposeWrap}>
      {showHeading && (
        <div>
          <h2 className={styles.heading}>{w.purpose.pickerTitle}</h2>
          <p className={styles.sub}>{w.purpose.pickerSubtitle}</p>
        </div>
      )}

      <div className={styles.purposeGrid}>
        {cards.map((card) => {
          const selected = value === card.purpose;
          return (
            <button
              key={card.purpose}
              type="button"
              aria-pressed={selected}
              disabled={disabled}
              className={cx(
                styles.purposeCard,
                accentClassName(card.accent),
                selected && styles.purposeCardSelected,
              )}
              onClick={() => onChange({ purpose: card.purpose, accent: card.accent })}
            >
              <div className={styles.purposeCardHead}>
                <span className={styles.purposeIconWrap}>
                  <PurposeGlyph purpose={card.purpose} size={16} />
                </span>
                <span>{card.label}</span>
              </div>
              <p className={styles.purposeSummary}>{card.summary}</p>
              <p className={styles.purposeDefaults}>{card.defaults}</p>
            </button>
          );
        })}
      </div>

      <div className={styles.purposeAccentWrap}>
        <span className={styles.chatMeta}>{w.purpose.accentLabel}</span>
        <div className={styles.swatchRow}>
          {BURROW_ACCENTS.map((c) => {
            const selected = effectiveAccent === c;
            return (
              <button
                key={c}
                type="button"
                aria-pressed={selected}
                aria-label={w.accents[c]}
                title={w.accents[c]}
                disabled={disabled}
                className={cx(styles.swatchBtn, accentClassName(c), selected && styles.swatchBtnSelected)}
                onClick={() => onChange({ purpose: value ?? 'general', accent: c })}
              />
            );
          })}
        </div>
      </div>

      {onApplyDefaultsChange && (
        <label className={styles.purposeCheckbox}>
          <input
            type="checkbox"
            checked={applyDefaults === true}
            disabled={disabled}
            onChange={(e) => onApplyDefaultsChange(e.target.checked)}
          />
          <span>{w.purpose.applyDefaults}</span>
        </label>
      )}
    </div>
  );
}

/** Plain-English 4-point explanation of why running separate purpose-built Whombats beats one giant assistant. */
export function WhyMultipleWhombats() {
  const { locale } = useWebI18n();
  const why = whyMultipleWhombats(locale);

  return (
    <section className={styles.whyBox} aria-label={why.title}>
      <div>
        <h3 className={styles.nudgeTitle}>
          <Layers size={15} aria-hidden="true" />
          <span>{why.title}</span>
        </h3>
        <p className={styles.nudgeBody}>{why.intro}</p>
      </div>
      <div className={styles.whyGrid}>
        {why.points.map((pt) => (
          <div key={pt.id} className={styles.whyItem}>
            <h4 className={styles.whyItemTitle}>{pt.title}</h4>
            <p className={styles.whyItemBody}>{pt.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

export interface PurposePromptBannerProps {
  name: string;
  onSave: (next: { purpose: BurrowPurpose; accent: BurrowAccent; applyDefaults: boolean }) => Promise<void>;
  onDismiss: () => void;
}

/**
 * Quiet, non-blocking one-time migration prompt shown for existing Whombats whose purpose hasn't been picked yet.
 */
export function PurposePromptBanner({ name, onSave, onDismiss }: PurposePromptBannerProps) {
  const { locale } = useWebI18n();
  const w = unifiedWords(locale).purpose;
  const [expanded, setExpanded] = useState(false);
  const [purpose, setPurpose] = useState<BurrowPurpose>('home');
  const [accent, setAccent] = useState<BurrowAccent>('green');
  const [applyDefaults, setApplyDefaults] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const submit = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await onSave({ purpose, accent, applyDefaults });
    } catch {
      setSaveError(w.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={cx(styles.nudgeBanner, accentClassName(accent))} aria-label={w.promptTitle(name)}>
      <h2 className={styles.nudgeTitle}>
        <Sparkles size={15} aria-hidden="true" />
        <span>{w.promptTitle(name)}</span>
      </h2>
      <p className={styles.nudgeBody}>{w.promptBody}</p>
      {saveError && (
        <p className={styles.inlineError} role="alert">
          {saveError}
        </p>
      )}
      {!expanded ? (
        <div className={styles.actionsRow}>
          <Button variant="primary" size="sm" onClick={() => setExpanded(true)}>
            {w.promptAction}
          </Button>
          <Button variant="ghost" size="sm" onClick={onDismiss}>
            {w.dismiss}
          </Button>
        </div>
      ) : (
        <>
          <PurposePicker
            value={purpose}
            accent={accent}
            onChange={(n) => {
              setPurpose(n.purpose);
              setAccent(n.accent);
            }}
            applyDefaults={applyDefaults}
            onApplyDefaultsChange={setApplyDefaults}
            showHeading={false}
            disabled={saving}
          />
          <div className={styles.actionsRow}>
            <Button variant="primary" size="sm" disabled={saving} onClick={() => void submit()}>
              {saving ? w.saving : w.save}
            </Button>
            <Button variant="ghost" size="sm" disabled={saving} onClick={onDismiss}>
              {w.skip}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

export interface SplitNudgeBannerProps {
  currentPurpose: BurrowPurpose | null | undefined;
  currentName: string;
  target: SplitNudgeTarget;
  onAddWhombatUrl?: string;
}

/**
 * Calm contextual tip shown when connecting a domain (Home, Helpdesk, Software, Finance) that normally benefits
 * from its own isolated Whombat. Never blocks the action.
 */
export function SplitNudgeBanner({
  currentPurpose,
  currentName,
  target,
  onAddWhombatUrl = `${ACCOUNT_SITE_URL}/add`,
}: SplitNudgeBannerProps) {
  const { locale } = useWebI18n();
  const [dismissed, setDismissed] = useState(false);
  const nudge = splitNudgeFor(currentPurpose, target, currentName, locale);
  if (!nudge || dismissed) return null;

  const sameOrigin = typeof window !== 'undefined' && window.location.origin === ACCOUNT_SITE_URL;
  const href = sameOrigin ? '/add' : onAddWhombatUrl;

  return (
    <aside
      className={cx(styles.nudgeBanner, accentClassName(nudge.recommendedAccent))}
      aria-label={nudge.title}
    >
      <h3 className={styles.nudgeTitle}>
        <PurposeGlyph purpose={nudge.recommendedPurpose} size={15} />
        <span>{nudge.title}</span>
      </h3>
      <p className={styles.nudgeBody}>{nudge.body}</p>
      <div className={styles.actionsRow}>
        <ButtonLink
          variant="primary"
          size="sm"
          href={href}
          {...(!sameOrigin && { target: '_blank', rel: 'noopener noreferrer' })}
        >
          <span>{nudge.addLabel}</span>
          {!sameOrigin && <ExternalLink size={13} aria-hidden="true" />}
        </ButtonLink>
        <Button variant="ghost" size="sm" onClick={() => setDismissed(true)}>
          {nudge.keepLabel}
        </Button>
      </div>
    </aside>
  );
}

const STAY_DIRECT_KEY = 'whombat:stay-direct';

export function wantsDirectBoxPage(): boolean {
  if (typeof window === 'undefined') return true;
  const params = new URLSearchParams(window.location.search);
  if (params.get('direct') === '1') {
    try {
      window.localStorage.setItem(STAY_DIRECT_KEY, '1');
    } catch {
      // ignore
    }
    return true;
  }
  try {
    return (
      window.localStorage.getItem(STAY_DIRECT_KEY) === '1' ||
      window.sessionStorage.getItem(STAY_DIRECT_KEY) === '1'
    );
  } catch {
    return false;
  }
}

export interface BoxAppHandoffBannerProps {
  host: string;
  /** Pinned box PeerId handed off in the fragment so `app.whombat.com` can enroll this browser over its door. */
  peerId?: string | null;
  name?: string | null;
  /**
   * Optional async builder called from an already-signed-in box page to mint a one-time `/add-device#…` handoff URL
   * on `app.whombat.com` so the user joins in one click without needing an existing `app.whombat.com` passkey.
   */
  onOpenApp?: () => Promise<string | null>;
}

/**
 * Calm handoff banner shown at the top of `<name>.whombat.app` pointing browsers to `https://app.whombat.com`
 * with a quiet "Open this Whombat directly" fallback that remembers the user's preference in this browser.
 */
export function BoxAppHandoffBanner({ host, peerId, name, onOpenApp }: BoxAppHandoffBannerProps) {
  const { locale } = useWebI18n();
  const [stayDirect, setStayDirect] = useState(wantsDirectBoxPage);
  const [opening, setOpening] = useState(false);
  const w = unifiedWords(locale).handoff;
  const displayName = name?.trim() || host;
  const appHref = `${ACCOUNT_SITE_URL}/?open=${encodeURIComponent(host)}${peerId ? `#peer=${encodeURIComponent(peerId)}` : ''}`;

  if (stayDirect) return null;

  const chooseDirect = () => {
    try {
      window.localStorage.setItem(STAY_DIRECT_KEY, '1');
    } catch {
      // ignore
    }
    setStayDirect(true);
  };

  const handleOpenApp = async () => {
    if (!onOpenApp) {
      window.location.assign(appHref);
      return;
    }
    setOpening(true);
    try {
      const target = await onOpenApp().catch(() => null);
      window.location.assign(target || appHref);
    } finally {
      setOpening(false);
    }
  };

  return (
    <section className={styles.handoffBanner} aria-label={w.title(displayName)}>
      <Layers size={15} aria-hidden="true" />
      <span className={styles.handoffCopy}>
        <strong>{w.title(displayName)}</strong> · {w.body}
      </span>
      {onOpenApp ? (
        <Button variant="primary" size="sm" disabled={opening} onClick={() => void handleOpenApp()}>
          {w.openApp}
        </Button>
      ) : (
        <ButtonLink variant="primary" size="sm" href={appHref}>
          {w.openApp}
        </ButtonLink>
      )}
      <button type="button" className={styles.handoffDirectLink} onClick={chooseDirect}>
        {w.stayDirect}
      </button>
    </section>
  );
}

/**
 * Full-screen calm redirect interstitial shown on claimed `<name>.whombat.app` subdomains so owners stay inside
 * `app.whombat.com` with one passkey. Offers a 1-click handoff (minting `/add-device#…` when enrolled) and a tucked-away
 * emergency link to open the direct box page anyway.
 */
export function BoxAppMovedInterstitial({
  host,
  peerId,
  name,
  onOpenApp,
  onStayDirect,
}: BoxAppHandoffBannerProps & { onStayDirect: () => void }) {
  const { locale } = useWebI18n();
  const [opening, setOpening] = useState(false);
  const signIn = unifiedWords(locale).signIn;
  const handoff = unifiedWords(locale).handoff;
  const displayName = name?.trim() || host;
  const appHref = `${ACCOUNT_SITE_URL}/?open=${encodeURIComponent(host)}${peerId ? `#peer=${encodeURIComponent(peerId)}` : ''}`;

  const chooseDirect = () => {
    try {
      window.sessionStorage.setItem(STAY_DIRECT_KEY, '1');
    } catch {
      // ignore
    }
    onStayDirect();
  };

  const handleOpenApp = async () => {
    if (!onOpenApp) {
      window.location.assign(appHref);
      return;
    }
    setOpening(true);
    try {
      const target = await onOpenApp().catch(() => null);
      window.location.assign(target || appHref);
    } finally {
      setOpening(false);
    }
  };

  return (
    <AuthLayout
      kicker={host}
      title={signIn.subdomainMovedTitle}
      sub={signIn.subdomainMovedBody(displayName)}
      tip={handoff.body}
    >
      <div className={styles.actionsRow}>
        {onOpenApp ? (
          <Button variant="primary" size="lg" disabled={opening} onClick={() => void handleOpenApp()}>
            {handoff.openApp}
          </Button>
        ) : (
          <ButtonLink variant="primary" size="lg" href={appHref}>
            {handoff.openApp}
          </ButtonLink>
        )}
      </div>
      <div className={styles.actionsRow}>
        <Button variant="link" size="sm" onClick={chooseDirect} data-testid="subdomain-emergency-direct">
          {signIn.subdomainMovedEmergency}
        </Button>
      </div>
    </AuthLayout>
  );
}
