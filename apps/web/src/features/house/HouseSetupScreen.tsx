import {
  formatHouseError,
  HOUSE_PATH,
  houseRefusal,
  houseSetupPreviewAvailable,
  isHouseSourceCatalogId,
} from '@whombat/client/house';
import { useHousePreview, useHouseSetup } from '@whombat/client/house/react';
import { useHomeOverview, useSessionProtocol } from '@whombat/client/react';
import type { HouseDeviceClass } from '@whombat/core';
import { Fragment, useMemo, useState } from 'react';
import { useNavigateHref } from '../../app/routing/navigation';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';

export interface HouseSetupScreenProps {
  burrow: string;
}

export function HouseSetupScreen({ burrow }: HouseSetupScreenProps) {
  const { t, tag: locale } = useWebI18n();
  const navigate = useNavigateHref();
  const toast = useToast();
  const protocol = useSessionProtocol();
  const hasPreview = !protocol || houseSetupPreviewAvailable(protocol);
  const setup = useHouseSetup(burrow);
  const { data: home } = useHomeOverview({ params: { burrow } }, { enabled: !hasPreview });

  const [selectedIds, setSelectedIds] = useState<string[] | undefined>(undefined);
  const [picks, setPicks] = useState<Record<string, HouseDeviceClass>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Preview all eligible sources once and filter locally as sources are toggled.
  const previewQuery = useHousePreview(burrow, { enabled: hasPreview });
  const preview = previewQuery.data;

  const sources = useMemo(() => {
    if (preview) return preview.sources;
    if (!hasPreview && home?.things) {
      return home.things
        .filter((th) => th.kind === 'connection' && isHouseSourceCatalogId(th.catalogId))
        .map((th) => ({
          connectionId: th.id.replace(/^connection:/, ''),
          engine:
            th.catalogId === 'victron'
              ? ('victron' as const)
              : th.catalogId === 'unifi_protect'
                ? ('protect' as const)
                : ('homeassistant' as const),
          name: th.name,
          readOnly: th.catalogId !== 'homeassistant',
          selected: selectedIds ? selectedIds.includes(th.id.replace(/^connection:/, '')) : true,
          answering: true,
          roomCount: 0,
          deviceCount: 0,
        }));
    }
    return [];
  }, [preview, hasPreview, home?.things, selectedIds]);

  const effectiveSelected = useMemo(
    () => new Set(selectedIds ?? sources.filter((s) => s.selected).map((s) => s.connectionId)),
    [selectedIds, sources],
  );

  const toggleSource = (connectionId: string) => {
    const next = new Set(effectiveSelected);
    if (next.has(connectionId)) next.delete(connectionId);
    else next.add(connectionId);
    setSelectedIds([...next]);
  };

  const groupsWithRooms = useMemo(() => {
    if (!preview || preview.rooms.length === 0) return [];
    const activeRooms = preview.rooms.filter((r) => !r.connectionId || effectiveSelected.has(r.connectionId));
    const activeGroups = preview.groups.filter(
      (g) => !g.connectionId || effectiveSelected.has(g.connectionId),
    );
    const byFloor = new Map<string | null, typeof activeRooms>();
    for (const room of activeRooms) {
      const list = byFloor.get(room.externalFloorId) ?? [];
      list.push(room);
      byFloor.set(room.externalFloorId, list);
    }
    const out: { key: string; name: string; rooms: typeof activeRooms }[] = [];
    for (const g of activeGroups) {
      const rooms = byFloor.get(g.externalFloorId) ?? [];
      if (rooms.length > 0) out.push({ key: g.externalFloorId ?? g.name, name: g.name, rooms });
    }
    const orphan = byFloor.get(null) ?? [];
    if (orphan.length > 0) {
      out.push({ key: '__other__', name: t('house.rooms'), rooms: orphan });
    }
    return out;
  }, [preview, effectiveSelected, t]);

  const activeNeedsWord = useMemo(
    () => (preview?.needsWord ?? []).filter((item) => effectiveSelected.has(item.connectionId)),
    [preview, effectiveSelected],
  );

  const kinds: readonly [HouseDeviceClass, string][] = [
    ['everyday', t('house.setup.classEveryday')],
    ['door', t('house.setup.classDoor')],
    ['owner', t('house.setup.classOwner')],
  ];

  const sourceLine = (src: (typeof sources)[number]): string => {
    if (src.engine === 'victron') return t('house.setup.sourceVictronLine');
    if (src.engine === 'protect') return t('house.setup.sourceProtectLine');
    if (src.roomCount > 0) {
      return t('house.setup.sourceHaLine', {
        rooms: src.roomCount,
        groups: Math.max(1, preview?.groups.length ?? 1),
        devices: src.deviceCount,
      });
    }
    return src.readOnly ? t('house.settings.sourceReadOnlyGeneric') : '';
  };

  const whatLabel = (item: NonNullable<typeof preview>['needsWord'][number]): string => {
    const base =
      item.what === 'button'
        ? t('house.setup.whatButton')
        : item.what === 'cover'
          ? t('house.setup.whatCover')
          : t('house.setup.whatSwitch');
    if (item.suggestedClass === 'door') {
      const lower = item.name.toLowerCase();
      const word = lower.includes('garage') ? 'garage' : lower.includes('poort') ? 'gate' : 'door';
      return t('house.setup.whatNamedDoor', { what: base, word });
    }
    return base;
  };

  const onSubmit = async () => {
    setErrorMsg(null);
    const connectionIds = [...effectiveSelected];
    const deviceClasses = activeNeedsWord.flatMap((item) => {
      const picked = picks[`${item.connectionId}:${item.externalId}`];
      return picked
        ? [{ connectionId: item.connectionId, externalId: item.externalId, deviceClass: picked }]
        : [];
    });
    try {
      await setup.mutateAsync({
        name: t('house.place'),
        connectionIds,
        ...(deviceClasses.length > 0 ? { deviceClasses } : {}),
      });
      toast.show(t('house.setup.readyToast'));
      navigate(HOUSE_PATH);
    } catch (err) {
      const ref = houseRefusal(err);
      setErrorMsg(formatHouseError(ref?.code, locale, { reason: ref?.reason }));
    }
  };

  return (
    <div className={styles.screen} data-screen="house-setup">
      <header className={styles.hhead}>
        <div>
          <h1>{t('house.setup.title')}</h1>
          <div className={styles.sum}>
            <span>{t('house.setup.subtitle')}</span>
          </div>
        </div>
      </header>

      <main className={cx(styles.hbody, styles.setup)} aria-label={t('house.setup.title')}>
        {errorMsg ? (
          <p className={styles.errorNote} role="alert">
            {errorMsg}
          </p>
        ) : null}

        <section aria-labelledby="setup-sources-heading">
          <div className={styles.sh}>
            <h2 id="setup-sources-heading">{t('house.setup.sources')}</h2>
          </div>
          {previewQuery.isLoading && sources.length === 0 ? (
            <p className={styles.hint}>{t('house.setup.loadingPreview')}</p>
          ) : sources.length === 0 ? (
            <p className={styles.hint}>{t('house.setup.sourceEmpty')}</p>
          ) : (
            <div className={styles.rlist}>
              {sources.map((src) => {
                const checked = effectiveSelected.has(src.connectionId);
                const sub = sourceLine(src);
                return (
                  <div key={src.connectionId} className={cx(styles.ctl, styles.ctlPad)}>
                    <div className={styles.ctlTx}>
                      <b>{src.name}</b>
                      {sub ? <small>{sub}</small> : null}
                    </div>
                    <div className={styles.ctlEnd}>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={checked}
                        aria-label={src.name}
                        className={styles.sw}
                        onClick={() => toggleSource(src.connectionId)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {groupsWithRooms.length > 0 ? (
          <section aria-labelledby="setup-rooms-heading">
            <div className={styles.sh}>
              <h2 id="setup-rooms-heading">{t('house.setup.roomsTitle')}</h2>
              <span>{t('house.setup.roomsHint')}</span>
            </div>
            {groupsWithRooms.map((g) => (
              <Fragment key={g.key}>
                <div className={styles.grp}>{g.name}</div>
                <div className={styles.chips}>
                  {g.rooms.map((r) => (
                    <span key={r.externalAreaId} className={styles.chip}>
                      {r.name}
                    </span>
                  ))}
                </div>
              </Fragment>
            ))}
          </section>
        ) : null}

        {activeNeedsWord.length > 0 ? (
          <section aria-labelledby="setup-mark-heading">
            <div className={styles.sh}>
              <h2 id="setup-mark-heading">{t('house.setup.needsWordTitle')}</h2>
              <span>{t('house.setup.needsWordHint')}</span>
            </div>
            <div className={styles.rlist}>
              {activeNeedsWord.map((item) => {
                const key = `${item.connectionId}:${item.externalId}`;
                const chosen = picks[key] ?? (item.suggestedClass === 'door' ? 'door' : null);
                const detail = [item.roomName, whatLabel(item)].filter(Boolean).join(' · ');
                return (
                  <div key={key} className={cx(styles.ctl, styles.ctlPad)}>
                    <div className={styles.ctlTx}>
                      <b>{item.name}</b>
                      <small>{detail}</small>
                    </div>
                    <div className={styles.ctlEnd}>
                      <fieldset
                        className={styles.pick}
                        aria-label={item.name}
                        style={{ border: 0, margin: 0 }}
                      >
                        {kinds.map(([val, label]) => (
                          <button
                            key={val}
                            type="button"
                            aria-pressed={chosen === val}
                            onClick={() => setPicks((prev) => ({ ...prev, [key]: val }))}
                          >
                            {label}
                          </button>
                        ))}
                      </fieldset>
                    </div>
                  </div>
                );
              })}
            </div>
            <p className={styles.hint}>{t('house.setup.needsWordFooter')}</p>
          </section>
        ) : null}

        <div className={styles.rowEnd}>
          <button
            type="button"
            className={styles.btn}
            onClick={() => {
              toast.show(t('house.setup.laterToast'));
              navigate('/connected');
            }}
          >
            {t('house.setup.notNow')}
          </button>
          <button
            type="button"
            className={cx(styles.btn, styles.btnPrimary)}
            disabled={setup.isPending}
            onClick={() => void onSubmit()}
          >
            {setup.isPending ? t('house.setup.settingUp') : t('house.setup.submit')}
          </button>
        </div>
      </main>
    </div>
  );
}
