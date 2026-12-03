import { formatHouseName, formatHouseStatus } from '@whombat/client/house';
import type { HouseTechnicalDevice } from '@whombat/core';
import { useEffect, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import { AppLink } from '../files/AppLink';
import styles from './House.module.css';
import { CloseGlyph } from './HouseIcons';
import { HouseDeviceDetailView } from './HouseRoomSheet';

export interface HouseTechnicalSheetProps {
  burrow: string;
  devices: readonly HouseTechnicalDevice[];
  assistantName: string;
  onClose: () => void;
}

export function HouseTechnicalSheet({ burrow, devices, assistantName, onClose }: HouseTechnicalSheetProps) {
  const { t, tag: locale } = useWebI18n();
  const [detailDeviceId, setDetailDeviceId] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (detailDeviceId) setDetailDeviceId(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detailDeviceId, onClose]);

  return (
    <>
      <div className={styles.scrim} onClick={onClose} aria-hidden="true" />
      <div className={styles.sheet} role="dialog" aria-modal="true" aria-label={t('house.technical')}>
        {detailDeviceId ? (
          <HouseDeviceDetailView
            burrow={burrow}
            deviceId={detailDeviceId}
            onBack={() => setDetailDeviceId(null)}
            onClose={onClose}
          />
        ) : (
          <>
            <div className={styles.shd}>
              <div>
                <h2>{t('house.technical')}</h2>
                <small>{t('house.technicalSub')}</small>
              </div>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSq, styles.shdEnd)}
                onClick={onClose}
                aria-label={t('common.close')}
              >
                <CloseGlyph size={18} strokeWidth={1.8} />
              </button>
            </div>
            <div className={styles.sbd}>
              <h3>{t('house.technicalNow')}</h3>
              {devices.map((dev) => {
                const name = formatHouseName(dev.name, dev.nameKey, dev.nameNumber, null, locale);
                const statusText = dev.status
                  ? formatHouseStatus(dev.status, locale)
                  : dev.readings
                      .map((r) => `${r.value ?? ''}${r.unit ? ` ${r.unit}` : ''}`.trim())
                      .filter(Boolean)
                      .join(' · ');
                return (
                  <div key={dev.deviceId} className={cx(styles.ctl, dev.stale && styles.stale)}>
                    <div className={styles.ctlTx}>
                      <b>{name}</b>
                      {statusText ? <small>{statusText}</small> : null}
                    </div>
                    {dev.extraReadingCount > 0 ? (
                      <div className={styles.ctlEnd}>
                        <button
                          type="button"
                          className={cx(styles.btn, styles.btnSm)}
                          onClick={() => setDetailDeviceId(dev.deviceId)}
                        >
                          {t('house.moreDetail')}
                        </button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
              <AppLink href="/chat" className={styles.asknote}>
                <span className={styles.dusty} data-avatar="" aria-hidden="true">
                  {assistantName.charAt(0).toUpperCase()}
                </span>
                <span>{t('house.technicalAsk', { name: assistantName })}</span>
              </AppLink>
            </div>
          </>
        )}
      </div>
    </>
  );
}
