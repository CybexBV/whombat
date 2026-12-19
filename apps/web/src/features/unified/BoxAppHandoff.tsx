/**
 * Direct-box handoff banner and moved interstitial kept separate from `PurposePicker.tsx` so `BoxRoot` does not
 * import `@whombat/core` or purpose icons during initial boot.
 */
import { ACCOUNT_SITE_URL } from '@whombat/client/managed/boot';
import { unifiedWords } from '@whombat/client/unified/boot';
import { Layers } from 'lucide-react';
import { useState } from 'react';
import { AuthLayout } from '../../app/auth/AuthLayout';
import { Button, ButtonLink } from '../../components/Button';
import { useWebI18n } from '../../i18n/provider';
import styles from './unified.module.css';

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
