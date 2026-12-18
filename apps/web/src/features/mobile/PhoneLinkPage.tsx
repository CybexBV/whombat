import { type PhoneSignInLink, parsePhoneSignInLink } from '@whombat/client/managed';
import { phoneSignInPath } from '@whombat/protocol/session';
import { useState } from 'react';
import { AuthLayout } from '../../app/auth/AuthLayout';
import { Button, ButtonLink } from '../../components/Button';
import { MOBILE_TEXT } from './copy';
import { DownloadCard, type DownloadLoader } from './DownloadCard';
import { mobileText } from './homeCopy';
import styles from './mobile.module.css';
import { type AppProduct, appSchemeLink, mobileAppOf, phoneLinkAppOf } from './product';

/** The link this page load came with, and the app it is for (memory only: a reload forgets it). */
let held: { app: AppProduct; link: PhoneSignInLink | null } | null = null;

/**
 * The QR code's link held for this page (AP-526): read once from the fragment, which then leaves the address bar and
 * history (like every secret link here). Never sent anywhere, never redeemed in a browser: only the app redeems it.
 * Each app's page reads only its own link (`/auth/phone` Whombat's, `/home/auth/phone` Home's).
 */
export function takePhoneLink(
  loc: Pick<Location, 'href' | 'origin' | 'pathname' | 'hash'>,
): PhoneSignInLink | null {
  const app = phoneLinkAppOf(loc.pathname);
  if (!app) return null;
  if (loc.hash) {
    held = { app, link: parsePhoneSignInLink(loc.href, [loc.origin], app) };
    window.history.replaceState(null, '', phoneSignInPath(app));
  }
  return held?.app === app ? held.link : null;
}

/**
 * The same link in the app's own scheme (`whombat://auth/phone#…`, Home's `whombat-home://home/auth/phone#…`): opens
 * that app where it is installed.
 */
export function appLink(link: PhoneSignInLink, app: AppProduct = 'whombat'): string {
  const params = new URLSearchParams({ t: link.token, k: link.key });
  if (link.appliance) {
    params.set('d', link.appliance.device);
    params.set('p', link.appliance.peerId);
  }
  return appSchemeLink(app, params);
}

/**
 * `/auth/phone` in a browser (AP-526), and Home's `/home/auth/phone`: a phone without the app scanned the QR code with
 * its camera, or someone opened the link on a computer. Open it in the app, get the app, or scan it with the app. No
 * sign-in needed; nothing here uses the token. The page is the app's whose path it is on (`app` when the page around
 * it already knows).
 */
export function PhoneLinkPage({ loadDownload, app }: { loadDownload: DownloadLoader; app?: AppProduct }) {
  const [product] = useState<AppProduct>(() => app ?? phoneLinkAppOf(window.location.pathname) ?? 'whombat');
  const [link] = useState(() => takePhoneLink(window.location));
  const t = mobileText(product).landing;
  return (
    <AuthLayout kicker={t.kicker} title={t.title} sub={t.sub} tip={t.tip} product={product}>
      <div className={styles.stack} data-app={product}>
        <div className={styles.landingOpen}>
          {link ? (
            <ButtonLink variant="primary" size="xl" href={appLink(link, product)} data-testid="open-in-app">
              {t.open}
            </ButtonLink>
          ) : (
            <p className={styles.note} role="status">
              {t.broken}
            </p>
          )}
          <p className={styles.landingLine}>{t.noApp}</p>
        </div>
        <DownloadCard load={loadDownload} app={product} />
        <p className={styles.landingLine}>{t.computer}</p>
      </div>
    </AuthLayout>
  );
}

/**
 * `/mobile` without a sign-in (AP-526): the download for anyone, since the phone app's “Update the app” opens this
 * page in the phone's browser, and a phone there usually isn't signed in to the web. Signed in, `/mobile` is the QR page.
 * `/mobile?app=home` is Whombat Home's (`app` when the page around it already knows).
 */
export function PublicMobilePage({
  loadDownload,
  onSignIn,
  app,
}: {
  loadDownload: DownloadLoader;
  onSignIn: () => void;
  app?: AppProduct;
}) {
  const [product] = useState<AppProduct>(() => app ?? mobileAppOf(window.location.search));
  const t = mobileText(product).public;
  return (
    <AuthLayout kicker={MOBILE_TEXT.kicker} title={t.title} sub={t.sub} tip={t.tip} product={product}>
      <div className={styles.stack} data-app={product}>
        <DownloadCard load={loadDownload} app={product} />
        <div>
          <Button variant="secondary" size="md" onClick={onSignIn}>
            {t.signIn}
          </Button>
        </div>
      </div>
    </AuthLayout>
  );
}
