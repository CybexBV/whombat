/**
 * Whombat Home's name where its pages show a brand (docs/decisions/product-apps.md): its house mark and its name, in
 * the account site's top bar and in the sign-in frame's aside. Kept apart and light (no box or account code), so the
 * sign-in frame can show it without loading Home's pages.
 */
import { House } from 'lucide-react';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import styles from './HomeBrand.module.css';

/** Home's own app icon (`home.webmanifest`): the Whombat face under a roof, on Home's wood tone. */
export const HOME_APP_ICON = '/home-icon-192.png';

export function HomeBrand() {
  const { t } = useWebI18n();
  return (
    <span className={styles.brand} data-brand="home">
      <span className={styles.mark} aria-hidden="true">
        <Icon icon={House} size={16} />
      </span>
      <span>{t('pe.home.name')}</span>
    </span>
  );
}
