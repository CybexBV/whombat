import { useHouseDevicesPages } from '@whombat/client/house/react';
import { HOUSE_FOR_YOU_MAX, type HouseOverview, type HouseTile, type HouseTileRef } from '@whombat/core';
import { useEffect, useRef } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import { CloseGlyph } from './HouseIcons';
import { useDialogFocus } from './useDialogFocus';

export interface HousePickSheetProps {
  burrow: string;
  overview: HouseOverview;
  onPin: (ref: HouseTileRef, label: string) => void;
  onClose: () => void;
}

export function tileRefOf(tile: HouseTile): HouseTileRef {
  switch (tile.kind) {
    case 'room':
      return { kind: 'room', roomId: tile.roomId };
    case 'device':
      return { kind: 'device', deviceId: tile.deviceId };
    case 'scene':
      return { kind: 'scene', sceneId: tile.sceneId };
    case 'door':
      return { kind: 'door', deviceId: tile.deviceId, capabilityId: tile.capabilityId };
    case 'technical':
      return { kind: 'technical' };
  }
}

export function tileRefKey(ref: HouseTileRef): string {
  switch (ref.kind) {
    case 'room':
      return `room:${ref.roomId}`;
    case 'device':
      return `device:${ref.deviceId}`;
    case 'scene':
      return `scene:${ref.sceneId}`;
    case 'door':
      return `door:${ref.deviceId}:${ref.capabilityId}`;
    case 'technical':
      return 'technical';
  }
}

export function HousePickSheet({ burrow, overview, onPin, onClose }: HousePickSheetProps) {
  const { t } = useWebI18n();
  const devices = useHouseDevicesPages(burrow, 'all');
  const sheetRef = useRef<HTMLDivElement>(null);
  useDialogFocus(true, sheetRef);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pinnedKeys = new Set(overview.forYou.map((tile) => tileRefKey(tileRefOf(tile))));
  const atLimit = overview.forYou.length >= HOUSE_FOR_YOU_MAX;

  const roomNameById = new Map<string, string>();
  const options: { key: string; name: string; kindLabel: string; ref: HouseTileRef }[] = [];

  for (const group of overview.groups) {
    for (const room of group.rooms) {
      roomNameById.set(room.id, room.name);
      const ref: HouseTileRef = { kind: 'room', roomId: room.id };
      const key = tileRefKey(ref);
      if (!pinnedKeys.has(key)) {
        options.push({
          key,
          name: room.name,
          kindLabel: `${t('house.kindRoom')} · ${group.name}`,
          ref,
        });
      }
    }
  }

  for (const dev of devices.devices) {
    if (dev.hidden || dev.gone || dev.placement !== 'room') continue;
    const primaryKind = dev.primaryKinds.find(
      (k) => k === 'light' || k === 'switch' || k === 'cover' || k === 'climate',
    );
    if (!primaryKind) continue;
    const ref: HouseTileRef = { kind: 'device', deviceId: dev.id };
    const key = tileRefKey(ref);
    if (!pinnedKeys.has(key)) {
      const kindWord =
        primaryKind === 'light'
          ? t('house.kindLight')
          : primaryKind === 'switch'
            ? t('house.kindSwitch')
            : primaryKind === 'cover'
              ? t('house.kindCover')
              : t('house.kindClimate');
      const roomName = dev.roomId ? roomNameById.get(dev.roomId) : undefined;
      options.push({
        key,
        name: dev.name,
        kindLabel: roomName ? `${kindWord} · ${roomName}` : kindWord,
        ref,
      });
    }
  }

  for (const door of overview.doors ?? []) {
    const ref: HouseTileRef = { kind: 'door', deviceId: door.deviceId, capabilityId: door.capabilityId };
    const key = tileRefKey(ref);
    if (!pinnedKeys.has(key)) {
      options.push({ key, name: door.name, kindLabel: t('house.kindDoor'), ref });
    }
  }

  if (overview.technical && overview.technical.length > 0 && !pinnedKeys.has('technical')) {
    options.push({
      key: 'technical',
      name: t('house.technicalTileTitle'),
      kindLabel: t('house.kindTechnical'),
      ref: { kind: 'technical' },
    });
  }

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
          {options.length === 0 ? (
            <p className={styles.hint}>{t('house.pickEmpty')}</p>
          ) : (
            options.map((opt) => (
              <div key={opt.key} className={styles.ctl}>
                <div className={styles.ctlTx}>
                  <b>{opt.name}</b>
                  <small>{opt.kindLabel}</small>
                </div>
                <div className={styles.ctlEnd}>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    disabled={atLimit}
                    onClick={() => onPin(opt.ref, opt.name)}
                  >
                    {t('house.pickPin')}
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </>
  );
}
