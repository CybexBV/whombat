/**
 * The Projects place's shared pieces on the phone (docs/decisions/projects.md): a section's head with its rule, a
 * project's lettered tile, the marks of work (at work, waiting for the person, quiet, stopped), how a project is going
 * and why, the assistant's line, today's numbers as a row of tiles to swipe (each opens its list), T3 Code's state when
 * it can't be read, a project's star, the settle line with What the assistant did and Settle quiet threads, and the
 * controls the settings on these pages share (a switch, an hour, a box to tick).
 */
import { HUMAN_INITIALS_COLOR, toneFor } from '@whombat/avatars';
import { problemText } from '@whombat/client';
import { useFavoriteCodeProject, useSettleThreads } from '@whombat/client/react';
import type { CodeProjectId, CodeSettleLine, CodeT3State } from '@whombat/core';
import { formatClock } from '@whombat/core/text';
import { type ReactNode, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, Switch, View } from 'react-native';
import { WhombatAvatar } from '../../avatars/Avatars';
import { useBurrowBase } from '../../data/BurrowProvider';
import {
  type CodeTileView,
  type CodeWorkTone,
  didLines,
  quietReason,
  settleHead,
} from '../../data/codeProjects';
import { hourLabel, stepHour } from '../../data/projectBoard';
import type { HealthTone, HealthView } from '../../data/projectManagement';
import { useTheAgentHere } from '../../data/useAgent';
import { mixColor } from '../../homeBoxApp/parts';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { type LucideIcon, Square, SquareCheck, Star } from '../../ui/icons';
import { StateMark } from '../../ui/projectCard';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';
import { showFailure } from '../feedback';

/** The page's sides, as the other tabs' lists. */
export const PAGE_SIDE = 16;

/** The box refused because what the page showed changed since it was read. */
export const changedMeanwhile = (error: unknown) => (error as { status?: number }).status === 409;

/** “AT WORK · 3” and a hairline to the edge, as the mockup's section heads. */
export function SectionHead({ title, count, end }: { title: string; count?: number; end?: ReactNode }) {
  const theme = useTheme();
  const { t } = useMobileT();
  const words = count === undefined ? title : t('codeProjects.section.count', { title, count });
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 22, paddingBottom: 10 }}>
      <Text
        size={11}
        weight={500}
        mono
        uppercase
        tracking={0.06}
        color={theme.colors.mut}
        accessibilityRole="header"
      >
        {words}
      </Text>
      <View style={{ flex: 1, height: 1, backgroundColor: theme.colors.line }} />
      {end}
    </View>
  );
}

/** A project's tile: its first letter on a tone of its own (the avatars' fixed tones, the same in both themes). */
export function ProjectMark({ seed, letter, size = 32 }: { seed: string; letter: string; size?: number }) {
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.28),
        backgroundColor: toneFor(seed),
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text size={Math.round(size * 0.44)} weight={700} color={HUMAN_INITIALS_COLOR}>
        {letter}
      </Text>
    </View>
  );
}

/** A piece of work's mark: the project card's (live, waiting, quiet) and a red dot for one that stopped. */
export function WorkMark({ tone }: { tone: CodeWorkTone }) {
  const theme = useTheme();
  if (tone !== 'bad') return <StateMark tone={tone} />;
  return (
    <View style={{ width: 14, height: 14, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: theme.colors.bad }} />
    </View>
  );
}

/** A health tone's colours: the dot's, and the word's (one that passes 4.5:1 on cards and the page). */
function healthColors(
  tone: HealthTone,
  colors: ReturnType<typeof useTheme>['colors'],
): { dot: string; text: string } {
  switch (tone) {
    case 'ok':
      return { dot: colors.ok, text: colors.okText };
    case 'warn':
      return { dot: colors.warn, text: colors.warnText };
    case 'bad':
      return { dot: colors.bad, text: colors.bad };
    default:
      return { dot: colors.mut, text: colors.ink2 };
  }
}

/**
 * How a project is going and why, in one line: a small tinted pill with its dot and word (“Blocked”), then the reason
 * (“A decision waits for you.”). Read as one sentence by a screen reader.
 */
export function HealthLine({ view, size = 14 }: { view: HealthView; size?: number }) {
  const theme = useTheme();
  const c = healthColors(view.tone, theme.colors);
  return (
    <View
      accessible
      accessibilityLabel={view.spoken}
      testID={`code-health-${view.tone}`}
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 5,
          paddingVertical: 2,
          paddingHorizontal: 7,
          borderRadius: 999,
          backgroundColor: mixColor(c.dot, theme.colors.sf, 0.14),
        }}
      >
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.dot }} />
        <Text size={size - 1.5} weight={600} color={c.text} numberOfLines={1}>
          {view.label}
        </Text>
      </View>
      <Text size={size} lh={1.4} color={theme.colors.ink2} style={{ flex: 1, paddingTop: 1 }}>
        {view.reason}
      </Text>
    </View>
  );
}

/** The assistant's line at the top of a page: its face and what it says of the work. */
export function AssistantLine({ text }: { text: string }) {
  const theme = useTheme();
  const agent = useTheAgentHere();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingBottom: 6 }}>
      {agent ? <WhombatAvatar size={26} label={agent.name} /> : <WhombatAvatar size={26} silhouette />}
      <Text size={15} lh={1.45} color={theme.colors.ink2} style={{ flex: 1, paddingTop: 3 }}>
        {text}
      </Text>
    </View>
  );
}

/** T3 Code not connected, or not answering: one quiet line, the page shows what was last seen. */
export function T3Notice({ t3 }: { t3: CodeT3State }) {
  const theme = useTheme();
  const { t } = useMobileT();
  if (t3 === 'ready') return null;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        marginTop: 10,
        padding: 12,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
      }}
    >
      <Text size={14} lh={1.45} color={theme.colors.ink2}>
        {t(`codeProjects.t3.${t3}`)}
      </Text>
    </View>
  );
}

const TILE_WIDTH = 140;

/**
 * Today's numbers as a row to swipe: the label, today's count big, Landed's “by pull request”, this week's total; each
 * tile opens its list.
 */
export function TodayTiles({
  tiles,
  onOpen,
}: {
  tiles: readonly CodeTileView[];
  onOpen: (tile: CodeTileView) => void;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -PAGE_SIDE, flexGrow: 0 }}
      contentContainerStyle={{ gap: 8, paddingHorizontal: PAGE_SIDE }}
    >
      {tiles.map((tile) => (
        <Touchable
          key={tile.tile}
          testID={`code-tile-${tile.tile}`}
          onPress={() => onOpen(tile)}
          feedback="wash"
          ringRadius={16}
          accessibilityRole="button"
          accessibilityLabel={tile.spoken}
          accessibilityHint={t('codeProjects.tile.hint')}
          style={{
            width: TILE_WIDTH,
            minHeight: 44,
            paddingTop: 10,
            paddingBottom: 9,
            paddingHorizontal: 12,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: theme.colors.line,
            backgroundColor: theme.colors.sf,
          }}
        >
          <Text size={13} color={theme.colors.mut} numberOfLines={1}>
            {tile.label}
          </Text>
          <Text size={24} weight={600} tracking={-0.01} style={{ marginTop: 2 }}>
            {String(tile.today)}
          </Text>
          {tile.sub ? (
            <Text size={11.5} color={theme.colors.mut} numberOfLines={1}>
              {tile.sub}
            </Text>
          ) : null}
          <Text
            size={11.5}
            color={theme.colors.mut}
            numberOfLines={1}
            style={{ marginTop: 'auto', paddingTop: 8 }}
          >
            {tile.week}
          </Text>
        </Touchable>
      ))}
    </ScrollView>
  );
}

/**
 * A project's star: a starred project always shows on All projects, never folded with the quiet ones. The press shows
 * at once while the box saves it; a failure puts the star back as it was and says so.
 */
export function StarButton({
  codeProjectId,
  name,
  favorite,
}: {
  codeProjectId: string;
  name: string;
  favorite: boolean;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  const save = useFavoriteCodeProject(slug, codeProjectId);
  // What the person pressed, until the box's own answer agrees.
  const [want, setWant] = useState<boolean | null>(null);
  useEffect(() => {
    if (want !== null && favorite === want) setWant(null);
  }, [favorite, want]);
  const on = want ?? favorite;
  const color = on ? theme.colors.warn : theme.colors.mut;
  const press = () => {
    if (save.isPending) return;
    const next = !on;
    setWant(next);
    save.mutate(
      { favorite: next },
      {
        onError: (error) => {
          setWant(null);
          showFailure(problemText(error, t('codeProjects.star.failed'), rawLocale), rawLocale);
        },
      },
    );
  };
  return (
    <Touchable
      testID={`code-star-${codeProjectId}`}
      onPress={press}
      feedback="wash"
      ringRadius={22}
      accessibilityRole="button"
      accessibilityLabel={t(on ? 'codeProjects.star.remove' : 'codeProjects.star.add', { name })}
      accessibilityState={{ selected: on }}
      style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' }}
    >
      <Star size={20} color={color} fill={on ? color : 'none'} strokeWidth={1.9} />
    </Touchable>
  );
}

/** A link-like word in a line of text, at least 44pt tall to press. */
export function LineButton({
  label,
  onPress,
  expanded,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  expanded?: boolean;
  /** What a screen reader hears, when the word alone doesn't say which row it acts on. */
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      ringRadius={8}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      hitSlop={{ top: 10, bottom: 10 }}
      style={{ alignSelf: 'flex-start', minHeight: 24, justifyContent: 'center', paddingVertical: 2 }}
    >
      <Text
        size={13.5}
        weight={500}
        color={theme.colors.brand}
        style={{
          textDecorationLine: 'underline',
          textDecorationColor: mixColor(theme.colors.brand, theme.colors.bg, 0.4),
        }}
      >
        {label}
      </Text>
    </Touchable>
  );
}

/**
 * The settle line: what the assistant settled today (What it did opens what it did with threads today: settled, sent a
 * message, took over, given back), and the quiet threads it can't prove
 * finished (Settle quiet threads opens them, each with Settle). A refused one says why.
 */
export function SettleLine({ settle, assistant }: { settle: CodeSettleLine; assistant: string }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug, timeZone } = useBurrowBase();
  const [logOpen, setLogOpen] = useState(false);
  const [quietOpen, setQuietOpen] = useState(false);
  const [refused, setRefused] = useState<Record<string, string>>({});
  const did = didLines(settle, assistant, rawLocale);
  const run = useSettleThreads(slug);
  const settling = run.isPending ? (run.variables?.threads[0]?.threadId ?? null) : null;
  const settleOne = (threadId: string, codeProjectId: CodeProjectId | null) =>
    run.mutate(
      { threads: [{ threadId, codeProjectId }] },
      {
        onSuccess: (r) => {
          const why = r.refused.find((x) => x.threadId === threadId)?.why;
          setRefused((was) => {
            const next = { ...was };
            if (why) next[threadId] = why;
            else delete next[threadId];
            return next;
          });
        },
        onError: (error) =>
          showFailure(problemText(error, t('codeProjects.settle.failed'), rawLocale), rawLocale),
      },
    );
  return (
    <View testID="code-settle-line" style={{ marginTop: 18, gap: 6 }}>
      <Text size={13.5} lh={1.45} color={theme.colors.mut}>
        {settleHead(settle.today, assistant, rawLocale)}
      </Text>
      {did.length ? (
        <LineButton
          label={logOpen ? t('codeProjects.settle.hide') : t('codeProjects.settle.log', { assistant })}
          expanded={logOpen}
          onPress={() => setLogOpen((o) => !o)}
        />
      ) : null}
      {logOpen
        ? did.map((line) => (
            <View key={line.key} style={{ flexDirection: 'row', gap: 12, paddingVertical: 3 }}>
              <Text size={12} mono color={theme.colors.mut} style={{ width: 40, paddingTop: 1 }}>
                {formatClock(line.at, timeZone)}
              </Text>
              <View style={{ flex: 1 }}>
                <Text size={13} lh={1.4} color={theme.colors.ink2}>
                  {line.text}
                </Text>
                {line.why ? (
                  <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                    {line.why}
                  </Text>
                ) : null}
              </View>
            </View>
          ))
        : null}
      {settle.quiet.length ? (
        <>
          <Text size={13.5} lh={1.45} color={theme.colors.mut} style={{ paddingTop: 4 }}>
            {/* While it only lists them, it doesn't claim it couldn't prove them finished. */}
            {t(settle.listOnly ? 'codeProjects.settle.quietListed' : 'codeProjects.settle.quiet', {
              count: settle.quiet.length,
              assistant,
            })}
          </Text>
          {settle.listOnly ? (
            <Text size={12.5} lh={1.4} color={theme.colors.mut}>
              {t('codeProjects.settle.listOnly', { assistant })}
            </Text>
          ) : null}
          <LineButton
            label={quietOpen ? t('codeProjects.settle.hide') : t('codeProjects.settle.open')}
            expanded={quietOpen}
            onPress={() => setQuietOpen((o) => !o)}
          />
        </>
      ) : null}
      {quietOpen && settle.quiet.length ? (
        <View
          style={{
            marginTop: 4,
            borderWidth: 1,
            borderColor: theme.colors.line,
            borderRadius: 12,
            backgroundColor: theme.colors.sf,
          }}
        >
          {settle.quiet.map((q, i) => (
            <View
              key={q.threadId}
              testID={`code-quiet-${q.threadId}`}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                paddingVertical: 9,
                paddingHorizontal: 12,
                borderTopWidth: i ? 1 : 0,
                borderTopColor: theme.colors.line,
              }}
            >
              <View style={{ flex: 1, gap: 1 }}>
                <Text size={13.5} color={theme.colors.ink2} numberOfLines={2}>
                  {q.title}
                </Text>
                <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                  {refused[q.threadId] ?? quietReason(q.reason, assistant, rawLocale)}
                </Text>
              </View>
              <SmallButton
                label={t('codeProjects.settle.one')}
                busy={settling === q.threadId}
                accessibilityLabel={`${t('codeProjects.settle.one')}: ${q.title}`}
                onPress={() => settleOne(q.threadId, q.codeProjectId)}
              />
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/**
 * A card on a page: the surface, its radius and padding, as the mockup's work cards. `waiting` tints it amber, for a
 * question the person answers here.
 */
export function Card({
  children,
  label,
  testID,
  waiting = false,
}: {
  children: ReactNode;
  label?: string;
  testID?: string;
  waiting?: boolean;
}) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      accessibilityLabel={label}
      style={{
        marginBottom: 10,
        paddingVertical: 13,
        paddingHorizontal: 14,
        borderRadius: 18,
        borderWidth: 1,
        borderColor: waiting ? mixColor(theme.colors.warn, theme.colors.sf, 0.45) : theme.colors.line,
        backgroundColor: waiting ? mixColor(theme.colors.warn, theme.colors.sf, 0.08) : theme.colors.sf,
        gap: 8,
      }}
    >
      {children}
    </View>
  );
}

/**
 * A card's or a row's own button, drawn as small as the mockup's (30pt, 13.5px words); the finger still gets 44pt.
 * `primary` is the dark one.
 */
export function SmallButton({
  label,
  onPress,
  primary = false,
  busy = false,
  disabled = false,
  icon: Icon,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  busy?: boolean;
  disabled?: boolean;
  icon?: LucideIcon;
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  const color = primary ? theme.colors.btnfg : theme.colors.ink;
  return (
    <Touchable
      onPress={onPress}
      disabled={busy || disabled}
      feedback={primary ? 'fade' : 'wash'}
      ringRadius={10}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: busy || disabled, busy }}
      hitSlop={{ top: 7, bottom: 7 }}
      style={{
        minHeight: 30,
        paddingHorizontal: 12,
        borderRadius: 10,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        backgroundColor: primary ? theme.colors.btn : 'transparent',
        borderWidth: primary ? 0 : 1,
        borderColor: theme.colors.line2,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      {busy ? (
        <ActivityIndicator size="small" color={color} />
      ) : (
        <>
          {Icon ? <Icon size={14} color={color} strokeWidth={1.9} /> : null}
          <Text size={13.5} weight={primary ? 600 : 500} color={color} numberOfLines={1}>
            {label}
          </Text>
        </>
      )}
    </Touchable>
  );
}

/** A small mono label: where a piece of work came from, a change's kind, a setting's source. `filled` for the own one. */
export function Badge({ text, filled = false }: { text: string; filled?: boolean }) {
  const theme = useTheme();
  return (
    <View
      style={{
        paddingVertical: 1,
        paddingHorizontal: 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: filled ? theme.colors.brand : theme.colors.line2,
        backgroundColor: filled ? theme.colors.brand : 'transparent',
        flexShrink: 1,
      }}
    >
      <Text
        size={10}
        weight={500}
        mono
        uppercase
        tracking={0.04}
        color={filled ? theme.colors.btnfg : theme.colors.mut}
        numberOfLines={1}
      >
        {text}
      </Text>
    </View>
  );
}

/** An hour to pick, an hour at a time round the clock, with its − and + each 44pt to press. */
export function HourStepper({
  label,
  hour,
  onChange,
}: {
  label: string;
  hour: number;
  onChange: (h: number) => void;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}>
      <Text size={14.5} color={theme.colors.ink2} style={{ flex: 1 }}>
        {label}
      </Text>
      <SmallButton
        label="−"
        accessibilityLabel={t('codeProjects.queue.earlier', { what: label })}
        onPress={() => onChange(stepHour(hour, -1))}
      />
      <Text
        size={15}
        weight={600}
        mono
        accessibilityLabel={`${label} ${hourLabel(hour)}`}
        style={{ width: 52, textAlign: 'center' }}
      >
        {hourLabel(hour)}
      </Text>
      <SmallButton
        label="+"
        accessibilityLabel={t('codeProjects.queue.later', { what: label })}
        onPress={() => onChange(stepHour(hour, 1))}
      />
    </View>
  );
}

/** A switch with its words, 44pt tall. */
export function SwitchRow({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  value: boolean;
  onChange: (on: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text size={14.5} color={theme.colors.ink}>
          {label}
        </Text>
        {hint ? (
          <Text size={12.5} lh={1.35} color={theme.colors.mut}>
            {hint}
          </Text>
        ) : null}
      </View>
      <Switch
        style={{ minHeight: 44 }}
        value={value}
        onValueChange={onChange}
        accessibilityLabel={label}
        {...(hint ? { accessibilityHint: hint } : {})}
        accessibilityRole="switch"
        {...switchColors(theme, value)}
      />
    </View>
  );
}

/** A box to tick, with its words and a line under them; the whole row is the target, 44pt tall. */
export function CheckRow({
  label,
  sub,
  checked,
  disabled = false,
  onPress,
}: {
  label: string;
  sub?: string | null;
  checked: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const Icon = checked ? SquareCheck : Square;
  return (
    <Touchable
      onPress={onPress}
      disabled={disabled}
      feedback="wash"
      ringRadius={10}
      accessibilityRole="checkbox"
      accessibilityLabel={sub ? `${label}, ${sub}` : label}
      accessibilityState={{ checked, disabled }}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minHeight: 44,
        paddingVertical: 6,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Icon size={18} color={checked ? theme.colors.brand : theme.colors.mut} strokeWidth={1.9} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={14} color={theme.colors.ink} numberOfLines={2}>
          {label}
        </Text>
        {sub ? (
          <Text size={12.5} lh={1.35} color={theme.colors.mut} numberOfLines={1}>
            {sub}
          </Text>
        ) : null}
      </View>
    </Touchable>
  );
}
