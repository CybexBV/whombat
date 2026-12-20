/**
 * The advanced discovery tools (Home API 2.6, HOM-144) reuse recent results. Only Scan again scans the LAN
 * (plus bounded KNX search), shows Home Assistant when spotted, groups supported devices by vendor logo with explicit
 * selection, gives the sleeping Shelly push URL, and offers a single-IP "Add by IP address" test.
 */
import {
  formatHomeMaker,
  type HomeViewOptions,
  homeBoxErrorText,
  homeSetupWords,
  homeSince,
  type Maker,
} from '@whombat/client/home-box';
import {
  type ConnectorDirectoryAction,
  connectorDirectoryWords,
  type DiscoveredDevice,
  discoveryBulkAddable,
  discoveryNeedText,
  fillWords,
  groupDiscoveredForTeaching,
  type HomeTeaching,
  homeBrandLabel,
  homeChannelsWords,
  homeDeviceSetupSpoken,
  homeDiscoveryWords,
  manualProbeProblemText,
  readHomeDiscovery,
  type ShellyGeneration,
} from '@whombat/client/home-box-app';
import {
  useHomeDiscovery,
  useHomeDiscoveryAdd,
  useHomeDiscoveryAddManual,
  useHomeDiscoveryIgnore,
  useHomeDiscoveryScan,
} from '@whombat/client/home-box-app/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Switch, View } from 'react-native';
import { showToast } from '../../data/toast';
import type { DirectoryControls } from '../../homeBoxApp/HomeConnectorList';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { useMobileT } from '../../i18n';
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
import { AddDeviceCard, type AddFlow, HomeWizardHelp } from './HomeAddDevice';
import { HomeBrandMark } from './HomeBrandMark';
import { HomeTeachingEntry } from './HomeTeaching';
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
  directory,
  teaching,
}: {
  teaching: HomeTeaching | null;
  directory: Pick<DirectoryControls, 'd' | 'w' | 'choose'>;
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
  const scan = useHomeDiscoveryScan(here.app);
  const add = useHomeDiscoveryAdd(here.app);
  const ignore = useHomeDiscoveryIgnore(here.app);
  // The unfiltered family still owns the discovery even if someone entered here from a filtered result.
  const { families, shortcuts } = directory.d;
  const knx =
    families.find((f) => f.maker === 'knx')?.actions.find((a) => a.kind === 'knx') ??
    shortcuts.find((a) => a.kind === 'knx');
  const entryFor = (item: DiscoveredDevice) => families.find((f) => f.maker === item.maker);
  const matches = new Map(directory.d.found.map((f) => [f.item.id, f]));
  const matchFor = (item: DiscoveredDevice) => {
    const row = matches.get(item.id);
    return row && sameDiscovery(item, row.item) ? row : null;
  };
  const formFor = (kind: AddFlow['kind']) => {
    const family = families.find((f) => f.maker === kind);
    const action = (family?.actions ?? shortcuts).find((a) =>
      a.kind === 'device' ? a.maker === kind : a.kind === 'hue' && kind === 'hue',
    );
    return { family, action };
  };
  const flowFor = (next: AddFlow) => {
    const { family, action } = formFor(next.kind);
    if (action) directory.choose(action, family);
  };

  const list = query.data ?? scan.data ?? null;
  const canTeach = teaching !== null;
  const { grouped, learnable } = useMemo(
    () => groupDiscoveredForTeaching(list?.items ?? [], canTeach),
    [list?.items, canTeach],
  );
  const offers = grouped.unsupported.flatMap((item) => {
    const row = matchFor(item);
    return row?.action?.kind === 'install' ? [{ item, action: row.action, note: row.note }] : [];
  });
  const unsupported = grouped.unsupported.filter((item) => matchFor(item)?.action?.kind !== 'install');
  const loadError = scan.error ?? query.error ?? null;
  // What the look on the network found, said once it is there: the cards come without a word. No line on screen holds
  // it, so both systems are told directly. A failed look is said as its alert (below).
  const found =
    grouped.supported.reduce((sum, g) => sum + g.items.length, 0) + learnable.length + offers.length;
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
  const [selection, setSelection] = useState<Map<string, DiscoveredDevice>>(() => new Map());
  const [passwordByItem, setPasswordByItem] = useState<Map<DiscoveredDevice, string>>(() => new Map());
  const [showManual, setShowManual] = useState(false);
  const [showUnsupported, setShowUnsupported] = useState(false);
  const canAdd = here.state.phase === 'open' && homeDeviceSetupSpoken(here.state.api) && here.powers.setUp;
  const canSelect = (item: DiscoveredDevice) =>
    addable(item) && (item.maker !== 'knx' || !knx) && matchFor(item)?.action?.kind === 'discovery';
  const isSelected = (item: DiscoveredDevice) => selection.get(item.id) === item && canSelect(item);
  const selectedItems = grouped.supported.flatMap((g) => g.items.filter(isSelected));
  const adding = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = visible;
    return () => {
      mounted.current = false;
    };
  }, [visible]);
  const clearChoices = () => {
    setSelection(new Map());
    setPasswordByItem(new Map());
  };
  const toggleItem = (item: DiscoveredDevice) => {
    if (!canSelect(item) || adding.current) return;
    const picked = new Map(selection);
    if (isSelected(item)) {
      picked.delete(item.id);
      setPasswordByItem((prev) => {
        const next = new Map(prev);
        next.delete(item);
        return next;
      });
    } else {
      if (item.maker === 'knx')
        for (const [id, other] of picked) if (other.maker === 'knx') picked.delete(id);
      picked.set(item.id, item);
    }
    setSelection(picked);
  };

  const handleAddSelected = async () => {
    if (selectedItems.length === 0 || adding.current) return;
    adding.current = true;
    const session = here.connection.session();
    const current = () =>
      mounted.current &&
      !!session &&
      here.connection.session() === session &&
      here.connection.state() === here.state;
    clearChoices();
    let totalAdded = 0;
    let knxTouched = false;
    const seenNeeds = new Set<string>();
    const attentionNeeds: DiscoveredDevice['needs'][] = [];
    try {
      for (let i = 0; i < selectedItems.length; i += ADD_BATCH_MAX) {
        if (!current()) return;
        const chunk = selectedItems.slice(i, i + ADD_BATCH_MAX);
        const latest = await readHomeDiscovery(here.app, false);
        if (!current()) return;
        if (
          !chunk.every((item) =>
            latest.items.some((candidate) => sameDiscovery(item, candidate) && addable(candidate)),
          )
        ) {
          showToast(directory.w.stale);
          void query.refetch();
          return;
        }
        if (chunk.some((c) => c.maker === 'knx')) knxTouched = true;
        const res = await addDiscoveries(
          add,
          chunk.map((item) => ({
            id: item.id,
            ...(passwordByItem.get(item) ? { password: passwordByItem.get(item) } : {}),
          })),
        );
        if (!current()) return;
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
      } else if (attentionNeeds.length === 0) {
        showToast(knxTouched ? dw.knxConfigured : homeSetupWords(o.locale).sources.saved);
      }
      for (const need of attentionNeeds) {
        if (need) showToast(discoveryNeedText(need, o.locale));
      }
    } catch (err) {
      if (current()) showToast(homeBoxErrorText(err, { locale: o.locale }));
    } finally {
      adding.current = false;
      if (current()) directory.d.refresh();
    }
  };

  return (
    <Sheet visible={visible} onClose={onClose} label={dw.foundTitle} title={dw.foundTitle} maxHeight="92%">
      <SheetScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 28 }}>
        <Text size={13.5} lh={1.45} color={theme.colors.mut}>
          {dw.subtitle}
        </Text>
        {teaching ? <HomeTeachingEntry teaching={teaching} items={learnable} /> : null}
        {canAdd ? <AddDeviceCard o={o} onFlow={flowFor} offered={(kind) => !!formFor(kind).action} /> : null}
        {knx ? (
          <Button wrap variant="secondary" label={knx.label} onPress={() => directory.choose(knx)} />
        ) : null}
        {list?.lastScanAt ? (
          <Text size={13.5} color={theme.colors.mut}>
            {fillWords(dw.lastScan, { when: homeSince(list.lastScanAt, o) })}
          </Text>
        ) : null}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button
            variant="secondary"
            size="md"
            icon={RefreshCw}
            label={scan.isPending ? dw.scanning : dw.scanAgain}
            disabled={scan.isPending || add.isPending}
            onPress={() => {
              clearChoices();
              scan.mutate({}, { onSuccess: () => directory.d.refresh() });
            }}
            style={{ flex: 1 }}
          />
          {selectedItems.length > 0 ? (
            <Button
              variant="primary"
              size="md"
              label={dw.addSelected(selectedItems.length)}
              disabled={
                scan.isPending ||
                selectedItems.some((item) => item.needs === 'auth_password' && !passwordByItem.get(item))
              }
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

        {offers.map(({ item, action, note }) => (
          <HomeCard key={item.id}>
            <View style={{ padding: 16, gap: 10 }}>
              <Text size={15.5} weight={600}>
                {item.name}
              </Text>
              <Text size={13.5} color={theme.colors.mut}>
                {[item.model, item.address].filter(Boolean).join(' · ')}
              </Text>
              {note ? (
                <Text size={13.5} color={theme.colors.ink2}>
                  {note}
                </Text>
              ) : null}
              <Button
                wrap
                label={action.label}
                variant="secondary"
                accessibilityLabel={`${action.label}: ${item.name}, ${item.address}`}
                onPress={() => directory.choose(action)}
              />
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
                canSelect={canSelect(item)}
                checked={isSelected(item)}
                note={matchFor(item)?.note}
                next={canSelect(item) ? null : matchFor(item)?.action}
                onNext={(action) => directory.choose(action, entryFor(item))}
                onToggle={() => toggleItem(item)}
                password={passwordByItem.get(item) ?? ''}
                onPassword={(v) => setPasswordByItem((p) => new Map(p).set(item, v))}
                onIgnore={() =>
                  ignore.mutate(
                    { id: item.id, ignored: item.state !== 'ignored' },
                    {
                      onSuccess: () => {
                        clearChoices();
                        directory.d.refresh();
                      },
                      onError: (err) => showToast(homeBoxErrorText(err, { locale: o.locale })),
                    },
                  )
                }
                locale={o.locale}
              />
            ))}
          </HomeCard>
        ))}

        {!scan.isPending &&
        !loadError &&
        learnable.length === 0 &&
        offers.length === 0 &&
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
            accessibilityLabel={dw.manualToggle}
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
          {showManual ? (
            <ManualAddPanel
              here={here}
              locale={o.locale}
              guidedKnx={!!knx}
              onAdded={() => {
                setShowManual(false);
                directory.d.refresh();
              }}
            />
          ) : null}
        </HomeCard>

        {unsupported.length > 0 ? (
          <HomeCard>
            <Touchable
              accessibilityRole="button"
              accessibilityState={{ expanded: showUnsupported }}
              accessibilityLabel={dw.unsupportedTitle}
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
                {dw.unsupportedTitle} ({unsupported.length})
              </Text>
              {showUnsupported ? (
                <ChevronDown size={16} color={theme.colors.mut} />
              ) : (
                <ChevronRight size={16} color={theme.colors.mut} />
              )}
            </Touchable>
            {showUnsupported ? (
              <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 10 }}>
                {unsupported.map((item) => (
                  <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <HomeBrandMark brand={item.brand} maker={item.maker} size={18} tile />
                    <View style={{ flex: 1 }}>
                      <Text size={14.5} weight={600}>
                        {item.name}
                      </Text>
                      <Text size={12.5} mono color={theme.colors.mut}>
                        {[homeBrandLabel(item.brand, item.maker), item.address].filter(Boolean).join(' · ')}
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
            onValueChange={(value) => {
              clearChoices();
              setShowIgnored(value);
            }}
            accessibilityLabel={dw.showIgnored}
            {...switchColors(theme, showIgnored)}
            style={{ minHeight: 48 }}
          />
        </View>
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
  note,
  canSelect,
  next,
  onNext,
  locale,
}: {
  item: DiscoveredDevice;
  first: boolean;
  checked: boolean;
  canSelect: boolean;
  next?: ConnectorDirectoryAction | null | undefined;
  onNext: (action: ConnectorDirectoryAction) => void;
  note?: string | null | undefined;
  onToggle: () => void;
  password: string;
  onPassword: (value: string) => void;
  onIgnore: () => void;
  locale?: string | null;
}) {
  const theme = useTheme();
  const dw = homeDiscoveryWords(locale);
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
          {note || item.needs ? (
            <Text size={12.5} color={theme.colors.warnText} style={{ marginTop: 2 }}>
              {note ?? (item.needs ? discoveryNeedText(item.needs, locale) : null)}
            </Text>
          ) : null}
          {item.needs === 'enable_local_api' ? <HomeWizardHelp o={{ locale }} /> : null}
        </View>
        {/* Every row has the same buttons: each names its device too, so a screen reader knows whose. */}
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
      {next ? (
        <Button
          wrap
          variant="secondary"
          label={next.label}
          accessibilityLabel={`${next.label}: ${item.name}, ${item.address}`}
          onPress={() => onNext(next)}
        />
      ) : null}
      {canSelect && checked && item.needs === 'auth_password' ? (
        <TextInput
          value={password}
          onChangeText={onPassword}
          placeholder={dw.passwordPlaceholder}
          placeholderTextColor={theme.colors.mut}
          accessibilityLabel={`${dw.passwordPlaceholder}: ${item.name}`}
          secureTextEntry
          importantForAutofill="no"
          autoComplete="off"
          textContentType="none"
          spellCheck={false}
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

export function ManualAddPanel({
  here,
  locale,
  only,
  guidedKnx = false,
  onAdded,
}: {
  here: HomeBoxHere;
  locale?: string | null | undefined;
  only?: ManualMaker;
  guidedKnx?: boolean;
  onAdded?: () => void;
}) {
  const { t } = useMobileT();
  const [chosen, setMaker] = useState<ManualMaker>('menerga');
  const maker = only ?? chosen;
  const makers = MANUAL_MAKERS.filter((m) => m !== 'knx' || !guidedKnx);
  if (here.state.phase === 'open' && homeDeviceSetupSpoken(here.state.api)) makers.push('homewizard');
  const theme = useTheme();
  const dw = homeDiscoveryWords(locale);
  return (
    <View style={{ padding: 16, gap: 12, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
      {only ? (
        <Text size={16} weight={600}>
          {formatHomeMaker(only, locale)}
        </Text>
      ) : null}
      <Text size={13} lh={1.45} color={theme.colors.mut}>
        {only ? t('homeSettings.addressCheck') : dw.manualLead}
      </Text>
      {!only ? (
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={dw.manualMaker}
          style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}
        >
          {makers.map((m) => {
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
      ) : null}
      <ManualFields key={maker} here={here} maker={maker} locale={locale} onAdded={onAdded} />
    </View>
  );
}

function ManualFields({
  here,
  maker,
  locale,
  onAdded,
}: {
  here: HomeBoxHere;
  maker: ManualMaker;
  locale: string | null | undefined;
  onAdded: (() => void) | undefined;
}) {
  const theme = useTheme();
  const dw = homeDiscoveryWords(locale);
  const addManual = useHomeDiscoveryAddManual(here.app);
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

  const submitting = useRef(false);
  const run = async (testOnly: boolean) => {
    if (!address.trim() || submitting.current || here.connection.state() !== here.state) return;
    submitting.current = true;
    setPassword('');
    const input = {
      maker,
      address: address.trim(),
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(maker === 'shelly' ? { generation, sleeps } : {}),
      ...(maker === 'victron' && vebusUnit.trim() !== '' ? { vebusUnit: Number(vebusUnit) } : {}),
      ...(password ? { password } : {}),
      testOnly,
    };
    try {
      await addManual.mutateAsync(input, {
        onSuccess: (res) => {
          if (!testOnly && res.reachable) {
            showToast(maker === 'knx' ? dw.knxConfigured : dw.added(1));
            onAdded?.();
          }
        },
      });
    } catch {
      // The field's live region announces the mutation error.
    } finally {
      if (input.password) input.password = '';
      submitting.current = false;
    }
  };

  return (
    <View style={{ gap: 12 }}>
      <FormField
        label={dw.manualAddress}
        value={address}
        editable={!addManual.isPending}
        onChangeText={(value) => {
          setAddress(value);
          setPassword('');
          addManual.reset();
        }}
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
              style={{ minHeight: 48 }}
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
          onPress={() => void run(true)}
          style={{ flex: 1 }}
        />
        <Button
          variant="primary"
          size="md"
          label={dw.manualAdd}
          disabled={addManual.isPending || !address.trim()}
          onPress={() => void run(false)}
          style={{ flex: 1 }}
        />
      </View>
    </View>
  );
}

// The shared mutation retains its variables after an answer. Don't leave passwords in them.
async function addDiscoveries(
  add: ReturnType<typeof useHomeDiscoveryAdd>,
  items: { id: string; password?: string }[],
) {
  try {
    return await add.mutateAsync({ items });
  } finally {
    for (const item of items) if (item.password) item.password = '';
  }
}

function sameDiscovery(a: DiscoveredDevice, b: DiscoveredDevice) {
  return (
    a.id === b.id &&
    a.maker === b.maker &&
    a.address === b.address &&
    a.hardwareId === b.hardwareId &&
    a.name === b.name &&
    a.needs === b.needs &&
    a.state === b.state &&
    a.support === b.support &&
    a.port === b.port &&
    a.model === b.model
  );
}

function addable(item: DiscoveredDevice) {
  return (
    discoveryBulkAddable(item) &&
    (!item.support || item.support === 'built_in') &&
    !!item.maker &&
    item.maker !== 'connector' &&
    !item.existingDevice &&
    item.category !== 'unsupported' &&
    item.category !== 'home_assistant'
  );
}

/** An explicit review of just this discovery. Never let a changing list substitute another endpoint. */
export function ReviewDiscovery({
  here,
  item,
  o,
  onAdded,
}: {
  here: HomeBoxHere;
  item: DiscoveredDevice;
  o: HomeViewOptions;
  onAdded: () => void;
}) {
  const { colors } = useTheme();
  const dw = homeDiscoveryWords(o.locale);
  const w = connectorDirectoryWords(o.locale);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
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
    if (!session || running.current || stale || !addable(item)) return;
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
      if (!match || !addable(match) || !sameDiscovery(item, match)) {
        setStale(true);
        return;
      }
      const result = await addDiscoveries(add, [{ id: item.id, ...(password ? { password } : {}) }]);
      if (!current()) return;
      const need = result.needsAttention[0]?.need;
      if (need) setError(discoveryNeedText(need, o.locale));
      else {
        showToast(
          item.maker === 'knx'
            ? dw.knxConfigured
            : result.added.length
              ? dw.added(result.added.length)
              : homeSetupWords(o.locale).sources.saved,
        );
        onAdded();
      }
    } catch (reason) {
      if (current()) setError(homeBoxErrorText(reason, o));
    } finally {
      running.current = false;
      if (active.current) setBusy(false);
    }
  };
  return (
    <HomeCard>
      <View style={{ padding: 16, gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <HomeBrandMark brand={item.brand} maker={item.maker} tile size={20} />
          <View style={{ flex: 1, gap: 3 }}>
            <Text size={16} weight={600}>
              {item.name}
            </Text>
            <Text size={13.5} color={colors.mut}>
              {[item.model, item.address].filter(Boolean).join(' · ')}
            </Text>
          </View>
        </View>
        {item.needs ? (
          <Text size={14} color={colors.ink2}>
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
          <Text accessibilityLiveRegion="polite" color={colors.warnText}>
            {stale ? w.stale : error}
          </Text>
        ) : null}
        {stale ? (
          <Button wrap variant="secondary" label={w.back} onPress={onAdded} />
        ) : (
          <Button
            wrap
            label={busy ? dw.adding : dw.manualAdd}
            disabled={busy || (item.needs === 'auth_password' && !password)}
            onPress={() => void submit()}
          />
        )}
      </View>
    </HomeCard>
  );
}
