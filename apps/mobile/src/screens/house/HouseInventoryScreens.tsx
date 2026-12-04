/**
 * House settings → Sources → a Home Assistant source → What Home Assistant has, on the phone
 * (docs/decisions/house-inventory.md): the owner's inventory grouped by what Whombat can run, each integration's devices
 * and what uses a device, the other parts, and the owner's decision per part, asked in place before it is sent. An admin
 * token reads the rest and is dropped when the page closes.
 */
import { formatHouseError, formatHouseTime, houseRefusal } from '@whombat/client/house';
import {
  formatInventoryCounts,
  formatInventoryError,
  formatInventoryIntegrationLine,
  formatInventoryMissing,
  formatInventoryRowLine,
  formatInventoryStatus,
  groupInventoryIntegrations,
  HOUSE_INVENTORY_FILTER_ORDER,
  houseInventoryRefusal,
  houseInventoryWords,
  inventoryDecisionChoices,
  inventoryIntegrationMark,
} from '@whombat/client/house-inventory';
import {
  useDecideHouseInventory,
  useDropInventoryTokenOnClose,
  useHouseInventory,
  useHouseInventoryInfinite,
  useHouseInventoryRelated,
  useRefreshHouseInventory,
  useSetHouseInventoryToken,
} from '@whombat/client/house-inventory/react';
import type {
  HouseInventoryDecision,
  HouseInventoryDeviceView,
  HouseInventoryIntegrationView,
  HouseInventoryItemKind,
  HouseInventoryReadResponse,
  HouseInventoryRelatedResponse,
  HouseInventorySection,
  HouseInventoryStatus,
  HouseInventoryStatusFilter,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { type MutableRefObject, useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { HouseSectionLabel } from './HouseIcons';
import { HouseRow } from './HouseMembersScreens';
import { MarkTile } from './HouseNativeSetup';

/** What the settings sheet's Back asks the inventory first: true when it went back a page itself. */
export type InventoryBack = MutableRefObject<(() => boolean) | null>;

type OtherSection = Exclude<HouseInventorySection, 'integrations' | 'devices'>;

const OTHER_SECTIONS: readonly OtherSection[] = [
  'automations',
  'scripts',
  'scenes',
  'helpers',
  'notifications',
  'apple_home',
];

const SECTION_SUMMARY = {
  automations: 'automations',
  scripts: 'scripts',
  scenes: 'scenes',
  helpers: 'helpers',
  notifications: 'notifications',
  apple_home: 'appleHomeBridges',
} as const;

const SECTION_KIND: Record<OtherSection, HouseInventoryItemKind> = {
  automations: 'automation',
  scripts: 'script',
  scenes: 'scene',
  helpers: 'helper',
  notifications: 'notification',
  apple_home: 'apple_home',
};

const RELATED_KINDS = [
  'automations',
  'scripts',
  'scenes',
  'groups',
  'whombatAutomations',
  'appleHomeBridges',
] as const satisfies readonly (keyof HouseInventoryRelatedResponse)[];

type InvView =
  | { kind: 'list' }
  | { kind: 'integration'; integration: HouseInventoryIntegrationView }
  | { kind: 'device'; device: HouseInventoryDeviceView }
  | { kind: 'section'; section: OtherSection }
  | { kind: 'token' };

interface DecideTarget {
  itemKind: HouseInventoryItemKind;
  itemKey: string;
  name: string;
  status: HouseInventoryStatus;
  decision: HouseInventoryDecision | null;
  decisionInherited?: boolean;
}

interface OtherItem {
  key: string;
  name: string;
  status: HouseInventoryStatus;
  decision: HouseInventoryDecision | null;
}

function otherItems(page: HouseInventoryReadResponse['page']): OtherItem[] {
  const row = (
    key: string,
    name: string,
    status: HouseInventoryStatus,
    decision: HouseInventoryDecision | null,
  ) => ({
    key,
    name,
    status,
    decision,
  });
  switch (page.section) {
    case 'automations':
      return page.automations.map((a) => row(a.key, a.alias, a.status, a.decision));
    case 'scripts':
      return page.scripts.map((a) => row(a.key, a.alias, a.status, a.decision));
    case 'scenes':
      return page.scenes.map((a) => row(a.key, a.name, a.status, a.decision));
    case 'helpers':
      return page.helpers.map((a) => row(a.key, a.name, a.status, a.decision));
    case 'notifications':
      return page.notifications.map((a) => row(a.key, a.name, a.status, a.decision));
    case 'apple_home':
      return page.appleHomeBridges.map((a) => row(a.key, a.title, a.status, a.decision));
    default:
      return [];
  }
}

function useLocale() {
  const { rawLocale } = useI18n();
  return rawLocale ?? 'en';
}

function Hint({ children }: { children: React.ReactNode }) {
  const theme = useTheme();
  return (
    <Text size={12.5} color={theme.colors.mut}>
      {children}
    </Text>
  );
}

/** The Home Assistant source's row in House settings: how much the inventory holds, and Open. */
export function InventorySourceRow({
  burrow,
  sourceId,
  onOpen,
}: {
  burrow: string;
  sourceId: string;
  onOpen: () => void;
}) {
  const locale = useLocale();
  const w = houseInventoryWords(locale);
  const read = useHouseInventory(burrow, { sourceId, section: 'integrations', limit: 1 });
  return (
    <HouseRow title={w.title} sub={formatInventoryRowLine(read.data?.summary, locale)}>
      <Button
        label={w.open}
        accessibilityLabel={`${w.open}: ${w.title}`}
        variant="secondary"
        onPress={onOpen}
      />
    </HouseRow>
  );
}

export function HouseInventoryPage({
  burrow,
  sourceId,
  backRef,
  onBackTo,
  onToast,
  onPage,
}: {
  burrow: string;
  sourceId: string;
  backRef: InventoryBack;
  /** The page Back goes to while it stays in the inventory; null when Back leaves it. */
  onBackTo?: (page: string | null) => void;
  onToast: (message: string) => void;
  /** A new page in the stack starts at its top. */
  onPage?: () => void;
}) {
  const locale = useLocale();
  const theme = useTheme();
  const w = houseInventoryWords(locale);
  const [stack, setStack] = useState<readonly InvView[]>([{ kind: 'list' }]);
  const top = stack[stack.length - 1] ?? { kind: 'list' };
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the page changes
  useEffect(() => onPage?.(), [stack.length, onPage]);
  const push = (view: InvView) => setStack((s) => [...s, view]);
  const pop = () => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
  const [decide, setDecide] = useState<DecideTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A held admin token goes when the owner leaves the inventory (or after 24 hours on the box).
  useDropInventoryTokenOnClose(burrow, sourceId);

  backRef.current = () => {
    if (decide) {
      setDecide(null);
      return true;
    }
    if (stack.length > 1) {
      setError(null);
      pop();
      return true;
    }
    return false;
  };
  useEffect(
    () => () => {
      backRef.current = null;
    },
    [backRef],
  );

  // Back names the page it goes to, also for VoiceOver on a page deep inside.
  const pageTitle = (view: InvView): string => {
    switch (view.kind) {
      case 'list':
        return w.title;
      case 'integration':
        return view.integration.title;
      case 'device':
        return view.device.name;
      case 'section':
        return w.sections[view.section];
      case 'token':
        return w.admin.formTitle;
    }
  };
  const below = stack[stack.length - 2];
  const backTo = decide ? pageTitle(top) : below ? pageTitle(below) : null;
  useEffect(() => onBackTo?.(backTo), [onBackTo, backTo]);
  useEffect(() => () => onBackTo?.(null), [onBackTo]);

  const refusalWords = (err: unknown) => {
    const code = houseInventoryRefusal(err) ?? houseRefusal(err)?.code;
    return formatInventoryError(code, locale) ?? formatHouseError(code ?? undefined, locale);
  };

  return (
    <View style={{ gap: 16 }}>
      {error ? (
        <Text size={14} color={theme.colors.bad} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      {decide ? (
        <DecideBox
          burrow={burrow}
          sourceId={sourceId}
          target={decide}
          onClose={() => setDecide(null)}
          onSaved={() => {
            setDecide(null);
            onToast(w.decide.saved);
          }}
          onRefused={(err) => {
            setDecide(null);
            setError(refusalWords(err));
          }}
        />
      ) : top.kind === 'list' ? (
        <InventoryList
          burrow={burrow}
          sourceId={sourceId}
          onOpen={(view) => {
            setError(null);
            push(view);
          }}
          onToast={onToast}
          onError={(err) => setError(refusalWords(err))}
        />
      ) : top.kind === 'integration' ? (
        <InventoryIntegration
          burrow={burrow}
          sourceId={sourceId}
          snapshot={top.integration}
          onDecide={setDecide}
          onOpenDevice={(device) => push({ kind: 'device', device })}
        />
      ) : top.kind === 'device' ? (
        <InventoryDevice burrow={burrow} sourceId={sourceId} snapshot={top.device} onDecide={setDecide} />
      ) : top.kind === 'section' ? (
        <InventorySection burrow={burrow} sourceId={sourceId} section={top.section} onDecide={setDecide} />
      ) : (
        <InventoryToken
          burrow={burrow}
          sourceId={sourceId}
          onDone={() => {
            pop();
            onToast(w.read.read);
          }}
          onCancel={pop}
          onError={(err) => setError(refusalWords(err))}
        />
      )}
    </View>
  );
}

function InventoryList({
  burrow,
  sourceId,
  onOpen,
  onToast,
  onError,
}: {
  burrow: string;
  sourceId: string;
  onOpen: (view: InvView) => void;
  onToast: (message: string) => void;
  onError: (err: unknown) => void;
}) {
  const locale = useLocale();
  const w = houseInventoryWords(locale);
  const [filter, setFilter] = useState<HouseInventoryStatusFilter>('all');
  const list = useHouseInventoryInfinite(burrow, { sourceId, section: 'integrations', status: filter });
  const refresh = useRefreshHouseInventory(burrow);
  const dropToken = useSetHouseInventoryToken(burrow);
  const first = list.data?.pages[0];
  const integrations = (list.data?.pages ?? []).flatMap((p) =>
    p.page.section === 'integrations' ? p.page.integrations : [],
  );

  if (list.isLoading) return <Hint>{w.read.reading}</Hint>;
  if (!first) {
    return (
      <View style={{ gap: 10 }}>
        <Hint>{w.failed}</Hint>
        <Button label={w.tryAgain} variant="secondary" onPress={() => void list.refetch()} />
      </View>
    );
  }

  const readNow = async () => {
    try {
      await refresh.mutateAsync({ sourceId });
      onToast(w.read.read);
    } catch (err) {
      onError(err);
    }
  };
  const summary = first.summary;
  const readLine = [
    first.haVersion ? interpolate(w.read.version, { version: first.haVersion }) : null,
    summary ? formatInventoryRowLine(summary, locale) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.title}</HouseSectionLabel>
        <View>
          <HouseRow
            title={
              first.hasRead && first.readAt
                ? interpolate(w.read.at, { when: formatHouseTime(first.readAt, { locale }) })
                : w.notRead
            }
            sub={first.hasRead ? readLine : w.read.never}
            first
          >
            <Button
              label={refresh.isPending ? w.read.reading : first.hasRead ? w.read.again : w.read.now}
              variant="secondary"
              disabled={refresh.isPending}
              onPress={() => void readNow()}
            />
          </HouseRow>
          {first.hasAdminToken && first.adminTokenExpiresAt ? (
            <HouseRow
              title={w.admin.title}
              sub={interpolate(w.admin.held, {
                when: formatHouseTime(first.adminTokenExpiresAt, { locale }),
              })}
            >
              <Button
                label={w.admin.drop}
                variant="secondary"
                disabled={dropToken.isPending}
                onPress={() =>
                  void dropToken.mutateAsync({ sourceId, token: null }).catch((err: unknown) => onError(err))
                }
              />
            </HouseRow>
          ) : first.hasRead && first.missingParts.length > 0 ? (
            <HouseRow
              title={w.admin.title}
              sub={interpolate(w.admin.missing, {
                parts: formatInventoryMissing(first.missingParts, locale),
              })}
            >
              <Button label={w.admin.give} variant="secondary" onPress={() => onOpen({ kind: 'token' })} />
            </HouseRow>
          ) : null}
        </View>
        {first.hasRead && summary ? <Hint>{formatInventoryCounts(summary.devices, locale)}</Hint> : null}
      </View>

      {first.hasRead ? (
        <>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={w.filter.label}
            style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
          >
            {HOUSE_INVENTORY_FILTER_ORDER.map((f) => (
              <Button
                key={f}
                label={w.filter[f]}
                variant={filter === f ? 'primary' : 'secondary'}
                accessibilityState={{ selected: filter === f }}
                onPress={() => setFilter(f)}
              />
            ))}
          </View>
          {integrations.length === 0 ? <Hint>{filter === 'all' ? w.empty : w.nothingMatches}</Hint> : null}
          {groupInventoryIntegrations(integrations).map((group) => (
            <View key={group.takeover} style={{ gap: 6 }}>
              <HouseSectionLabel>{w.groups[group.takeover]}</HouseSectionLabel>
              <View>
                {group.integrations.map((ig, idx) => {
                  const mark = inventoryIntegrationMark(ig);
                  return (
                    <HouseRow
                      key={ig.key}
                      title={ig.title}
                      sub={`${formatInventoryIntegrationLine(ig, locale)} · ${formatInventoryStatus(ig, locale)}`}
                      first={idx === 0}
                      lead={mark ? <MarkTile mark={mark} /> : null}
                    >
                      <Button
                        label={w.open}
                        accessibilityLabel={`${w.open}: ${ig.title}`}
                        variant="secondary"
                        onPress={() => onOpen({ kind: 'integration', integration: ig })}
                      />
                    </HouseRow>
                  );
                })}
              </View>
              <Hint>{w.groupHints[group.takeover]}</Hint>
            </View>
          ))}
          {list.hasNextPage ? (
            <Button
              label={w.showMore}
              variant="secondary"
              disabled={list.isFetchingNextPage}
              onPress={() => void list.fetchNextPage()}
            />
          ) : null}

          {summary && OTHER_SECTIONS.some((s) => summary[SECTION_SUMMARY[s]].total > 0) ? (
            <View style={{ gap: 6 }}>
              <HouseSectionLabel>{w.sections.title}</HouseSectionLabel>
              <View>
                {OTHER_SECTIONS.filter((s) => summary[SECTION_SUMMARY[s]].total > 0).map((s, idx) => {
                  const counts = summary[SECTION_SUMMARY[s]];
                  return (
                    <HouseRow
                      key={s}
                      title={`${w.sections[s]} · ${counts.total}`}
                      sub={formatInventoryCounts(counts, locale)}
                      first={idx === 0}
                    >
                      <Button
                        label={w.open}
                        accessibilityLabel={`${w.open}: ${w.sections[s]}`}
                        variant="secondary"
                        onPress={() => onOpen({ kind: 'section', section: s })}
                      />
                    </HouseRow>
                  );
                })}
              </View>
            </View>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function DecideButton({
  status,
  decision,
  name,
  onPress,
}: {
  status: HouseInventoryStatus;
  decision: HouseInventoryDecision | null;
  name: string;
  onPress: () => void;
}) {
  const w = houseInventoryWords(useLocale());
  if (status === 'moved') return null;
  const label = decision ? w.decide.change : w.decide.button;
  return (
    <Button label={label} accessibilityLabel={`${label}: ${name}`} variant="secondary" onPress={onPress} />
  );
}

function InventoryIntegration({
  burrow,
  sourceId,
  snapshot,
  onDecide,
  onOpenDevice,
}: {
  burrow: string;
  sourceId: string;
  snapshot: HouseInventoryIntegrationView;
  onDecide: (target: DecideTarget) => void;
  onOpenDevice: (device: HouseInventoryDeviceView) => void;
}) {
  const locale = useLocale();
  const w = houseInventoryWords(locale);
  // The list's read stays in the cache and is read again after a decision: the integration as it is now.
  const list = useHouseInventoryInfinite(burrow, { sourceId, section: 'integrations', status: 'all' });
  const ig =
    (list.data?.pages ?? [])
      .flatMap((p) => (p.page.section === 'integrations' ? p.page.integrations : []))
      .find((x) => x.key === snapshot.key) ?? snapshot;
  const devices = useHouseInventoryInfinite(burrow, { sourceId, section: 'devices', integrationKey: ig.key });
  const deviceList = (devices.data?.pages ?? []).flatMap((p) =>
    p.page.section === 'devices' ? p.page.devices : [],
  );

  return (
    <>
      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{ig.title}</HouseSectionLabel>
        <HouseRow
          title={formatInventoryStatus(ig, locale)}
          sub={[
            interpolate(w.integration.domain, { domain: ig.domain }),
            formatInventoryIntegrationLine(ig, locale),
          ].join(' · ')}
          first
        >
          <DecideButton
            status={ig.status}
            decision={ig.decision}
            name={ig.title}
            onPress={() =>
              onDecide({
                itemKind: 'integration',
                itemKey: ig.key,
                name: ig.title,
                status: ig.status,
                decision: ig.decision,
              })
            }
          />
        </HouseRow>
        {ig.deviceCount > 0 ? <Hint>{formatInventoryCounts(ig.devicesCounts, locale)}</Hint> : null}
      </View>

      {ig.deviceCount > 0 ? (
        <View style={{ gap: 6 }}>
          <HouseSectionLabel>{w.devices(ig.deviceCount)}</HouseSectionLabel>
          {devices.isLoading ? <Hint>{w.read.reading}</Hint> : null}
          <View>
            {deviceList.map((d, idx) => (
              <HouseRow
                key={d.key}
                title={d.name}
                sub={[d.areaName, formatInventoryStatus(d, locale)].filter(Boolean).join(' · ')}
                first={idx === 0}
              >
                <Button
                  label={w.open}
                  accessibilityLabel={`${w.open}: ${d.name}`}
                  variant="secondary"
                  onPress={() => onOpenDevice(d)}
                />
              </HouseRow>
            ))}
          </View>
          {devices.hasNextPage ? (
            <Button
              label={w.showMore}
              variant="secondary"
              disabled={devices.isFetchingNextPage}
              onPress={() => void devices.fetchNextPage()}
            />
          ) : null}
        </View>
      ) : null}
    </>
  );
}

function InventoryDevice({
  burrow,
  sourceId,
  snapshot,
  onDecide,
}: {
  burrow: string;
  sourceId: string;
  snapshot: HouseInventoryDeviceView;
  onDecide: (target: DecideTarget) => void;
}) {
  const locale = useLocale();
  const w = houseInventoryWords(locale);
  const devices = useHouseInventoryInfinite(burrow, {
    sourceId,
    section: 'devices',
    integrationKey: snapshot.integrationKey,
  });
  const d =
    (devices.data?.pages ?? [])
      .flatMap((p) => (p.page.section === 'devices' ? p.page.devices : []))
      .find((x) => x.key === snapshot.key) ?? snapshot;
  const related = useHouseInventoryRelated(burrow, {
    sourceId,
    ...(d.haDeviceId
      ? { haDeviceId: d.haDeviceId }
      : d.primaryEntityId
        ? { entityId: d.primaryEntityId }
        : {}),
  });
  const r = related.data;
  const groups = r
    ? RELATED_KINDS.map((k) => ({
        k,
        names:
          k === 'whombatAutomations'
            ? r.whombatAutomations.map((a) => (a.enabled ? a.name : `${a.name} (${w.device.off})`))
            : r[k].map((x) => x.name),
      })).filter((g) => g.names.length > 0)
    : [];
  const own = d.decisionInherited ? null : d.decision;

  return (
    <>
      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{d.name}</HouseSectionLabel>
        <HouseRow
          title={formatInventoryStatus(d, locale)}
          sub={[d.manufacturer, d.model, d.areaName].filter(Boolean).join(' · ')}
          first
        >
          <DecideButton
            status={d.status}
            decision={own}
            name={d.name}
            onPress={() =>
              onDecide({
                itemKind: 'device',
                itemKey: d.key,
                name: d.name,
                status: d.status,
                decision: own,
                decisionInherited: d.decisionInherited,
              })
            }
          />
        </HouseRow>
        {d.exposedToAppleHome ? <Hint>{w.device.inAppleHome}</Hint> : null}
      </View>

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.device.uses}</HouseSectionLabel>
        {related.isLoading ? (
          <Hint>{w.device.usesLoading}</Hint>
        ) : related.error || !r ? (
          <Hint>{w.device.usesFailed}</Hint>
        ) : (
          <>
            <View>
              {groups.map((g, idx) => (
                <HouseRow key={g.k} title={w.device.kinds[g.k]} sub={g.names.join(', ')} first={idx === 0} />
              ))}
            </View>
            {r.haAccessDenied ? (
              <Hint>{w.device.usesDenied}</Hint>
            ) : groups.length === 0 ? (
              <Hint>{w.device.usesNone}</Hint>
            ) : null}
          </>
        )}
      </View>
    </>
  );
}

function InventorySection({
  burrow,
  sourceId,
  section,
  onDecide,
}: {
  burrow: string;
  sourceId: string;
  section: OtherSection;
  onDecide: (target: DecideTarget) => void;
}) {
  const locale = useLocale();
  const w = houseInventoryWords(locale);
  const list = useHouseInventoryInfinite(burrow, { sourceId, section });
  const items = (list.data?.pages ?? []).flatMap((p) => otherItems(p.page));

  return (
    <View style={{ gap: 6 }}>
      <HouseSectionLabel>{w.sections[section]}</HouseSectionLabel>
      {list.isLoading ? <Hint>{w.read.reading}</Hint> : null}
      {!list.isLoading && items.length === 0 ? <Hint>{w.empty}</Hint> : null}
      <View>
        {items.map((it, idx) => (
          <HouseRow key={it.key} title={it.name} sub={formatInventoryStatus(it, locale)} first={idx === 0}>
            <DecideButton
              status={it.status}
              decision={it.decision}
              name={it.name}
              onPress={() =>
                onDecide({
                  itemKind: SECTION_KIND[section],
                  itemKey: it.key,
                  name: it.name,
                  status: it.status,
                  decision: it.decision,
                })
              }
            />
          </HouseRow>
        ))}
      </View>
      {list.hasNextPage ? (
        <Button
          label={w.showMore}
          variant="secondary"
          disabled={list.isFetchingNextPage}
          onPress={() => void list.fetchNextPage()}
        />
      ) : null}
    </View>
  );
}

function InventoryToken({
  burrow,
  sourceId,
  onDone,
  onCancel,
  onError,
}: {
  burrow: string;
  sourceId: string;
  onDone: () => void;
  onCancel: () => void;
  onError: (err: unknown) => void;
}) {
  const locale = useLocale();
  const theme = useTheme();
  const w = houseInventoryWords(locale);
  const setToken = useSetHouseInventoryToken(burrow);
  const refresh = useRefreshHouseInventory(burrow);
  // Never kept anywhere but this field: sent once, then gone.
  const [token, setTokenText] = useState('');
  const busy = setToken.isPending || refresh.isPending;
  return (
    <View style={{ gap: 10 }}>
      <HouseSectionLabel>{w.admin.formTitle}</HouseSectionLabel>
      <Hint>{w.admin.formHint}</Hint>
      <TextInput
        style={{
          minHeight: 44,
          paddingHorizontal: 12,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          backgroundColor: theme.colors.sf,
          color: theme.colors.ink,
          fontSize: 15,
        }}
        value={token}
        onChangeText={setTokenText}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        importantForAutofill="no"
        accessibilityLabel={w.admin.formLabel}
        placeholder={w.admin.formLabel}
        placeholderTextColor={theme.colors.mut}
      />
      <Button
        label={busy ? w.read.reading : w.admin.formUse}
        variant="primary"
        busy={busy}
        disabled={!token.trim()}
        onPress={async () => {
          const sent = token.trim();
          setTokenText('');
          try {
            // Once sent, the mutation forgets it too.
            await setToken.mutateAsync({ sourceId, token: sent }).finally(() => setToken.reset());
            await refresh.mutateAsync({ sourceId });
            onDone();
          } catch (err) {
            onError(err);
          }
        }}
      />
      <Button label={w.admin.cancel} variant="secondary" disabled={busy} onPress={onCancel} />
    </View>
  );
}

/** The question before a decision is recorded, asked in place. */
function DecideBox({
  burrow,
  sourceId,
  target,
  onClose,
  onSaved,
  onRefused,
}: {
  burrow: string;
  sourceId: string;
  target: DecideTarget;
  onClose: () => void;
  onSaved: () => void;
  onRefused: (err: unknown) => void;
}) {
  const locale = useLocale();
  const theme = useTheme();
  const w = houseInventoryWords(locale);
  const decideMut = useDecideHouseInventory(burrow);
  const [lost, setLost] = useState(false);
  const choiceWords = (d: HouseInventoryDecision | null) =>
    d === 'keep_in_ha' ? w.decide.keep : d === 'drop' ? w.decide.drop : w.decide.clear;

  const send = async (decision: HouseInventoryDecision | null) => {
    setLost(false);
    try {
      await decideMut.mutateAsync({ sourceId, itemKind: target.itemKind, itemKey: target.itemKey, decision });
      onSaved();
    } catch (err) {
      // A refusal is an answer; anything else may not have reached the box, and is only sent again on the owner's word.
      if (houseRefusal(err)) onRefused(err);
      else setLost(true);
    }
  };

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
        {target.name}
      </Text>
      <Text size={14} color={theme.colors.mut}>
        {formatInventoryStatus(target, locale)}
        {target.itemKind === 'integration' ? `. ${w.decide.forDevices}` : ''}
      </Text>
      {lost ? (
        <Text size={14} color={theme.colors.bad} accessibilityLiveRegion="polite">
          {w.decide.lost}
        </Text>
      ) : null}
      {inventoryDecisionChoices(target.decision).map((choice) => {
        const cw = choiceWords(choice);
        return (
          <View key={choice ?? 'clear'} style={{ gap: 4 }}>
            <Button
              label={cw.label}
              accessibilityHint={cw.hint}
              variant="secondary"
              disabled={decideMut.isPending}
              onPress={() => void send(choice)}
            />
            <Hint>{cw.hint}</Hint>
          </View>
        );
      })}
      <Button label={w.decide.cancel} variant="quiet" disabled={decideMut.isPending} onPress={onClose} />
    </View>
  );
}
