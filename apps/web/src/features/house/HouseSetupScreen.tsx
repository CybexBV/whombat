import { BrandMark } from '@whombat/brand/react';
import {
  formatHouseError,
  HOUSE_PATH,
  houseRefusal,
  houseSetupPreviewAvailable,
  isHouseSourceCatalogId,
} from '@whombat/client/house';
import { useHousePreview, useHouseSetup } from '@whombat/client/house/react';
import {
  addSourceFailureText,
  foundInOrder,
  houseEngineMark,
  houseNativeWords,
  integrationMark,
  integrationName,
  integrationsByName,
} from '@whombat/client/house-native';
import { type BeginHouseSetup, useHouseNativeFound } from '@whombat/client/house-native/react';
import { useHomeOverview, useSessionProtocol } from '@whombat/client/react';
import { type HouseDeviceClass, type HousePreviewNativeSource, houseDoorWord } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigateHref } from '../../app/routing/navigation';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import { CloseGlyph } from './HouseIcons';
import { HouseSetupFlow } from './HouseSetupSteps';
import { useDialogFocus } from './useDialogFocus';

export interface HouseSetupScreenProps {
  burrow: string;
}

export function HouseSetupScreen({ burrow }: HouseSetupScreenProps) {
  const { t, tag } = useWebI18n();
  const locale = tag ?? 'en';
  const nw = houseNativeWords(locale);
  const navigate = useNavigateHref();
  const toast = useToast();
  const protocol = useSessionProtocol();
  const hasPreview = !protocol || houseSetupPreviewAvailable(protocol);
  const setup = useHouseSetup(burrow);
  const { data: home } = useHomeOverview({ params: { burrow } }, { enabled: !hasPreview });

  const [selectedIds, setSelectedIds] = useState<string[] | undefined>(undefined);
  const [selectedNativeIds, setSelectedNativeIds] = useState<string[] | undefined>(undefined);
  const [picks, setPicks] = useState<Record<string, HouseDeviceClass>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showMoreIntegrations, setShowMoreIntegrations] = useState(false);
  const [activeSetup, setActiveSetup] = useState<BeginHouseSetup | null>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  useDialogFocus(activeSetup !== null, sheetRef);

  useEffect(() => {
    if (!activeSetup) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActiveSetup(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeSetup]);

  // Preview all eligible sources once and filter locally as sources are toggled.
  const previewQuery = useHousePreview(burrow, { enabled: hasPreview });
  const preview = previewQuery.data;
  const nativeFirst = Boolean(preview && preview.nativeSources !== undefined);
  const foundQuery = useHouseNativeFound(burrow, { enabled: nativeFirst });

  const nativeSources = useMemo(() => preview?.nativeSources ?? [], [preview]);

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

  const effectiveNativeSelected = useMemo(
    () => new Set(selectedNativeIds ?? nativeSources.filter((s) => s.selected).map((s) => s.instanceId)),
    [selectedNativeIds, nativeSources],
  );

  const toggleSource = (connectionId: string) => {
    const next = new Set(effectiveSelected);
    if (next.has(connectionId)) next.delete(connectionId);
    else next.add(connectionId);
    setSelectedIds([...next]);
  };

  const toggleNativeSource = (instanceId: string) => {
    const next = new Set(effectiveNativeSelected);
    if (next.has(instanceId)) next.delete(instanceId);
    else next.add(instanceId);
    setSelectedNativeIds([...next]);
  };

  const foundThings = useMemo(
    () => foundInOrder(foundQuery.data?.found ?? []).filter((f) => !f.alreadySetUp),
    [foundQuery.data?.found],
  );

  const allIntegrations = useMemo(
    () => integrationsByName(foundQuery.data?.integrations),
    [foundQuery.data?.integrations],
  );

  const groupsWithRooms = useMemo(() => {
    if (!preview || preview.rooms.length === 0) return [];
    const activeRooms = preview.rooms.filter((r) => {
      if (r.nativeInstanceId) return effectiveNativeSelected.has(r.nativeInstanceId);
      return !r.connectionId || effectiveSelected.has(r.connectionId);
    });
    const activeGroups = preview.groups.filter((g) => {
      if (g.nativeInstanceId) return effectiveNativeSelected.has(g.nativeInstanceId);
      return !g.connectionId || effectiveSelected.has(g.connectionId);
    });
    const byFloor = new Map<string | null, typeof activeRooms>();
    const seenByFloor = new Map<string | null, Set<string>>();
    for (const room of activeRooms) {
      const floorKey = room.externalFloorId;
      const seen = seenByFloor.get(floorKey) ?? new Set<string>();
      const norm = room.name.trim().replace(/\s+/g, ' ').toLowerCase();
      if (seen.has(norm)) continue;
      seen.add(norm);
      seenByFloor.set(floorKey, seen);
      const list = byFloor.get(floorKey) ?? [];
      list.push(room);
      byFloor.set(floorKey, list);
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
  }, [preview, effectiveSelected, effectiveNativeSelected, t]);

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
      const srcGroups = preview?.groups.filter((g) => g.connectionId === src.connectionId).length ?? 0;
      return t('house.setup.sourceHaLine', {
        rooms: src.roomCount,
        groups: Math.max(1, srcGroups || (preview?.groups.length ?? 1)),
        devices: src.deviceCount,
      });
    }
    return src.readOnly ? t('house.settings.sourceReadOnlyGeneric') : '';
  };

  const nativeSourceLine = (src: HousePreviewNativeSource): string => {
    if (!src.answering) return t('house.setup.nativeSourceNotAnswering');
    if (src.roomCount === 1 && src.deviceCount === 1) return t('house.setup.nativeSourceOneRoomOneDevice');
    if (src.roomCount === 1) return t('house.setup.nativeSourceOneRoom', { devices: src.deviceCount });
    if (src.roomCount > 1) {
      return t('house.setup.nativeSourceLine', { rooms: src.roomCount, devices: src.deviceCount });
    }
    if (src.deviceCount === 1) return t('house.setup.nativeSourceOneDevice');
    if (src.deviceCount > 1) return t('house.setup.nativeSourceNoRooms', { devices: src.deviceCount });
    return integrationName(src.integration);
  };

  const whatLabel = (item: NonNullable<typeof preview>['needsWord'][number]): string => {
    const base =
      item.what === 'button'
        ? t('house.setup.whatButton')
        : item.what === 'cover'
          ? t('house.setup.whatCover')
          : t('house.setup.whatSwitch');
    if (item.suggestedClass === 'door') {
      const word = t(`house.setup.doorWord.${houseDoorWord(item.name)}`);
      return t('house.setup.whatNamedDoor', { what: base, word });
    }
    return base;
  };

  const onSubmit = async () => {
    setErrorMsg(null);
    const connectionIds = [...effectiveSelected];
    const nativeInstanceIds = nativeFirst ? [...effectiveNativeSelected] : [];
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
        ...(nativeInstanceIds.length > 0 ? { nativeInstanceIds } : {}),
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
            <span>{nativeFirst ? t('house.setup.nativeSubtitle') : t('house.setup.subtitle')}</span>
          </div>
        </div>
      </header>

      <main className={cx(styles.hbody, styles.setup)} aria-label={t('house.setup.title')}>
        {errorMsg ? (
          <p className={styles.errorNote} role="alert">
            {errorMsg}
          </p>
        ) : null}

        {nativeFirst ? (
          <>
            <section aria-labelledby="setup-direct-heading">
              <div className={styles.sh}>
                <h2 id="setup-direct-heading">{t('house.setup.directTitle')}</h2>
                <span>{t('house.setup.directHint')}</span>
              </div>

              {nativeSources.length > 0 ? (
                <div className={styles.rlist}>
                  {nativeSources.map((src) => {
                    const checked = effectiveNativeSelected.has(src.instanceId);
                    return (
                      <div key={src.instanceId} className={cx(styles.ctl, styles.ctlPad)}>
                        <span className={styles.nativeMark}>
                          <BrandMark mark={integrationMark(src.integration)} size={22} />
                        </span>
                        <div className={styles.ctlTx}>
                          <b>{src.title}</b>
                          <small>{nativeSourceLine(src)}</small>
                        </div>
                        <div className={styles.ctlEnd}>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={checked}
                            aria-label={src.title}
                            className={styles.sw}
                            onClick={() => toggleNativeSource(src.instanceId)}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {foundQuery.supported ? (
                <div className={styles.setupSubBlock}>
                  <div className={styles.grp}>{t('house.setup.foundTitle')}</div>
                  {foundQuery.starting ? (
                    <div className={styles.nativeWait} role="status">
                      <b>{t('house.setup.foundStarting')}</b>
                      <small>{nw.addSource.startingLine}</small>
                    </div>
                  ) : foundQuery.isPending ? (
                    <p className={styles.hint} role="status">
                      {t('house.setup.foundLooking')}
                    </p>
                  ) : foundQuery.isError ? (
                    <div className={styles.fieldRow}>
                      <p className={styles.errorNote}>{addSourceFailureText(foundQuery.error, locale)}</p>
                      <button
                        type="button"
                        className={cx(styles.btn, styles.btnSm)}
                        onClick={() => void foundQuery.refetch()}
                      >
                        {nw.setup.tryAgain}
                      </button>
                    </div>
                  ) : foundThings.length > 0 ? (
                    <div className={styles.rlist}>
                      {foundThings.map((thing) => (
                        <div
                          key={`${thing.integration}:${thing.key}`}
                          className={cx(styles.ctl, styles.ctlPad)}
                        >
                          <span className={styles.nativeMark}>
                            <BrandMark mark={integrationMark(thing.integration)} size={22} />
                          </span>
                          <div className={styles.ctlTx}>
                            <b>{thing.name}</b>
                            <small>
                              {interpolate(nw.addSource.foundAt, {
                                integration: integrationName(thing.integration),
                                host: thing.host ?? thing.model ?? '',
                              })}
                            </small>
                          </div>
                          <div className={styles.ctlEnd}>
                            <button
                              type="button"
                              className={cx(styles.btn, styles.btnSm)}
                              aria-label={`${t('house.setup.setUpButton')}: ${thing.name}`}
                              onClick={() =>
                                setActiveSetup({
                                  integration: thing.integration,
                                  purpose: 'new',
                                  found: thing,
                                })
                              }
                            >
                              {t('house.setup.setUpButton')}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : nativeSources.length === 0 ? (
                    <p className={styles.hint}>{t('house.setup.foundNone')}</p>
                  ) : null}

                  {allIntegrations.length > 0 ? (
                    <div className={styles.setupMoreWrap}>
                      <button
                        type="button"
                        className={cx(styles.btn, styles.btnSm)}
                        aria-expanded={showMoreIntegrations}
                        onClick={() => setShowMoreIntegrations((v) => !v)}
                      >
                        {showMoreIntegrations
                          ? t('house.setup.hideIntegrations')
                          : t('house.setup.moreIntegrations')}
                      </button>
                      {showMoreIntegrations ? (
                        <div className={cx(styles.rlist, styles.setupMoreList)}>
                          {allIntegrations.map((integ) => {
                            const label = integrationName(integ.id);
                            return (
                              <div key={integ.id} className={cx(styles.ctl, styles.ctlPad)}>
                                <span className={styles.nativeMark}>
                                  <BrandMark mark={integrationMark(integ.id)} size={22} />
                                </span>
                                <div className={styles.ctlTx}>
                                  <b>{label}</b>
                                </div>
                                <div className={styles.ctlEnd}>
                                  <button
                                    type="button"
                                    className={cx(styles.btn, styles.btnSm)}
                                    aria-label={`${t('house.setup.setUpButton')}: ${label}`}
                                    onClick={() => setActiveSetup({ integration: integ.id, purpose: 'new' })}
                                  >
                                    {t('house.setup.setUpButton')}
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </section>

            {groupsWithRooms.length > 0 ? (
              <section aria-labelledby="setup-rooms-heading">
                <div className={styles.sh}>
                  <h2 id="setup-rooms-heading">{t('house.setup.roomsTitle')}</h2>
                  <span>{t('house.setup.nativeRoomsHint')}</span>
                </div>
                {groupsWithRooms.map((g) => (
                  <Fragment key={g.key}>
                    <div className={styles.grp}>{g.name}</div>
                    <div className={styles.chips}>
                      {g.rooms.map((r) => (
                        <span
                          key={`${r.nativeInstanceId ?? r.connectionId ?? ''}:${r.externalAreaId}`}
                          className={styles.chip}
                        >
                          {r.name}
                        </span>
                      ))}
                    </div>
                  </Fragment>
                ))}
              </section>
            ) : null}

            {sources.length > 0 ? (
              <section aria-labelledby="setup-imports-heading">
                <div className={styles.sh}>
                  <h2 id="setup-imports-heading">{t('house.setup.importTitle')}</h2>
                  <span>{t('house.setup.importHint')}</span>
                </div>
                <div className={styles.rlist}>
                  {sources.map((src) => {
                    const checked = effectiveSelected.has(src.connectionId);
                    const sub = sourceLine(src);
                    const label = t('house.setup.importFrom', { name: src.name });
                    const mark = houseEngineMark(src.engine);
                    return (
                      <div key={src.connectionId} className={cx(styles.ctl, styles.ctlPad)}>
                        {mark ? (
                          <span className={styles.nativeMark}>
                            <BrandMark mark={mark} size={22} />
                          </span>
                        ) : null}
                        <div className={styles.ctlTx}>
                          <b>{label}</b>
                          {sub ? <small>{sub}</small> : null}
                        </div>
                        <div className={styles.ctlEnd}>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={checked}
                            aria-label={label}
                            className={styles.sw}
                            onClick={() => toggleSource(src.connectionId)}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : nativeSources.length === 0 && foundThings.length === 0 && !foundQuery.isPending ? (
              <p className={styles.hint}>{t('house.setup.nativeEmpty')}</p>
            ) : null}
          </>
        ) : (
          <>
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
          </>
        )}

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

      {activeSetup ? (
        <>
          <div className={styles.scrim} onClick={() => setActiveSetup(null)} aria-hidden="true" />
          <div
            ref={sheetRef}
            tabIndex={-1}
            className={styles.sheet}
            role="dialog"
            aria-modal="true"
            aria-label={t('house.setup.sheetTitle', {
              name: activeSetup.found?.name ?? integrationName(activeSetup.integration),
            })}
          >
            <div className={styles.shd}>
              <div>
                <h2>
                  {t('house.setup.sheetTitle', {
                    name: activeSetup.found?.name ?? integrationName(activeSetup.integration),
                  })}
                </h2>
              </div>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSq, styles.shdEnd)}
                onClick={() => setActiveSetup(null)}
                aria-label={t('common.close')}
              >
                <CloseGlyph size={18} strokeWidth={1.8} />
              </button>
            </div>
            <div className={styles.sbd}>
              <HouseSetupFlow
                burrow={burrow}
                begin={activeSetup}
                addToHouse={false}
                onBack={() => setActiveSetup(null)}
                onDone={(res) => {
                  setSelectedNativeIds((prev) => {
                    const base = prev ?? nativeSources.filter((s) => s.selected).map((s) => s.instanceId);
                    return base.includes(res.instanceId) ? base : [...base, res.instanceId];
                  });
                  void previewQuery.refetch();
                  void foundQuery.refetch();
                  setActiveSetup(null);
                }}
              />
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
