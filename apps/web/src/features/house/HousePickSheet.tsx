import {
  formatHouseTechnicalName,
  type HouseForYouOptionKind,
  houseForYouOptions,
} from '@whombat/client/house';
import { useHouseDevicesPages } from '@whombat/client/house/react';
import { HOUSE_FOR_YOU_MAX, type HouseOverview, type HouseTileRef } from '@whombat/core';
import { useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import { CloseGlyph } from './HouseIcons';
import { HousePickScenes } from './HouseLater';
import { useDialogFocus } from './useDialogFocus';

export interface HousePickSheetProps {
  burrow: string;
  /** A member pins rooms, doors and Technical: the list of every device is the owner's. */
  member?: boolean;
  overview: HouseOverview;
  onPin: (ref: HouseTileRef) => void;
  onClose: () => void;
}

const KIND_WORD = {
  room: 'house.kindRoom',
  light: 'house.kindLight',
  switch: 'house.kindSwitch',
  cover: 'house.kindCover',
  climate: 'house.kindClimate',
  door: 'house.kindDoor',
  technical: 'house.kindTechnical',
} as const satisfies Record<HouseForYouOptionKind, string>;

export function HousePickSheet({ burrow, member = false, overview, onPin, onClose }: HousePickSheetProps) {
  const { t, tag: locale } = useWebI18n();
  const [query, setQuery] = useState('');
  // The box pages its devices and searches them itself, so a house of hundreds can still pin any light.
  const devices = useHouseDevicesPages(burrow, 'all', query, { enabled: !member });
  // A house that fits on one page lists everything at once, as the reference does; a larger one gets a search.
  const searchable = devices.hasMore || query.trim() !== '';
  const sheetRef = useRef<HTMLDivElement>(null);
  useDialogFocus(true, sheetRef);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const atLimit = overview.forYou.length >= HOUSE_FOR_YOU_MAX;
  const technicalWord = t('house.technical');
  const technicalName = formatHouseTechnicalName(overview, locale) ?? technicalWord;
  const technicalNames = [technicalName, technicalWord];
  const options = houseForYouOptions(overview, devices.devices, { query, technicalNames }).map((option) => ({
    ...option,
    label: option.name ?? technicalName,
    kindLabel: [t(KIND_WORD[option.kind]), option.where].filter(Boolean).join(' · '),
  }));

  return (
    <>
      <div className={styles.scrim} onClick={onClose} aria-hidden="true" />
      <div
        ref={sheetRef}
        tabIndex={-1}
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-label={t('house.pickTitle')}
      >
        <div className={styles.shd}>
          <div>
            <h2>{t('house.pickTitle')}</h2>
            <small>{t('house.pickCount', { count: overview.forYou.length, max: HOUSE_FOR_YOU_MAX })}</small>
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
          {searchable ? (
            <input
              type="search"
              className={styles.input}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('house.pickSearch')}
              aria-label={t('house.pickSearch')}
            />
          ) : null}
          {options.length === 0 && !devices.isFetching ? (
            <p className={styles.hint}>
              {query.trim() ? t('house.pickNoMatch', { query: query.trim() }) : t('house.pickEmpty')}
            </p>
          ) : (
            options.map((opt) => (
              <div key={opt.key} className={styles.ctl}>
                <div className={styles.ctlTx}>
                  <b>{opt.label}</b>
                  <small>{opt.kindLabel}</small>
                </div>
                <div className={styles.ctlEnd}>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    disabled={atLimit}
                    onClick={() => onPin(opt.ref)}
                  >
                    {t('house.pickPin')}
                  </button>
                </div>
              </div>
            ))
          )}
          <HousePickScenes
            burrow={burrow}
            overview={overview}
            query={query}
            atLimit={atLimit}
            onPin={onPin}
          />
          {devices.hasMore ? (
            <div className={styles.fieldRow}>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm)}
                onClick={devices.more}
                disabled={devices.isFetching}
              >
                {t('house.showMore')}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}
