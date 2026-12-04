/**
 * Calm "Let Whombat take over" card on the phone's House screen (owner only) and its 2-step guided flow inside
 * House settings: connect the found hub or device (when needed) and hand straight into "Move all matched"
 * (`scope: 'matched'`) while leaving Home Assistant running side by side. Built strictly from audited Button and
 * MarkTile primitives.
 */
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
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { HouseMovePreviewPage } from './HouseMovingScreens';
import { HouseSetupFlow, MarkTile } from './HouseNativeSetup';

/** Take-over reads avoid hammering native sources on app foreground or repeated visits. */
const TAKEOVER_STALE_MS = 5 * 60_000;

/** Calm House card listing shared Home Assistant integrations Whombat can take over (owner only). */
export function HouseTakeoverCard({
  burrow,
  onTakeOver,
}: {
  /** Null for members or while role is loading: only the owner calls move/native/settings ops. */
  burrow: string | null;
  onTakeOver: (offer: HouseTakeoverOffer) => void;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const theme = useTheme();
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
    <View style={{ gap: 10 }}>
      <View style={{ gap: 4 }}>
        <Text size={16.5} weight={700} accessibilityRole="header">
          {w.title}
        </Text>
        <Text size={13.5} color={theme.colors.mut}>
          {w.lead}
        </Text>
      </View>
      {groups.map((group) => (
        <View key={group.integration} style={{ gap: 6 }}>
          <Text size={11.5} weight={600} color={theme.colors.mut} style={{ letterSpacing: 0.6 }}>
            {group.label.toUpperCase()}
          </Text>
          <View
            style={{
              backgroundColor: theme.colors.sf,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: theme.colors.line,
              overflow: 'hidden',
            }}
          >
            {group.offers.map((offer, idx) => {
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
                <View
                  key={offer.key}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    paddingHorizontal: 14,
                    paddingVertical: 12,
                    borderTopWidth: idx === 0 ? 0 : 1,
                    borderTopColor: theme.colors.line,
                  }}
                >
                  <MarkTile mark={integrationMark(offer.integration)} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text size={15} weight={600}>
                      {offer.title}
                    </Text>
                    <Text size={13} color={theme.colors.mut}>
                      {line}
                    </Text>
                  </View>
                  <Button
                    label={actionLabel}
                    accessibilityLabel={`${actionLabel}: ${offer.title}`}
                    variant="secondary"
                    onPress={() => onTakeOver(offer)}
                  />
                </View>
              );
            })}
          </View>
        </View>
      ))}
    </View>
  );
}

type TakeoverStage =
  | { kind: 'setup' }
  | { kind: 'attaching'; instanceId: string; error: string | null }
  | { kind: 'preview'; nativeSourceId: string; fromStepOne: boolean };

/** 2-step guided flow inside mobile House settings: connect hub/device (when needed) -> Move all matched preview. */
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
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const theme = useTheme();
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
      <View style={{ gap: 14 }}>
        <View
          style={{
            gap: 4,
            paddingBottom: 10,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.line,
          }}
        >
          <Text size={13.5} weight={600} color={theme.colors.mut}>
            {interpolate(w.step1Title, { name: offer.title })}
          </Text>
          <Text size={13.5} color={theme.colors.mut}>
            {interpolate(w.step1Lead, { name: offer.title })}
          </Text>
        </View>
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
      </View>
    );
  }

  if (stage.kind === 'attaching') {
    return (
      <View
        style={{
          backgroundColor: theme.colors.sf,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: theme.colors.line,
          padding: 14,
          gap: 10,
        }}
      >
        {stage.error ? (
          <>
            <Text size={15} weight={600}>
              {offer.title}
            </Text>
            <Text size={14} color={theme.colors.bad} accessibilityLiveRegion="polite">
              {stage.error}
            </Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Button label={w.close} variant="secondary" style={{ flex: 1 }} onPress={onClose} />
              <Button
                label={w.retryAttach}
                variant="primary"
                busy={attach.isPending}
                style={{ flex: 1 }}
                onPress={() => void runAttach(stage.instanceId)}
              />
            </View>
          </>
        ) : (
          <Text size={15} weight={600}>
            {interpolate(w.connecting, { name: offer.title })}
          </Text>
        )}
      </View>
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
      <View
        style={{
          backgroundColor: theme.colors.sf,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: theme.colors.line,
          padding: 14,
          gap: 10,
        }}
      >
        <Text size={15} weight={600}>
          {w.noMatchesTitle}
        </Text>
        <Text size={14} color={theme.colors.mut}>
          {interpolate(w.noMatchesBody, { name: offer.title })}
        </Text>
        <Button label={w.close} variant="primary" onPress={onClose} />
      </View>
    );
  }

  return (
    <View style={{ gap: 12 }}>
      {stage.fromStepOne ? (
        <View
          style={{
            paddingBottom: 8,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.line,
          }}
        >
          <Text size={13.5} weight={600} color={theme.colors.mut}>
            {w.step2Title}
          </Text>
        </View>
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
    </View>
  );
}
