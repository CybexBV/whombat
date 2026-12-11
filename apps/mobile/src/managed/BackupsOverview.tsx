/**
 * This Whombat → Backups' answer to “am I safe?” on the phone (Whombat backup-options.md; backup-options-android.md
 * AP-6850, AP-6851; app backup-v2.md AP-6880…; design-handoff backup-places): the summary (`backupSummary` over
 * `backupHero`: its shield, title and tone follow where the backups stand — how many places keep them, or what is
 * wrong, failing and behind with why and *Ask {assistant} to fix it* —, the ticks for the way back, the weekly check and
 * the copy away from home, Back up now and Options, what the last backup left out and the passkey's one calm line),
 * NEEDS YOU (the older backups still on the box with Move and Remove on their own row), BACKUPS · N grouped by day
 * (`backupGroups`, the first 9 until Show all), the quiet line about older backups on the places used before, the line
 * about asking the assistant, and Details (where, who clears, checking the newest, the paper copy). The places' cards
 * are `BackupPlaceCards`. The web's page stacked, words from `@whombat/client`.
 */

import {
  accountsText,
  type BackupGroup,
  type BackupHero,
  type BackupSummary,
  type BackupSummaryTick,
  backupGroups,
  backupOptionsText,
  longDate,
} from '@whombat/client/managed';
import type { BackupPasskeyTap } from '@whombat/client/managed/react';
import { useBackupLocal } from '@whombat/client/react';
import type { ApplianceSession } from '@whombat/client/session';
import { formatBytes } from '@whombat/core/text';
import type { BackupCheckpointsOutput, BackupKeep } from '@whombat/protocol/session';
import { useState } from 'react';
import { Alert, View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import {
  Check,
  ChevronDown,
  CircleAlert,
  FileText,
  HardDrive,
  KeyRound,
  type LucideIcon,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldEllipsis,
  ShieldQuestionMark,
  ShieldX,
} from '../ui/icons';
import { RowChevron } from '../ui/ListRow';
import { Button, SectionLabel } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { backupErrorText } from './BackupDestination';
import { CardButton } from './BackupPlaceCards';
import { shortDate } from './backupOptions';
import { Note } from './ui';

/** The first rows the list shows before Show all (the web's 9). */
export const BACKUP_LIST_FIRST = 9;

function Panel({ children, warn = false }: { children: React.ReactNode; warn?: boolean }) {
  const theme = useTheme();
  return (
    <View
      style={{
        borderRadius: 16,
        borderWidth: 1,
        borderColor: warn ? theme.colors.warn : theme.colors.line,
        backgroundColor: theme.colors.sf,
        overflow: 'hidden',
      }}
    >
      {children}
    </View>
  );
}

/** The top card's shield follows where the backups stand. */
const HERO_ICONS: Record<BackupHero['state'], LucideIcon> = {
  ok: ShieldCheck,
  justNow: ShieldCheck,
  running: ShieldEllipsis,
  behind: ShieldAlert,
  failing: ShieldX,
  none: Shield,
  unknown: ShieldQuestionMark,
};

function IconBox({ icon: Icon, tone }: { icon: LucideIcon; tone: 'ok' | 'warn' | 'bad' | 'mut' }) {
  const theme = useTheme();
  const color =
    tone === 'ok'
      ? theme.colors.ok
      : tone === 'bad'
        ? theme.colors.bad
        : tone === 'warn'
          ? theme.colors.warn
          : theme.colors.ink2;
  return (
    <View
      style={{
        width: 40,
        height: 40,
        borderRadius: tone === 'mut' ? 11 : 20,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: tone === 'mut' ? theme.colors.sf2 : tint(color, 0.14),
      }}
    >
      <Icon size={20} color={color} strokeWidth={1.8} />
    </View>
  );
}

/** The shared setup action in the top card; a phone that cannot use passkeys explains where to finish. */
export interface HeroPasskey {
  /** The touch, or null where this phone can't (no PRF): the line says where to do it. */
  tap: BackupPasskeyTap | null;
  onArmed: () => void;
}

/** The summary's shield: a check while all is well, an alert while only the copy away from home needs the person. */
function summaryShield(shield: BackupSummary['shield']): LucideIcon {
  if (shield === 'ok') return ShieldCheck;
  if (shield === 'away') return ShieldAlert;
  return HERO_ICONS[shield];
}

/** A tick under the summary's title: a check, a key while the way back waits for a passkey, an alert for the rest. */
function Tick({ tick }: { tick: BackupSummaryTick }) {
  const theme = useTheme();
  const Icon = tick.tone === 'ok' ? Check : tick.tone === 'mut' ? KeyRound : CircleAlert;
  const icon =
    tick.tone === 'ok'
      ? theme.colors.ok
      : tick.tone === 'warn'
        ? theme.colors.warn
        : tick.tone === 'bad'
          ? theme.colors.bad
          : theme.colors.mut;
  const text =
    tick.tone === 'warn' ? theme.colors.warnText : tick.tone === 'bad' ? theme.colors.bad : theme.colors.mut;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: '100%' }}>
      <Icon size={14} color={icon} strokeWidth={2} />
      <Text size={13.5} lh={1.4} color={text} style={{ flexShrink: 1 }}>
        {tick.text}
      </Text>
    </View>
  );
}

/**
 * The top of Backups (design-handoff backup-places): a round shield, how safe this Whombat is in one line (“Safe in two
 * places”, or what is wrong) with why under it, the ticks (the way back, the weekly check, the copy away from home),
 * *Ask {assistant} to fix it* while the main place fails or is behind, Back up now and Options side by side, then what
 * Back up now said, what the last backup left out and the passkey's one calm line.
 */
export function BackupSummaryCard({
  summary,
  hero,
  busy,
  note,
  onBackUpNow,
  onOptions,
  askFix,
  passkey,
}: {
  summary: BackupSummary;
  hero: BackupHero;
  busy: boolean;
  note: string | null;
  onBackUpNow: () => void;
  /** Options, once the options were read (null while the backup service isn't answering). */
  onOptions: (() => void) | null;
  /** *Ask {assistant} to fix it* (failing, behind, or the backup service not answering): its label and what it does. */
  askFix?: { label: string; busy: boolean; onPress: () => void } | null;
  passkey?: HeroPasskey | null;
}) {
  const { rawLocale } = useI18n();
  const T = backupOptionsText(rawLocale);
  const theme = useTheme();
  const ShieldIcon = summaryShield(summary.shield);
  const color =
    summary.tone === 'ok'
      ? theme.colors.ok
      : summary.tone === 'warn'
        ? theme.colors.warn
        : summary.tone === 'bad'
          ? theme.colors.bad
          : theme.colors.ink2;
  const wash = summary.tone === 'mut' ? theme.colors.sf2 : tint(color, theme.dark ? 0.12 : 0.1);
  const problemColor =
    hero.tone === 'bad' ? theme.colors.bad : hero.tone === 'warn' ? theme.colors.warnText : theme.colors.ink2;
  return (
    <Panel>
      <View style={{ paddingVertical: 18, paddingHorizontal: 20, gap: 14 }}>
        <View style={{ flexDirection: 'row', gap: 14, alignItems: 'center' }}>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{
              width: 44,
              height: 44,
              borderRadius: 22,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: wash,
            }}
          >
            <ShieldIcon size={22} color={color} strokeWidth={2} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text size={19} weight={700} lh={1.25} tracking={-0.01} accessibilityRole="header">
              {summary.title}
            </Text>
            {hero.problem ? (
              <Text size={13.5} lh={1.45} color={problemColor} style={{ marginTop: 4 }}>
                {hero.problem}
              </Text>
            ) : null}
            {summary.ticks.length > 0 ? (
              <View
                style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 4, marginTop: 5 }}
              >
                {summary.ticks.map((t) => (
                  <Tick key={t.key} tick={t} />
                ))}
              </View>
            ) : null}
          </View>
        </View>
        {hero.askFix && askFix ? (
          <CardButton tone="ink" label={askFix.label} busy={askFix.busy} onPress={askFix.onPress} />
        ) : null}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <CardButton label={busy ? T.backingUp : T.backUpNow} busy={busy} onPress={onBackUpNow} grow />
          {onOptions ? <CardButton label={T.options} onPress={onOptions} grow /> : null}
        </View>
        {note ? <Note text={note} /> : null}
        {hero.leftOut ? (
          <MarkLine icon={CircleAlert} color={theme.colors.warn} text={`${T.leftOut} ${hero.leftOut}`} />
        ) : null}
        {hero.askPasskey && passkey ? <PasskeyLine passkey={passkey} /> : null}
      </View>
    </Panel>
  );
}

/** One line with its mark (what the last backup left out, “Can be brought back …”). */
function MarkLine({ icon: Icon, color, text }: { icon: LucideIcon; color: string; text: string }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
      <Icon size={16} color={color} strokeWidth={2} style={{ marginTop: 2 }} />
      <Text size={13.5} lh={1.45} color={theme.colors.ink} style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  );
}

/** Keep setup status and progress together beneath the backup summary. */
function PasskeyLine({ passkey }: { passkey: HeroPasskey }) {
  const { rawLocale } = useI18n();
  const T = backupOptionsText(rawLocale);
  const theme = useTheme();
  const W = T.wayBack;
  const busy = passkey.tap?.busy ?? false;
  const said = passkey.tap?.note ?? null;
  const use = async () => {
    if (!passkey.tap) return;
    await passkey.tap();
    passkey.onArmed();
  };
  return (
    <View style={{ gap: 10, paddingTop: 14, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
        <IconBox icon={KeyRound} tone="mut" />
        <View style={{ flex: 1, gap: 3 }}>
          <Text size={15} weight={600} lh={1.35}>
            {passkey.tap?.view?.title ?? W.ask}
          </Text>
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {passkey.tap ? (passkey.tap.view?.meta ?? W.askMeta) : W.elsewhere}
          </Text>
        </View>
      </View>
      {passkey.tap ? (
        <Button
          label={passkey.tap.label}
          variant="secondary"
          busy={busy}
          disabled={!passkey.tap.view && !passkey.tap.loadError}
          onPress={() => void use()}
        />
      ) : null}
      {said ? <Note text={said} /> : null}
    </View>
  );
}

/** One NEEDS YOU row: an icon, what and why, its buttons under it. */
function NeedRow({
  icon,
  title,
  meta,
  warn,
  children,
}: {
  icon: LucideIcon;
  title: string;
  meta: string;
  warn?: boolean;
  children: React.ReactNode;
}) {
  const theme = useTheme();
  return (
    <Panel {...(warn && { warn })}>
      <View style={{ padding: 16, gap: 12 }}>
        <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
          <IconBox icon={icon} tone="mut" />
          <View style={{ flex: 1, gap: 3 }}>
            <Text size={15} weight={600} lh={1.35}>
              {title}
            </Text>
            <Text size={13} lh={1.45} color={theme.colors.mut}>
              {meta}
            </Text>
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>{children}</View>
      </View>
    </Panel>
  );
}

/** NEEDS YOU: only the rows that apply; nothing at all when none does. */
export function BackupNeedsYou({
  session,
  local,
  placeName,
}: {
  session: ApplianceSession;
  local: BackupCheckpointsOutput['local'];
  placeName: string | null;
}) {
  const { rawLocale } = useI18n();
  const T = backupOptionsText(rawLocale);

  const { move, remove } = useBackupLocal(session);
  const [note, setNote] = useState<string | null>(null);
  const hasLocal = !!local && local.count > 0;
  if (!hasLocal && !note) return null;
  const size = local ? formatBytes(local.bytes, rawLocale) : '';
  const range =
    local?.oldest && local.newest
      ? `${shortDate(local.oldest, rawLocale)} – ${shortDate(local.newest, rawLocale)}`
      : '';
  const confirmRemove = () =>
    Alert.alert(T.local.removeTitle, T.local.removeLead(size), [
      { text: accountsText(rawLocale).cancel, style: 'cancel' },
      {
        text: T.local.removeConfirm,
        style: 'destructive',
        onPress: () => {
          setNote(null);
          remove.mutate(undefined, { onError: (e) => setNote(backupErrorText(e, rawLocale)) });
        },
      },
    ]);
  return (
    <View style={{ gap: 10 }}>
      <SectionLabel>{T.needsYou.toUpperCase()}</SectionLabel>
      {hasLocal && local ? (
        <NeedRow
          icon={HardDrive}
          title={T.local.title(local.count)}
          meta={T.local.meta(range, size, placeName)}
        >
          <Button
            label={move.isPending ? T.local.moving : T.local.move(placeName)}
            variant="secondary"
            wrap
            busy={move.isPending}
            disabled={remove.isPending}
            style={{ flex: 1 }}
            onPress={() => {
              setNote(null);
              move.mutate(undefined, {
                onSuccess: (r) => setNote(T.local.moved(r.copied)),
                onError: (e) => setNote(backupErrorText(e, rawLocale)),
              });
            }}
          />
          <Button
            label={T.local.remove}
            variant="quiet"
            busy={remove.isPending}
            disabled={move.isPending}
            onPress={confirmRemove}
            style={{ flex: 1, borderWidth: 0 }}
          />
        </NeedRow>
      ) : null}
      {note ? <Note text={note} /> : null}
    </View>
  );
}

/** BACKUPS · N, newest first, grouped by day; a row opens the backup. */
export function BackupList({
  list,
  keep,
  onOpen,
}: {
  list: BackupCheckpointsOutput;
  keep: BackupKeep | null;
  onOpen: (checkpointId: string) => void;
}) {
  const { rawLocale } = useI18n();
  const T = backupOptionsText(rawLocale);
  const theme = useTheme();
  const [all, setAll] = useState(false);
  const total = list.checkpoints.length;
  const groups: BackupGroup[] = backupGroups(
    list,
    keep,
    all ? { locale: rawLocale } : { locale: rawLocale, limit: BACKUP_LIST_FIRST },
  );
  return (
    <View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <SectionLabel>{T.list.label(total).toUpperCase()}</SectionLabel>
        {total > 0 ? (
          <Text
            size={11}
            weight={500}
            mono
            tracking={0.05}
            color={theme.colors.mut}
            style={{ paddingVertical: 8, paddingHorizontal: 6 }}
          >
            {T.list.newestFirst.toUpperCase()}
          </Text>
        ) : null}
      </View>
      <Panel>
        {total === 0 ? (
          <Text size={14} color={theme.colors.mut} style={{ padding: 16 }}>
            {T.list.empty}
          </Text>
        ) : null}
        {groups.map((g) => (
          <View key={g.key}>
            <View
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                alignItems: 'baseline',
                gap: 8,
                paddingTop: 14,
                paddingBottom: 6,
                paddingHorizontal: 16,
              }}
            >
              <Text
                size={11}
                weight={500}
                mono
                tracking={0.05}
                color={theme.colors.mut}
                accessibilityRole="header"
              >
                {g.label}
              </Text>
              {g.note ? (
                <Text size={12.5} color={theme.colors.mut} style={{ flexShrink: 1 }}>
                  {g.note}
                </Text>
              ) : null}
            </View>
            {g.rows.map((r, i) => (
              <Touchable
                key={r.id}
                feedback="wash"
                accessibilityRole="button"
                accessibilityLabel={[
                  r.time,
                  r.label,
                  r.check === 'ok' ? T.list.checkedOk : null,
                  r.leftOut ? T.list.leftOut : null,
                  r.size,
                ]
                  .filter(Boolean)
                  .join(', ')}
                onPress={() => onOpen(r.id)}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                  minHeight: 48,
                  paddingVertical: 10,
                  paddingHorizontal: 16,
                  borderTopWidth: i === 0 ? 0 : 1,
                  borderTopColor: theme.colors.line,
                }}
              >
                <Text size={13} mono color={theme.colors.ink2} style={{ width: 86 }} numberOfLines={2}>
                  {r.time}
                </Text>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text size={15} lh={1.35}>
                    {r.label}
                  </Text>
                  {r.check ? (
                    <Text size={12.5} color={r.check === 'ok' ? theme.colors.okText : theme.colors.bad}>
                      {r.check === 'ok' ? `✓ ${T.list.checkedOk}` : T.list.checkedBad}
                    </Text>
                  ) : null}
                  {r.leftOut ? (
                    <Text size={12.5} color={theme.colors.warnText}>
                      {T.list.leftOut}
                    </Text>
                  ) : null}
                </View>
                <Text size={12.5} mono color={theme.colors.mut}>
                  {r.size}
                </Text>
                <RowChevron />
              </Touchable>
            ))}
          </View>
        ))}
        {!all && total > BACKUP_LIST_FIRST ? (
          <Touchable
            feedback="wash"
            accessibilityRole="button"
            onPress={() => setAll(true)}
            style={{
              minHeight: 48,
              justifyContent: 'center',
              paddingHorizontal: 16,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <Text size={14.5} weight={500} color={theme.colors.brand}>
              {T.list.showAll}
            </Text>
          </Touchable>
        ) : null}
      </Panel>
    </View>
  );
}

/** The quiet line under the list: older backups stay on the places used before (`earlierPlacesLine`). */
export function BackupEarlierLine({ text }: { text: string | null }) {
  const theme = useTheme();
  if (!text) return null;
  return (
    <Text size={13} lh={1.45} color={theme.colors.mut} style={{ paddingHorizontal: 6 }}>
      {text}
    </Text>
  );
}

/** “You can also tell Dusty …”. */
export function BackupDustyLine({ agent }: { agent: string }) {
  const { rawLocale } = useI18n();
  const T = backupOptionsText(rawLocale);
  const theme = useTheme();
  return (
    <Text size={13} lh={1.45} color={theme.colors.mut} style={{ paddingHorizontal: 6 }}>
      {T.dusty(agent)}
    </Text>
  );
}

/**
 * Details, folded (app backup-v2.md): where the backups are kept, who clears old ones, that they can't be deleted from
 * here, checking the newest now, and the optional paper copy (printed or saved through the share sheet).
 */
export function BackupDetailsCard({
  lines,
  onCheckNewest,
  checking,
  checkNote,
  paper,
}: {
  lines: readonly string[];
  onCheckNewest: (() => void) | null;
  checking: boolean;
  checkNote: string | null;
  /** The paper copy: when one was saved, and the two ways (null where there's none: the demo world). */
  paper: {
    paperAt: string | null;
    busy: boolean;
    error: string | null;
    onPrint: () => void;
    onFile: () => void;
  } | null;
}) {
  const { rawLocale } = useI18n();
  const T = backupOptionsText(rawLocale);
  const theme = useTheme();
  const D = T.details;
  const P = T.paper;
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 10 }}>
      <Touchable
        feedback="wash"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((was) => !was)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 6 }}
      >
        <Text size={14.5} weight={600} color={theme.colors.ink2}>
          {open ? D.hide : D.show}
        </Text>
        <View style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}>
          <ChevronDown size={16} color={theme.colors.ink2} strokeWidth={2} />
        </View>
      </Touchable>
      {open ? (
        <Panel>
          {lines.length ? (
            <View style={{ padding: 16, gap: 6 }}>
              {lines.map((line) => (
                <Text key={line} size={14} lh={1.5} color={theme.colors.ink2}>
                  {line}
                </Text>
              ))}
            </View>
          ) : null}
          {onCheckNewest ? (
            <View
              style={{
                padding: 16,
                gap: 10,
                borderTopWidth: lines.length ? 1 : 0,
                borderTopColor: theme.colors.line,
              }}
            >
              <Button
                label={checking ? T.detail.checking : D.checkNewest}
                variant="secondary"
                busy={checking}
                onPress={onCheckNewest}
              />
              {checkNote ? <Note text={checkNote} /> : null}
            </View>
          ) : null}
          {paper ? (
            <View style={{ padding: 16, gap: 12, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
              <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
                <IconBox icon={FileText} tone="mut" />
                <View style={{ flex: 1, gap: 3 }}>
                  <Text size={15} weight={600} lh={1.35}>
                    {P.title}
                  </Text>
                  <Text size={13} lh={1.45} color={theme.colors.mut}>
                    {paper.paperAt ? P.saved(longDate(paper.paperAt, rawLocale)) : P.meta}
                  </Text>
                </View>
              </View>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Button
                  label={paper.busy ? P.making : P.print}
                  variant="secondary"
                  busy={paper.busy}
                  onPress={paper.onPrint}
                  style={{ flex: 1 }}
                />
                <Button
                  label={P.file}
                  variant="secondary"
                  disabled={paper.busy}
                  onPress={paper.onFile}
                  style={{ flex: 1 }}
                />
              </View>
              {paper.error ? <Note text={paper.error} /> : null}
            </View>
          ) : null}
        </Panel>
      ) : null}
    </View>
  );
}

/** The green mono tag (“RECOMMENDED”). */
export function Tag({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        borderRadius: 999,
        paddingVertical: 2,
        paddingHorizontal: 8,
        backgroundColor: tint(theme.colors.ok, 0.14),
      }}
    >
      <Text size={10.5} weight={500} mono tracking={0.05} color={theme.colors.okText}>
        {text}
      </Text>
    </View>
  );
}
