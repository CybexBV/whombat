import { HOUSE_PATH, HOUSE_SETUP_PATH } from '@whombat/client/house';
import { useHouseStatus } from '@whombat/client/house/status';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import { AppLink } from '../files/AppLink';
import styles from './House.module.css';
import { HomeGlyph } from './HouseIcons';

/**
 * Shown on Home Assistant, Victron and Protect connection pages:
 * - When a house exists (on Home Assistant): replaces Controls, Rooms and Home now with a link to House.
 * - When no house exists yet (on HA, Victron or Protect): offers "Set up House".
 */
export function HouseConnectionBanner({ mode }: { mode: 'in-house' | 'setup' }) {
  const { t } = useWebI18n();
  const isSetup = mode === 'setup';
  return (
    <div className={styles.connCard} data-house-banner={mode}>
      <span className={styles.doorIc}>
        <HomeGlyph size={18} strokeWidth={1.8} />
      </span>
      <div className={styles.connCardBody}>
        <b>{isSetup ? t('house.conn.setupTitle') : t('house.conn.inHouseTitle')}</b>
        <p>{isSetup ? t('house.conn.setupBody') : t('house.conn.inHouseBody')}</p>
      </div>
      <AppLink
        href={isSetup ? HOUSE_SETUP_PATH : HOUSE_PATH}
        className={cx(styles.btn, styles.btnSm, isSetup && styles.btnPrimary)}
      >
        {isSetup ? t('house.conn.setupAction') : t('house.conn.openHouse')}
      </AppLink>
    </div>
  );
}

/** Settings → House page: opens House setup when no house exists, or links to House once active. */
export function HouseSettingsPage({ burrow }: { burrow: string }) {
  const { t } = useWebI18n();
  const house = useHouseStatus(burrow);
  const name = house.houseStatus?.exists ? house.houseStatus.name : t('house.place');
  return (
    <section aria-labelledby="settings-house-heading">
      <h2 id="settings-house-heading">{t('house.settingsPage.title')}</h2>
      <p className={styles.hint}>{t('house.settingsPage.lead')}</p>
      <div className={styles.connCard} style={{ marginTop: 16 }}>
        <span className={styles.doorIc}>
          <HomeGlyph size={18} strokeWidth={1.8} />
        </span>
        <div className={styles.connCardBody}>
          <b>{house.shown ? name : t('house.setup.title')}</b>
          <p>
            {house.shown ? t('house.settingsPage.alreadySetUp', { name }) : t('house.settingsPage.notSetUp')}
          </p>
        </div>
        <AppLink
          href={house.shown ? HOUSE_PATH : HOUSE_SETUP_PATH}
          className={cx(styles.btn, styles.btnSm, !house.shown && styles.btnPrimary)}
        >
          {house.shown ? t('house.conn.openHouse') : t('house.conn.setupAction')}
        </AppLink>
      </div>
    </section>
  );
}
