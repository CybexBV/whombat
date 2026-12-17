/**
 * First-run and on-demand network discovery sheet on mobile (Home API 2.6, HOM-144): passively scans the home LAN
 * (plus bounded KNX search), shows Home Assistant when spotted, groups supported devices by vendor logo with batch
 * "Add all", gives the sleeping Shelly push URL, and offers a single-IP "Add by IP address" test.
 */
import {
  formatHomeMaker,
  type HomeViewOptions,
  homeBoxErrorText,
  type Maker,
} from '@whombat/client/home-box';
import {
  type DiscoveredDevice,
  discoveryBulkAddable,
  discoveryNeedText,
  groupDiscoveredForTeaching,
  homeBrandLabel,
  homeChannelsWords,
  homeDeviceSetupSpoken,
  homeDeviceSetupWords,
  homeDiscoveryWords,
  manualProbeProblemText,
  type ShellyGeneration,
} from '@whombat/client/home-box-app';
import {
  useHomeDiscovery,
  useHomeDiscoveryAdd,
  useHomeDiscoveryAddManual,
  useHomeDiscoveryIgnore,
  useHomeDiscoveryScan,
  useHomeTeaching,
} from '@whombat/client/home-box-app/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Switch, View } from 'react-native';
import { showToast } from '../../data/toast';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { copyToClipboard } from '../../ui/clipboard';
import { FormField } from '../../ui/formField';
import { ChevronDown, ChevronRight, Plus, RefreshCw, Square, SquareCheck } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';
import { useSaidOnIphone } from './Everyday';
import { AddDeviceCard, AddDeviceFlow, type AddFlow, HomeWizardHelp } from './HomeAddDevice';
import { HomeBrandMark } from './HomeBrandMark';
import { HomeTeachingEntry, HomeTeachingPanel } from './HomeTeaching';
import { HomeCard, HomeSmallButton } from './parts';

/** A built-in family added by its address; a connector's device comes through a connector instead. */
type ManualMaker = Exclude<Maker, 'connector'>;

const MANUAL_MAKERS: readonly ManualMaker[] = ['menerga', 'shelly', 'victron', 'charger', 'knx'];
const ADD_BATCH_MAX = 32;
/** The phone's touch target. */
const TARGET = 48;

export function HomeDiscoverySheet({
  visible,
  onClose,
  here,
  o,
  onBringIn,
  onPush,
}: {
  visible: boolean;
  onClose: () => void;
  here: HomeBoxHere;
  o: HomeViewOptions;
  onBringIn?: () => void;
  /** The owner's MQTT and encrypted ESPHome setup, on a Home box that speaks it. */
  onPush?: () => void;
}) {
  const theme = useTheme();
  const dw = homeDiscoveryWords(o.locale);
  const pushEntry = homeChannelsWords(o.locale).entry;
  const [showIgnored, setShowIgnored] = useState(false);
  const query = useHomeDiscovery(here.app, showIgnored, visible);
  const teaching = useHomeTeaching(here.app, here.state, o.locale, visible);
  const scan = useHomeDiscoveryScan(here.app);
  const add = useHomeDiscoveryAdd(here.app);
  const ignore = useHomeDiscoveryIgnore(here.app);
  const scannedOnce = useRef(false);

  useEffect(() => {
    if (!visible) {
      scannedOnce.current = false;
      return;
    }
    if (scannedOnce.current) return;
    scannedOnce.current = true;
    scan.mutate({});
  }, [visible, scan]);

  const list = query.data ?? scan.data ?? null;
  const canTeach = teaching !== null;
  const { grouped, learnable } = useMemo(
    () => groupDiscoveredForTeaching(list?.items ?? [], canTeach),
    [list?.items, canTeach],
  );
  const loadError = scan.error ?? query.error ?? null;
  // What the look on the network found, said once it is there: the cards come without a word. No line on screen holds
  // it, so both systems are told directly. A failed look is said as its alert (below).
  const found = grouped.supported.reduce((sum, g) => sum + g.items.length, 0) + learnable.length;
  const said =
    !visible || scan.isPending || !list || loadError
      ? ''
      : found > 0
        ? dw.groupCount(found)
        : grouped.homeAssistants.length === 0
          ? dw.empty
          : '';
  useEffect(() => {
    if (said) AccessibilityInfo.announceForAccessibility(said);
  }, [said]);
  const loadErrorText = loadError ? homeBoxErrorText(loadError, { locale: o.locale }) : null;
  useSaidOnIphone(visible ? loadErrorText : null);
  const [selectionOverride, setSelectionOverride] = useState<Record<string, boolean>>({});
  const [passwordByItem, setPasswordByItem] = useState<Record<string, string>>({});
  const [showManual, setShowManual] = useState(false);
  const [showUnsupported, setShowUnsupported] = useState(false);
  // Adding a Zigbee, Hue or Matter device (2.8) takes the sheet's place until the person goes back.
  const [flow, setFlow] = useState<AddFlow | null>(null);
  const canAdd = here.state.phase === 'open' && homeDeviceSetupSpoken(here.state.api) && here.powers.setUp;
  useEffect(() => {
    if (!visible) setFlow(null);
  }, [visible]);

  const selectable = useMemo(
    () => grouped.supported.flatMap((g) => g.items.filter(discoveryBulkAddable)),
    [grouped.supported],
  );
  const firstSelectableKnxId = useMemo(
    () => selectable.find((item) => item.maker === 'knx' && item.needs !== 'knx_tunnel_full')?.id ?? null,
    [selectable],
  );
  const isSelected = (item: DiscoveredDevice): boolean => {
    if (Object.hasOwn(selectionOverride, item.id)) return selectionOverride[item.id] === true;
    if (item.needs === 'knx_tunnel_full') return false;
    if (item.maker === 'knx') return item.id === firstSelectableKnxId;
    return true;
  };
  const selectedItems = selectable.filter(isSelected);

  const toggleItem = (item: DiscoveredDevice) => {
    const next = !isSelected(item);
    setSelectionOverride((prev) => ({ ...prev, [item.id]: next }));
  };

  const handleAddSelected = async () => {
    if (selectedItems.length === 0) return;
    let totalAdded = 0;
    let knxTouched = false;
    const seenNeeds = new Set<string>();
    const attentionNeeds: DiscoveredDevice['needs'][] = [];
    try {
      for (let i = 0; i < selectedItems.length; i += ADD_BATCH_MAX) {
        const chunk = selectedItems.slice(i, i + ADD_BATCH_MAX);
        if (chunk.some((c) => c.maker === 'knx')) knxTouched = true;
        const res = await add.mutateAsync({
          items: chunk.map((item) => ({
            id: item.id,
            ...(passwordByItem[item.id] ? { password: passwordByItem[item.id] } : {}),
          })),
        });
        totalAdded += res.added.length;
        for (const note of res.needsAttention) {
          if (!seenNeeds.has(note.need)) {
            seenNeeds.add(note.need);
            attentionNeeds.push(note.need);
          }
        }
      }
      if (totalAdded > 0) {
        showToast(dw.added(totalAdded));
      } else if (knxTouched && attentionNeeds.length === 0) {
        showToast(dw.knxConfigured);
      }
      for (const need of attentionNeeds) {
        if (need) showToast(discoveryNeedText(need, o.locale));
      }
    } catch (err) {
      showToast(homeBoxErrorText(err, { locale: o.locale }));
    }
  };

  return (
    <Sheet
      visible={visible}
      onClose={() => {
        if (teaching?.panel) teaching.close.run();
        onClose();
      }}
      label={teaching?.panel?.title ?? dw.foundTitle}
      title={teaching?.panel ? undefined : dw.foundTitle}
      dismissible={!teaching?.busy && !teaching?.close.disabled}
      maxHeight="92%"
    >
      <SheetScrollView
        key={teaching?.panel ? `${teaching.panel.kind}-${teaching.panel.key}` : undefined}
        contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 28 }}
      >
        {teaching?.panel ? (
          <HomeTeachingPanel here={here} teaching={teaching} panel={teaching.panel} />
        ) : flow ? (
          <AddDeviceFlow here={here} o={o} flow={flow} onBack={() => setFlow(null)} />
        ) : (
          <>
            <Text size={13.5} lh={1.45} color={theme.colors.mut}>
              {dw.subtitle}
            </Text>
            {teaching ? <HomeTeachingEntry teaching={teaching} items={learnable} /> : null}
            {canAdd ? <AddDeviceCard o={o} onFlow={setFlow} /> : null}
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Button
                variant="secondary"
                size="md"
                icon={RefreshCw}
                label={scan.isPending ? dw.scanning : dw.scanAgain}
                disabled={scan.isPending}
                onPress={() => scan.mutate({})}
                style={{ flex: 1 }}
              />
              {selectedItems.length > 0 ? (
                <Button
                  variant="primary"
                  size="md"
                  label={dw.addSelected(selectedItems.length)}
                  busy={add.isPending}
                  onPress={() => void handleAddSelected()}
                  style={{ flex: 1 }}
                />
              ) : null}
            </View>

            {loadErrorText ? (
              <HomeCard>
                <View style={{ padding: 16 }}>
                  <Text
                    size={13.5}
                    lh={1.45}
                    color={theme.colors.warnText}
                    accessibilityRole="alert"
                    accessibilityLiveRegion="assertive"
                  >
                    {loadErrorText}
                  </Text>
                </View>
              </HomeCard>
            ) : null}

            {onPush ? (
              <HomeCard>
                <View style={{ padding: 16, gap: 10 }} testID="home-discovery-push">
                  <Text size={15.5} weight={600}>
                    {pushEntry.push}
                  </Text>
                  <Text size={13.5} lh={1.45} color={theme.colors.mut}>
                    {pushEntry.pushLine}
                  </Text>
                  <HomeSmallButton
                    label={pushEntry.pushOpen}
                    accessibilityLabel={`${pushEntry.pushOpen}: ${pushEntry.push}`}
                    onPress={() => {
                      onClose();
                      onPush();
                    }}
                  />
                </View>
              </HomeCard>
            ) : null}

            {grouped.homeAssistants.map((ha) => (
              <HomeCard key={ha.id}>
                <View style={{ padding: 16, gap: 10 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <HomeBrandMark brand="home-assistant" size={20} tile />
                    <View style={{ flex: 1 }}>
                      <Text size={15.5} weight={600}>
                        {dw.haBannerTitle}
                      </Text>
                      <Text size={13} color={theme.colors.mut}>
                        {ha.address}
                      </Text>
                    </View>
                  </View>
                  <Text size={13.5} lh={1.45} color={theme.colors.mut}>
                    {dw.haBannerBody}
                  </Text>
                  {onBringIn ? (
                    <Button
                      variant="primary"
                      size="md"
                      label={dw.haBannerAction}
                      onPress={() => {
                        onClose();
                        onBringIn();
                      }}
                    />
                  ) : null}
                </View>
              </HomeCard>
            ))}

            {grouped.supported.map((group) => (
              <HomeCard key={group.brand}>
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    paddingHorizontal: 16,
                    paddingVertical: 12,
                    borderBottomWidth: 1,
                    borderBottomColor: theme.colors.line,
                  }}
                >
                  <HomeBrandMark brand={group.brand} maker={group.maker} size={20} tile />
                  <View style={{ flex: 1 }}>
                    <Text size={15} weight={600}>
                      {homeBrandLabel(group.brand, group.maker)}
                    </Text>
                    <Text
                      size={12.5}
                      color={theme.colors.mut}
                      accessibilityLabel={dw.groupCount(group.items.length)}
                    >
                      {group.items.length}
                    </Text>
                  </View>
                </View>
                {group.items.map((item, idx) => (
                  <DiscoveredRow
                    key={item.id}
                    item={item}
                    first={idx === 0}
                    checked={isSelected(item)}
                    onToggle={() => toggleItem(item)}
                    password={passwordByItem[item.id] ?? ''}
                    onPassword={(v) => setPasswordByItem((p) => ({ ...p, [item.id]: v }))}
                    onIgnore={() =>
                      ignore.mutate(
                        { id: item.id, ignored: item.state !== 'ignored' },
                        { onError: (err) => showToast(homeBoxErrorText(err, { locale: o.locale })) },
                      )
                    }
                    locale={o.locale}
                    {...(canAdd && item.maker === 'hue' && item.state !== 'added'
                      ? {
                          onPair: () =>
                            setFlow({
                              kind: 'hue',
                              address: item.address,
                              ...(item.hardwareId && /^[A-Fa-f0-9]{12,16}$/.test(item.hardwareId)
                                ? { bridgeId: item.hardwareId }
                                : {}),
                            }),
                        }
                      : {})}
                  />
                ))}
              </HomeCard>
            ))}

            {!scan.isPending &&
            !loadError &&
            learnable.length === 0 &&
            grouped.supported.length === 0 &&
            grouped.homeAssistants.length === 0 ? (
              <HomeCard>
                <View style={{ padding: 16, gap: 6 }}>
                  <Text size={13.5} lh={1.45} color={theme.colors.mut}>
                    {dw.empty}
                  </Text>
                </View>
              </HomeCard>
            ) : null}

            {list?.shellyPushUrl ? (
              <HomeCard>
                <View style={{ padding: 16, gap: 8 }}>
                  <Text size={15} weight={600}>
                    {dw.sleepingTitle}
                  </Text>
                  <Text size={13.5} lh={1.45} color={theme.colors.mut}>
                    {dw.sleepingHint}
                  </Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <Text size={12.5} mono color={theme.colors.ink} style={{ flex: 1 }}>
                      {list.shellyPushUrl}
                    </Text>
                    <HomeSmallButton
                      label={dw.copyUrl}
                      onPress={() => void copyToClipboard(list.shellyPushUrl as string, dw.copied, o.locale)}
                    />
                  </View>
                </View>
              </HomeCard>
            ) : null}

            <HomeCard>
              <Touchable
                accessibilityRole="button"
                accessibilityState={{ expanded: showManual }}
                feedback="wash"
                onPress={() => setShowManual((v) => !v)}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  paddingHorizontal: 16,
                  minHeight: 50,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Plus size={16} color={theme.colors.ink} strokeWidth={2} />
                  <Text size={14.5} weight={600}>
                    {dw.manualToggle}
                  </Text>
                </View>
                {showManual ? (
                  <ChevronDown size={16} color={theme.colors.mut} />
                ) : (
                  <ChevronRight size={16} color={theme.colors.mut} />
                )}
              </Touchable>
              {showManual ? <ManualAddPanel here={here} locale={o.locale} /> : null}
            </HomeCard>

            {grouped.unsupported.length > 0 ? (
              <HomeCard>
                <Touchable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: showUnsupported }}
                  feedback="wash"
                  onPress={() => setShowUnsupported((v) => !v)}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingHorizontal: 16,
                    minHeight: 50,
                  }}
                >
                  <Text size={14.5} weight={600}>
                    {dw.unsupportedTitle} ({grouped.unsupported.length})
                  </Text>
                  {showUnsupported ? (
                    <ChevronDown size={16} color={theme.colors.mut} />
                  ) : (
                    <ChevronRight size={16} color={theme.colors.mut} />
                  )}
                </Touchable>
                {showUnsupported ? (
                  <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 10 }}>
                    {grouped.unsupported.map((item) => (
                      <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                        <HomeBrandMark brand={item.brand} maker={item.maker} size={18} tile />
                        <View style={{ flex: 1 }}>
                          <Text size={14.5} weight={600}>
                            {item.name}
                          </Text>
                          <Text size={12.5} mono color={theme.colors.mut}>
                            {[homeBrandLabel(item.brand, item.maker), item.address]
                              .filter(Boolean)
                              .join(' · ')}
                          </Text>
                        </View>
                      </View>
                    ))}
                  </View>
                ) : null}
              </HomeCard>
            ) : null}

            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingTop: 4,
              }}
            >
              <Text size={13.5} color={theme.colors.mut}>
                {dw.showIgnored}
              </Text>
              <Switch
                value={showIgnored}
                onValueChange={setShowIgnored}
                accessibilityLabel={dw.showIgnored}
                {...switchColors(theme, showIgnored)}
                style={{ minHeight: TARGET }}
              />
            </View>
          </>
        )}
      </SheetScrollView>
    </Sheet>
  );
}

function DiscoveredRow({
  item,
  first,
  checked,
  onToggle,
  password,
  onPassword,
  onIgnore,
  onPair,
  locale,
}: {
  item: DiscoveredDevice;
  first: boolean;
  checked: boolean;
  onToggle: () => void;
  password: string;
  onPassword: (value: string) => void;
  onIgnore: () => void;
  /** A Hue Bridge on a Home box at 2.8: pair it here, its button pressed. */
  onPair?: () => void;
  locale?: string | null;
}) {
  const theme = useTheme();
  const dw = homeDiscoveryWords(locale);
  const canSelect = discoveryBulkAddable(item);
  return (
    <View
      style={{
        paddingHorizontal: 16,
        paddingVertical: 12,
        gap: 8,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        {canSelect ? (
          <Touchable
            accessibilityRole="checkbox"
            accessibilityState={{ checked }}
            accessibilityLabel={item.name}
            feedback="wash"
            ringRadius={8}
            onPress={onToggle}
            style={{ width: TARGET, height: TARGET, alignItems: 'center', justifyContent: 'center' }}
          >
            {checked ? (
              <SquareCheck size={20} color={theme.colors.brand} strokeWidth={2} />
            ) : (
              <Square size={20} color={theme.colors.mut} strokeWidth={1.75} />
            )}
          </Touchable>
        ) : null}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={14.5} weight={600}>
            {item.name}
          </Text>
          <Text size={12.5} mono color={theme.colors.mut}>
            {[item.model, item.address, item.generation ? `Gen ${item.generation}` : null]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          {item.needs ? (
            <Text size={12.5} color={theme.colors.warnText} style={{ marginTop: 2 }}>
              {discoveryNeedText(item.needs, locale)}
            </Text>
          ) : null}
          {item.needs === 'enable_local_api' ? <HomeWizardHelp o={{ locale }} /> : null}
        </View>
        {/* Every row has the same buttons: each names its device too, so a screen reader knows whose. */}
        {onPair ? (
          <HomeSmallButton
            label={homeDeviceSetupWords(locale).hue.pair}
            accessibilityLabel={`${homeDeviceSetupWords(locale).hue.pair}: ${item.name}`}
            onPress={onPair}
          />
        ) : null}
        {item.state === 'added' ? (
          <Text size={12.5} color={theme.colors.mut}>
            {dw.alreadyAdded}
          </Text>
        ) : (
          <HomeSmallButton
            label={item.state === 'ignored' ? dw.ignored : dw.ignore}
            accessibilityLabel={`${item.state === 'ignored' ? dw.ignored : dw.ignore}: ${item.name}`}
            onPress={onIgnore}
          />
        )}
      </View>
      {canSelect && item.needs === 'auth_password' ? (
        <TextInput
          value={password}
          onChangeText={onPassword}
          placeholder={dw.passwordPlaceholder}
          placeholderTextColor={theme.colors.mut}
          accessibilityLabel={`${dw.passwordPlaceholder}: ${item.name}`}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          style={{
            minHeight: TARGET,
            paddingHorizontal: 12,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.line2,
            backgroundColor: theme.colors.bg,
            color: theme.colors.ink,
          }}
        />
      ) : null}
    </View>
  );
}

function ManualAddPanel({ here, locale }: { here: HomeBoxHere; locale?: string | null }) {
  const theme = useTheme();
  const dw = homeDiscoveryWords(locale);
  const addManual = useHomeDiscoveryAddManual(here.app);
  const [maker, setMaker] = useState<ManualMaker>('menerga');
  const [address, setAddress] = useState('');
  const [name, setName] = useState('');
  const [generation, setGeneration] = useState<ShellyGeneration>(2);
  const [sleeps, setSleeps] = useState(false);
  const [vebusUnit, setVebusUnit] = useState('');
  const [password, setPassword] = useState('');
  // What the test found, or why it failed: on an iPhone too, as TalkBack reads the lines' live regions.
  const result = addManual.data
    ? addManual.data.reachable
      ? dw.manualReachable.replace(
          '{model}',
          addManual.data.detectedModel ? ` (${addManual.data.detectedModel})` : '',
        )
      : addManual.data.problem
        ? manualProbeProblemText(addManual.data.problem, locale)
        : null
    : null;
  const failed = addManual.isError ? homeBoxErrorText(addManual.error, { locale }) : null;
  useSaidOnIphone(failed ?? result);

  const run = (testOnly: boolean) => {
    if (!address.trim()) return;
    addManual.mutate(
      {
        maker,
        address: address.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(maker === 'shelly' ? { generation, sleeps } : {}),
        ...(maker === 'victron' && vebusUnit.trim() !== '' ? { vebusUnit: Number(vebusUnit) } : {}),
        ...(password ? { password } : {}),
        testOnly,
      },
      {
        onSuccess: (res) => {
          if (!testOnly && res.reachable) {
            showToast(res.device ? dw.added(1) : dw.knxConfigured);
            setAddress('');
            setName('');
            setPassword('');
          }
        },
        onError: (err) => {
          showToast(homeBoxErrorText(err, { locale }));
        },
      },
    );
  };

  return (
    <View style={{ padding: 16, gap: 12, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
      <Text size={13} lh={1.45} color={theme.colors.mut}>
        {dw.manualLead}
      </Text>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={dw.manualMaker}
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}
      >
        {MANUAL_MAKERS.map((m) => {
          const picked = maker === m;
          return (
            <Touchable
              key={m}
              accessibilityRole="radio"
              accessibilityState={{ checked: picked }}
              accessibilityLabel={formatHomeMaker(m, locale)}
              feedback="wash"
              ringRadius={10}
              onPress={() => setMaker(m)}
              style={{
                minHeight: TARGET,
                paddingHorizontal: 10,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: picked ? theme.colors.btn : theme.colors.line2,
                backgroundColor: picked ? theme.colors.btn : theme.colors.sf,
                justifyContent: 'center',
              }}
            >
              <Text size={13} weight={600} color={picked ? theme.colors.btnfg : theme.colors.ink}>
                {formatHomeMaker(m, locale)}
              </Text>
            </Touchable>
          );
        })}
      </View>
      <FormField
        label={dw.manualAddress}
        value={address}
        onChangeText={setAddress}
        placeholder="10.100.20.15"
        mono
        autoCapitalize="none"
        autoCorrect={false}
      />
      <FormField label={dw.manualName} value={name} onChangeText={setName} maxLength={80} />
      {maker === 'shelly' ? (
        <>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={dw.manualGeneration}
            style={{ flexDirection: 'row', gap: 6 }}
          >
            {([1, 2, 3, 4] as const).map((g) => {
              const picked = generation === g;
              return (
                <Touchable
                  key={g}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: picked }}
                  accessibilityLabel={`Gen ${g}`}
                  feedback="wash"
                  ringRadius={10}
                  onPress={() => setGeneration(g)}
                  style={{
                    flex: 1,
                    minHeight: TARGET,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: picked ? theme.colors.btn : theme.colors.line2,
                    backgroundColor: picked ? theme.colors.btn : theme.colors.sf,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Text size={13} weight={600} color={picked ? theme.colors.btnfg : theme.colors.ink}>
                    Gen {g}
                  </Text>
                </Touchable>
              );
            })}
          </View>
          <FormField
            label={dw.passwordPlaceholder}
            value={password}
            onChangeText={setPassword}
            secret
            autoCapitalize="none"
            autoCorrect={false}
          />
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text size={14}>{dw.manualSleeps}</Text>
            <Switch
              value={sleeps}
              onValueChange={setSleeps}
              accessibilityLabel={dw.manualSleeps}
              {...switchColors(theme, sleeps)}
              style={{ minHeight: TARGET }}
            />
          </View>
        </>
      ) : null}
      {maker === 'victron' ? (
        <FormField
          label={dw.manualVebusUnit}
          value={vebusUnit}
          onChangeText={setVebusUnit}
          placeholder="227"
          mono
          keyboardType="number-pad"
        />
      ) : null}
      {failed ? (
        <Text
          size={13.5}
          color={theme.colors.warnText}
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
        >
          {failed}
        </Text>
      ) : null}
      {addManual.data && result ? (
        addManual.data.reachable ? (
          <Text
            size={13.5}
            color={theme.colors.okText}
            accessibilityLiveRegion="polite"
            testID="home-discovery-manual-result"
          >
            {result}
          </Text>
        ) : (
          <View accessibilityLiveRegion="polite" testID="home-discovery-manual-result">
            <Text size={13.5} color={theme.colors.warnText}>
              {result}
            </Text>
            {addManual.data.problem === 'local_api_disabled' ? <HomeWizardHelp o={{ locale }} /> : null}
          </View>
        )
      ) : null}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button
          variant="secondary"
          size="md"
          label={addManual.isPending ? dw.manualTesting : dw.manualTest}
          disabled={addManual.isPending || !address.trim()}
          onPress={() => run(true)}
          style={{ flex: 1 }}
        />
        <Button
          variant="primary"
          size="md"
          label={dw.manualAdd}
          disabled={addManual.isPending || !address.trim()}
          onPress={() => run(false)}
          style={{ flex: 1 }}
        />
      </View>
    </View>
  );
}
