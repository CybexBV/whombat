/**
 * Moving devices off Home Assistant on the phone, in House settings: the “Moving from Home Assistant” section, the
 * Home Assistant source's page, a native integration's “From Home Assistant” rows, a move's preview, a move's own page
 * (its steps, the check, Move back, Home Assistant's automations it holds), and the House screen's “Needs a word from
 * you”. The same screens as the web app's, built from the audited primitives.
 */
import { formatHouseTime } from '@whombat/client/house';
import { houseHaAutomationsText } from '@whombat/client/house-ha-automations';
import {
  type HouseHaAutomationTarget,
  useHouseHaAutomations,
  useHouseHaAutomationsSupported,
  useSwitchOffHaAutomation,
} from '@whombat/client/house-ha-automations/react';
import {
  houseMoveActive,
  houseMoveAnswersLine,
  houseMoveAsks,
  houseMoveAskText,
  houseMoveBlockText,
  houseMoveHandoffRefusalText,
  houseMoveNames,
  houseMoveNext,
  houseMoveOutcomeUnknown,
  houseMoveProofText,
  houseMoveRefusalText,
  houseMoveSourceView,
  houseMoveStateWord,
  houseMoveStayingGroups,
  houseMoveSteps,
  houseMoveTitle,
  houseMovingWords,
} from '@whombat/client/house-moving';
import {
  type HouseMovePreviewQuery,
  useCheckHouseMove,
  useConfirmHouseMove,
  useHouseHeatingMovesSupported,
  useHouseMove,
  useHouseMoveMatches,
  useHouseMovePreview,
  useHouseMoves,
  useHouseMovingSupported,
  useMoveBackHouseMove,
  usePrepareHouseMove,
  useSwitchHouseMove,
} from '@whombat/client/house-moving/react';
import { integrationName } from '@whombat/client/house-native';
import type {
  HouseHaAutomationHandoff,
  HouseMoveEntities,
  HouseMoveGatewayHandover,
  HouseMoveIntegrationId,
  HouseMoveStayingDevice,
  HouseMoveStayingDeviceReason,
  HouseSourceSummary,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { type ReactNode, useRef, useState } from 'react';
import { Switch, TextInput, View } from 'react-native';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BrandMark } from '../../ui/BrandMark';
import { ChevronDown } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';
import { HouseSectionLabel } from './HouseIcons';
import { AskBox, Row } from './HouseNativeScreens';
import { IntegrationMarkTile } from './HouseNativeSetup';

function useLocale(): string {
  const { rawLocale } = useI18n();
  return rawLocale ?? 'en';
}

/** A page's head: a maker's mark, a title and a line under it. */
export function MovingHead({
  integration,
  title,
  sub,
}: {
  integration: HouseMoveIntegrationId | 'homeassistant';
  title: string;
  sub?: string | null;
}) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      {integration === 'homeassistant' ? (
        <View
          style={{
            width: 40,
            height: 40,
            borderRadius: 11,
            borderWidth: 1,
            borderColor: theme.colors.line,
            backgroundColor: theme.colors.sf,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <BrandMark mark="homeassistant" size={24} />
        </View>
      ) : (
        <IntegrationMarkTile id={integration} />
      )}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={17} weight={700} accessibilityRole="header">
          {title}
        </Text>
        {sub ? (
          <Text size={13} color={theme.colors.mut}>
            {sub}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <HouseSectionLabel>{label}</HouseSectionLabel>
      {children}
    </View>
  );
}

function Note({ children, tone = 'mut' }: { children: ReactNode; tone?: 'mut' | 'bad' }) {
  const theme = useTheme();
  return (
    <Text
      size={13.5}
      color={tone === 'bad' ? theme.colors.bad : theme.colors.mut}
      accessibilityLiveRegion={tone === 'bad' ? 'polite' : undefined}
    >
      {children}
    </Text>
  );
}

/** A box for something that stops a move or needs the owner's eye. */
export function ProblemBox({ text, lines }: { text: string; lines?: readonly (string | null)[] }) {
  const theme = useTheme();
  return (
    <View
      style={{
        padding: 12,
        gap: 4,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
      }}
    >
      <Text size={13.5} color={theme.colors.bad}>
        {text}
      </Text>
      {(lines ?? []).filter(Boolean).map((l) => (
        <Text key={l} size={13} color={theme.colors.mut}>
          {l}
        </Text>
      ))}
    </View>
  );
}

/**
 * For an integration whose parts move one by one (KNX): how many move, and, folded, the ones that stay in Home Assistant,
 * grouped by why.
 */
function MovingEntities({
  entities,
  integration,
  locale,
}: {
  entities: HouseMoveEntities;
  integration: string;
  locale: string;
}) {
  const theme = useTheme();
  const w = houseMovingWords(locale);
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Note>{w.entities.moving(entities.moving, { total: entities.total })}</Note>
      {entities.staying.length > 0 ? (
        <>
          <Touchable
            feedback="wash"
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            onPress={() => setOpen((was) => !was)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44 }}
          >
            <Text size={13.5} color={theme.colors.mut} style={{ flexShrink: 1 }}>
              {w.entities.staying(entities.staying.length, { integration })}
            </Text>
            <View style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}>
              <ChevronDown size={15} color={theme.colors.mut} strokeWidth={2} />
            </View>
          </Touchable>
          {open
            ? houseMoveStayingGroups(entities).map((g) => (
                <View key={g.reason} style={{ gap: 6 }}>
                  <Note>{w.entities.why[g.reason]}</Note>
                  <Chips names={g.entities.map((e) => e.name)} />
                </View>
              ))
            : null}
        </>
      ) : null}
    </View>
  );
}

function Chips({ names }: { names: readonly string[] }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {names.map((n, i) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: two parts may share a name
          key={`${n}-${i}`}
          style={{
            paddingHorizontal: 11,
            paddingVertical: 5,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: theme.colors.line,
            backgroundColor: theme.colors.sf,
          }}
        >
          <Text size={13.5}>{n}</Text>
        </View>
      ))}
    </View>
  );
}

/** House settings → “Moving from Home Assistant”: devices per Home Assistant source, and its automations. */
export function HouseMovingSection({
  burrow,
  sources,
  onOpenSource,
  onOpenAutomations,
}: {
  burrow: string;
  sources: readonly HouseSourceSummary[];
  onOpenSource: (haSourceId: string) => void;
  onOpenAutomations: (sourceId: string | null) => void;
}) {
  const locale = useLocale();
  const w = houseMovingWords(locale);
  const ha = houseHaAutomationsText(locale);
  const haSources = sources.filter((s) => s.engine === 'homeassistant');
  const any = haSources.length > 0;
  const movingOk = useHouseMovingSupported();
  const haOk = useHouseHaAutomationsSupported();
  const matches = useHouseMoveMatches(any && movingOk ? burrow : null);
  const moves = useHouseMoves(any && movingOk ? burrow : null, { activeOnly: true });
  const proposal = useHouseHaAutomations(any && haOk ? burrow : null, { limit: 1 });
  if (!any || (!matches.isSuccess && !proposal.isSuccess)) return null;
  const counts = proposal.data?.counts?.overall ?? null;

  return (
    <Section label={w.section.title}>
      <View>
        {matches.isSuccess
          ? haSources.map((src, idx) => {
              const view = houseMoveSourceView(matches.data.matches.filter((m) => m.haSourceId === src.id));
              const moving = (moves.data?.moves ?? []).filter((m) => m.haSourceId === src.id).length;
              const title = haSources.length > 1 ? src.name : w.section.devices;
              return (
                <Row
                  key={src.id}
                  first={idx === 0}
                  title={title}
                  line={[
                    view.movableCount > 0 ? w.section.devicesCan(view.movableCount) : w.section.devicesNone,
                    moving > 0 ? w.section.moving(moving) : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  end={
                    <Button
                      label={w.section.open}
                      variant="secondary"
                      accessibilityLabel={`${w.section.open}: ${title}`}
                      onPress={() => onOpenSource(src.id)}
                    />
                  }
                />
              );
            })
          : null}
        {proposal.isSuccess ? (
          <Row
            first={!matches.isSuccess}
            title={w.section.automations}
            line={
              proposal.data.hasRead && counts
                ? [
                    ha.counts.canMove(counts.canMove),
                    ha.counts.withChanges(counts.canMoveWithChanges),
                    ha.counts.staysInHa(counts.staysInHa),
                  ].join(' · ')
                : w.section.automationsNotRead
            }
            end={
              <Button
                label={w.section.open}
                variant="secondary"
                accessibilityLabel={`${w.section.open}: ${w.section.automations}`}
                onPress={() => onOpenAutomations(proposal.data.sourceId)}
              />
            }
          />
        ) : null}
      </View>
    </Section>
  );
}

/** The Home Assistant source's own moving page: what moves now, what can move, what can't yet, and what moved. */
export function HouseMoveSourcePage({
  burrow,
  haSourceId,
  sourceName,
  onPreview,
  onOpenMove,
  onOpenAutomations,
}: {
  burrow: string;
  haSourceId: string;
  sourceName: string | null;
  onPreview: (query: HouseMovePreviewQuery) => void;
  onOpenMove: (moveId: string) => void;
  onOpenAutomations: () => void;
}) {
  const locale = useLocale();
  const w = houseMovingWords(locale);
  const ha = houseHaAutomationsText(locale);
  const heatingMovesOk = useHouseHeatingMovesSupported();
  const matches = useHouseMoveMatches(burrow, { haSourceId });
  const moves = useHouseMoves(burrow);
  const view = houseMoveSourceView(matches.data?.matches ?? []);
  const mine = (moves.data?.moves ?? []).filter((m) => m.haSourceId === haSourceId);
  const active = mine.filter(houseMoveActive);
  const moved = mine.filter((m) => m.state === 'confirmed').slice(0, 5);
  const sharedGroups = view.groups.filter((g) => g.scope !== 'integration');
  const networks = view.groups.filter((g) => g.scope === 'integration');

  return (
    <View style={{ gap: 16 }}>
      <MovingHead integration="homeassistant" title={w.source.title} sub={sourceName} />
      <Text size={14.5}>{w.source.lead}</Text>

      {active.length > 0 ? (
        <Section label={w.source.moving}>
          <View>
            {active.map((m, idx) => (
              <Row
                key={m.id}
                first={idx === 0}
                mark={m.nativeIntegration}
                title={houseMoveTitle(m, locale)}
                line={`${integrationName(m.nativeIntegration)} · ${houseMoveStateWord(m, locale)}`}
                end={
                  <Button
                    label={w.source.open}
                    accessibilityLabel={`${w.source.open}: ${houseMoveTitle(m, locale)}`}
                    onPress={() => onOpenMove(m.id)}
                  />
                }
              />
            ))}
          </View>
        </Section>
      ) : null}

      <Section label={w.source.canMove}>
        {matches.isPending ? (
          <Note>{w.source.looking}</Note>
        ) : matches.isError ? (
          <View style={{ gap: 8 }}>
            <Note tone="bad">{w.source.failed}</Note>
            <Button label={w.source.tryAgain} variant="secondary" onPress={() => void matches.refetch()} />
          </View>
        ) : view.groups.length === 0 ? (
          <Note>{w.source.canMoveNone}</Note>
        ) : (
          <View>
            {networks.map((g, idx) => (
              <Row
                key={g.nativeSourceId}
                first={idx === 0}
                mark={g.integration}
                title={g.name}
                line={w.source.network(g.devices.length, { integration: g.name })}
                end={
                  <Button
                    label={w.source.moveAll}
                    variant="secondary"
                    accessibilityLabel={`${w.source.moveAll}: ${g.name}`}
                    onPress={() =>
                      onPreview({ scope: 'integration', nativeSourceId: g.nativeSourceId, haSourceId })
                    }
                  />
                }
              />
            ))}
            {sharedGroups.map((group, gIdx) => (
              <View key={group.nativeSourceId}>
                {heatingMovesOk && group.devices.length >= 2 ? (
                  <Row
                    first={networks.length === 0 && gIdx === 0}
                    mark={group.integration}
                    title={group.name}
                    line={w.source.matchedGroup(group.devices.length, { integration: group.name })}
                    end={
                      <Button
                        label={w.source.moveAllMatched}
                        accessibilityLabel={`${w.source.moveAllMatched}: ${group.name}`}
                        onPress={() =>
                          onPreview({ scope: 'matched', nativeSourceId: group.nativeSourceId, haSourceId })
                        }
                      />
                    }
                  />
                ) : null}
                {group.devices.map((d, dIdx) => (
                  <Row
                    key={d.deviceId}
                    first={
                      networks.length === 0 &&
                      gIdx === 0 &&
                      dIdx === 0 &&
                      !(heatingMovesOk && group.devices.length >= 2)
                    }
                    mark={group.integration}
                    title={d.deviceName}
                    line={interpolate(w.source.through, { integration: integrationName(group.integration) })}
                    end={
                      <Button
                        label={w.source.move}
                        variant="secondary"
                        accessibilityLabel={`${w.source.move}: ${d.deviceName}`}
                        onPress={() =>
                          onPreview({
                            scope: 'device',
                            nativeSourceId: group.nativeSourceId,
                            haSourceId,
                            deviceId: d.deviceId,
                          })
                        }
                      />
                    }
                  />
                ))}
              </View>
            ))}
          </View>
        )}
      </Section>

      {view.ambiguous.length > 0 || view.unmatchedCount > 0 ? (
        <Section label={w.source.notYet}>
          <View>
            {view.ambiguous.map((d, idx) => (
              <Row key={d.deviceId} first={idx === 0} title={d.deviceName} line={w.source.ambiguous} />
            ))}
          </View>
          {view.unmatchedCount > 0 ? <Note>{w.source.unmatched(view.unmatchedCount)}</Note> : null}
        </Section>
      ) : null}

      {moved.length > 0 ? (
        <Section label={w.source.moved}>
          <View>
            {moved.map((m, idx) => (
              <Row
                key={m.id}
                first={idx === 0}
                mark={m.nativeIntegration}
                title={houseMoveTitle(m, locale)}
                line={
                  m.confirmedAt
                    ? `${integrationName(m.nativeIntegration)} · ${formatHouseTime(m.confirmedAt, { locale })}`
                    : integrationName(m.nativeIntegration)
                }
              />
            ))}
          </View>
        </Section>
      ) : null}

      <Section label={ha.title}>
        <Row
          first
          title={ha.title}
          line={w.source.automations}
          end={
            <Button
              label={w.section.open}
              variant="secondary"
              accessibilityLabel={`${w.section.open}: ${ha.title}`}
              onPress={onOpenAutomations}
            />
          }
        />
      </Section>
    </View>
  );
}

/** A native integration's page: its devices that still go through Home Assistant, and their moves. */
export function HouseMoveFromHaSection({
  burrow,
  nativeSourceId,
  integration,
  onPreview,
  onOpenMove,
}: {
  burrow: string;
  nativeSourceId: string;
  integration: HouseMoveIntegrationId;
  onPreview: (query: HouseMovePreviewQuery) => void;
  onOpenMove: (moveId: string) => void;
}) {
  const locale = useLocale();
  const w = houseMovingWords(locale);
  const ok = useHouseMovingSupported();
  const heatingMovesOk = useHouseHeatingMovesSupported();
  const matches = useHouseMoveMatches(ok ? burrow : null, { nativeSourceId });
  const moves = useHouseMoves(ok ? burrow : null, { activeOnly: true });
  const view = houseMoveSourceView(matches.data?.matches ?? []);
  const group = view.groups.find((g) => g.nativeSourceId === nativeSourceId) ?? null;
  const active = (moves.data?.moves ?? []).filter((m) => m.nativeSourceId === nativeSourceId);
  if (!group && active.length === 0) return null;
  const name = integrationName(integration);

  return (
    <Section label={w.native.title}>
      <Note>{interpolate(w.native.line, { integration: name })}</Note>
      <View>
        {active.map((m, idx) => (
          <Row
            key={m.id}
            first={idx === 0}
            title={houseMoveTitle(m, locale)}
            line={houseMoveStateWord(m, locale)}
            end={
              <Button
                label={w.source.open}
                accessibilityLabel={`${w.source.open}: ${houseMoveTitle(m, locale)}`}
                onPress={() => onOpenMove(m.id)}
              />
            }
          />
        ))}
        {group?.scope === 'integration' ? (
          <Row
            first={active.length === 0}
            title={name}
            line={w.source.network(group.devices.length, { integration: name })}
            end={
              <Button
                label={w.source.moveAll}
                variant="secondary"
                accessibilityLabel={`${w.source.moveAll}: ${name}`}
                onPress={() =>
                  onPreview({
                    scope: 'integration',
                    nativeSourceId,
                    haSourceId: group.devices[0]?.haSourceId,
                  })
                }
              />
            }
          />
        ) : (
          <>
            {heatingMovesOk && group && group.devices.length >= 2 ? (
              <Row
                first={active.length === 0}
                title={name}
                line={w.source.matchedGroup(group.devices.length, { integration: name })}
                end={
                  <Button
                    label={w.source.moveAllMatched}
                    accessibilityLabel={`${w.source.moveAllMatched}: ${name}`}
                    onPress={() =>
                      onPreview({
                        scope: 'matched',
                        nativeSourceId,
                        haSourceId: group.devices[0]?.haSourceId,
                      })
                    }
                  />
                }
              />
            ) : null}
            {group?.devices.map((d, idx) => (
              <Row
                key={d.deviceId}
                first={active.length === 0 && idx === 0 && !(heatingMovesOk && group.devices.length >= 2)}
                title={d.deviceName}
                end={
                  <Button
                    label={w.source.move}
                    variant="secondary"
                    accessibilityLabel={`${w.source.move}: ${d.deviceName}`}
                    onPress={() =>
                      onPreview({
                        scope: 'device',
                        nativeSourceId,
                        haSourceId: d.haSourceId,
                        deviceId: d.deviceId,
                      })
                    }
                  />
                }
              />
            ))}
          </>
        )}
      </View>
    </Section>
  );
}

const STAYING_DEVICE_ORDER: readonly HouseMoveStayingDeviceReason[] = [
  'needs_attention',
  'unmatched',
  'ambiguous',
  'moving',
  'other_source',
];

function handoverRelayText(
  h: Pick<HouseMoveGatewayHandover, 'relayTarget' | 'boxAddress'>,
  w: ReturnType<typeof houseMovingWords>,
): string {
  if (h.relayTarget) {
    return h.boxAddress
      ? interpolate(w.preview.handover.relayActive, { target: h.relayTarget, address: h.boxAddress })
      : interpolate(w.preview.handover.relayActiveNoAddress, { target: h.relayTarget });
  }
  return h.boxAddress
    ? interpolate(w.preview.handover.relayNote, { address: h.boxAddress })
    : w.preview.handover.relayNoteNoAddress;
}

function StayingDevices({
  devices,
  integration,
  locale,
}: {
  devices: readonly HouseMoveStayingDevice[];
  integration: string;
  locale: string;
}) {
  const theme = useTheme();
  const w = houseMovingWords(locale);
  const [open, setOpen] = useState(false);
  const groups = STAYING_DEVICE_ORDER.map((reason) => ({
    reason,
    items: devices.filter((d) => d.reason === reason),
  })).filter((g) => g.items.length > 0);
  if (groups.length === 0) return null;
  return (
    <View style={{ gap: 6 }}>
      <Touchable
        feedback="wash"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((was) => !was)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44 }}
      >
        <Text size={13.5} color={theme.colors.mut} style={{ flexShrink: 1 }}>
          {w.preview.stayingDevices(devices.length, { integration })}
        </Text>
        <View style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}>
          <ChevronDown size={15} color={theme.colors.mut} strokeWidth={2} />
        </View>
      </Touchable>
      {open
        ? groups.map((g) => (
            <View key={g.reason} style={{ gap: 6 }}>
              <Note>{w.preview.stayingDeviceReason[g.reason]}</Note>
              <Chips names={g.items.map((d) => d.deviceName)} />
            </View>
          ))
        : null}
    </View>
  );
}

/** A move's preview: what moves, what changes for Whombat and Home Assistant, what stops it, then “Get it ready”. */
export function HouseMovePreviewPage({
  burrow,
  query,
  onPrepared,
  onOpenMove,
}: {
  burrow: string;
  query: HouseMovePreviewQuery;
  onPrepared: (moveId: string) => void;
  onOpenMove: (moveId: string) => void;
}) {
  const locale = useLocale();
  const theme = useTheme();
  const w = houseMovingWords(locale);
  const initialConfirm =
    query.confirmedHaDeviceId && query.confirmedNativeDeviceKey
      ? { haDeviceId: query.confirmedHaDeviceId, nativeDeviceKey: query.confirmedNativeDeviceKey }
      : null;
  const [confirmedPair, setConfirmedPair] = useState<{
    haDeviceId: string;
    nativeDeviceKey: string;
  } | null>(initialConfirm);
  const [previousTarget, setPreviousTarget] = useState(query.gatewayPreviousTarget ?? '');
  const targetKey = `${query.scope}:${query.nativeSourceId}:${query.deviceId ?? ''}`;
  const lastTargetKey = useRef(targetKey);
  if (lastTargetKey.current !== targetKey) {
    lastTargetKey.current = targetKey;
    setConfirmedPair(initialConfirm);
    setPreviousTarget(query.gatewayPreviousTarget ?? '');
  }

  const effectiveQuery: HouseMovePreviewQuery = {
    ...query,
    ...(confirmedPair
      ? {
          confirmedHaDeviceId: confirmedPair.haDeviceId,
          confirmedNativeDeviceKey: confirmedPair.nativeDeviceKey,
        }
      : {}),
  };
  const preview = useHouseMovePreview(burrow, effectiveQuery, {
    placeholderData: (prev) => prev,
  });
  const prepare = usePrepareHouseMove(burrow);
  const [failure, setFailure] = useState<string | null>(null);
  const p = preview.data;

  if (!p) {
    return preview.isError ? (
      <View style={{ gap: 8 }}>
        <Note tone="bad">{houseMoveRefusalText(preview.error, locale)}</Note>
        <Button label={w.source.tryAgain} variant="secondary" onPress={() => void preview.refetch()} />
      </View>
    ) : (
      <Note>{w.preview.looking}</Note>
    );
  }

  const integration = integrationName(p.nativeIntegration);
  const network = p.sharing === 'takeover';
  // Parts that stay keep Home Assistant running the integration, so it doesn't stop.
  const staying = p.entities?.staying.length ?? 0;
  const [only] = p.devices;
  const title =
    p.scope === 'matched'
      ? interpolate(w.preview.matched, { integration })
      : p.scope === 'integration' || !only
        ? interpolate(w.preview.integration, { integration })
        : interpolate(w.preview.device, { name: only.deviceName });
  const added = p.devices.flatMap((d) => d.unmatchedNativeCapabilities.map((c) => c.name));
  const leftOut = p.devices.flatMap((d) => d.unmatchedHaCapabilities.map((c) => c.name));
  const rewritten = p.dependants.whombatAutomations.filter((a) => a.canRewrite);
  const dep = p.dependants;
  const alsoUses = [...dep.haScripts, ...dep.haScenes, ...dep.haGroups].map((r) => r.name);

  const getReady = async () => {
    setFailure(null);
    try {
      const res = await prepare.mutateAsync({
        scope: p.scope,
        nativeSourceId: p.nativeSourceId,
        haSourceId: p.haSourceId,
        ...(p.scope === 'device' && only ? { deviceId: only.deviceId } : {}),
        ...(confirmedPair
          ? {
              confirmedHaDeviceId: confirmedPair.haDeviceId,
              confirmedNativeDeviceKey: confirmedPair.nativeDeviceKey,
            }
          : {}),
        ...(previousTarget.trim() ? { gatewayPreviousTarget: previousTarget.trim() } : {}),
      });
      onPrepared(res.move.id);
    } catch (err) {
      setFailure(houseMoveRefusalText(err, locale));
      void preview.refetch();
    }
  };

  const cardStyle = {
    padding: 14,
    gap: 10,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: theme.colors.line,
    backgroundColor: theme.colors.sf,
  } as const;

  return (
    <View style={{ gap: 16 }}>
      <MovingHead integration={p.nativeIntegration} title={title} sub={integration} />
      <Text size={14.5}>
        {p.scope === 'matched'
          ? w.preview.leadMatched(p.devices.length, { integration })
          : network
            ? staying > 0
              ? w.preview.leadNetworkStaying(staying, { integration })
              : interpolate(w.preview.leadNetwork, { integration })
            : interpolate(w.preview.lead, { integration })}
      </Text>

      {p.handover ? (
        <View style={cardStyle}>
          <Text size={15} weight={600}>
            {w.preview.handover.title}
          </Text>
          <Note>{w.preview.handover.stepNote}</Note>
          <View style={{ gap: 4 }}>
            <Text size={13} weight={600}>
              {w.preview.handover.previousTargetLabel}
            </Text>
            <TextInput
              value={previousTarget}
              onChangeText={setPreviousTarget}
              placeholder={w.preview.handover.previousTargetPlaceholder}
              placeholderTextColor={theme.colors.mut}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel={w.preview.handover.previousTargetLabel}
              style={{
                minHeight: 44,
                paddingHorizontal: 12,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.line2,
                backgroundColor: theme.colors.bg,
                color: theme.colors.ink,
                fontSize: 15,
              }}
            />
          </View>
          <Note>
            {p.handover.boxAddress
              ? interpolate(w.preview.handover.stepPoint, {
                  address: p.handover.boxAddress,
                  listenPort: p.handover.listenPort,
                  readPort: p.handover.readPort,
                  writePort: p.handover.writePort,
                })
              : interpolate(w.preview.handover.stepPointNoAddress, {
                  listenPort: p.handover.listenPort,
                  readPort: p.handover.readPort,
                  writePort: p.handover.writePort,
                })}
          </Note>
          <Note>{w.preview.handover.stepVerify}</Note>
          <Text
            size={13.5}
            weight={600}
            color={p.handover.liveReadVerified ? theme.colors.ok : theme.colors.bad}
          >
            {p.handover.liveReadVerified
              ? interpolate(w.preview.handover.liveReadOk, {
                  readings: p.handover.checkedReadings,
                  totalReadings: p.handover.totalReadings,
                })
              : w.preview.handover.liveReadWaiting}
          </Text>
          <Button
            label={w.preview.handover.checkConnection}
            variant="secondary"
            onPress={() => void preview.refetch()}
          />
          <Note>{handoverRelayText(p.handover, w)}</Note>
        </View>
      ) : null}

      {p.ownerConfirm ? (
        <View style={cardStyle}>
          <Text size={15} weight={600}>
            {w.preview.ownerConfirm.title}
          </Text>
          <Note>
            {w.preview.ownerConfirm.body(p.ownerConfirm.matchedCoilCount, {
              coils: p.ownerConfirm.sampleCoils.join(', '),
              haName: p.ownerConfirm.deviceName,
              nativeName: p.ownerConfirm.nativeDeviceName,
            })}
          </Note>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              minHeight: 44,
            }}
          >
            <Text size={14} style={{ flex: 1 }}>
              {interpolate(w.preview.ownerConfirm.checkbox, {
                haName: p.ownerConfirm.deviceName,
                nativeName: p.ownerConfirm.nativeDeviceName,
              })}
            </Text>
            <Switch
              value={Boolean(
                confirmedPair &&
                  confirmedPair.haDeviceId === p.ownerConfirm.deviceId &&
                  confirmedPair.nativeDeviceKey === p.ownerConfirm.nativeDeviceKey,
              )}
              onValueChange={(checked) =>
                setConfirmedPair(
                  checked && p.ownerConfirm
                    ? {
                        haDeviceId: p.ownerConfirm.deviceId,
                        nativeDeviceKey: p.ownerConfirm.nativeDeviceKey,
                      }
                    : null,
                )
              }
              accessibilityLabel={interpolate(w.preview.ownerConfirm.checkbox, {
                haName: p.ownerConfirm.deviceName,
                nativeName: p.ownerConfirm.nativeDeviceName,
              })}
              {...switchColors(
                theme,
                Boolean(
                  confirmedPair &&
                    confirmedPair.haDeviceId === p.ownerConfirm.deviceId &&
                    confirmedPair.nativeDeviceKey === p.ownerConfirm.nativeDeviceKey,
                ),
              )}
            />
          </View>
        </View>
      ) : null}

      {p.blocks.length > 0 ? (
        <Section label={w.preview.blocked}>
          {p.blocks.map((b, i) => {
            const t = houseMoveBlockText(b, locale, { integration });
            // biome-ignore lint/suspicious/noArrayIndexKey: a block has no id of its own
            return <ProblemBox key={`${b.code}-${i}`} text={t.text} lines={[t.reason, t.fix]} />;
          })}
        </Section>
      ) : null}

      <Section label={w.preview.whatMoves}>
        <View>
          {p.devices.map((d, idx) => (
            <Row
              key={d.deviceId}
              first={idx === 0}
              title={d.deviceName}
              line={[w.preview.parts(d.matchedCapabilities.length), houseMoveProofText(d.proofs, locale)]
                .filter(Boolean)
                .join(' · ')}
            />
          ))}
        </View>
        {p.entities ? (
          <MovingEntities entities={p.entities} integration={integration} locale={locale} />
        ) : null}
        {p.stayingDevices && p.stayingDevices.length > 0 ? (
          <StayingDevices devices={p.stayingDevices} integration={integration} locale={locale} />
        ) : null}
      </Section>
      {added.length > 0 ? (
        <Section label={w.preview.newParts}>
          <Chips names={added} />
        </Section>
      ) : null}
      {leftOut.length > 0 ? (
        <Section label={w.preview.leftOut}>
          <Note>{w.preview.leftOutLine}</Note>
          <Chips names={leftOut} />
        </Section>
      ) : null}
      {rewritten.length > 0 ? (
        <Section label={w.preview.rewritten}>
          <Note>{interpolate(w.preview.rewrittenLine, { integration })}</Note>
          <Chips names={rewritten.map((a) => a.name)} />
        </Section>
      ) : null}

      <Section label={w.preview.haKeeps}>
        <Note>
          {network
            ? staying > 0
              ? w.preview.haKeepsNetworkStaying(staying, { integration })
              : interpolate(w.preview.haKeepsNetwork, { integration })
            : w.preview.haKeepsShared}
        </Note>
        {dep.haAutomations.length > 0 ? (
          <View style={{ gap: 6, marginTop: 6 }}>
            <Text size={15} weight={600}>
              {w.preview.haAutomations}
            </Text>
            <Note>{w.preview.haAutomationsLine}</Note>
            <Chips names={dep.haAutomations.map((a) => a.name)} />
          </View>
        ) : null}
        {alsoUses.length > 0 ? (
          <Note>{interpolate(w.preview.alsoUses, { names: alsoUses.join(', ') })}</Note>
        ) : null}
        {dep.appleHomeBridges.length > 0 ? (
          <Note>
            {interpolate(w.preview.appleHome, { names: dep.appleHomeBridges.map((b) => b.name).join(', ') })}
          </Note>
        ) : null}
        {dep.whombatForYouCount > 0 ? <Note>{w.preview.forYou(dep.whombatForYouCount)}</Note> : null}
        {dep.whombatScreens.length > 0 ? (
          <Note>
            {interpolate(w.preview.screens, { names: dep.whombatScreens.map((s) => s.name).join(', ') })}
          </Note>
        ) : null}
        {dep.haAccessDenied ? <Note>{w.preview.noAccess}</Note> : null}
        {dep.haFromStoredList ? <Note>{w.preview.storedList}</Note> : null}
        <Note>{w.moveBack[p.moveBack]}</Note>
      </Section>

      {failure ? <Note tone="bad">{failure}</Note> : null}
      {p.existingMoveId ? (
        <Button label={w.preview.openMove} onPress={() => onOpenMove(p.existingMoveId as string)} />
      ) : (
        <View style={{ gap: 6 }}>
          <Button
            label={prepare.isPending ? w.preview.preparing : w.preview.prepare}
            disabled={!p.canProceed}
            busy={prepare.isPending}
            onPress={() => void getReady()}
          />
          {p.canProceed ? (
            <Text size={12} color={theme.colors.mut} style={{ textAlign: 'center' }}>
              {w.preview.prepareLine}
            </Text>
          ) : null}
        </View>
      )}
    </View>
  );
}

/** A move's own page: its steps, the check, Move back, and Home Assistant's automations the move holds. */
export function HouseMovePage({
  burrow,
  moveId,
  onOpenHaAutomation,
}: {
  burrow: string;
  moveId: string;
  onOpenHaAutomation: (target: HouseHaAutomationTarget) => void;
}) {
  const locale = useLocale();
  const theme = useTheme();
  const w = houseMovingWords(locale);
  const ha = houseHaAutomationsText(locale);
  const q = useHouseMove(burrow, moveId);
  // One step at a time: a second tap while one is on its way never sends it again.
  const inFlight = useRef(false);
  const switchStep = useSwitchHouseMove(burrow);
  const checkStep = useCheckHouseMove(burrow);
  const confirmStep = useConfirmHouseMove(burrow);
  const moveBack = useMoveBackHouseMove(burrow);
  const switchOff = useSwitchOffHaAutomation(burrow);
  const [askBack, setAskBack] = useState(false);
  const [note, setNote] = useState<{ text: string; unsure: boolean } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const running =
    switchStep.isPending ||
    checkStep.isPending ||
    confirmStep.isPending ||
    moveBack.isPending ||
    switchOff.isPending;

  const move = q.data?.move;
  if (!move) {
    return q.isError ? (
      <Note tone="bad">{houseMoveRefusalText(q.error, locale)}</Note>
    ) : (
      <Note>{w.preview.looking}</Note>
    );
  }

  const integration = integrationName(move.nativeIntegration);
  const title = houseMoveTitle(move, locale);
  // Before the switch nothing has changed, so Move back only cancels the plan.
  const prepared = move.state === 'prepared';
  const backName = houseMoveNames(move, locale) || integration;
  const backTitle = interpolate(prepared ? w.move.cancelTitle : w.move.moveBackTitle, { name: backName });
  const backLabel = prepared ? w.move.cancel : w.move.moveBack;
  const steps = houseMoveSteps(move);
  const { next, moveBack: canMoveBack } = houseMoveNext(move);
  const network = move.sharing === 'takeover';
  // Home Assistant has to answer for a whole network again before it can take it back.
  const networkBack = network && (move.state === 'switched' || move.state === 'checked');
  const check = move.checkResult;
  const allAnswer = Boolean(check?.nativeAnswering && check.devices.every((d) => d.available));

  // Switch, confirm and Move back are never sent twice: a lost answer reads the move again instead.
  const run = async (step: typeof switchStep) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setNote(null);
    setSaid(null);
    try {
      await step.mutateAsync({ moveId });
    } catch (err) {
      setNote(
        houseMoveOutcomeUnknown(err)
          ? { text: w.move.notSure, unsure: true }
          : { text: houseMoveRefusalText(err, locale), unsure: false },
      );
      void q.refetch();
    } finally {
      inFlight.current = false;
    }
  };

  const offHa = async (h: HouseHaAutomationHandoff, confirmManual: boolean) => {
    if (!h.replacementAutomationId || inFlight.current) return;
    inFlight.current = true;
    setNote(null);
    setSaid(null);
    try {
      const res = await switchOff.mutateAsync({ whombatId: h.replacementAutomationId, confirmManual });
      setSaid(ha.switchOutcomeText(res.outcome));
    } catch (err) {
      setNote(
        houseMoveOutcomeUnknown(err)
          ? { text: w.move.notSure, unsure: true }
          : { text: houseMoveHandoffRefusalText(err, locale), unsure: false },
      );
      void q.refetch();
    } finally {
      inFlight.current = false;
    }
  };

  const stepButton =
    next === 'switch'
      ? { label: switchStep.isPending ? w.move.switching : w.move.switchNow, step: switchStep }
      : next === 'check'
        ? { label: checkStep.isPending ? w.move.checking : w.move.checkNow, step: checkStep }
        : next === 'confirm'
          ? { label: confirmStep.isPending ? w.move.confirming : w.move.confirmNow, step: confirmStep }
          : null;

  return (
    <View style={{ gap: 16 }}>
      <MovingHead
        integration={move.nativeIntegration}
        title={title}
        sub={`${integration} · ${houseMoveStateWord(move, locale)}`}
      />

      <View>
        {steps.map((s, idx) => (
          <Row
            key={s.key}
            first={idx === 0}
            title={w.move.steps[s.key]}
            line={
              s.state === 'done' && s.at
                ? `${w.move.stepLines[s.key]} · ${formatHouseTime(s.at, { locale })}`
                : w.move.stepLines[s.key]
            }
            end={
              <Text
                mono
                size={12}
                weight={s.state === 'current' ? 600 : 500}
                color={s.state === 'current' ? theme.colors.ink : theme.colors.mut}
              >
                {w.move.stepState[s.state]}
              </Text>
            }
          />
        ))}
      </View>

      {move.handover ? (
        <View
          style={{
            padding: 14,
            gap: 6,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: theme.colors.line,
            backgroundColor: theme.colors.sf,
          }}
        >
          <Text size={15} weight={600}>
            {w.preview.handover.title}
          </Text>
          <Note>
            {move.handover.boxAddress
              ? interpolate(w.preview.handover.activeTarget, {
                  address: move.handover.boxAddress,
                  listenPort: move.handover.listenPort,
                  readPort: move.handover.readPort,
                  writePort: move.handover.writePort,
                })
              : interpolate(w.preview.handover.activeTargetNoAddress, {
                  listenPort: move.handover.listenPort,
                  readPort: move.handover.readPort,
                  writePort: move.handover.writePort,
                })}
          </Note>
          {move.handover.previousTarget ? (
            <Note>
              {interpolate(w.preview.handover.rollbackNote, { target: move.handover.previousTarget })}
            </Note>
          ) : null}
          <Note>{handoverRelayText(move.handover, w)}</Note>
        </View>
      ) : null}

      {check ? (
        <Section label={w.move.steps.check}>
          {!check.nativeAnswering ? (
            <Note tone="bad">{interpolate(w.move.notAnswering, { integration })}</Note>
          ) : null}
          <View>
            {check.devices.map((d, idx) => {
              const said = houseMoveAnswersLine(d, locale);
              return (
                <Row
                  key={d.deviceId}
                  first={idx === 0}
                  title={d.name}
                  line={said.text}
                  lineColor={said.answers ? theme.colors.mut : theme.colors.bad}
                />
              );
            })}
          </View>
          <Note>
            {interpolate(w.move.checkedAt, { time: formatHouseTime(check.checkedAt, { locale }) })}
            {move.state === 'checked' || move.state === 'switched'
              ? ` · ${allAnswer ? w.move.allAnswer : w.move.notAll}`
              : ''}
          </Note>
        </Section>
      ) : null}

      {move.rewrittenAutomationIds.length > 0 ? (
        <Note>{w.move.updated(move.rewrittenAutomationIds.length)}</Note>
      ) : null}

      {move.state === 'confirmed' || move.state === 'rolled_back' ? (
        <View
          accessibilityLiveRegion="polite"
          style={{
            padding: 14,
            gap: 4,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: theme.colors.line,
            backgroundColor: theme.colors.sf,
          }}
        >
          <Text size={15} weight={600}>
            {move.state === 'confirmed'
              ? w.move.confirmed
              : move.switchedAt
                ? w.move.rolledBack
                : w.move.cancelled}
          </Text>
          {move.state === 'confirmed' ? <Note>{w.move.noMoveBack}</Note> : null}
        </View>
      ) : null}

      {note ? (
        <View style={{ gap: 8 }}>
          <Note tone="bad">{note.text}</Note>
          {note.unsure ? (
            <Button label={w.move.lookAgain} variant="secondary" onPress={() => void q.refetch()} />
          ) : null}
        </View>
      ) : null}
      {said ? <Note>{said}</Note> : null}

      {askBack ? (
        <AskBox
          title={backTitle}
          body={
            prepared
              ? w.move.cancelBody
              : networkBack
                ? `${w.move.moveBackBody} ${
                    move.handover
                      ? move.handover.previousTarget
                        ? interpolate(w.move.moveBackGateway, { target: move.handover.previousTarget })
                        : w.move.moveBackGatewayUnknown
                      : interpolate(w.move.moveBackNetwork, { integration })
                  }`
                : w.move.moveBackBody
          }
          confirm={moveBack.isPending ? (prepared ? w.move.cancelling : w.move.movingBack) : backLabel}
          cancel={w.move.keep}
          busy={moveBack.isPending}
          onCancel={() => setAskBack(false)}
          onConfirm={async () => {
            await run(moveBack);
            setAskBack(false);
          }}
        />
      ) : stepButton || canMoveBack ? (
        <View style={{ gap: 8 }}>
          {stepButton ? (
            <Button
              label={stepButton.label}
              disabled={running || (next === 'confirm' && !allAnswer)}
              busy={stepButton.step.isPending}
              onPress={() => void run(stepButton.step)}
            />
          ) : null}
          {next === 'confirm' ? (
            <Button
              label={checkStep.isPending ? w.move.checking : w.move.checkNow}
              variant="secondary"
              disabled={running}
              onPress={() => void run(checkStep)}
            />
          ) : null}
          {canMoveBack ? (
            <Button
              label={backLabel}
              variant="secondary"
              disabled={running}
              onPress={() => setAskBack(true)}
            />
          ) : null}
          {canMoveBack && !prepared ? (
            <Text size={12} color={theme.colors.mut} style={{ textAlign: 'center' }}>
              {w.moveBack[network ? 'needs_home_assistant' : 'until_confirmed']}
            </Text>
          ) : null}
        </View>
      ) : null}

      {move.haAutomationHandoffs.length > 0 ? (
        <Section label={w.handoff.title}>
          {move.haAutomationHandoffs.map((h) => (
            <View key={h.haAutomationEntityId} style={{ gap: 8, paddingVertical: 6 }}>
              <View>
                <Text size={15} weight={600}>
                  {h.haAutomationName}
                </Text>
                <Text size={12.5} color={theme.colors.mut}>
                  {w.handoff.status[h.status]}
                </Text>
              </View>
              {h.status === 'waiting_replacement' ? (
                <Button
                  label={w.handoff.bringOver}
                  variant="secondary"
                  accessibilityLabel={`${w.handoff.bringOver}: ${h.haAutomationName}`}
                  onPress={() =>
                    onOpenHaAutomation({
                      sourceId: h.haSourceId,
                      kind: 'automation',
                      haEntityId: h.haAutomationEntityId,
                    })
                  }
                />
              ) : h.status === 'offer_turn_off' ? (
                <Button
                  label={w.handoff.switchOff}
                  disabled={running}
                  accessibilityLabel={`${w.handoff.switchOff}: ${h.haAutomationName}`}
                  onPress={() => void offHa(h, false)}
                />
              ) : h.status === 'manual_required' ? (
                <Button
                  label={w.handoff.switchedByHand}
                  variant="secondary"
                  disabled={running}
                  accessibilityLabel={`${w.handoff.switchedByHand}: ${h.haAutomationName}`}
                  onPress={() => void offHa(h, true)}
                />
              ) : h.status === 'turning_off' ? (
                // Home Assistant never said whether it went off: try again, or say it's off there.
                <>
                  <Button
                    label={w.handoff.switchOff}
                    disabled={running}
                    accessibilityLabel={`${w.handoff.switchOff}: ${h.haAutomationName}`}
                    onPress={() => void offHa(h, false)}
                  />
                  <Button
                    label={w.handoff.switchedByHand}
                    variant="secondary"
                    disabled={running}
                    accessibilityLabel={`${w.handoff.switchedByHand}: ${h.haAutomationName}`}
                    onPress={() => void offHa(h, true)}
                  />
                </>
              ) : null}
            </View>
          ))}
        </Section>
      ) : null}
    </View>
  );
}

/**
 * The House screen's “Needs a word from you”: a move to check or say works, and Home Assistant automations to switch
 * off now that Whombat's copy runs them. Only the owner's screen asks; nothing shows when the box doesn't move devices.
 */
export function HouseMovingNeedsWord({
  burrow,
  onOpenMove,
  onOpenAutomations,
}: {
  burrow: string | null;
  onOpenMove: (moveId: string) => void;
  onOpenAutomations: () => void;
}) {
  const locale = useLocale();
  const theme = useTheme();
  const w = houseMovingWords(locale);
  const movingOk = useHouseMovingSupported();
  const haOk = useHouseHaAutomationsSupported();
  const moves = useHouseMoves(movingOk ? burrow : null);
  const bothOn = useHouseHaAutomations(haOk ? burrow : null, { status: 'both_on', limit: 50 });
  const asks = houseMoveAsks(moves.data?.moves ?? [], locale);
  // An automation a move already asks about isn't counted twice.
  const asked = new Set(asks.flatMap((a) => ('handoff' in a ? [a.handoff.haAutomationEntityId] : [])));
  const twice = (bothOn.data?.items ?? []).filter((i) => !asked.has(i.haEntityId)).length;
  if (asks.length === 0 && twice === 0) return null;

  const card = (key: string, text: string, label: string, onPress: () => void) => (
    <View
      key={key}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        padding: 12,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
      }}
    >
      <Text size={14.5} weight={600} style={{ flex: 1, minWidth: 0 }}>
        {text}
      </Text>
      <Button label={w.needsWord.open} variant="secondary" accessibilityLabel={label} onPress={onPress} />
    </View>
  );

  return (
    <View style={{ gap: 8 }}>
      <HouseSectionLabel>{w.needsWord.title}</HouseSectionLabel>
      {asks.map((ask) =>
        card(
          `${ask.kind}:${ask.moveId}:${ask.name}`,
          houseMoveAskText(ask, locale),
          `${w.needsWord.open}: ${ask.name}`,
          () => onOpenMove(ask.moveId),
        ),
      )}
      {twice > 0
        ? card('both-on', w.needsWord.bothOn(twice), w.needsWord.bothOn(twice), onOpenAutomations)
        : null}
    </View>
  );
}
