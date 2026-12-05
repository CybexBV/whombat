/**
 * Native Unified Inbox & Unified Chat screen for phones with multiple Whombats.
 * Built directly on `@whombat/client/unified` (`buildUnifiedInbox`, `buildUnifiedChat`, `unifiedWords`)
 * so ordering, production caution badges, offline notices, and EN/NL copy stay 1:1 with `app.whombat.com`.
 */
import {
  buildUnifiedChat,
  buildUnifiedInbox,
  type UnifiedChatRow,
  type UnifiedInboxRow,
  unifiedWords,
  type WhombatPoolSnapshot,
} from '@whombat/client/unified';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Touchable } from '../ui/Touchable';
import { Mark, whombatAccentColor } from '../ui/whombatButton';

export interface UnifiedScreenProps {
  boxes: readonly WhombatPoolSnapshot[];
  onOpenWhombat: (device: string, targetPath?: string) => void;
  onDecideApproval?: (row: UnifiedInboxRow, decision: 'approve' | 'decline') => Promise<void>;
  onOpenChat?: (row: UnifiedChatRow) => void;
  onClose?: () => void;
}

function inboxItemPath(row: UnifiedInboxRow): string {
  if (row.item.href?.startsWith('/')) return row.item.href;
  const slug = row.whombat.burrowSlug;
  if (!slug) return '/inbox';
  return `/${encodeURIComponent(slug)}/inbox`;
}

export function UnifiedScreen({
  boxes,
  onOpenWhombat,
  onDecideApproval,
  onOpenChat,
  onClose,
}: UnifiedScreenProps) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = unifiedWords(rawLocale);
  const [tab, setTab] = useState<'inbox' | 'chat'>('inbox');
  const [filterDeviceId, setFilterDeviceId] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const inbox = buildUnifiedInbox(boxes, { filterDeviceId, locale: rawLocale });
  const chat = buildUnifiedChat(boxes, { filterDeviceId, locale: rawLocale });
  const chips = tab === 'inbox' ? inbox.chips : chat.chips;

  const decide = async (row: UnifiedInboxRow, decision: 'approve' | 'decline') => {
    if (!onDecideApproval) return;
    setBusyKey(row.key);
    setActionError(null);
    try {
      await onDecideApproval(row, decision);
    } catch {
      setActionError(w.inbox.actionFailed);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.line,
          backgroundColor: theme.colors.sf,
        }}
      >
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {(['inbox', 'chat'] as const).map((t) => {
            const active = tab === t;
            const label = t === 'inbox' ? w.rail.inbox : w.rail.chat;
            const count = t === 'inbox' ? inbox.totalCount : chat.totalUnread;
            return (
              <Touchable
                key={t}
                onPress={() => setTab(t)}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                style={{
                  minHeight: 44,
                  paddingHorizontal: 16,
                  borderRadius: 10,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  backgroundColor: active ? theme.colors.btn : theme.colors.sf2,
                }}
              >
                <Text size={14} weight={600} color={active ? theme.colors.btnfg : theme.colors.ink2}>
                  {count > 0 ? `${label} (${count})` : label}
                </Text>
              </Touchable>
            );
          })}
        </View>
        {onClose ? (
          <Touchable
            onPress={onClose}
            accessibilityRole="button"
            style={{ minHeight: 44, paddingHorizontal: 12, justifyContent: 'center' }}
          >
            <Text size={15} weight={600} color={theme.colors.brand}>
              {w.purpose.close}
            </Text>
          </Touchable>
        ) : null}
      </View>
      {actionError ? (
        <View style={{ paddingHorizontal: 16, paddingVertical: 8, backgroundColor: theme.colors.sf2 }}>
          <Text size={13} color={theme.colors.bad}>
            {actionError}
          </Text>
        </View>
      ) : null}

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 10, gap: 8 }}
        style={{ flexGrow: 0, borderBottomWidth: 1, borderBottomColor: theme.colors.line }}
      >
        {chips.map((chip) => {
          const dotColor = chip.accent ? whombatAccentColor(chip.accent, theme) : null;
          return (
            <Touchable
              key={chip.device ?? 'all'}
              onPress={() => setFilterDeviceId(chip.device)}
              accessibilityRole="tab"
              accessibilityState={{ selected: chip.selected }}
              style={{
                minHeight: 44,
                paddingHorizontal: 14,
                borderRadius: 999,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                borderWidth: 1,
                borderColor: chip.selected ? theme.colors.btn : theme.colors.line2,
                backgroundColor: chip.selected ? theme.colors.btn : theme.colors.sf,
              }}
            >
              {dotColor ? (
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dotColor }} />
              ) : null}
              <Text size={13.5} weight={500} color={chip.selected ? theme.colors.btnfg : theme.colors.ink2}>
                {chip.count > 0 ? `${chip.label} (${chip.count})` : chip.label}
              </Text>
            </Touchable>
          );
        })}
      </ScrollView>

      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
        {tab === 'inbox' && inbox.offlineBannerText ? (
          <View
            accessibilityRole="summary"
            style={{
              padding: 12,
              borderRadius: 10,
              backgroundColor: theme.colors.sf2,
              borderWidth: 1,
              borderColor: theme.colors.line,
            }}
          >
            <Text size={13} color={theme.colors.ink2}>
              {inbox.offlineBannerText}
            </Text>
          </View>
        ) : null}

        {tab === 'inbox' ? (
          inbox.rows.length === 0 ? (
            <View style={{ padding: 24, alignItems: 'center' }}>
              <Text size={14} color={theme.colors.mut}>
                {inbox.emptyText}
              </Text>
            </View>
          ) : (
            inbox.rows.map((row) => {
              const busy = busyKey === row.key;
              const canDecide = Boolean(
                onDecideApproval && row.item.approvalNumber !== undefined && row.actionable,
              );
              return (
                <View
                  key={row.key}
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    backgroundColor: theme.colors.sf,
                    borderWidth: 1,
                    borderColor: row.productionCaution ? theme.colors.warn : theme.colors.line,
                    gap: 8,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Mark name={row.whombat.name} accent={row.whombat.accent} size={24} />
                    <Text size={13} weight={600} color={theme.colors.ink2}>
                      {row.whombat.name}
                    </Text>
                    {row.productionCaution ? (
                      <Text size={11.5} weight={600} color={theme.colors.warnText}>
                        · {w.inbox.productionBadge}
                      </Text>
                    ) : null}
                  </View>
                  <Text size={15} weight={600} color={theme.colors.ink}>
                    {row.item.title}
                  </Text>
                  {row.item.body ? (
                    <Text size={13.5} color={theme.colors.ink2}>
                      {row.item.body}
                    </Text>
                  ) : null}
                  {row.productionCaution && canDecide ? (
                    <Text size={12} weight={500} color={theme.colors.warnText}>
                      {w.inbox.productionHint(row.whombat.name)}
                    </Text>
                  ) : null}
                  <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                    {canDecide ? (
                      <>
                        <Touchable
                          disabled={busy}
                          onPress={() => void decide(row, 'approve')}
                          accessibilityRole="button"
                          style={{
                            minHeight: 44,
                            paddingHorizontal: 14,
                            borderRadius: 8,
                            justifyContent: 'center',
                            backgroundColor: theme.colors.btn,
                          }}
                        >
                          <Text size={14} weight={600} color={theme.colors.btnfg}>
                            {w.inbox.approve}
                          </Text>
                        </Touchable>
                        <Touchable
                          disabled={busy}
                          onPress={() => void decide(row, 'decline')}
                          accessibilityRole="button"
                          style={{
                            minHeight: 44,
                            paddingHorizontal: 14,
                            borderRadius: 8,
                            justifyContent: 'center',
                            backgroundColor: theme.colors.sf2,
                          }}
                        >
                          <Text size={14} weight={500} color={theme.colors.ink}>
                            {w.inbox.decline}
                          </Text>
                        </Touchable>
                      </>
                    ) : null}
                    <Touchable
                      onPress={() => onOpenWhombat(row.whombat.device, inboxItemPath(row))}
                      accessibilityRole="button"
                      style={{
                        minHeight: 44,
                        paddingHorizontal: 14,
                        borderRadius: 8,
                        justifyContent: 'center',
                        backgroundColor: theme.colors.sf2,
                      }}
                    >
                      <Text size={14} weight={500} color={theme.colors.ink2}>
                        {w.inbox.open}
                      </Text>
                    </Touchable>
                  </View>
                </View>
              );
            })
          )
        ) : chat.rows.length === 0 ? (
          <View style={{ padding: 24, alignItems: 'center' }}>
            <Text size={14} color={theme.colors.mut}>
              {chat.emptyText}
            </Text>
          </View>
        ) : (
          chat.rows.map((row) => (
            <Touchable
              key={row.key}
              onPress={() => (onOpenChat ? onOpenChat(row) : onOpenWhombat(row.whombat.device))}
              accessibilityRole="button"
              style={{
                minHeight: 56,
                padding: 14,
                borderRadius: 12,
                backgroundColor: theme.colors.sf,
                borderWidth: 1,
                borderColor: theme.colors.line,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
              }}
            >
              <Mark name={row.whombat.name} accent={row.whombat.accent} size={32} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text size={15} weight={600} color={theme.colors.ink} numberOfLines={1}>
                  {`${row.whombat.name} · ${row.roomLabel}`}
                </Text>
                {row.step ? (
                  <Text size={13} color={theme.colors.mut} numberOfLines={1}>
                    {row.step}
                  </Text>
                ) : null}
              </View>
              {row.conversation.unread > 0 ? (
                <View
                  style={{
                    minWidth: 22,
                    height: 22,
                    paddingHorizontal: 6,
                    borderRadius: 11,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: theme.colors.btn,
                  }}
                >
                  <Text size={11.5} weight={700} color={theme.colors.btnfg}>
                    {String(row.conversation.unread)}
                  </Text>
                </View>
              ) : null}
            </Touchable>
          ))
        )}
      </ScrollView>
    </View>
  );
}
