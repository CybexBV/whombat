/**
 * Moving devices off Home Assistant, in House settings: the “Moving from Home Assistant” section, the Home Assistant
 * source's page (what can move, what is moving, what moved), a native integration's “From Home Assistant” rows, a
 * move's preview (what moves, what Home Assistant keeps, what stops it and what to do), and a move's own page (its four
 * steps, the check, Move back, and Home Assistant's automations that go off once Whombat's copy runs them).
 */
import { BrandMark } from '@whombat/brand/react';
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
import { integrationMark, integrationName } from '@whombat/client/house-native';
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
import { ChevronRight } from 'lucide-react';
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import type { NativeEscape } from './HouseNativeScreens';
import { useDialogFocus } from './useDialogFocus';

type Mark = Parameters<typeof BrandMark>[0]['mark'];

function MarkTile({ mark }: { mark: Mark }) {
  return (
    <span className={styles.nativeMark}>
      <BrandMark mark={mark} size={22} />
    </span>
  );
}

function Row({
  mark,
  title,
  line,
  end,
}: {
  mark?: ReactNode;
  title: ReactNode;
  line?: ReactNode;
  end?: ReactNode;
}) {
  return (
    <div className={styles.ctl}>
      {mark}
      <div className={styles.ctlTx}>
        <b>{title}</b>
        {line ? <small>{line}</small> : null}
      </div>
      {end ? <div className={styles.ctlEnd}>{end}</div> : null}
    </div>
  );
}

function Head({ mark, title, sub }: { mark: Mark; title: string; sub?: string | null }) {
  return (
    <div className={styles.nativeHead}>
      <MarkTile mark={mark} />
      <div className={styles.ctlTx}>
        <h3 className={styles.nativeTitle}>{title}</h3>
        {sub ? <small>{sub}</small> : null}
      </div>
    </div>
  );
}

function useLocale(): string {
  const { tag } = useWebI18n();
  return tag ?? 'en';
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
    <>
      <h3>{w.section.title}</h3>
      {matches.isSuccess
        ? haSources.map((src) => {
            const view = houseMoveSourceView(matches.data.matches.filter((m) => m.haSourceId === src.id));
            const moving = (moves.data?.moves ?? []).filter((m) => m.haSourceId === src.id).length;
            const line = [
              view.movableCount > 0 ? w.section.devicesCan(view.movableCount) : w.section.devicesNone,
              moving > 0 ? w.section.moving(moving) : null,
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              <Row
                key={src.id}
                title={haSources.length > 1 ? src.name : w.section.devices}
                line={line}
                end={
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    aria-label={`${w.section.open}: ${haSources.length > 1 ? src.name : w.section.devices}`}
                    onClick={() => onOpenSource(src.id)}
                  >
                    {w.section.open}
                  </button>
                }
              />
            );
          })
        : null}
      {proposal.isSuccess ? (
        <Row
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
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              aria-label={`${w.section.open}: ${w.section.automations}`}
              onClick={() => onOpenAutomations(proposal.data.sourceId)}
            >
              {w.section.open}
            </button>
          }
        />
      ) : null}
    </>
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
  const integrationLine = (id: HouseMoveIntegrationId) =>
    interpolate(w.source.through, { integration: integrationName(id) });

  return (
    <section aria-label={w.source.title}>
      <Head mark="homeassistant" title={w.source.title} sub={sourceName} />
      <p className={styles.nativeLead}>{w.source.lead}</p>

      {active.length > 0 ? (
        <>
          <h3>{w.source.moving}</h3>
          {active.map((m) => (
            <Row
              key={m.id}
              mark={<MarkTile mark={integrationMark(m.nativeIntegration)} />}
              title={houseMoveTitle(m, locale)}
              line={`${integrationName(m.nativeIntegration)} · ${houseMoveStateWord(m, locale)}`}
              end={
                <button
                  type="button"
                  className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
                  aria-label={`${w.source.open}: ${houseMoveTitle(m, locale)}`}
                  onClick={() => onOpenMove(m.id)}
                >
                  {w.source.open}
                </button>
              }
            />
          ))}
        </>
      ) : null}

      <h3>{w.source.canMove}</h3>
      {matches.isPending ? (
        <p className={styles.hint} role="status">
          {w.source.looking}
        </p>
      ) : matches.isError ? (
        <div className={styles.fieldRow}>
          <p className={styles.errorNote}>{w.source.failed}</p>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            onClick={() => void matches.refetch()}
          >
            {w.source.tryAgain}
          </button>
        </div>
      ) : view.groups.length === 0 ? (
        <p className={styles.hint}>{w.source.canMoveNone}</p>
      ) : (
        view.groups.map((g) =>
          g.scope === 'integration' ? (
            <Row
              key={g.nativeSourceId}
              mark={<MarkTile mark={integrationMark(g.integration)} />}
              title={g.name}
              line={w.source.network(g.devices.length, { integration: g.name })}
              end={
                <button
                  type="button"
                  className={cx(styles.btn, styles.btnSm)}
                  aria-label={`${w.source.moveAll}: ${g.name}`}
                  onClick={() =>
                    onPreview({ scope: 'integration', nativeSourceId: g.nativeSourceId, haSourceId })
                  }
                >
                  {w.source.moveAll}
                </button>
              }
            />
          ) : (
            <Fragment key={g.nativeSourceId}>
              {heatingMovesOk && g.devices.length >= 2 ? (
                <Row
                  mark={<MarkTile mark={integrationMark(g.integration)} />}
                  title={g.name}
                  line={w.source.matchedGroup(g.devices.length, { integration: g.name })}
                  end={
                    <button
                      type="button"
                      className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
                      aria-label={`${w.source.moveAllMatched}: ${g.name}`}
                      onClick={() =>
                        onPreview({ scope: 'matched', nativeSourceId: g.nativeSourceId, haSourceId })
                      }
                    >
                      {w.source.moveAllMatched}
                    </button>
                  }
                />
              ) : null}
              {g.devices.map((d) => (
                <Row
                  key={d.deviceId}
                  mark={<MarkTile mark={integrationMark(g.integration)} />}
                  title={d.deviceName}
                  line={integrationLine(g.integration)}
                  end={
                    <button
                      type="button"
                      className={cx(styles.btn, styles.btnSm)}
                      aria-label={`${w.source.move}: ${d.deviceName}`}
                      onClick={() =>
                        onPreview({
                          scope: 'device',
                          nativeSourceId: g.nativeSourceId,
                          haSourceId,
                          deviceId: d.deviceId,
                        })
                      }
                    >
                      {w.source.move}
                    </button>
                  }
                />
              ))}
            </Fragment>
          ),
        )
      )}

      {view.ambiguous.length > 0 || view.unmatchedCount > 0 ? (
        <>
          <h3>{w.source.notYet}</h3>
          {view.ambiguous.map((d) => (
            <Row key={d.deviceId} title={d.deviceName} line={w.source.ambiguous} />
          ))}
          {view.unmatchedCount > 0 ? (
            <p className={styles.hint}>{w.source.unmatched(view.unmatchedCount)}</p>
          ) : null}
        </>
      ) : null}

      {moved.length > 0 ? (
        <>
          <h3>{w.source.moved}</h3>
          {moved.map((m) => (
            <Row
              key={m.id}
              mark={<MarkTile mark={integrationMark(m.nativeIntegration)} />}
              title={houseMoveTitle(m, locale)}
              line={
                m.confirmedAt
                  ? `${integrationName(m.nativeIntegration)} · ${formatHouseTime(m.confirmedAt, { locale })}`
                  : integrationName(m.nativeIntegration)
              }
            />
          ))}
        </>
      ) : null}

      <h3>{ha.title}</h3>
      <Row
        title={ha.title}
        line={w.source.automations}
        end={
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            aria-label={`${w.section.open}: ${ha.title}`}
            onClick={onOpenAutomations}
          >
            {w.section.open}
          </button>
        }
      />
    </section>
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
    <>
      <h3>{w.native.title}</h3>
      <p className={styles.hint}>{interpolate(w.native.line, { integration: name })}</p>
      {active.map((m) => (
        <Row
          key={m.id}
          title={houseMoveTitle(m, locale)}
          line={houseMoveStateWord(m, locale)}
          end={
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
              aria-label={`${w.source.open}: ${houseMoveTitle(m, locale)}`}
              onClick={() => onOpenMove(m.id)}
            >
              {w.source.open}
            </button>
          }
        />
      ))}
      {group?.scope === 'integration' ? (
        <Row
          title={name}
          line={w.source.network(group.devices.length, { integration: name })}
          end={
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              aria-label={`${w.source.moveAll}: ${name}`}
              onClick={() =>
                onPreview({
                  scope: 'integration',
                  nativeSourceId,
                  haSourceId: group.devices[0]?.haSourceId,
                })
              }
            >
              {w.source.moveAll}
            </button>
          }
        />
      ) : (
        <>
          {heatingMovesOk && group && group.devices.length >= 2 ? (
            <Row
              title={name}
              line={w.source.matchedGroup(group.devices.length, { integration: name })}
              end={
                <button
                  type="button"
                  className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
                  aria-label={`${w.source.moveAllMatched}: ${name}`}
                  onClick={() =>
                    onPreview({
                      scope: 'matched',
                      nativeSourceId,
                      haSourceId: group.devices[0]?.haSourceId,
                    })
                  }
                >
                  {w.source.moveAllMatched}
                </button>
              }
            />
          ) : null}
          {group?.devices.map((d) => (
            <Row
              key={d.deviceId}
              title={d.deviceName}
              end={
                <button
                  type="button"
                  className={cx(styles.btn, styles.btnSm)}
                  aria-label={`${w.source.move}: ${d.deviceName}`}
                  onClick={() =>
                    onPreview({
                      scope: 'device',
                      nativeSourceId,
                      haSourceId: d.haSourceId,
                      deviceId: d.deviceId,
                    })
                  }
                >
                  {w.source.move}
                </button>
              }
            />
          ))}
        </>
      )}
    </>
  );
}

function Chips({ names }: { names: readonly string[] }) {
  return (
    <div className={cx(styles.chips, styles.moveChips)}>
      {names.map((n, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two parts may share a name
        <span key={`${n}-${i}`} className={styles.chip}>
          {n}
        </span>
      ))}
    </div>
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
  const w = houseMovingWords(locale);
  return (
    <>
      <p className={styles.hint}>{w.entities.moving(entities.moving, { total: entities.total })}</p>
      {entities.staying.length > 0 ? (
        <details className={styles.moveStaying}>
          <summary>
            {w.entities.staying(entities.staying.length, { integration })}
            <Icon icon={ChevronRight} size={13} />
          </summary>
          {houseMoveStayingGroups(entities).map((g) => (
            <div key={g.reason} className={styles.moveStayingGroup}>
              <p className={styles.hint}>{w.entities.why[g.reason]}</p>
              <Chips names={g.entities.map((e) => e.name)} />
            </div>
          ))}
        </details>
      ) : null}
    </>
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
  const w = houseMovingWords(locale);
  const groups = STAYING_DEVICE_ORDER.map((reason) => ({
    reason,
    items: devices.filter((d) => d.reason === reason),
  })).filter((g) => g.items.length > 0);
  if (groups.length === 0) return null;
  return (
    <details className={styles.moveStaying}>
      <summary>
        {w.preview.stayingDevices(devices.length, { integration })}
        <Icon icon={ChevronRight} size={13} />
      </summary>
      {groups.map((g) => (
        <div key={g.reason} className={styles.moveStayingGroup}>
          <p className={styles.hint}>{w.preview.stayingDeviceReason[g.reason]}</p>
          <Chips names={g.items.map((d) => d.deviceName)} />
        </div>
      ))}
    </details>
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
      <div className={styles.fieldRow}>
        <p className={styles.errorNote} role="alert">
          {houseMoveRefusalText(preview.error, locale)}
        </p>
        <button type="button" className={cx(styles.btn, styles.btnSm)} onClick={() => void preview.refetch()}>
          {w.source.tryAgain}
        </button>
      </div>
    ) : (
      <p className={styles.hint} role="status">
        {w.preview.looking}
      </p>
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

  return (
    <section aria-label={title}>
      <Head mark={integrationMark(p.nativeIntegration)} title={title} sub={integration} />
      <p className={styles.nativeLead}>
        {p.scope === 'matched'
          ? w.preview.leadMatched(p.devices.length, { integration })
          : network
            ? staying > 0
              ? w.preview.leadNetworkStaying(staying, { integration })
              : interpolate(w.preview.leadNetwork, { integration })
            : interpolate(w.preview.lead, { integration })}
      </p>

      {p.handover ? (
        <div className={styles.moveCard}>
          <b>{w.preview.handover.title}</b>
          <p>{w.preview.handover.stepNote}</p>
          <label className={styles.fieldLabel}>
            {w.preview.handover.previousTargetLabel}
            <input
              type="text"
              className={styles.input}
              placeholder={w.preview.handover.previousTargetPlaceholder}
              value={previousTarget}
              onChange={(e) => setPreviousTarget(e.target.value)}
            />
          </label>
          <p>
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
          </p>
          <p>{w.preview.handover.stepVerify}</p>
          <div className={styles.fieldRow}>
            <span
              className={styles.nativeHealth}
              data-health={p.handover.liveReadVerified ? 'answering' : 'not_answering'}
            >
              {p.handover.liveReadVerified
                ? interpolate(w.preview.handover.liveReadOk, {
                    readings: p.handover.checkedReadings,
                    totalReadings: p.handover.totalReadings,
                  })
                : w.preview.handover.liveReadWaiting}
            </span>
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              onClick={() => void preview.refetch()}
            >
              {w.preview.handover.checkConnection}
            </button>
          </div>
          <p>{handoverRelayText(p.handover, w)}</p>
        </div>
      ) : null}

      {p.ownerConfirm ? (
        <div className={styles.moveCard}>
          <b>{w.preview.ownerConfirm.title}</b>
          <p>
            {w.preview.ownerConfirm.body(p.ownerConfirm.matchedCoilCount, {
              coils: p.ownerConfirm.sampleCoils.join(', '),
              haName: p.ownerConfirm.deviceName,
              nativeName: p.ownerConfirm.nativeDeviceName,
            })}
          </p>
          <label className={styles.moveCheckLabel}>
            <input
              type="checkbox"
              checked={Boolean(
                confirmedPair &&
                  confirmedPair.haDeviceId === p.ownerConfirm.deviceId &&
                  confirmedPair.nativeDeviceKey === p.ownerConfirm.nativeDeviceKey,
              )}
              onChange={(e) =>
                setConfirmedPair(
                  e.target.checked && p.ownerConfirm
                    ? {
                        haDeviceId: p.ownerConfirm.deviceId,
                        nativeDeviceKey: p.ownerConfirm.nativeDeviceKey,
                      }
                    : null,
                )
              }
            />
            <span>
              {interpolate(w.preview.ownerConfirm.checkbox, {
                haName: p.ownerConfirm.deviceName,
                nativeName: p.ownerConfirm.nativeDeviceName,
              })}
            </span>
          </label>
        </div>
      ) : null}

      {p.blocks.length > 0 ? (
        <>
          <h3>{w.preview.blocked}</h3>
          {p.blocks.map((b, i) => {
            const t = houseMoveBlockText(b, locale, { integration });
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a block has no id of its own
              <div key={`${b.code}-${i}`} className={styles.nativeProblemBox}>
                <p className={styles.nativeProblem}>{t.text}</p>
                {t.reason ? <p className={styles.hint}>{t.reason}</p> : null}
                {t.fix ? <p className={styles.hint}>{t.fix}</p> : null}
              </div>
            );
          })}
        </>
      ) : null}

      <h3>{w.preview.whatMoves}</h3>
      {p.devices.map((d) => (
        <Row
          key={d.deviceId}
          title={d.deviceName}
          line={[w.preview.parts(d.matchedCapabilities.length), houseMoveProofText(d.proofs, locale)]
            .filter(Boolean)
            .join(' · ')}
        />
      ))}
      {p.entities ? <MovingEntities entities={p.entities} integration={integration} locale={locale} /> : null}
      {p.stayingDevices && p.stayingDevices.length > 0 ? (
        <StayingDevices devices={p.stayingDevices} integration={integration} locale={locale} />
      ) : null}
      {added.length > 0 ? (
        <>
          <h3>{w.preview.newParts}</h3>
          <Chips names={added} />
        </>
      ) : null}
      {leftOut.length > 0 ? (
        <>
          <h3>{w.preview.leftOut}</h3>
          <p className={styles.hint}>{w.preview.leftOutLine}</p>
          <Chips names={leftOut} />
        </>
      ) : null}
      {rewritten.length > 0 ? (
        <>
          <h3>{w.preview.rewritten}</h3>
          <p className={styles.hint}>{interpolate(w.preview.rewrittenLine, { integration })}</p>
          <Chips names={rewritten.map((a) => a.name)} />
        </>
      ) : null}

      <h3>{w.preview.haKeeps}</h3>
      <p className={styles.hint}>
        {network
          ? staying > 0
            ? w.preview.haKeepsNetworkStaying(staying, { integration })
            : interpolate(w.preview.haKeepsNetwork, { integration })
          : w.preview.haKeepsShared}
      </p>
      {dep.haAutomations.length > 0 ? (
        <>
          <h3>{w.preview.haAutomations}</h3>
          <p className={styles.hint}>{w.preview.haAutomationsLine}</p>
          <Chips names={dep.haAutomations.map((a) => a.name)} />
        </>
      ) : null}
      {alsoUses.length > 0 ? (
        <p className={styles.hint}>{interpolate(w.preview.alsoUses, { names: alsoUses.join(', ') })}</p>
      ) : null}
      {dep.appleHomeBridges.length > 0 ? (
        <p className={styles.hint}>
          {interpolate(w.preview.appleHome, { names: dep.appleHomeBridges.map((b) => b.name).join(', ') })}
        </p>
      ) : null}
      {dep.whombatForYouCount > 0 ? (
        <p className={styles.hint}>{w.preview.forYou(dep.whombatForYouCount)}</p>
      ) : null}
      {dep.whombatScreens.length > 0 ? (
        <p className={styles.hint}>
          {interpolate(w.preview.screens, { names: dep.whombatScreens.map((s) => s.name).join(', ') })}
        </p>
      ) : null}
      {dep.haAccessDenied ? <p className={styles.hint}>{w.preview.noAccess}</p> : null}
      {dep.haFromStoredList ? <p className={styles.hint}>{w.preview.storedList}</p> : null}
      <p className={styles.hint}>{w.moveBack[p.moveBack]}</p>

      {failure ? (
        <p className={styles.errorNote} role="alert">
          {failure}
        </p>
      ) : null}
      <div className={cx(styles.rowEnd, styles.nativeActions)}>
        {p.existingMoveId ? (
          <button
            type="button"
            className={cx(styles.btn, styles.btnPrimary)}
            onClick={() => onOpenMove(p.existingMoveId as string)}
          >
            {w.preview.openMove}
          </button>
        ) : (
          <button
            type="button"
            className={cx(styles.btn, styles.btnPrimary)}
            disabled={!p.canProceed || prepare.isPending}
            onClick={() => void getReady()}
          >
            {prepare.isPending ? w.preview.preparing : w.preview.prepare}
          </button>
        )}
      </div>
      {!p.existingMoveId && p.canProceed ? (
        <p className={styles.nativeFoot}>{w.preview.prepareLine}</p>
      ) : null}
    </section>
  );
}

/** A move's own page: its steps, the check, Move back, and Home Assistant's automations the move holds. */
export function HouseMovePage({
  burrow,
  moveId,
  onOpenHaAutomation,
  escapeRef,
}: {
  burrow: string;
  moveId: string;
  onOpenHaAutomation: (target: HouseHaAutomationTarget) => void;
  escapeRef?: NativeEscape;
}) {
  const locale = useLocale();
  const w = houseMovingWords(locale);
  const ha = houseHaAutomationsText(locale);
  const q = useHouseMove(burrow, moveId);
  // One step at a time: a second click while one is on its way never sends it again.
  const inFlight = useRef(false);
  const switchStep = useSwitchHouseMove(burrow);
  const checkStep = useCheckHouseMove(burrow);
  const confirmStep = useConfirmHouseMove(burrow);
  const moveBack = useMoveBackHouseMove(burrow);
  const switchOff = useSwitchOffHaAutomation(burrow);
  const [askBack, setAskBack] = useState(false);
  const [note, setNote] = useState<{ text: string; unsure: boolean } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const backDialog = useRef<HTMLDivElement>(null);
  useDialogFocus(askBack, backDialog);
  const running =
    switchStep.isPending ||
    checkStep.isPending ||
    confirmStep.isPending ||
    moveBack.isPending ||
    switchOff.isPending;

  // Escape closes Move back's question first; while a step runs it does nothing, so its answer isn't lost.
  useEffect(() => {
    if (!escapeRef) return;
    escapeRef.current = () => {
      if (running) return true;
      if (askBack) {
        setAskBack(false);
        return true;
      }
      return false;
    };
    return () => {
      escapeRef.current = null;
    };
  }, [escapeRef, running, askBack]);

  const move = q.data?.move;
  if (!move) {
    return q.isError ? (
      <p className={styles.errorNote} role="alert">
        {houseMoveRefusalText(q.error, locale)}
      </p>
    ) : (
      <p className={styles.hint} role="status">
        {w.preview.looking}
      </p>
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
      ? { label: switchStep.isPending ? w.move.switching : w.move.switchNow, run: () => run(switchStep) }
      : next === 'check'
        ? { label: checkStep.isPending ? w.move.checking : w.move.checkNow, run: () => run(checkStep) }
        : next === 'confirm'
          ? {
              label: confirmStep.isPending ? w.move.confirming : w.move.confirmNow,
              run: () => run(confirmStep),
            }
          : null;

  return (
    <section aria-label={title}>
      <Head
        mark={integrationMark(move.nativeIntegration)}
        title={title}
        sub={`${integration} · ${houseMoveStateWord(move, locale)}`}
      />

      <ol className={styles.moveSteps}>
        {steps.map((s) => (
          <li key={s.key} className={styles.ctl} data-step={s.state}>
            <div className={styles.ctlTx}>
              <b>{w.move.steps[s.key]}</b>
              <small>
                {s.state === 'done' && s.at
                  ? `${w.move.stepLines[s.key]} · ${formatHouseTime(s.at, { locale })}`
                  : w.move.stepLines[s.key]}
              </small>
            </div>
            <div className={styles.ctlEnd}>
              <span className={cx(styles.pendingTag, s.state === 'current' && styles.moveNow)}>
                {w.move.stepState[s.state]}
              </span>
            </div>
          </li>
        ))}
      </ol>

      {move.handover ? (
        <div className={styles.moveCard}>
          <b>{w.preview.handover.title}</b>
          <p>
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
          </p>
          {move.handover.previousTarget ? (
            <p>{interpolate(w.preview.handover.rollbackNote, { target: move.handover.previousTarget })}</p>
          ) : null}
          <p>{handoverRelayText(move.handover, w)}</p>
        </div>
      ) : null}

      {check ? (
        <>
          <h3>{w.move.steps.check}</h3>
          {!check.nativeAnswering ? (
            <p className={styles.errorNote}>{interpolate(w.move.notAnswering, { integration })}</p>
          ) : null}
          {check.devices.map((d) => {
            const said = houseMoveAnswersLine(d, locale);
            return (
              <Row
                key={d.deviceId}
                title={
                  <span
                    className={styles.nativeHealth}
                    data-health={said.answers ? 'answering' : 'not_answering'}
                  >
                    {d.name}
                  </span>
                }
                line={said.text}
              />
            );
          })}
          <p className={styles.hint}>
            {interpolate(w.move.checkedAt, { time: formatHouseTime(check.checkedAt, { locale }) })}
            {move.state === 'checked' || move.state === 'switched'
              ? ` · ${allAnswer ? w.move.allAnswer : w.move.notAll}`
              : ''}
          </p>
        </>
      ) : null}

      {move.rewrittenAutomationIds.length > 0 ? (
        <p className={styles.hint}>{w.move.updated(move.rewrittenAutomationIds.length)}</p>
      ) : null}

      {move.state === 'confirmed' || move.state === 'rolled_back' ? (
        <div className={styles.nativeDone} role="status">
          <b>
            {move.state === 'confirmed'
              ? w.move.confirmed
              : move.switchedAt
                ? w.move.rolledBack
                : w.move.cancelled}
          </b>
          {move.state === 'confirmed' ? <p>{w.move.noMoveBack}</p> : null}
        </div>
      ) : null}

      {note ? (
        <div className={styles.fieldRow} role="alert">
          <p className={styles.errorNote}>{note.text}</p>
          {note.unsure ? (
            <button type="button" className={cx(styles.btn, styles.btnSm)} onClick={() => void q.refetch()}>
              {w.move.lookAgain}
            </button>
          ) : null}
        </div>
      ) : null}
      {said ? (
        <p className={styles.hint} role="status">
          {said}
        </p>
      ) : null}

      {stepButton || canMoveBack ? (
        <div className={cx(styles.rowEnd, styles.nativeActions)}>
          {canMoveBack ? (
            <button type="button" className={styles.btn} disabled={running} onClick={() => setAskBack(true)}>
              {backLabel}
            </button>
          ) : null}
          {next === 'confirm' ? (
            <button
              type="button"
              className={styles.btn}
              disabled={running}
              onClick={() => void run(checkStep)}
            >
              {checkStep.isPending ? w.move.checking : w.move.checkNow}
            </button>
          ) : null}
          {stepButton ? (
            <button
              type="button"
              className={cx(styles.btn, styles.btnPrimary)}
              disabled={running || (next === 'confirm' && !allAnswer)}
              onClick={() => void stepButton.run()}
            >
              {stepButton.label}
            </button>
          ) : null}
        </div>
      ) : null}
      {canMoveBack && !prepared ? (
        <p className={styles.nativeFoot}>
          {w.moveBack[network ? 'needs_home_assistant' : 'until_confirmed']}
        </p>
      ) : null}

      {move.haAutomationHandoffs.length > 0 ? (
        <>
          <h3>{w.handoff.title}</h3>
          {move.haAutomationHandoffs.map((h) => (
            <Fragment key={h.haAutomationEntityId}>
              <Row
                title={h.haAutomationName}
                line={w.handoff.status[h.status]}
                end={
                  h.status === 'waiting_replacement' ? (
                    <button
                      type="button"
                      className={cx(styles.btn, styles.btnSm)}
                      aria-label={`${w.handoff.bringOver}: ${h.haAutomationName}`}
                      onClick={() =>
                        onOpenHaAutomation({
                          sourceId: h.haSourceId,
                          kind: 'automation',
                          haEntityId: h.haAutomationEntityId,
                        })
                      }
                    >
                      {w.handoff.bringOver}
                    </button>
                  ) : h.status === 'offer_turn_off' ? (
                    <button
                      type="button"
                      className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
                      disabled={running}
                      aria-label={`${w.handoff.switchOff}: ${h.haAutomationName}`}
                      onClick={() => void offHa(h, false)}
                    >
                      {w.handoff.switchOff}
                    </button>
                  ) : h.status === 'manual_required' ? (
                    <button
                      type="button"
                      className={cx(styles.btn, styles.btnSm)}
                      disabled={running}
                      aria-label={`${w.handoff.switchedByHand}: ${h.haAutomationName}`}
                      onClick={() => void offHa(h, true)}
                    >
                      {w.handoff.switchedByHand}
                    </button>
                  ) : null
                }
              />
              {h.status === 'turning_off' ? (
                // Home Assistant never said whether it went off: try again, or say it's off there.
                <div className={cx(styles.rowEnd, styles.fieldRow)}>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    disabled={running}
                    aria-label={`${w.handoff.switchedByHand}: ${h.haAutomationName}`}
                    onClick={() => void offHa(h, true)}
                  >
                    {w.handoff.switchedByHand}
                  </button>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
                    disabled={running}
                    aria-label={`${w.handoff.switchOff}: ${h.haAutomationName}`}
                    onClick={() => void offHa(h, false)}
                  >
                    {w.handoff.switchOff}
                  </button>
                </div>
              ) : null}
            </Fragment>
          ))}
        </>
      ) : null}

      {askBack ? (
        <>
          <div
            className={cx(styles.scrim, styles.scrimTop)}
            onClick={() => (moveBack.isPending ? undefined : setAskBack(false))}
            aria-hidden="true"
          />
          <div
            ref={backDialog}
            tabIndex={-1}
            className={styles.dialog}
            role="alertdialog"
            aria-modal="true"
            aria-label={backTitle}
          >
            <h2>{backTitle}</h2>
            <p>{prepared ? w.move.cancelBody : w.move.moveBackBody}</p>
            {networkBack ? (
              <p>
                {move.handover
                  ? move.handover.previousTarget
                    ? interpolate(w.move.moveBackGateway, { target: move.handover.previousTarget })
                    : w.move.moveBackGatewayUnknown
                  : interpolate(w.move.moveBackNetwork, { integration })}
              </p>
            ) : null}
            <div className={cx(styles.rowEnd, styles.fieldRow)}>
              <button
                type="button"
                className={styles.btn}
                disabled={moveBack.isPending}
                onClick={() => setAskBack(false)}
              >
                {w.move.keep}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.btnDanger)}
                disabled={moveBack.isPending}
                onClick={async () => {
                  await run(moveBack);
                  setAskBack(false);
                }}
              >
                {moveBack.isPending ? (prepared ? w.move.cancelling : w.move.movingBack) : backLabel}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}

/**
 * The House page's “Needs a word from you”: a move to check or say works, and Home Assistant automations to switch
 * off now that Whombat's copy runs them. Only the owner's page asks; nothing shows when the box doesn't move devices.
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

  return (
    <section aria-labelledby="house-needsword-heading" className={styles.moveAsks}>
      <div className={styles.sh}>
        <h2 id="house-needsword-heading">{w.needsWord.title}</h2>
        <span>{w.needsWord.line}</span>
      </div>
      {asks.map((ask) => (
        <div key={`${ask.kind}:${ask.moveId}:${ask.name}`} className={styles.alert}>
          <div className={styles.alertBody}>
            <b>{houseMoveAskText(ask, locale)}</b>
          </div>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm, styles.alertEnd)}
            aria-label={`${w.needsWord.open}: ${ask.name}`}
            onClick={() => onOpenMove(ask.moveId)}
          >
            {w.needsWord.open}
          </button>
        </div>
      ))}
      {twice > 0 ? (
        <div className={styles.alert}>
          <div className={styles.alertBody}>
            <b>{w.needsWord.bothOn(twice)}</b>
          </div>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm, styles.alertEnd)}
            onClick={onOpenAutomations}
          >
            {w.needsWord.open}
          </button>
        </div>
      ) : null}
    </section>
  );
}
