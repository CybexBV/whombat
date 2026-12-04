/**
 * Calm "Let Whombat take over" card on House (owner only, when Home Assistant holds devices Whombat can run
 * directly) and its 2-step guided flow inside House settings: set up the found hub or device (if needed), then
 * hand straight into "Move all matched" (`scope: 'matched'`) with Home Assistant left running side by side.
 */
import { BrandMark } from '@whombat/brand/react';
import { formatHouseError, houseRefusal } from '@whombat/client/house';
import { useHouseSettings } from '@whombat/client/house/react';
import {
  groupTakeoverOffers,
  type HouseTakeoverOffer,
  hasSharedHaDevices,
  houseMovingWords,
  houseTakeoverOffers,
} from '@whombat/client/house-moving';
import {
  useHouseHeatingMovesSupported,
  useHouseMoveMatches,
  useHouseMovePreview,
  useHouseMovingSupported,
} from '@whombat/client/house-moving/react';
import { houseNativeAvailable, integrationMark } from '@whombat/client/house-native';
import {
  useHouseNativeAttachToHouse,
  useHouseNativeFound,
  useHouseNativeInstances,
} from '@whombat/client/house-native/react';
import { useSessionProtocol, useWhombat } from '@whombat/client/react';
import { interpolate } from '@whombat/core/i18n';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import { HouseMovePreviewPage } from './HouseMovingScreens';
import { HouseSetupFlow } from './HouseSetupSteps';

/** Take-over reads avoid hammering native sources on tab focus or repeated visits. */
const TAKEOVER_STALE_MS = 5 * 60_000;

/** Calm House card listing hubs and devices Whombat can take over from Home Assistant (owner only). */
export function HouseTakeoverCard({
  burrow,
  onTakeOver,
}: {
  /** Null for members or while role is loading: only the owner calls move/native/settings ops. */
  burrow: string | null;
  onTakeOver: (offer: HouseTakeoverOffer) => void;
}) {
  const { tag } = useWebI18n();
  const locale = tag ?? 'en';
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  const movingOk = useHouseMovingSupported();
  const heatingMovesOk = useHouseHeatingMovesSupported();
  const nativeOk = !client.session || houseNativeAvailable(protocol);
  const active = Boolean(burrow) && movingOk && heatingMovesOk && nativeOk;

  // Only read `house.move.matches` when the house actually has a Home Assistant source.
  const settingsQuery = useHouseSettings(active && burrow ? { params: { burrow } } : null, {
    staleTime: TAKEOVER_STALE_MS,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const hasHa = Boolean(settingsQuery.data?.sources.some((s) => s.engine === 'homeassistant'));

  const matches = useHouseMoveMatches(
    active && hasHa ? burrow : null,
    {},
    {
      staleTime: TAKEOVER_STALE_MS,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
  );
  const hasShared = useMemo(
    () => (hasHa && matches.isSuccess ? hasSharedHaDevices(matches.data.matches) : false),
    [hasHa, matches.isSuccess, matches.data],
  );
  // Only ask the house service to look on the network once we know HA actually holds actionable shared devices.
  const found = useHouseNativeFound(active && hasHa && hasShared ? burrow : null, {
    enabled: active && hasHa && hasShared,
    staleTime: TAKEOVER_STALE_MS,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const instances = useHouseNativeInstances(active && hasHa && hasShared ? burrow : null, {
    enabled: active && hasHa && hasShared,
    staleTime: TAKEOVER_STALE_MS,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const groups = useMemo(() => {
    if (!hasShared) return [];
    const offers = houseTakeoverOffers({
      matches: matches.data?.matches ?? [],
      found: found.data?.found ?? [],
      instances: instances.data?.instances ?? [],
    });
    return groupTakeoverOffers(offers);
  }, [hasShared, matches.data?.matches, found.data?.found, instances.data?.instances]);

  if (!active || groups.length === 0) return null;

  const w = houseMovingWords(locale).takeover;

  return (
    <section className={styles.takeoverSection} aria-labelledby="house-takeover-heading">
      <div className={styles.sh}>
        <h2 id="house-takeover-heading">{w.title}</h2>
      </div>
      <p className={styles.hint}>{w.lead}</p>
      {groups.map((group) => (
        <Fragment key={group.integration}>
          <div className={styles.grp}>{group.label}</div>
          <div className={styles.rlist}>
            {group.offers.map((offer) => {
              const line =
                offer.mode === 'move_matched'
                  ? w.readyToMove(offer.matchedDeviceCount)
                  : offer.mode === 'attach_and_move'
                    ? w.readyToConnect(offer.haDeviceCount)
                    : offer.host
                      ? w.foundWithHost(offer.haDeviceCount, { host: offer.host })
                      : w.foundOnNetwork(offer.haDeviceCount);
              const actionLabel = offer.mode === 'move_matched' ? w.moveMatched : w.setupAndMove;
              return (
                <div key={offer.key} className={cx(styles.ctl, styles.ctlPad)}>
                  <span className={styles.nativeMark}>
                    <BrandMark mark={integrationMark(offer.integration)} size={22} />
                  </span>
                  <div className={styles.ctlTx}>
                    <b>{offer.title}</b>
                    <small>{line}</small>
                  </div>
                  <div className={styles.ctlEnd}>
                    <button
                      type="button"
                      className={cx(styles.btn, styles.btnSm)}
                      aria-label={`${actionLabel}: ${offer.title}`}
                      onClick={() => onTakeOver(offer)}
                    >
                      {actionLabel}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </Fragment>
      ))}
    </section>
  );
}

type TakeoverStage =
  | { kind: 'setup' }
  | { kind: 'attaching'; instanceId: string; error: string | null }
  | { kind: 'preview'; nativeSourceId: string; fromStepOne: boolean };

/** 2-step guided flow inside House settings: connect hub/device (when needed) -> Move all matched preview. */
export function HouseTakeoverFlow({
  burrow,
  offer,
  onPrepared,
  onOpenMove,
  onClose,
}: {
  burrow: string;
  offer: HouseTakeoverOffer;
  onPrepared: (moveId: string) => void;
  onOpenMove: (moveId: string) => void;
  onClose: () => void;
}) {
  const { tag } = useWebI18n();
  const locale = tag ?? 'en';
  const w = houseMovingWords(locale).takeover;
  const attach = useHouseNativeAttachToHouse(burrow);

  const [stage, setStage] = useState<TakeoverStage>(() => {
    if (offer.mode === 'move_matched' && offer.nativeSourceId) {
      return { kind: 'preview', nativeSourceId: offer.nativeSourceId, fromStepOne: false };
    }
    if (offer.mode === 'attach_and_move' && offer.instanceId) {
      return { kind: 'attaching', instanceId: offer.instanceId, error: null };
    }
    return { kind: 'setup' };
  });

  const setupBegin = useMemo(
    () => ({
      integration: offer.integration,
      purpose: 'new' as const,
      found: offer.found,
    }),
    [offer.integration, offer.found],
  );

  // Share the Move all matched preview query right after step 1 so a hub/device with zero matches lands cleanly
  // on the calm "Connected to Whombat" card instead of an empty disabled preview.
  const stepTwoPreview = useHouseMovePreview(
    stage.kind === 'preview' && stage.fromStepOne ? burrow : null,
    stage.kind === 'preview' && stage.fromStepOne
      ? {
          scope: 'matched',
          nativeSourceId: stage.nativeSourceId,
          haSourceId: offer.haSourceId,
        }
      : null,
  );

  const runAttach = useCallback(
    async (instanceId: string) => {
      setStage({ kind: 'attaching', instanceId, error: null });
      try {
        const sourceId = await attach.mutateAsync({ instanceId });
        if (sourceId) {
          setStage({ kind: 'preview', nativeSourceId: sourceId, fromStepOne: true });
        } else {
          setStage({
            kind: 'attaching',
            instanceId,
            error: formatHouseError('native_instance_not_found', locale),
          });
        }
      } catch (err) {
        const ref = houseRefusal(err);
        setStage({
          kind: 'attaching',
          instanceId,
          error: formatHouseError(ref?.code, locale, { reason: ref?.reason }),
        });
      }
    },
    [attach, locale],
  );

  const autoAttached = useRef(false);
  useEffect(() => {
    if (stage.kind === 'attaching' && !stage.error && !autoAttached.current) {
      autoAttached.current = true;
      void runAttach(stage.instanceId);
    }
  }, [stage, runAttach]);

  if (stage.kind === 'setup') {
    return (
      <section aria-label={interpolate(w.flowTitle, { name: offer.title })}>
        <div className={styles.takeoverStep}>
          <b>{interpolate(w.step1Title, { name: offer.title })}</b>
          <p className={styles.hint}>{interpolate(w.step1Lead, { name: offer.title })}</p>
        </div>
        <HouseSetupFlow
          burrow={burrow}
          begin={setupBegin}
          addToHouse={true}
          onBack={onClose}
          onDone={(res) => {
            if (res.sourceId) {
              setStage({ kind: 'preview', nativeSourceId: res.sourceId, fromStepOne: true });
            } else {
              autoAttached.current = false;
              setStage({ kind: 'attaching', instanceId: res.instanceId, error: null });
            }
          }}
        />
      </section>
    );
  }

  if (stage.kind === 'attaching') {
    return (
      <section aria-label={interpolate(w.flowTitle, { name: offer.title })}>
        {stage.error ? (
          <div className={styles.moveCard} role="alert">
            <b>{offer.title}</b>
            <p>{stage.error}</p>
            <div className={styles.rowEnd}>
              <button type="button" className={cx(styles.btn, styles.btnSm)} onClick={onClose}>
                {w.close}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
                disabled={attach.isPending}
                onClick={() => void runAttach(stage.instanceId)}
              >
                {w.retryAttach}
              </button>
            </div>
          </div>
        ) : (
          <div className={styles.nativeWait} role="status">
            <b>{interpolate(w.connecting, { name: offer.title })}</b>
          </div>
        )}
      </section>
    );
  }

  const previewData = stage.fromStepOne ? stepTwoPreview.data : undefined;
  const nothingMatchedAfterStepOne = Boolean(
    previewData &&
      previewData.devices.length === 0 &&
      (previewData.stayingDevices ?? []).every(
        (d) => d.reason === 'unmatched' || d.reason === 'other_source',
      ) &&
      previewData.blocks.every((b) => b.code === 'no_devices_to_move'),
  );

  if (nothingMatchedAfterStepOne) {
    return (
      <section aria-label={interpolate(w.flowTitle, { name: offer.title })}>
        <div className={styles.moveCard} role="status">
          <b>{w.noMatchesTitle}</b>
          <p>{interpolate(w.noMatchesBody, { name: offer.title })}</p>
          <div className={styles.rowEnd}>
            <button type="button" className={cx(styles.btn, styles.btnPrimary)} onClick={onClose}>
              {w.close}
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section aria-label={interpolate(w.flowTitle, { name: offer.title })}>
      {stage.fromStepOne ? (
        <div className={styles.takeoverStep}>
          <b>{w.step2Title}</b>
        </div>
      ) : null}
      <HouseMovePreviewPage
        burrow={burrow}
        query={{
          scope: 'matched',
          nativeSourceId: stage.nativeSourceId,
          haSourceId: offer.haSourceId,
        }}
        onPrepared={onPrepared}
        onOpenMove={onOpenMove}
      />
    </section>
  );
}
