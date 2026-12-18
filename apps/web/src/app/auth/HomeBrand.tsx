/**
 * Whombat Home's logo where its pages show a brand (docs/decisions/product-apps.md): Home's symbol with its name drawn
 * in, in the account site's top bar and in the sign-in frame's aside, where Whombat's pages show Whombat's. Kept apart
 * and light (no box or account code), so the sign-in frame can show it without loading Home's pages.
 */
import { WhombatLogo } from '@whombat/brand/logo';
import { useWebI18n } from '../../i18n/provider';
import styles from './HomeBrand.module.css';

/** Home's own app icon (`home.webmanifest`), where Whombat's pages show Dusty. */
export const HOME_APP_ICON = '/home-icon-192.png';

/** Home's horizontal logo, `height` px tall like Whombat's beside it (23 in the aside, 22 in the top bar). */
export function HomeBrand({ height = 23, className }: { height?: number; className?: string }) {
  const { t } = useWebI18n();
  return (
    <span className={className ? `${styles.brand} ${className}` : styles.brand} data-brand="home">
      <WhombatLogo product="home" variant="lockup" height={height} label={t('pe.home.name')} />
    </span>
  );
}
