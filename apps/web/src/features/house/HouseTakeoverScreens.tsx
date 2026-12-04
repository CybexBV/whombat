/**
 * Calm "Let Whombat take over" card on House (owner only, when Home Assistant holds devices Whombat can run
 * directly) and its 2-step guided flow inside House settings: set up the found hub (if needed), then hand
 * straight into "Move all matched" (`scope: 'matched'`) with Home Assistant left running side by side.
 */
import { BrandMark } from '@whombat/brand/react';
import { formatHouseError, houseRefusal } from '@whombat/client/house';
import {
  hasSharedHaDevices,
  houseMovingWords,
  type HouseTakeoverOffer,
  houseTakeoverOffers,
} from '@whombat/client/house-moving';
import {
  useHouseHeatingMovesSupported,
  useHouseMoveMatches,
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
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import { HouseMovePreviewPage } from './HouseMovingScreens';
import { HouseSetupFlow } from './HouseSetupSteps';

/** Calm House card listing hubs Whombat can take over from Home Assistant (owner only). */
export function HouseTakeoverCard({
  burrow,
  onTakeOver,
}: {
  /** Null for members: members never see take-over offers or call owner-only move/native ops. */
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

  const matches = useHouseMoveMatches(active ? burrow : null);
  const hasShared = useMemo(
    () => (matches.isSuccess ? hasSharedHaDevices(matches.data.matches) : false),
    [matches.isSuccess, matches.data],
  );
  // Only ask the house service to look on the network once we know HA actually holds shared devices.
  const found = useHouseNativeFound(active && hasShared ? burrow : null, {
    enabled: active && hasShared,
    staleTime: 60_000,
  });
  const instances = useHouseNativeInstances(active && hasShared ? burrow : null, {
    enabled: active && hasShared,
  });

  const offers = useMemo(
    () =>
      hasShared
        ? houseTakeoverOffers({
            matches: matches.data?.matches ?? [],
            found: found.data?.found ?? [],
            instances: instances.data?.instances ?? [],
          })
        : [],
    [hasShared, matches.data?.matches, found.data?.found, instances.data?.instances],
  );

  if (!active || offers.length === 0) return null;

  const w = houseMovingWords(locale).takeover;

  return (
    <section className={styles.takeoverSection} aria-labelledby="house-takeover-heading">
      <div className={styles.sh}>
        <h2 id="house-takeover-heading">{w.title}</h2>
      </div>
      <p className={styles.hint}>{w.lead}</p>
      <div className={styles.rlist}>
        {offers.map((offer) => {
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
    </section>
  );
}

type TakeoverStage =
  | { kind: 'setup' }
  | { kind: 'attaching'; instanceId: string; error: string | null }
  | { kind: 'preview'; nativeSourceId: string; fromStepOne: boolean };

/** 2-step guided flow inside House settings: connect hub (when needed) -> Move all matched preview. */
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
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm)}
                onClick={onClose}
              >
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
