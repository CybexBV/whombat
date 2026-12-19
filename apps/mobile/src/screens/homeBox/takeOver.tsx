/**
 * What Take over anyway asks first on the phone, from Home API 2.14 (docs/decisions/home.md): the Home box refuses a
 * switch on before a rule's check is done, or while a hold keeps it back on a Home box that no longer reads Home
 * Assistant (`check_needed`); the owner is asked, and the ask says why it waits. And a rule the app can't change. Words
 * and views are `@whombat/client/home-box`'s; colours only from the theme.
 *
 * From 2.46 a Take over Home Assistant didn't confirm stays off for the owner: the rule's note says why and what to
 * check in Home Assistant first, and only the owner may take it over anyway, after its own ask. That yes is apart from
 * the check's: each is asked for (`useHomeRuleSwitch`), and the review still shows what it sends.
 */
import {
  type HomeRuleLockView,
  type HomeViewOptions,
  homeTakeOverAsk,
  homeTakeOverOwnerOnly,
} from '@whombat/client/home-box';
import { type HomeAppApi, homeMoveAiSpoken } from '@whombat/client/home-box-app';
import {
  type HomeRuleOwnershipDoubt,
  type HomeRuleOwnershipNeeded,
  type HomeRuleSwitching,
  homeOwnershipAsk,
  homeOwnershipOwnerOnly,
  homeRuleOwnershipView,
  useHomeMoveAiHolding,
} from '@whombat/client/home-box-app/react';
import { useEffect, useRef } from 'react';
import { Alert, View } from 'react-native';
import { toasts } from '../../data/toast';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Lock, TriangleAlert } from '../../ui/icons';
import { whenSheetDown } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import { warnWash } from './controls';
import type { RuleRow } from './rulesTypes';

type Row = RuleRow;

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
 * What Take over anyway asks first when Home Assistant may still run the rule (2.46); yes goes on to the check's own ask
 * when one waits, and then to the review.
 */
export function askOwnershipAnyway(
  need: HomeRuleOwnershipNeeded,
  switching: Pick<HomeRuleSwitching, 'set' | 'clearOwnershipNeeded'>,
  o: HomeViewOptions,
) {
  const ask = homeOwnershipAsk(need, o);
  Alert.alert(
    ask.title,
    ask.text,
    [
      { text: ask.keep, style: 'cancel', onPress: switching.clearOwnershipNeeded },
      {
        text: ask.anyway,
        onPress: () => {
          void switching.set(need.asked, true, { check: need.check, ownership: true });
          switching.clearOwnershipNeeded();
        },
      },
    ],
    { cancelable: true, onDismiss: switching.clearOwnershipNeeded },
  );
}

/**
 * A switch on refused until the rule's check is done (`check_needed`), or on a Home box without checks while a hold
 * keeps it back: the owner is asked whether to take it over anyway; anyone else hears that only the owner can. From
 * 2.46 the same goes for a Take over anyway while Home Assistant may still run the rule (`ownershipNeeded`).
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
  // An ask that follows another's yes waits for that one to go, which iOS needs too.
  const chained = useRef(false);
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
      const then: Pick<HomeRuleSwitching, 'set'> = {
        set: (...a) => {
          chained.current = true;
          return s.set(...a);
        },
      };
      askTakeOverAnyway(group, then, { ...opts, holding: held }, s.clearCheckNeeded);
    };
    if (!reviewed.current && !chained.current) return ask();
    reviewed.current = false;
    chained.current = false;
    return whenSheetDown(ask);
  }, [need, ready]);
  const own = switching.ownershipNeeded;
  const saidOwn = useRef(own);
  useEffect(() => {
    if (!own || saidOwn.current === own) return;
    saidOwn.current = own;
    const ask = () => {
      const { switching: s, role: who, o: opts } = latest.current;
      if (who !== 'owner') {
        toasts.show(homeOwnershipOwnerOnly(opts));
        s.clearOwnershipNeeded();
        return;
      }
      askOwnershipAnyway(
        own,
        {
          set: (...a) => {
            chained.current = true;
            return s.set(...a);
          },
          clearOwnershipNeeded: s.clearOwnershipNeeded,
        },
        opts,
      );
    };
    if (!chained.current) return ask();
    chained.current = false;
    return whenSheetDown(ask);
  }, [own]);
}

/**
 * The note of a rule whose Take over Home paused (2.46), read whole by a screen reader: why Home didn't take it over,
 * what to check in Home Assistant first and what next; Take over anyway under it for the owner, which asks first.
 */
export function HomeOwnershipNote({
  doubt,
  role,
  may,
  o,
  onAnyway,
}: {
  doubt: HomeRuleOwnershipDoubt;
  role: string | null | undefined;
  /** Owners and admins switch: they hear what to do next. */
  may: boolean;
  o: HomeViewOptions;
  onAnyway: () => void;
}) {
  const theme = useTheme();
  const view = homeRuleOwnershipView(doubt, role, o);
  const text = may ? `${view.text} ${view.next}` : view.text;
  return (
    <View
      testID="home-rule-ownership"
      style={{
        borderRadius: 10,
        backgroundColor: warnWash(theme).bg,
        paddingVertical: 8,
        paddingHorizontal: 11,
      }}
    >
      <View
        accessible
        accessibilityLabel={`${view.title}. ${text}`}
        style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}
      >
        <View style={{ marginTop: 1 }}>
          <TriangleAlert size={15} color={theme.colors.warnText} strokeWidth={1.75} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text size={13} weight={700} lh={1.45}>
            {view.title}
          </Text>
          <Text size={13} lh={1.45} color={theme.colors.ink2}>
            {text}
          </Text>
        </View>
      </View>
      {may && view.anyway ? (
        <View style={{ marginTop: 4, paddingLeft: 23 }}>
          <Touchable
            accessibilityRole="button"
            feedback="wash"
            ringRadius={10}
            accessibilityLabel={view.anyway}
            onPress={onAnyway}
            testID="home-rule-ownership-anyway"
            style={{
              minHeight: 44,
              borderRadius: 10,
              paddingHorizontal: 8,
              marginLeft: -8,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              alignSelf: 'flex-start',
            }}
          >
            <Text size={13.5} weight={600} color={theme.colors.ink2}>
              {view.anyway}
            </Text>
          </Touchable>
        </View>
      ) : null}
    </View>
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
