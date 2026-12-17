/**
 * Take over with each rule's check on the phone, from Home API 2.14 (docs/decisions/home.md; the iPhone pictures in
 * docs/design-handoff/home-dashboards/, `takeover-app`, `anyway-app` and `rule-app`): the meter, each rule with its
 * chips and the last time it differed, rules from one Home Assistant automation that take over together, what Take over
 * anyway asks first (the owner's alone), and a rule the app can't change. A Home box that no longer reads Home
 * Assistant checks nothing: it refuses a take over only while a hold keeps the rule back, and the ask says which. Words
 * and views are `@whombat/client/home-box`'s; colours only from the theme.
 */
import {
  type HomeRuleCheckChip,
  type HomeRuleLockView,
  type HomeTakeOverEntry,
  type HomeTakeOverRow,
  type HomeTakeOverView,
  type HomeViewOptions,
  homeRuleCheckView,
  homeTakeOverAsk,
  homeTakeOverOwnerOnly,
} from '@whombat/client/home-box';
import { type HomeAppApi, homeMoveAiSpoken } from '@whombat/client/home-box-app';
import {
  type HomeRuleSwitching,
  useHomeMoveAiHolding,
  useHomeRuleCheck,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useRef } from 'react';
import { Alert, View } from 'react-native';
import { toasts } from '../../data/toast';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import { Check, Clock, Info, Layers, Lock, type LucideIcon, TriangleAlert } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { whenSheetDown } from '../../ui/sheet';
import { HomeCard, HomeCardHead } from './parts';

type Row = HomeTakeOverRow['rule'];

const CHIP_ICONS: Record<HomeRuleCheckChip['icon'], LucideIcon> = {
  check: Check,
  alert: TriangleAlert,
  clock: Clock,
  info: Info,
};

const SECTION_ICONS = { ready: Check, checking: Clock, cant: Info } as const;

/** What Take over anyway asks first; Take over anyway takes the rule (and its group) over at once. */
export function askTakeOverAnyway(
  rows: readonly Row[],
  switching: Pick<HomeRuleSwitching, 'set'>,
  o: HomeViewOptions & { holding?: ReadonlySet<string> | null },
  onKeep?: () => void,
) {
  const ask = homeTakeOverAsk(rows, o);
  const first = rows[0]?.rule;
  Alert.alert(ask.title, ask.text, [
    { text: ask.keep, style: 'cancel', ...(onKeep && { onPress: onKeep }) },
    {
      text: ask.anyway,
      onPress: () => {
        // Switched before the ask is forgotten, so a switch held back only for its check keeps what was reviewed.
        if (first) void switching.set(first, true, true);
        onKeep?.();
      },
    },
  ]);
}

/**
 * A switch on refused until the rule's check is done (`check_needed`), or on a Home box without checks while a hold
 * keeps it back: the owner is asked whether to take it over anyway; anyone else hears that only the owner can.
 */
export function useHomeCheckNeeded(
  switching: HomeRuleSwitching,
  all: readonly Row[] | undefined,
  rules: { role: string | null; app: HomeAppApi; minor: number } | null | undefined,
  o: HomeViewOptions,
) {
  const need = switching.checkNeeded;
  const asked = need ? all?.find((r) => r.rule === need.asked) : undefined;
  // Without a check the rule waits on a hold: the AI move's suggestion for it says which.
  const holding = useHomeMoveAiHolding(
    rules?.app ?? null,
    !!asked && !asked.check && rules?.role === 'owner' && homeMoveAiSpoken({ major: 2, minor: rules.minor }),
  );
  const said = useRef(need);
  const latest = useRef({ switching, all, role: rules?.role, o, holding });
  latest.current = { switching, all, role: rules?.role, o, holding };
  // The owner's ask waits for the suggestions while they are read, so it says why the rule waits.
  const ready = holding !== null;
  // A switch refused from its review (2.28): the ask waits for the review's sheet to go down, which iOS needs.
  const reviewed = useRef(false);
  if (switching.review) reviewed.current = true;
  useEffect(() => {
    if (!need || said.current === need || !ready) return;
    said.current = need;
    const ask = () => {
      const { switching: s, all: rows, role: who, o: opts, holding: held } = latest.current;
      const row = rows?.find((r) => r.rule === need.asked);
      if (who !== 'owner') {
        toasts.show(homeTakeOverOwnerOnly(row, opts));
        s.clearCheckNeeded();
        return;
      }
      if (!row) return s.clearCheckNeeded();
      const group = row.group ? (rows ?? []).filter((r) => r.group === row.group) : [row];
      askTakeOverAnyway(group, s, { ...opts, holding: held }, s.clearCheckNeeded);
    };
    if (!reviewed.current) return ask();
    reviewed.current = false;
    return whenSheetDown(ask);
  }, [need, ready]);
}

function CheckChip({ chip }: { chip: HomeRuleCheckChip }) {
  const theme = useTheme();
  const Icon = CHIP_ICONS[chip.icon];
  const color =
    chip.tone === 'ok'
      ? theme.colors.okText
      : chip.tone === 'warn'
        ? theme.colors.warnText
        : theme.colors.ink2;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minHeight: 24,
        paddingHorizontal: 9,
        borderRadius: 999,
        backgroundColor:
          chip.tone === 'ok'
            ? tint(theme.colors.ok, 0.1)
            : chip.tone === 'warn'
              ? tint(theme.colors.warn, 0.11)
              : theme.colors.sf2,
      }}
    >
      <Icon size={13} color={color} strokeWidth={2} />
      <Text size={12.5} weight={chip.tone === 'plain' ? 500 : 600} color={color}>
        {chip.label}
      </Text>
    </View>
  );
}

/** The meter over the list: a part per check state, by count, with its key and the rule that makes one ready. */
function Summary({ view }: { view: HomeTakeOverView }) {
  const theme = useTheme();
  const fill = {
    ready: theme.colors.ok,
    waiting: theme.colors.line2,
    different: theme.colors.warn,
    cant: theme.colors.sf2,
  } as const;
  return (
    <HomeCard>
      <View style={{ paddingVertical: 16, paddingHorizontal: 16, gap: 12 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 6 }}>
          {view.meter.parts.map((p) => (
            <View key={p.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor: fill[p.key],
                  borderWidth: p.key === 'cant' ? 1 : 0,
                  borderColor: theme.colors.ink2,
                }}
              />
              <Text size={13.5} color={theme.colors.ink2}>
                {`${p.label} ${p.count}`}
              </Text>
            </View>
          ))}
        </View>
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={view.meter.label}
          style={{ flexDirection: 'row', gap: 3, height: 8, borderRadius: 999, overflow: 'hidden' }}
        >
          {view.meter.parts
            .filter((p) => p.count > 0)
            .map((p) => (
              <View
                key={p.key}
                style={{
                  flex: p.count,
                  borderRadius: 999,
                  backgroundColor: fill[p.key],
                  borderWidth: p.key === 'cant' ? 1 : 0,
                  borderColor: theme.colors.line2,
                }}
              />
            ))}
        </View>
        <Text size={13.5} lh={1.5} color={theme.colors.mut}>
          {view.rule}
        </Text>
      </View>
    </HomeCard>
  );
}

/** A rule waiting to take over: Home Assistant's automation, Home's version, its check. */
function CheckRow({
  row,
  first,
  inGroup,
  o,
  app,
  homeVersion,
  onOpen,
  children,
}: {
  row: HomeTakeOverRow;
  first: boolean;
  inGroup: boolean;
  o: HomeViewOptions;
  app: Parameters<typeof useHomeRuleCheck>[0];
  homeVersion: string;
  onOpen: (rule: Row) => void;
  children?: ReactNode;
}) {
  const theme = useTheme();
  const detail = useHomeRuleCheck(app, row.rule.rule, row.check.differed > 0);
  const v = homeRuleCheckView(row.check, { ...o, comparisons: detail.data?.comparisons ?? null });
  return (
    <View
      testID={`home-takeover-rule-${row.rule.rule}`}
      style={{
        paddingVertical: 14,
        paddingHorizontal: inGroup ? 14 : 16,
        gap: 9,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ gap: 1 }}>
        <Text size={14.5} weight={600}>
          {inGroup ? row.rule.name : row.ha}
        </Text>
        <Text size={12} mono color={theme.colors.mut}>
          {row.entities}
        </Text>
        <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ marginTop: 5 }}>
          {`${homeVersion} `}
          {inGroup ? null : (
            <Text
              size={13.5}
              lh={1.45}
              weight={600}
              accessibilityRole="link"
              onPress={() => onOpen(row.rule)}
            >
              {`${row.rule.name}.`}
            </Text>
          )}
          {` ${row.rule.says}`}
        </Text>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        {v.chips.map((chip) => (
          <CheckChip key={chip.label} chip={chip} />
        ))}
        {v.needs ? (
          <Text size={12.5} color={theme.colors.mut}>
            {v.needs}
          </Text>
        ) : null}
      </View>
      {v.since ? (
        <Text size={12.5} color={theme.colors.mut}>
          {v.since}
        </Text>
      ) : null}
      {v.last ? (
        <View
          accessible
          style={{ gap: 3, padding: 12, borderRadius: 10, backgroundColor: tint(theme.colors.warn, 0.11) }}
        >
          <Text size={11} weight={500} mono uppercase tracking={0.04} color={theme.colors.warnText}>
            {v.last.when}
          </Text>
          <Text size={13} color={theme.colors.mut}>
            {v.wouldHave}
          </Text>
          <Text size={13} lh={1.45} color={theme.colors.ink2}>
            {v.last.home}
          </Text>
          <Text size={13} color={theme.colors.mut}>
            {v.haDid}
          </Text>
          <Text size={13} lh={1.45} color={theme.colors.ink2}>
            {v.last.ha}
          </Text>
        </View>
      ) : null}
      {children}
    </View>
  );
}

/** An entry's button: Take over (ready), the owner's Take over anyway, or an admin's line why not. */
function Act({
  entry,
  switching,
  o,
}: {
  entry: HomeTakeOverEntry;
  switching: HomeRuleSwitching;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const rows = entry.type === 'one' ? [entry.row] : entry.rows;
  const pending = rows.some((row) => switching.pending.has(row.rule.rule));
  if (entry.ownerOnly)
    return (
      <Text size={12.5} lh={1.4} color={theme.colors.mut}>
        {entry.ownerOnly}
      </Text>
    );
  const action = entry.action;
  if (!action) return null;
  return (
    <Button
      label={action.label}
      variant={action.anyway ? 'secondary' : 'primary'}
      busy={pending}
      disabled={pending}
      onPress={() =>
        action.anyway
          ? askTakeOverAnyway(
              rows.map((row) => row.rule),
              switching,
              o,
            )
          : void switching.set(rows[0]?.rule.rule ?? '', true)
      }
    />
  );
}

/** The meter and the three sections of rules waiting to take over. */
export function HomeTakeOverChecks({
  view,
  switching,
  o,
  app,
  onOpen,
}: {
  view: HomeTakeOverView;
  switching: HomeRuleSwitching;
  o: HomeViewOptions;
  app: Parameters<typeof useHomeRuleCheck>[0];
  onOpen: (rule: Row) => void;
}) {
  const theme = useTheme();
  return (
    <>
      <Summary view={view} />
      {view.sections.map((sec) => (
        <HomeCard key={sec.section}>
          <View testID={`home-takeover-section-${sec.section}`}>
            <HomeCardHead icon={SECTION_ICONS[sec.section]} title={sec.title} sub={sec.sub} />
            {sec.entries.map((entry, i) =>
              entry.type === 'one' ? (
                <CheckRow
                  key={entry.key}
                  row={entry.row}
                  first={i === 0}
                  inGroup={false}
                  o={o}
                  app={app}
                  homeVersion={view.homeVersion}
                  onOpen={onOpen}
                >
                  <Act entry={entry} switching={switching} o={o} />
                </CheckRow>
              ) : (
                <View
                  key={entry.key}
                  testID={`home-takeover-group-${entry.key}`}
                  style={{
                    marginHorizontal: 12,
                    marginVertical: 10,
                    borderWidth: 1,
                    borderColor: theme.colors.line2,
                    borderRadius: 14,
                    overflow: 'hidden',
                  }}
                >
                  <View
                    style={{
                      flexDirection: 'row',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: 10,
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                      backgroundColor: theme.colors.sf2,
                    }}
                  >
                    <Layers size={16} color={theme.colors.ink2} strokeWidth={1.75} />
                    <Text size={13.5} lh={1.4} color={theme.colors.ink2} style={{ flex: 1, minWidth: 160 }}>
                      <Text size={13.5} weight={600}>
                        {entry.name}
                      </Text>
                      {entry.after}
                    </Text>
                    <View style={{ marginLeft: 'auto' }}>
                      <Act entry={entry} switching={switching} o={o} />
                    </View>
                  </View>
                  <Text
                    size={12.5}
                    lh={1.4}
                    color={theme.colors.mut}
                    style={{ paddingHorizontal: 14, paddingTop: 8 }}
                  >
                    {entry.why}
                  </Text>
                  {entry.rows.map((row, j) => (
                    <CheckRow
                      key={row.rule.rule}
                      row={row}
                      first={j === 0}
                      inGroup
                      o={o}
                      app={app}
                      homeVersion={view.homeVersion}
                      onOpen={onOpen}
                    />
                  ))}
                </View>
              ),
            )}
          </View>
        </HomeCard>
      ))}
    </>
  );
}

/** “Can’t be changed here” by the lock, in a rule's line under its title. */
export function HomeRuleLocked({ lock }: { lock: HomeRuleLockView }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} testID="home-rule-locked">
      <Lock size={15} color={theme.colors.mut} strokeWidth={1.75} />
      <Text size={15} color={theme.colors.mut}>
        {lock.locked}
      </Text>
    </View>
  );
}

/** The sentence card's foot for a rule the app can't change: the steps it can't show, and why. */
export function HomeRuleLockFoot({ lock }: { lock: HomeRuleLockView }) {
  const theme = useTheme();
  return (
    <>
      <View
        style={{
          paddingVertical: 10,
          paddingHorizontal: 20,
          borderTopWidth: 1,
          borderTopColor: theme.colors.line,
        }}
      >
        <Text size={14} color={theme.colors.mut}>
          {lock.more}
        </Text>
      </View>
      <View
        accessible
        testID="home-rule-lock"
        style={{
          flexDirection: 'row',
          gap: 12,
          paddingVertical: 14,
          paddingHorizontal: 20,
          borderTopWidth: 1,
          borderTopColor: theme.colors.line,
          backgroundColor: theme.colors.sf2,
        }}
      >
        <Lock size={18} color={theme.colors.ink2} strokeWidth={1.75} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text size={14.5} weight={600}>
            {lock.locked}
          </Text>
          <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
            {lock.text}
          </Text>
        </View>
      </View>
    </>
  );
}
