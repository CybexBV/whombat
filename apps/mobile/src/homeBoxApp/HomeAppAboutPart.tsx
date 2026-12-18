/**
 * This app, in a home's Settings in the Whombat Home app: its version and build (what support asks for), What’s new in
 * Whombat Home on the web app's page (public, so the browser opens it) and the privacy policy, in the card Whombat's
 * About has (`VersionCard`). Only the Home app shows it (`SettingsPage.tsx`): inside the Whombat app, its own About
 * says which app it is.
 */
import { useI18n } from '../i18n';
import { openSignInPage } from '../managed/openSignInPage';
import { LinkRow } from '../managed/ui';
import { whatsNewRow, whatsNewUrl } from '../managed/whatsNew';
import { VersionCard } from '../settings/VersionCard';

export function HomeAppAboutPart() {
  const { rawLocale } = useI18n();
  const row = whatsNewRow(rawLocale, 'home');
  return (
    <VersionCard>
      <LinkRow
        title={row.title}
        body={row.body}
        label={row.label}
        onPress={() => void openSignInPage(whatsNewUrl('home'))}
      />
    </VersionCard>
  );
}
