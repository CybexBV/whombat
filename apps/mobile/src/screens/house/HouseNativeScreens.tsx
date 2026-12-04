/**
 * The house's own integrations on the phone, in House settings: Add a source (what Whombat found first, then the
 * connections, then everything Whombat can set up with its maker's mark) and an integration's own page (health,
 * devices, adding and removing a device, setting it up again, removing it).
 */
import type { BrandMarkName } from '@whombat/brand';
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
import {
  type HouseIntegrationId,
  type HouseMoveIntegrationId,
  type HouseSettingsResponse,
  isStrictIpv4,
} from '@whombat/core';
import type { HouseNativeDeviceRemoveOutcome } from '@whombat/core/contracts';
import { interpolate } from '@whombat/core/i18n';
import { type ReactNode, useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { HouseSectionLabel } from './HouseIcons';
import { IntegrationMarkTile, MarkTile, MoreDetail } from './HouseNativeSetup';

export function Row({
  mark,
  brand,
  title,
  line,
  lineColor,
  end,
  first = false,
}: {
  mark?: HouseMoveIntegrationId;
  /** A connection's maker, when the row isn't one of the house's own integrations. */
  brand?: BrandMarkName | null;
  title: string;
  line?: string | null;
  lineColor?: string;
  end?: ReactNode;
  first?: boolean;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      {mark ? <IntegrationMarkTile id={mark} /> : brand ? <MarkTile mark={brand} /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={15} weight={600}>
          {title}
        </Text>
        {line ? (
          <Text size={12.5} color={lineColor ?? theme.colors.mut}>
            {line}
          </Text>
        ) : null}
      </View>
      {end}
    </View>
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
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const locale = rawLocale ?? 'en';
  const theme = useTheme();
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
    <View style={{ gap: 16 }}>
      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.addSource.found}</HouseSectionLabel>
        {found.starting ? (
          <View accessibilityLiveRegion="polite">
            <Text size={14.5} weight={600}>
              {w.addSource.starting}
            </Text>
            <Text size={13} color={theme.colors.mut}>
              {w.addSource.startingLine}
            </Text>
          </View>
        ) : found.isPending ? (
          <Text size={14} color={theme.colors.mut} accessibilityLiveRegion="polite">
            {w.addSource.looking}
          </Text>
        ) : found.isError ? (
          <View style={{ gap: 8 }}>
            <Text size={14} color={theme.colors.bad}>
              {addSourceFailureText(found.error, locale)}
            </Text>
            <Button label={w.setup.tryAgain} variant="secondary" onPress={() => void found.refetch()} />
          </View>
        ) : things.length === 0 ? (
          <Text size={14} color={theme.colors.mut}>
            {w.addSource.foundEmpty}
          </Text>
        ) : (
          <View>
            {things.map((thing, idx) => {
              const inst = thing.alreadySetUp ? instanceFor(thing.integration, thing.key) : undefined;
              return (
                <Row
                  key={`${thing.integration}:${thing.key}`}
                  first={idx === 0}
                  mark={thing.integration}
                  title={thing.name}
                  line={interpolate(w.addSource.foundAt, {
                    integration: integrationName(thing.integration),
                    host: thing.host ?? thing.model ?? '',
                  })}
                  end={
                    inst ? (
                      <Button
                        label={w.addSource.open}
                        variant="secondary"
                        onPress={() => onOpenInstance(inst.id)}
                      />
                    ) : thing.alreadySetUp ? (
                      <Text size={12.5} color={theme.colors.mut}>
                        {w.addSource.alreadySetUp}
                      </Text>
                    ) : (
                      <Button
                        label={w.addSource.setUp}
                        variant="secondary"
                        onPress={() =>
                          onSetUp({ integration: thing.integration, purpose: 'new', found: thing })
                        }
                      />
                    )
                  }
                />
              );
            })}
          </View>
        )}
      </View>

      {settings.availableSources.length > 0 ? (
        <View style={{ gap: 6 }}>
          <HouseSectionLabel>{w.addSource.connections}</HouseSectionLabel>
          <View>
            {settings.availableSources.map((src, idx) => (
              <Row
                key={src.connectionId}
                first={idx === 0}
                brand={houseEngineMark(src.engine)}
                title={src.name}
                line={src.readOnly ? t('house.settings.sourceReadOnlyGeneric') : src.engine}
                end={
                  <Button
                    label={t('house.settings.add')}
                    variant="secondary"
                    disabled={busy}
                    onPress={() => onAddConnection(src.connectionId)}
                  />
                }
              />
            ))}
          </View>
        </View>
      ) : null}

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.addSource.everything}</HouseSectionLabel>
        <View>
          {list.map((item, idx) => {
            const single = item.single ? instanceFor(item.id) : undefined;
            return (
              <Row
                key={item.id}
                first={idx === 0}
                mark={item.id}
                title={item.name}
                line={w.integration[item.id]}
                end={
                  single ? (
                    <Button
                      label={w.addSource.open}
                      variant="secondary"
                      onPress={() => onOpenInstance(single.id)}
                    />
                  ) : (
                    <Button
                      label={w.addSource.setUp}
                      variant="secondary"
                      onPress={() => onSetUp({ integration: item.id, purpose: 'new' })}
                    />
                  )
                }
              />
            );
          })}
        </View>
      </View>
    </View>
  );
}

/** A question asked in place, before something is removed. */
export function AskBox({
  title,
  body,
  busyLine,
  confirm,
  cancel,
  busy,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  /** What the person does while it runs (press the device's button). */
  busyLine?: string | null;
  confirm: string;
  cancel: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="alert"
      style={{
        padding: 14,
        gap: 10,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
      }}
    >
      <Text size={16} weight={700}>
        {title}
      </Text>
      <Text size={14} color={theme.colors.mut}>
        {body}
      </Text>
      {busy && busyLine ? (
        <Text size={14} weight={600} accessibilityLiveRegion="polite">
          {busyLine}
        </Text>
      ) : null}
      <Button label={confirm} busy={busy} onPress={onConfirm} />
      <Button label={cancel} variant="secondary" disabled={busy} onPress={onCancel} />
    </View>
  );
}

/** One set-up integration's own page in House settings. */
export function HouseNativeInstancePage({
  burrow,
  instanceId,
  rooms,
  onSetUp,
  onRemoved,
  fromHa,
}: {
  burrow: string;
  instanceId: string;
  rooms: HouseSettingsResponse['rooms'];
  onSetUp: (begin: BeginHouseSetup) => void;
  onRemoved: (message: string) => void;
  /** Its devices that still go through Home Assistant, shown under its own devices once it is in the house. */
  fromHa?: (source: { sourceId: string; integration: HouseIntegrationId }) => ReactNode;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const theme = useTheme();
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

  if (!inst) {
    return (
      <Text size={14} color={theme.colors.mut}>
        {instances.isPending ? w.addSource.looking : w.setup.failed}
      </Text>
    );
  }

  const single = isSingleIntegration(inst.integration, summary);
  const health = instanceHealth(inst);
  const name = integrationName(inst.integration);
  const roomName = (id: string | null) => rooms.find((r) => r.id === id)?.name ?? null;
  const setUpAgain = canSetUpAgain(inst.integration, summary);
  const again = () => onSetUp({ ...againSetup(inst, found.data?.found), purpose: 'again' });
  const ask = askDevice
    ? deviceRemoveAsk({ device: askDevice.name, integration: inst.integration }, locale)
    : null;
  const list = inst.sourceId ? (devices.data ?? []) : [];

  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <IntegrationMarkTile id={inst.integration} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={17} weight={700}>
            {inst.title}
          </Text>
          {inst.title !== name ? (
            <Text size={13} color={theme.colors.mut}>
              {name}
            </Text>
          ) : null}
        </View>
      </View>

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.instance.status}</HouseSectionLabel>
        <Row
          first
          title={instanceHealthText(health, locale)}
          line={
            inst.downSince && health !== 'answering'
              ? interpolate(w.instance.since, { when: formatHouseTime(inst.downSince, { locale }) })
              : w.instance.deviceCount(inst.deviceCount)
          }
          lineColor={health === 'answering' ? theme.colors.mut : theme.colors.warnText}
        />
        {health === 'auth_revoked' && setUpAgain ? (
          <Button label={w.instance.setUpAgain} onPress={again} />
        ) : null}
        {!inst.sourceId ? (
          <Row
            title={w.instance.notInHouse}
            end={
              <Button
                label={w.setup.addToHouse}
                variant="secondary"
                busy={addToHouse.isPending}
                onPress={() => void addToHouse.mutateAsync({ instanceId: inst.id }).catch(() => false)}
              />
            }
          />
        ) : null}
      </View>

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.instance.devices}</HouseSectionLabel>
        {outcome ? (
          <View style={{ gap: 4 }}>
            <Text
              size={13.5}
              color={
                outcome.kind === 'refused' || outcome.kind === 'not_confirmed'
                  ? theme.colors.bad
                  : theme.colors.mut
              }
              accessibilityLiveRegion="polite"
            >
              {outcome.text}
            </Text>
            <MoreDetail detail={outcome.detail} locale={locale} />
          </View>
        ) : null}
        {failure ? (
          <Text size={13.5} color={theme.colors.bad} accessibilityLiveRegion="polite">
            {failure}
          </Text>
        ) : null}
        {askDevice && ask ? (
          <AskBox
            title={interpolate(w.instance.deviceRemoveTitle, { name: askDevice.name })}
            body={ask.body}
            busyLine={ask.removing}
            confirm={removeDevice.isPending ? w.instance.deviceRemoving : w.instance.remove}
            cancel={w.setup.cancel}
            busy={removeDevice.isPending}
            onCancel={() => setAskDevice(null)}
            onConfirm={async () => {
              const target = askDevice;
              try {
                const res = await removeDevice.mutateAsync({ deviceId: target.id });
                setOutcome({
                  kind: res.outcome,
                  ...deviceRemoveText(res, { device: target.name, integration: inst.integration }, locale),
                });
              } catch (err) {
                setFailure(houseNativeFailureText(err, locale));
              }
              setAskDevice(null);
            }}
          />
        ) : null}
        {list.length > 0 ? (
          <View>
            {list.map((dev, idx) => {
              const shown = formatHouseName(dev.name, dev.nameKey, dev.nameNumber, null, locale);
              const room = roomName(dev.roomId);
              return (
                <Row
                  key={dev.id}
                  first={idx === 0}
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
                      <Button
                        label={w.instance.remove}
                        variant="secondary"
                        onPress={() => {
                          setOutcome(null);
                          setFailure(null);
                          setAskDevice({ id: dev.id, name: shown });
                        }}
                      />
                    ) : null
                  }
                />
              );
            })}
          </View>
        ) : inst.sourceId && devices.isPending ? null : (
          <Text size={14} color={theme.colors.mut}>
            {w.instance.noDevices}
          </Text>
        )}
        {single ? (
          <Row
            title={w.instance.addDevice}
            line={interpolate(w.instance.addDeviceLine, { integration: name })}
            end={
              <Button
                label={w.instance.addDevice}
                variant="secondary"
                onPress={() => onSetUp({ integration: inst.integration, purpose: 'add' })}
              />
            }
          />
        ) : null}
      </View>
      {inst.sourceId && fromHa ? fromHa({ sourceId: inst.sourceId, integration: inst.integration }) : null}

      {configureOk && inst.integration === 'nibe' && inst.protocol === 'nibegw' ? (
        <View style={{ gap: 6 }}>
          <HouseSectionLabel>{w.instance.relayTitle}</HouseSectionLabel>
          <View
            style={{
              padding: 14,
              gap: 10,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: theme.colors.line,
              backgroundColor: theme.colors.sf,
            }}
          >
            <Text
              size={14}
              weight={600}
              color={
                inst.relayStatus?.state === 'fault' || inst.relayStatus?.state === 'external_controller'
                  ? theme.colors.bad
                  : inst.relay
                    ? theme.colors.ok
                    : theme.colors.mut
              }
            >
              {inst.relay
                ? interpolate(w.instance.relayActive, {
                    target: `${inst.relay.targetHost}:${inst.relay.targetPort}`,
                  })
                : w.instance.relayOff}
            </Text>
            <Text size={13.5} color={theme.colors.mut}>
              {localAddress
                ? interpolate(w.instance.relayLead, { address: localAddress })
                : w.instance.relayLeadNoAddress}
            </Text>
            {inst.relayStatus?.state === 'external_controller' ? (
              <View
                style={{
                  padding: 10,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.colors.line2,
                  backgroundColor: theme.colors.bg,
                }}
              >
                <Text size={13.5} color={theme.colors.bad} accessibilityLiveRegion="polite">
                  {localAddress
                    ? interpolate(w.instance.relayExternalController, { address: localAddress })
                    : w.instance.relayExternalControllerNoAddress}
                </Text>
              </View>
            ) : null}
            {inst.relayStatus?.state === 'fault' ? (
              <View
                style={{
                  padding: 10,
                  gap: 4,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.colors.line2,
                  backgroundColor: theme.colors.bg,
                }}
              >
                <Text size={13.5} color={theme.colors.bad} accessibilityLiveRegion="polite">
                  {inst.relayStatus.faultCode
                    ? w.instance.relayFault[inst.relayStatus.faultCode]
                    : w.instance.relayFault.unknown}
                </Text>
                {inst.relayStatus.detail ? (
                  <Text size={12.5} color={theme.colors.mut}>
                    {inst.relayStatus.detail}
                  </Text>
                ) : null}
              </View>
            ) : null}
            <View style={{ gap: 4 }}>
              <Text size={13} weight={600}>
                {w.instance.relayHostLabel}
              </Text>
              <TextInput
                value={relayHost}
                onChangeText={(v) => {
                  setRelayHost(v);
                  setRelayError(null);
                  setRelayNote(null);
                }}
                placeholder={w.instance.relayHostPlaceholder}
                placeholderTextColor={theme.colors.mut}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={w.instance.relayHostLabel}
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
            <View style={{ gap: 4 }}>
              <Text size={13} weight={600}>
                {w.instance.relayPortLabel}
              </Text>
              <TextInput
                value={relayPort}
                onChangeText={(v) => {
                  setRelayPort(v);
                  setRelayError(null);
                  setRelayNote(null);
                }}
                keyboardType="number-pad"
                accessibilityLabel={w.instance.relayPortLabel}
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
            {relayError ? (
              <Text size={13.5} color={theme.colors.bad} accessibilityLiveRegion="polite">
                {relayError}
              </Text>
            ) : null}
            {relayNote ? (
              <Text size={13.5} color={theme.colors.mut} accessibilityLiveRegion="polite">
                {relayNote}
              </Text>
            ) : null}
            <Button
              label={configure.isPending ? w.instance.relaySaving : w.instance.relaySave}
              disabled={configure.isPending || !relayHost.trim()}
              busy={configure.isPending}
              onPress={async () => {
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
            />
            {inst.relay ? (
              <Button
                label={w.instance.relayTurnOff}
                variant="secondary"
                disabled={configure.isPending}
                onPress={async () => {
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
              />
            ) : null}
          </View>
        </View>
      ) : null}

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.instance.manage}</HouseSectionLabel>
        {health !== 'auth_revoked' && setUpAgain ? (
          <Row
            first
            title={w.instance.setUpAgain}
            line={w.instance.setUpAgainLine}
            end={<Button label={w.instance.setUpAgain} variant="secondary" onPress={again} />}
          />
        ) : null}
        {askRemove ? (
          <AskBox
            title={interpolate(w.instance.removeTitle, { title: inst.title })}
            body={w.instance.removeBody}
            confirm={w.instance.remove}
            cancel={w.setup.cancel}
            busy={removeInstance.isPending}
            onCancel={() => setAskRemove(false)}
            onConfirm={async () => {
              try {
                await removeInstance.mutateAsync({ instanceId: inst.id });
                setAskRemove(false);
                onRemoved(interpolate(w.instance.removed, { title: inst.title }));
              } catch (err) {
                setAskRemove(false);
                setFailure(houseNativeFailureText(err, locale));
              }
            }}
          />
        ) : (
          <Row
            first={health === 'auth_revoked' || !setUpAgain}
            title={w.instance.remove}
            line={w.instance.removeLine}
            lineColor={theme.colors.mut}
            end={<Button label={w.instance.remove} variant="secondary" onPress={() => setAskRemove(true)} />}
          />
        )}
      </View>
    </View>
  );
}
