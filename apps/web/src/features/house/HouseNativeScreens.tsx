/**
 * The house's own integrations in House settings: Add a source (what Whombat found first, then the connections, then
 * everything Whombat can set up, each with its maker's mark) and an integration's own page (health, devices, adding and
 * removing a device, setting it up again, removing it).
 */
import { BrandMark } from '@whombat/brand/react';
import { formatHouseName, formatHouseTime } from '@whombat/client/house';
import {
  addSourceFailureText,
  againSetup,
  canSetUpAgain,
  deviceRemoveAsk,
  deviceRemoveText,
  foundInOrder,
  houseEngineMark,
  houseNativeFailureText,
  houseNativeWords,
  instanceHealth,
  instanceHealthText,
  integrationMark,
  integrationName,
  integrationsByName,
  isSingleIntegration,
} from '@whombat/client/house-native';
import {
  type BeginHouseSetup,
  useHouseNativeAddToHouse,
  useHouseNativeConfigure,
  useHouseNativeConfigureSupported,
  useHouseNativeDeviceRemove,
  useHouseNativeDevices,
  useHouseNativeFound,
  useHouseNativeInstanceRemove,
  useHouseNativeInstances,
} from '@whombat/client/house-native/react';
import { type HouseIntegrationId, type HouseSettingsResponse, isStrictIpv4 } from '@whombat/core';
import type { HouseNativeDeviceRemoveOutcome } from '@whombat/core/contracts';
import { interpolate } from '@whombat/core/i18n';
import { type MutableRefObject, type ReactNode, useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import { MoreDetail } from './HouseSetupSteps';
import { useDialogFocus } from './useDialogFocus';

function MarkTile({ mark }: { mark: Parameters<typeof BrandMark>[0]['mark'] }) {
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

/** House settings → Add a source, with the house's own integrations. */
export function HouseNativeAddSource({
  burrow,
  settings,
  busy,
  onAddConnection,
  onSetUp,
  onOpenInstance,
  connectionsFallback,
}: {
  burrow: string;
  settings: HouseSettingsResponse;
  busy: boolean;
  onAddConnection: (connectionId: string) => void;
  onSetUp: (begin: BeginHouseSetup) => void;
  onOpenInstance: (instanceId: string) => void;
  /** What an older box shows instead (it can't set up integrations itself). */
  connectionsFallback: ReactNode;
}) {
  const { t, tag } = useWebI18n();
  const locale = tag ?? 'en';
  const w = houseNativeWords(locale);
  const found = useHouseNativeFound(burrow);
  const instances = useHouseNativeInstances(burrow);
  if (!found.supported) return <>{connectionsFallback}</>;

  const running = instances.data?.instances ?? [];
  const instanceFor = (integration: string, key?: string) =>
    running.find((i) => i.integration === integration && (key === undefined || i.uniqueKey === key));
  const list = integrationsByName(found.data?.integrations ?? instances.data?.integrations);
  const things = foundInOrder(found.data?.found ?? []);

  return (
    <>
      <h3>{w.addSource.found}</h3>
      {found.starting ? (
        <div className={styles.nativeWait} role="status">
          <b>{w.addSource.starting}</b>
          <small>{w.addSource.startingLine}</small>
        </div>
      ) : found.isPending ? (
        <p className={styles.hint} role="status">
          {w.addSource.looking}
        </p>
      ) : found.isError ? (
        <div className={styles.fieldRow}>
          <p className={styles.errorNote}>{addSourceFailureText(found.error, locale)}</p>
          <button type="button" className={cx(styles.btn, styles.btnSm)} onClick={() => void found.refetch()}>
            {w.setup.tryAgain}
          </button>
        </div>
      ) : things.length === 0 ? (
        <p className={styles.hint}>{w.addSource.foundEmpty}</p>
      ) : (
        things.map((thing) => {
          const inst = thing.alreadySetUp ? instanceFor(thing.integration, thing.key) : undefined;
          return (
            <Row
              key={`${thing.integration}:${thing.key}`}
              mark={<MarkTile mark={integrationMark(thing.integration)} />}
              title={thing.name}
              line={interpolate(w.addSource.foundAt, {
                integration: integrationName(thing.integration),
                host: thing.host ?? thing.model ?? '',
              })}
              end={
                inst ? (
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    onClick={() => onOpenInstance(inst.id)}
                  >
                    {w.addSource.open}
                  </button>
                ) : thing.alreadySetUp ? (
                  <span className={styles.pendingTag}>{w.addSource.alreadySetUp}</span>
                ) : (
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    onClick={() => onSetUp({ integration: thing.integration, purpose: 'new', found: thing })}
                  >
                    {w.addSource.setUp}
                  </button>
                )
              }
            />
          );
        })
      )}

      {settings.availableSources.length > 0 ? (
        <>
          <h3>{w.addSource.connections}</h3>
          {settings.availableSources.map((src) => {
            const brand = houseEngineMark(src.engine);
            return (
              <Row
                key={src.connectionId}
                mark={brand ? <MarkTile mark={brand} /> : undefined}
                title={src.name}
                line={src.readOnly ? t('house.settings.sourceReadOnlyGeneric') : src.engine}
                end={
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm)}
                    disabled={busy}
                    onClick={() => onAddConnection(src.connectionId)}
                  >
                    {t('house.settings.add')}
                  </button>
                }
              />
            );
          })}
        </>
      ) : null}

      <h3>{w.addSource.everything}</h3>
      {list.map((item) => {
        const single = item.single ? instanceFor(item.id) : undefined;
        return (
          <Row
            key={item.id}
            mark={<MarkTile mark={item.mark} />}
            title={item.name}
            line={w.integration[item.id]}
            end={
              single ? (
                <button
                  type="button"
                  className={cx(styles.btn, styles.btnSm)}
                  onClick={() => onOpenInstance(single.id)}
                >
                  {w.addSource.open}
                </button>
              ) : (
                <button
                  type="button"
                  className={cx(styles.btn, styles.btnSm)}
                  onClick={() => onSetUp({ integration: item.id, purpose: 'new' })}
                >
                  {w.addSource.setUp}
                </button>
              )
            }
          />
        );
      })}
    </>
  );
}

/**
 * What Escape does on a page first: true when the page took it (closed its question, or kept a removal that runs from
 * being lost), false when the sheet may go back.
 */
export type NativeEscape = MutableRefObject<(() => boolean) | null>;

/** One set-up integration's own page in House settings. */
export function HouseNativeInstancePage({
  burrow,
  instanceId,
  rooms,
  onSetUp,
  onRemoved,
  escapeRef,
  fromHa,
}: {
  escapeRef?: NativeEscape;
  burrow: string;
  instanceId: string;
  rooms: HouseSettingsResponse['rooms'];
  onSetUp: (begin: BeginHouseSetup) => void;
  onRemoved: (title: string) => void;
  /** Its devices that still go through Home Assistant, shown under its own devices once it is in the house. */
  fromHa?: (source: { sourceId: string; integration: HouseIntegrationId }) => ReactNode;
}) {
  const { tag } = useWebI18n();
  const locale = tag ?? 'en';
  const w = houseNativeWords(locale);
  const instances = useHouseNativeInstances(burrow);
  const inst = instances.data?.instances.find((i) => i.id === instanceId) ?? null;
  const localAddress = instances.data?.localAddress ?? null;
  const summary = instances.data?.integrations.find((s) => s.id === inst?.integration) ?? null;
  const found = useHouseNativeFound(burrow, { enabled: Boolean(inst) });
  const devices = useHouseNativeDevices(burrow, inst?.sourceId ?? null);
  const removeDevice = useHouseNativeDeviceRemove(burrow);
  const removeInstance = useHouseNativeInstanceRemove(burrow);
  const addToHouse = useHouseNativeAddToHouse(burrow);
  const configureOk = useHouseNativeConfigureSupported();
  const configure = useHouseNativeConfigure(burrow);
  const [relayHost, setRelayHost] = useState(inst?.relay?.targetHost ?? '');
  const [relayPort, setRelayPort] = useState(String(inst?.relay?.targetPort ?? 9999));
  const [relayNote, setRelayNote] = useState<string | null>(null);
  const [relayError, setRelayError] = useState<string | null>(null);
  const [askDevice, setAskDevice] = useState<{ id: string; name: string } | null>(null);
  const [askRemove, setAskRemove] = useState(false);

  useEffect(() => {
    setRelayHost(inst?.relay?.targetHost ?? '');
    setRelayPort(String(inst?.relay?.targetPort ?? 9999));
  }, [inst?.relay?.targetHost, inst?.relay?.targetPort]);
  const [outcome, setOutcome] = useState<{
    text: string;
    detail: string | null;
    kind: HouseNativeDeviceRemoveOutcome;
  } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const deviceDialog = useRef<HTMLDivElement>(null);
  const removeDialog = useRef<HTMLDivElement>(null);
  useDialogFocus(Boolean(askDevice), deviceDialog);
  useDialogFocus(askRemove, removeDialog);

  // Escape closes an open question first; while a removal runs it does nothing, so its outcome isn't lost.
  const removing = removeDevice.isPending || removeInstance.isPending;
  useEffect(() => {
    if (!escapeRef) return;
    escapeRef.current = () => {
      if (removing) return true;
      if (askDevice) {
        setAskDevice(null);
        return true;
      }
      if (askRemove) {
        setAskRemove(false);
        return true;
      }
      return false;
    };
    return () => {
      escapeRef.current = null;
    };
  }, [escapeRef, removing, askDevice, askRemove]);

  if (!inst) {
    return (
      <p className={styles.hint} role="status">
        {instances.isPending ? w.addSource.looking : w.setup.failed}
      </p>
    );
  }

  const single = isSingleIntegration(inst.integration, summary);
  const health = instanceHealth(inst);
  const name = integrationName(inst.integration);
  const roomName = (id: string | null) => rooms.find((r) => r.id === id)?.name ?? null;
  const setUpAgain = canSetUpAgain(inst.integration, summary);
  const again = () => onSetUp({ ...againSetup(inst, found.data?.found), purpose: 'again' });
  const askNames = askDevice ? { device: askDevice.name, integration: inst.integration } : null;

  return (
    <section aria-label={inst.title}>
      <div className={styles.nativeHead}>
        <MarkTile mark={integrationMark(inst.integration)} />
        <div className={styles.ctlTx}>
          <h3 className={styles.nativeTitle}>{inst.title}</h3>
          {inst.title !== name ? <small>{name}</small> : null}
        </div>
      </div>

      <h3>{w.instance.status}</h3>
      <Row
        title={
          <span className={styles.nativeHealth} data-health={health}>
            {instanceHealthText(health, locale)}
          </span>
        }
        line={
          inst.downSince && health !== 'answering'
            ? interpolate(w.instance.since, { when: formatHouseTime(inst.downSince, { locale }) })
            : w.instance.deviceCount(inst.deviceCount)
        }
        end={
          health === 'auth_revoked' && setUpAgain ? (
            <button type="button" className={cx(styles.btn, styles.btnSm, styles.btnPrimary)} onClick={again}>
              {w.instance.setUpAgain}
            </button>
          ) : null
        }
      />
      {!inst.sourceId ? (
        <Row
          title={w.instance.notInHouse}
          end={
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              disabled={addToHouse.isPending}
              onClick={() => void addToHouse.mutateAsync({ instanceId: inst.id }).catch(() => false)}
            >
              {w.setup.addToHouse}
            </button>
          }
        />
      ) : null}

      <h3>{w.instance.devices}</h3>
      {outcome ? (
        <div role={outcome.kind === 'refused' || outcome.kind === 'not_confirmed' ? 'alert' : 'status'}>
          <p
            className={
              outcome.kind === 'refused' || outcome.kind === 'not_confirmed' ? styles.errorNote : styles.hint
            }
          >
            {outcome.text}
          </p>
          <MoreDetail detail={outcome.detail} label={w.setup.moreDetail} />
        </div>
      ) : null}
      {failure ? (
        <p className={styles.errorNote} role="alert">
          {failure}
        </p>
      ) : null}
      {inst.sourceId && devices.data && devices.data.length > 0 ? (
        devices.data.map((dev) => {
          const shown = formatHouseName(dev.name, dev.nameKey, dev.nameNumber, null, locale);
          const room = roomName(dev.roomId);
          return (
            <Row
              key={dev.id}
              title={shown}
              line={
                dev.placement === 'technical'
                  ? w.instance.technical
                  : room
                    ? interpolate(w.instance.inRoom, { room })
                    : w.instance.unplaced
              }
              end={
                single ? (
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm, styles.btnDanger)}
                    onClick={() => {
                      setOutcome(null);
                      setFailure(null);
                      setAskDevice({ id: dev.id, name: shown });
                    }}
                  >
                    {w.instance.remove}
                  </button>
                ) : null
              }
            />
          );
        })
      ) : inst.sourceId && devices.isPending ? null : (
        <p className={styles.hint}>{w.instance.noDevices}</p>
      )}
      {single ? (
        <Row
          title={w.instance.addDevice}
          line={interpolate(w.instance.addDeviceLine, { integration: name })}
          end={
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              onClick={() => onSetUp({ integration: inst.integration, purpose: 'add' })}
            >
              {w.instance.addDevice}
            </button>
          }
        />
      ) : null}
      {inst.sourceId && fromHa ? fromHa({ sourceId: inst.sourceId, integration: inst.integration }) : null}

      {configureOk && inst.integration === 'nibe' && inst.protocol === 'nibegw' ? (
        <>
          <h3>{w.instance.relayTitle}</h3>
          <div className={styles.moveCard}>
            <span
              className={styles.nativeHealth}
              data-health={
                inst.relayStatus?.state === 'fault' || inst.relayStatus?.state === 'external_controller'
                  ? 'not_answering'
                  : inst.relay
                    ? 'answering'
                    : 'off'
              }
            >
              {inst.relay
                ? interpolate(w.instance.relayActive, {
                    target: `${inst.relay.targetHost}:${inst.relay.targetPort}`,
                  })
                : w.instance.relayOff}
            </span>
            <p>
              {localAddress
                ? interpolate(w.instance.relayLead, { address: localAddress })
                : w.instance.relayLeadNoAddress}
            </p>
            {inst.relayStatus?.state === 'external_controller' ? (
              <div className={styles.nativeProblemBox} role="alert">
                <p className={styles.nativeProblem}>
                  {localAddress
                    ? interpolate(w.instance.relayExternalController, { address: localAddress })
                    : w.instance.relayExternalControllerNoAddress}
                </p>
              </div>
            ) : null}
            {inst.relayStatus?.state === 'fault' ? (
              <div className={styles.nativeProblemBox} role="alert">
                <p className={styles.nativeProblem}>
                  {inst.relayStatus.faultCode
                    ? w.instance.relayFault[inst.relayStatus.faultCode]
                    : w.instance.relayFault.unknown}
                </p>
                {inst.relayStatus.detail ? <p className={styles.hint}>{inst.relayStatus.detail}</p> : null}
              </div>
            ) : null}
            <div className={styles.relayGrid}>
              <label className={styles.fieldLabel}>
                {w.instance.relayHostLabel}
                <input
                  type="text"
                  className={styles.input}
                  placeholder={w.instance.relayHostPlaceholder}
                  value={relayHost}
                  onChange={(e) => {
                    setRelayHost(e.target.value);
                    setRelayError(null);
                    setRelayNote(null);
                  }}
                />
              </label>
              <label className={styles.fieldLabel}>
                {w.instance.relayPortLabel}
                <input
                  type="text"
                  inputMode="numeric"
                  className={styles.input}
                  value={relayPort}
                  onChange={(e) => {
                    setRelayPort(e.target.value);
                    setRelayError(null);
                    setRelayNote(null);
                  }}
                />
              </label>
            </div>
            {relayError ? (
              <p className={styles.errorNote} role="alert">
                {relayError}
              </p>
            ) : null}
            {relayNote ? (
              <p className={styles.hint} role="status">
                {relayNote}
              </p>
            ) : null}
            <div className={styles.rowEnd}>
              {inst.relay ? (
                <button
                  type="button"
                  className={cx(styles.btn, styles.btnSm)}
                  disabled={configure.isPending}
                  onClick={async () => {
                    setRelayError(null);
                    setRelayNote(null);
                    try {
                      await configure.mutateAsync({
                        instanceId: inst.id,
                        patch: { kind: 'nibe_relay', relay: null },
                      });
                      setRelayNote(w.instance.relaySaved);
                    } catch (err) {
                      setRelayError(houseNativeFailureText(err, locale));
                    }
                  }}
                >
                  {w.instance.relayTurnOff}
                </button>
              ) : null}
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
                disabled={configure.isPending || !relayHost.trim()}
                onClick={async () => {
                  setRelayError(null);
                  setRelayNote(null);
                  const host = relayHost.trim();
                  if (!isStrictIpv4(host)) {
                    setRelayError(w.instance.relayBadHost);
                    return;
                  }
                  const portNum = Number(relayPort.trim() || '9999');
                  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
                    setRelayError(w.instance.relayBadPort);
                    return;
                  }
                  try {
                    await configure.mutateAsync({
                      instanceId: inst.id,
                      patch: {
                        kind: 'nibe_relay',
                        relay: { targetHost: host, targetPort: portNum, readOnly: true },
                      },
                    });
                    setRelayNote(w.instance.relaySaved);
                  } catch (err) {
                    setRelayError(houseNativeFailureText(err, locale));
                  }
                }}
              >
                {configure.isPending ? w.instance.relaySaving : w.instance.relaySave}
              </button>
            </div>
          </div>
        </>
      ) : null}

      <h3>{w.instance.manage}</h3>
      {health !== 'auth_revoked' && setUpAgain ? (
        <Row
          title={w.instance.setUpAgain}
          line={w.instance.setUpAgainLine}
          end={
            <button type="button" className={cx(styles.btn, styles.btnSm)} onClick={again}>
              {w.instance.setUpAgain}
            </button>
          }
        />
      ) : null}
      <Row
        title={w.instance.remove}
        line={w.instance.removeLine}
        end={
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm, styles.btnDanger)}
            onClick={() => setAskRemove(true)}
          >
            {w.instance.remove}
          </button>
        }
      />

      {askDevice ? (
        <>
          <div
            className={cx(styles.scrim, styles.scrimTop)}
            onClick={() => (removeDevice.isPending ? undefined : setAskDevice(null))}
            aria-hidden="true"
          />
          <div
            ref={deviceDialog}
            tabIndex={-1}
            className={styles.dialog}
            role="alertdialog"
            aria-modal="true"
            aria-label={interpolate(w.instance.deviceRemoveTitle, { name: askDevice.name })}
          >
            <h2>{interpolate(w.instance.deviceRemoveTitle, { name: askDevice.name })}</h2>
            <p>{askNames ? deviceRemoveAsk(askNames, locale).body : null}</p>
            {removeDevice.isPending && askNames ? (
              <p className={styles.hint} role="status">
                {deviceRemoveAsk(askNames, locale).removing}
              </p>
            ) : null}
            <div className={cx(styles.rowEnd, styles.fieldRow)}>
              <button
                type="button"
                className={styles.btn}
                disabled={removeDevice.isPending}
                onClick={() => setAskDevice(null)}
              >
                {w.setup.cancel}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.btnDanger)}
                disabled={removeDevice.isPending}
                onClick={async () => {
                  const target = askDevice;
                  try {
                    const res = await removeDevice.mutateAsync({ deviceId: target.id });
                    setOutcome({
                      kind: res.outcome,
                      ...deviceRemoveText(
                        res,
                        { device: target.name, integration: inst.integration },
                        locale,
                      ),
                    });
                  } catch (err) {
                    setFailure(houseNativeFailureText(err, locale));
                  }
                  setAskDevice(null);
                }}
              >
                {removeDevice.isPending ? w.instance.deviceRemoving : w.instance.remove}
              </button>
            </div>
          </div>
        </>
      ) : null}

      {askRemove ? (
        <>
          <div
            className={cx(styles.scrim, styles.scrimTop)}
            onClick={() => (removeInstance.isPending ? undefined : setAskRemove(false))}
            aria-hidden="true"
          />
          <div
            ref={removeDialog}
            tabIndex={-1}
            className={styles.dialog}
            role="alertdialog"
            aria-modal="true"
            aria-label={interpolate(w.instance.removeTitle, { title: inst.title })}
          >
            <h2>{interpolate(w.instance.removeTitle, { title: inst.title })}</h2>
            <p>{w.instance.removeBody}</p>
            <div className={cx(styles.rowEnd, styles.fieldRow)}>
              <button
                type="button"
                className={styles.btn}
                disabled={removeInstance.isPending}
                onClick={() => setAskRemove(false)}
              >
                {w.setup.cancel}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.btnDanger)}
                disabled={removeInstance.isPending}
                onClick={async () => {
                  try {
                    await removeInstance.mutateAsync({ instanceId: inst.id });
                    setAskRemove(false);
                    onRemoved(interpolate(w.instance.removed, { title: inst.title }));
                  } catch (err) {
                    setAskRemove(false);
                    setFailure(houseNativeFailureText(err, locale));
                  }
                }}
              >
                {w.instance.remove}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
