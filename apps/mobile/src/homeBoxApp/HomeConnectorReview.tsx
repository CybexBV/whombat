/**
 * One device Home found, or one by its address, on its connector's page: what it is, what it still needs, and adding it.
 * Only this one is ever added; when it changed since the person saw it, Home says so instead.
 */
import { formatHomeMaker, type HomeViewOptions, homeBoxErrorText } from '@whombat/client/home-box';
import {
  connectorDirectoryWords,
  connectorPageWords,
  type DiscoveredDevice,
  discoveryNeedText,
  fillWords,
  homeDiscoveryWords,
  readHomeDiscovery,
} from '@whombat/client/home-box-app';
import { useHomeDiscoveryAdd } from '@whombat/client/home-box-app/react';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useMobileT } from '../i18n';
import { HomeWizardHelp } from '../screens/homeBox/HomeAddDevice';
import { addDiscoveries, ManualFields, type ManualMaker } from '../screens/homeBox/HomeDiscoverySheet';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { Button } from '../ui/primitives';
import { StepCard, useStageAddress, useStagePage } from './connectorStage';
import { addableDiscovery, sameDiscovery } from './foundDevice';
import { CameIn, ConnectorDone, useConnectorDoors } from './HomeConnectorDone';
import type { HomeBoxHere } from './here';
import { Hint } from './parts';

export function ReviewFound({
  here,
  item,
  o,
  openDevice,
  close,
}: {
  here: HomeBoxHere;
  item: DiscoveredDevice;
  o: HomeViewOptions;
  openDevice: (device: string) => void;
  close: () => void;
}) {
  const { colors } = useTheme();
  const dw = homeDiscoveryWords(o.locale);
  const w = connectorDirectoryWords(o.locale);
  const page = useStagePage();
  const doors = useConnectorDoors(here, page?.name ?? item.name);
  useStageAddress(item.address);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [added, setAdded] = useState<{ id: string; name: string }[] | null>(null);
  const active = useRef(false);
  const running = useRef(false);
  const add = useHomeDiscoveryAdd(here.app);
  const session = here.connection.session();
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const submit = async () => {
    if (!session || running.current || stale || !addableDiscovery(item)) return;
    const current = () =>
      active.current && here.connection.session() === session && here.connection.state() === here.state;
    if (!current()) return;
    running.current = true;
    setBusy(true);
    setPassword('');
    setError(null);
    try {
      const latest = await readHomeDiscovery(here.app, false);
      if (!current()) return;
      const match = latest.items.find((i) => i.id === item.id);
      if (!match || !addableDiscovery(match) || !sameDiscovery(item, match)) {
        setStale(true);
        return;
      }
      const result = await addDiscoveries(add, [{ id: item.id, ...(password ? { password } : {}) }]);
      if (!current()) return;
      const need = result.needsAttention[0]?.need;
      if (need) setError(discoveryNeedText(need, o.locale));
      else setAdded(result.added.map(({ id, name }) => ({ id, name })));
    } catch (reason) {
      if (current()) setError(homeBoxErrorText(reason, o));
    } finally {
      running.current = false;
      if (active.current) setBusy(false);
    }
  };
  if (added)
    return (
      <ConnectorDone
        page={page}
        title={fillWords(connectorPageWords(o.locale).done.title, { name: page?.name ?? item.name })}
        line={item.maker === 'knx' ? dw.knxConfigured : added.length ? w.devices(added.length) : null}
        doors={doors}
        close={close}
      >
        {added.length ? <CameIn devices={added} open={openDevice} /> : null}
      </ConnectorDone>
    );
  return (
    <StepCard enter title={item.name} step="choose" testID="review-found">
      <Hint>{[item.model !== item.name ? item.model : null, item.address].filter(Boolean).join(' · ')}</Hint>
      {item.needs ? (
        <Text size={14.5} lh={1.5}>
          {discoveryNeedText(item.needs, o.locale)}
        </Text>
      ) : null}
      {item.needs === 'enable_local_api' ? <HomeWizardHelp o={o} /> : null}
      {item.needs === 'auth_password' && !stale ? (
        <FormField
          secret
          value={password}
          editable={!busy}
          label={dw.passwordPlaceholder}
          onChangeText={setPassword}
        />
      ) : null}
      {stale || error ? (
        <Text size={14} lh={1.45} accessibilityLiveRegion="polite" color={colors.warnText}>
          {stale ? w.stale : error}
        </Text>
      ) : null}
      {stale ? (
        <Button wrap variant="secondary" label={w.back} onPress={close} />
      ) : (
        <Button
          wrap
          label={busy ? dw.adding : dw.manualAdd}
          disabled={busy || (item.needs === 'auth_password' && !password)}
          onPress={() => void submit()}
        />
      )}
    </StepCard>
  );
}

/** A built-in family's device by its address, filled in where Home or the person said it already. */
export function AddByAddress({
  here,
  maker,
  address,
  o,
  openDevice,
  close,
}: {
  here: HomeBoxHere;
  maker: ManualMaker;
  address?: string | undefined;
  o: HomeViewOptions;
  openDevice: (device: string) => void;
  close: () => void;
}) {
  const { t } = useMobileT();
  const dw = homeDiscoveryWords(o.locale);
  const page = useStagePage();
  const doors = useConnectorDoors(here, page?.name ?? dw.manualToggle);
  const [added, setAdded] = useState<{ device: { id: string; name: string } | null } | null>(null);
  if (added)
    return (
      <ConnectorDone
        page={page}
        title={fillWords(connectorPageWords(o.locale).done.title, {
          name: page?.name ?? formatHomeMaker(maker, o.locale),
        })}
        line={maker === 'knx' ? dw.knxConfigured : null}
        doors={doors}
        close={close}
      >
        {added.device ? <CameIn devices={[added.device]} open={openDevice} /> : null}
      </ConnectorDone>
    );
  return (
    <StepCard enter title={dw.manualToggle} step="find" testID="add-by-address">
      <Hint>{t('homeSettings.addressCheck')}</Hint>
      <View>
        <ManualFields
          here={here}
          maker={maker}
          {...(address !== undefined && { address })}
          locale={o.locale}
          onAdded={(device) => setAdded({ device })}
        />
      </View>
    </StepCard>
  );
}
