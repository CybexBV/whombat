import { WhombatAvatar } from '@whombat/avatars/react';
import { formatHouseName, formatHouseStatus } from '@whombat/client/house';
import { houseHistoryAvailable } from '@whombat/client/house-history';
import { useSessionProtocol } from '@whombat/client/react';
import type { HouseTechnicalDevice, Principal } from '@whombat/core';
import { useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import { AppLink } from '../files/AppLink';
import { PrincipalAvatar } from '../messaging/PrincipalAvatar';
import styles from './House.module.css';
import { HouseEnergySection } from './HouseEnergySection';
import { CloseGlyph } from './HouseIcons';
import { HouseDeviceDetailView } from './HouseRoomSheet';
import { useDialogFocus } from './useDialogFocus';

export interface HouseTechnicalSheetProps {
  burrow: string;
  devices: readonly HouseTechnicalDevice[];
  /** The house's own name for its Technical part, under the sheet's title; null when it has none. */
  name: string | null;
  /** How everything is doing in a few words (the Technical row's first part), under the title when there's no name. */
  line: string;
  assistantName: string;
  agent?: Principal | undefined;
  /** A member's sheet: no “ask the assistant” note, which is the owner's. */
  member?: boolean;
  onClose: () => void;
}

export function HouseTechnicalSheet({
  burrow,
  devices,
  name,
  line,
  assistantName,
  agent,
  member = false,
  onClose,
}: HouseTechnicalSheetProps) {
  const { t, tag: locale } = useWebI18n();
  const [detailDeviceId, setDetailDeviceId] = useState<string | null>(null);
  const historyOn = houseHistoryAvailable(useSessionProtocol());
  const sheetRef = useRef<HTMLDivElement>(null);
  useDialogFocus(true, sheetRef);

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
      <div
        ref={sheetRef}
        tabIndex={-1}
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-label={t('house.technical')}
      >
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
                {name ? <small>{name}</small> : <small data-house-live="">{line}</small>}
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
                if (dev.extraReadingCount > 0) {
                  return (
                    <button
                      key={dev.deviceId}
                      type="button"
                      className={cx(styles.ctl, styles.ctlRowBtn, dev.stale && styles.stale)}
                      onClick={() => setDetailDeviceId(dev.deviceId)}
                    >
                      <div className={styles.ctlTx}>
                        <b>{name}</b>
                        {statusText ? <small>{statusText}</small> : null}
                      </div>
                    </button>
                  );
                }
                return (
                  <div key={dev.deviceId} className={cx(styles.ctl, dev.stale && styles.stale)}>
                    <div className={styles.ctlTx}>
                      <b>{name}</b>
                      {statusText ? <small>{statusText}</small> : null}
                    </div>
                  </div>
                );
              })}
              {member ? null : (
                <AppLink href="/chat" className={styles.asknote}>
                  {agent ? <PrincipalAvatar principal={agent} size={26} /> : <WhombatAvatar size={26} />}
                  <span>{t('house.technicalAsk', { name: assistantName })}</span>
                </AppLink>
              )}
              {historyOn ? <HouseEnergySection burrow={burrow} hideWhenEmpty /> : null}
            </div>
          </>
        )}
      </div>
    </>
  );
}
