import { Link, useCanGoBack, useRouter } from '@tanstack/react-router';
import {
  type AppProduct,
  MobilePage,
  mobileText,
  SeeDevicesLink,
  usePhoneAppSources,
} from '../../features/mobile';

/**
 * `/mobile` where it keeps its own page: signed out of a Whombat (fixture mode, the self-hosted server), sign a phone in
 * by QR code and get the app (AP-521). With a Whombat open the route sends the person to Settings → Sign-in and security → Phone app, inside
 * the app (settings-phone-link.md SPL-23). Back returns to the page the person came from, or to the start when they
 * opened this address directly. `/mobile?app=home` stays here for Whombat Home: its code signs the Home app in to the
 * account and names no Whombat, and a Whombat's own page links its download to the hosted page.
 */
export function MobileInfoPage({ app = 'whombat' }: { app?: AppProduct }) {
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const { signIn, whombatName, loadDownload } = usePhoneAppSources(app);
  return (
    <MobilePage
      app={app}
      signIn={signIn}
      whombatName={app === 'home' ? null : whombatName}
      loadDownload={loadDownload}
      back={
        <Link
          to="/"
          onClick={(e) => {
            if (!canGoBack) return;
            e.preventDefault();
            router.history.back();
          }}
        >
          {mobileText(app).back}
        </Link>
      }
      devices={app === 'home' ? undefined : <SeeDevicesLink />}
    />
  );
}
