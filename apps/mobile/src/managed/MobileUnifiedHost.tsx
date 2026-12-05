/**
 * Native multi-Whombat session pool host (`MobileUnifiedHost`) and reusable native purpose & accent picker
 * (`MobilePurposePicker`, `MobilePurposeSection`) shared by onboarding, Settings → Help & about, and All Whombats.
 */
import type { ApplianceRegistry, KnownAppliance } from '@whombat/client/managed';
import { useMyRole, useSessionProtocol, useSetBurrowPurpose } from '@whombat/client/react';
import {
  type ApplianceSession,
  createSecureSession,
  createSessionPool,
  type SessionPool,
} from '@whombat/client/session';
import {
  purposeCards,
  type UnifiedChatRow,
  type UnifiedInboxRow,
  unifiedWords,
  type WhombatPoolSnapshot,
} from '@whombat/client/unified';
import {
  BURROW_ACCENTS,
  type BurrowAccent,
  type BurrowPurpose,
  burrowAccentOf,
  purposePreset,
} from '@whombat/core';
import { protocolAtLeast, UNIFIED_APP_MINOR } from '@whombat/protocol/session';
import { type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { WhombatLive } from '../../modules/whombat-live';
import { useBurrow } from '../data/BurrowProvider';
import { useI18n } from '../i18n';
import { switchActiveAppliance } from '../live/statusWidget';
import { UnifiedScreen } from '../screens/UnifiedScreen';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FullScreenModal } from '../ui/fullScreen';
import { Button, SectionLabel } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { whombatAccentColor } from '../ui/whombatButton';
import { APP_BUILD } from './config';
import { type createLinkBus, sendLink, useManaged } from './context';
import { type EndpointKey, type ManagedEnvironment, phoneClient } from './env';
import { Card } from './ui';

const EMPTY_SNAPSHOTS: readonly WhombatPoolSnapshot[] = [];

function chatTargetPath(row: UnifiedChatRow): string | undefined {
  const slug = row.whombat.burrowSlug;
  if (!slug) return undefined;
  if (row.conversation.kind === 'channel') {
    return `/${encodeURIComponent(slug)}/channels/${encodeURIComponent(row.conversation.id)}`;
  }
  const link = row.conversation.link;
  if (link.type === 'chat') return `/${encodeURIComponent(slug)}/chats/${encodeURIComponent(link.id)}`;
  if (link.type === 'pr') {
    const repo = link.repo ? `?repo=${encodeURIComponent(link.repo)}` : '';
    return `/${encodeURIComponent(slug)}/pr/${link.number}${repo}`;
  }
  if (link.type === 'dm' && link.room === 'feedback') return `/${encodeURIComponent(slug)}/feedback`;
  return `/${encodeURIComponent(slug)}/chat`;
}

export function MobileUnifiedHost({
  visible,
  appliances,
  registry,
  createSession,
  onOpenWhombat,
  onClose,
}: {
  visible: boolean;
  appliances: readonly KnownAppliance[];
  registry: ApplianceRegistry;
  createSession: (appliance: KnownAppliance) => ApplianceSession;
  onOpenWhombat: (device: string, targetPath?: string) => void;
  onClose: () => void;
}) {
  const [pool, setPool] = useState<SessionPool | null>(null);
  const appliancesRef = useRef(appliances);
  appliancesRef.current = appliances;
  const registryRef = useRef(registry);
  registryRef.current = registry;
  const createSessionRef = useRef(createSession);
  createSessionRef.current = createSession;

  useEffect(() => {
    if (!visible) return;
    const instance = createSessionPool({
      connectBackground: true,
      createSession: ({ appliance }) => createSessionRef.current(appliance),
      onMetadata: ({ device, name, purpose, accent }) => {
        const cur = registryRef.current.get(device);
        if (!cur) return;
        if (cur.name !== name || cur.purpose !== purpose || cur.accent !== accent) {
          registryRef.current.put({ ...cur, name, purpose, accent });
        }
      },
    });
    instance.sync(appliancesRef.current);
    setPool(instance);
    return () => {
      instance.close();
      setPool((cur) => (cur === instance ? null : cur));
    };
  }, [visible]);

  useEffect(() => {
    if (visible) pool?.sync(appliances);
  }, [visible, pool, appliances]);

  const snapshots = useSyncExternalStore(
    useCallback((cb) => (pool ? pool.subscribe(cb) : () => {}), [pool]),
    () => (pool ? pool.snapshots() : EMPTY_SNAPSHOTS),
    () => EMPTY_SNAPSHOTS,
  );

  const decide = useCallback(
    async (row: UnifiedInboxRow, decision: 'approve' | 'decline') => {
      if (!pool) return;
      const handle = pool.ensureHandle(row.whombat.device);
      const burrow = row.whombat.burrowSlug;
      const number = row.item.approvalNumber;
      if (!handle || !burrow || number === undefined) return;
      await handle.client.approvals.decide({
        params: { burrow, number },
        body: { decision },
      });
      await pool.refresh(row.whombat.device);
    },
    [pool],
  );

  if (!visible) return null;

  return (
    <FullScreenModal visible={visible} animationType="slide" onClose={onClose}>
      <UnifiedScreen
        boxes={snapshots}
        onClose={onClose}
        onOpenWhombat={(device, targetPath) => {
          onClose();
          onOpenWhombat(device, targetPath);
        }}
        onDecideApproval={decide}
        onOpenChat={(row) => {
          onClose();
          onOpenWhombat(row.whombat.device, chatTargetPath(row));
        }}
      />
    </FullScreenModal>
  );
}

/** Opens an interactive app-channel session to a known managed Whombat using the device's registry routes. */
export function connectManagedAppliance(
  env: ManagedEnvironment,
  registry: ApplianceRegistry,
  keyPair: EndpointKey,
  appliance: KnownAppliance,
): ApplianceSession {
  return createSecureSession({
    connector: env.connector({
      orgId: appliance.orgId,
      device: appliance.device,
      peerId: appliance.peerId,
      channel: 'app',
      key: keyPair,
      direct: () => registry.get(appliance.device)?.direct ?? appliance.direct,
      own: () => registry.get(appliance.device)?.ownAddress ?? appliance.ownAddress,
    }),
    client: phoneClient(APP_BUILD),
    expect: 'app',
  });
}

/** Ready-wired unified wrapper for `ManagedApp`: owns modal state, purpose sync, and Whombat navigation. */
export function WithManagedUnified({
  registry,
  activeDevice,
  env,
  keyPair,
  links,
  onSelectWhombat,
  onPurposeUpdated,
  children,
}: {
  registry: ApplianceRegistry;
  activeDevice: string;
  env: ManagedEnvironment;
  keyPair: EndpointKey;
  links: ReturnType<typeof createLinkBus>;
  onSelectWhombat: (known: KnownAppliance) => void;
  onPurposeUpdated: () => void;
  children: (props: {
    onUnified?: () => void;
    onPurpose: (u: { purpose: BurrowPurpose | null; accent: BurrowAccent | null }) => void;
  }) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const enrolledBoxes = registry.list().filter((a) => a.enrolled);
  const onPurpose = useCallback(
    (u: { purpose: BurrowPurpose | null; accent: BurrowAccent | null }) => {
      const k = registry.get(activeDevice);
      if (k && (k.purpose !== u.purpose || k.accent !== u.accent)) {
        registry.put({ ...k, purpose: u.purpose, accent: u.accent });
        onPurposeUpdated();
      }
    },
    [registry, activeDevice, onPurposeUpdated],
  );
  return (
    <>
      {children({
        ...(enrolledBoxes.length > 1 && { onUnified: () => setOpen(true) }),
        onPurpose,
      })}
      <MobileUnifiedHost
        visible={open}
        appliances={enrolledBoxes}
        registry={registry}
        createSession={(appliance) => connectManagedAppliance(env, registry, keyPair, appliance)}
        onOpenWhombat={(device, targetPath) => {
          const known = registry.get(device);
          if (!known) return;
          const showing = registry.lastUsed();
          switchActiveAppliance(registry, WhombatLive, known.device);
          if (targetPath) sendLink(links, targetPath, showing, known.device);
          onSelectWhombat(known);
        }}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

/** Native compact purpose and accent picker used in onboarding and Settings → Help & about. */
export function MobilePurposePicker({
  value,
  accent,
  onChange,
  applyDefaults,
  onApplyDefaultsChange,
  disabled = false,
}: {
  value: BurrowPurpose | null;
  accent: BurrowAccent | null;
  onChange: (next: { purpose: BurrowPurpose; accent: BurrowAccent }) => void;
  applyDefaults?: boolean;
  onApplyDefaultsChange?: (apply: boolean) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = unifiedWords(rawLocale);
  const cards = purposeCards(rawLocale);
  const effectiveAccent = accent ?? (value ? purposePreset(value).defaultAccent : 'slate');

  return (
    <View style={{ gap: 12 }}>
      <View style={{ gap: 4 }}>
        <Text size={15} weight={600} color={theme.colors.ink}>
          {w.purpose.pickerTitle}
        </Text>
        <Text size={13} color={theme.colors.mut}>
          {w.purpose.pickerSubtitle}
        </Text>
      </View>

      <View style={{ gap: 8 }}>
        {cards.map((card) => {
          const selected = value === card.purpose;
          const color = whombatAccentColor(card.accent, theme);
          return (
            <Touchable
              key={card.purpose}
              disabled={disabled}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => onChange({ purpose: card.purpose, accent: card.accent })}
              style={{
                minHeight: 44,
                padding: 12,
                borderRadius: 12,
                borderWidth: selected ? 2 : 1,
                borderColor: selected ? color : theme.colors.line,
                backgroundColor: theme.colors.sf,
                gap: 4,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: color }} />
                <Text size={15} weight={600} color={theme.colors.ink}>
                  {card.label}
                </Text>
              </View>
              <Text size={13} color={theme.colors.ink2}>
                {card.summary}
              </Text>
              <Text size={12} color={theme.colors.mut}>
                {card.defaults}
              </Text>
            </Touchable>
          );
        })}
      </View>

      <View style={{ gap: 6 }}>
        <Text size={12} weight={600} color={theme.colors.mut}>
          {w.purpose.accentLabel}
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {BURROW_ACCENTS.map((c) => {
            const selected = effectiveAccent === c;
            const fill = whombatAccentColor(c, theme);
            return (
              <Touchable
                key={c}
                disabled={disabled}
                accessibilityRole="button"
                accessibilityLabel={w.accents[c]}
                accessibilityState={{ selected }}
                onPress={() => onChange({ purpose: value ?? 'general', accent: c })}
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 22,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderWidth: selected ? 2 : 0,
                  borderColor: theme.colors.ink,
                }}
              >
                <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: fill }} />
              </Touchable>
            );
          })}
        </View>
      </View>

      {onApplyDefaultsChange ? (
        <Touchable
          disabled={disabled}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: applyDefaults === true }}
          onPress={() => onApplyDefaultsChange(!applyDefaults)}
          style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 }}
        >
          <View
            style={{
              width: 20,
              height: 20,
              borderRadius: 5,
              borderWidth: 1.5,
              borderColor: applyDefaults ? theme.colors.btn : theme.colors.line2,
              backgroundColor: applyDefaults ? theme.colors.btn : 'transparent',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {applyDefaults ? (
              <Text size={12} weight={700} color={theme.colors.btnfg}>
                ✓
              </Text>
            ) : null}
          </View>
          <Text size={13.5} color={theme.colors.ink2} style={{ flex: 1 }}>
            {w.purpose.applyDefaults}
          </Text>
        </Touchable>
      ) : null}
    </View>
  );
}

/** Native Settings → Help & about → Purpose and colour section (owner-only, protocol minor >= 87). */
export function MobilePurposeSection() {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = unifiedWords(rawLocale);
  const managed = useManaged();
  const { bootstrap, slug } = useBurrow();
  const myRole = useMyRole(slug);
  const protocol = useSessionProtocol();
  const setPurposeMut = useSetBurrowPurpose(slug);

  const currentPurpose = bootstrap.burrow.purpose ?? null;
  const currentAccent = burrowAccentOf(bootstrap.burrow);
  const [editing, setEditing] = useState(false);
  const [purpose, setPurpose] = useState<BurrowPurpose | null>(currentPurpose);
  const [accent, setAccent] = useState<BurrowAccent>(currentAccent);
  const [applyDefaults, setApplyDefaults] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPurpose(currentPurpose);
    setAccent(currentAccent);
  }, [currentPurpose, currentAccent]);

  const isOwner = !myRole.known || myRole.role === 'owner';
  const supported = !managed || protocolAtLeast(protocol, UNIFIED_APP_MINOR);
  if (!isOwner || !supported) return null;

  const save = async () => {
    setError(null);
    const chosenPurpose = purpose ?? 'general';
    try {
      await setPurposeMut.mutateAsync({
        params: { burrow: slug },
        body: { purpose: chosenPurpose, accent, applyDefaults },
      });
      managed?.purposeSeen?.({ purpose: chosenPurpose, accent });
      setEditing(false);
    } catch {
      setError(w.purpose.saveFailed);
    }
  };

  return (
    <View style={{ gap: 8 }}>
      <SectionLabel>{w.purpose.sectionTitle}</SectionLabel>
      <Card>
        <View style={{ padding: 14, gap: 12 }}>
          <View
            style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <Text size={15} weight={600} color={theme.colors.ink}>
                {currentPurpose ? w.purposes[currentPurpose].label : bootstrap.burrow.name}
              </Text>
              <Text size={13} color={theme.colors.mut}>
                {w.purpose.sectionSubtitle}
              </Text>
            </View>
            <Button
              label={editing ? w.purpose.cancel : w.purpose.promptAction}
              variant="secondary"
              size="md"
              onPress={() => setEditing((o) => !o)}
            />
          </View>
          {editing ? (
            <View style={{ gap: 12, paddingTop: 8, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
              {error ? (
                <Text size={13} color={theme.colors.bad}>
                  {error}
                </Text>
              ) : null}
              <MobilePurposePicker
                value={purpose}
                accent={accent}
                onChange={(next) => {
                  setPurpose(next.purpose);
                  setAccent(next.accent);
                }}
                applyDefaults={applyDefaults}
                onApplyDefaultsChange={setApplyDefaults}
                disabled={setPurposeMut.isPending}
              />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button
                  label={setPurposeMut.isPending ? w.purpose.saving : w.purpose.save}
                  size="md"
                  busy={setPurposeMut.isPending}
                  onPress={() => void save()}
                />
                <Button
                  label={w.purpose.cancel}
                  variant="quiet"
                  size="md"
                  onPress={() => setEditing(false)}
                />
              </View>
            </View>
          ) : null}
        </View>
      </Card>
    </View>
  );
}
