/**
 * Home → Activity on the phone, for a Home box at Home API 2.13 (docs/design-handoff/home-everywhere/,
 * `?view=activity` at 390 px): what Home decided for each light, blind, thermostat and charger and what replied later,
 * today and earlier on Home's clock, then each routine's decision with its original reason as Home kept it then (never
 * rebuilt from today's rule): private, missing or only partly kept when Home says so. Words come from the shared view.
 */
import { homeDay } from '@whombat/client/home-box';
import {
  type HouseholdEvent,
  type HouseholdLink,
  type HouseholdReason,
  homeHouseholdWords,
  houseHomeNow,
  householdActivityView,
} from '@whombat/client/home-box-app';
import { useHomeRules } from '@whombat/client/home-box-app/react';
import { useMemo } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ChevronRight, CircleAlert } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { type HouseholdBase, useHousehold } from './householdHere';
import {
  HouseholdCard,
  HouseholdMark,
  HouseholdNoticeView,
  HouseholdQuiet,
  HouseholdText,
  HouseholdTop,
} from './householdParts';
import { type HomeRulesHere, useHomeDeviceNames } from './rulesHere';

export function ActivityTab({ base, rules }: { base: HouseholdBase; rules: HomeRulesHere | null }) {
  const w = homeHouseholdWords(base.o.locale);
  const { state, input } = useHousehold(base, { decisions: true });
  const all = useHomeRules(rules?.app ?? null, { enabled: rules !== null });
  const devices = useHomeDeviceNames(rules);
  const ruleNames = useMemo(
    () => new Map((all.data?.rules ?? []).map((r) => [r.rule, r.name] as const)),
    [all.data],
  );
  const view = input ? householdActivityView({ ...input, rules: ruleNames, devices: devices.names }) : null;
  const today = input
    ? homeDay({ ...base.o, now: new Date(houseHomeNow(input.house, input.localNow)) })
    : null;
  const isToday = (e: HouseholdEvent) => homeDay({ ...base.o, now: new Date(e.atMs) }) === today;
  const todays = view?.events.filter(isToday) ?? [];
  const earlier = view?.events.filter((e) => !isToday(e)) ?? [];
  const empty = view && !view.events.length && !view.reasons.length ? w.empty.activity : null;
  return (
    <View style={{ gap: 14 }}>
      <HouseholdTop base={base} state={state} w={w} stamp={null} empty={empty} />
      {view && !empty ? (
        <>
          {todays.length || !earlier.length ? (
            <HouseholdCard title={w.activity.today}>
              {todays.length ? (
                <Events events={todays} onOpen={base.go} />
              ) : (
                <HouseholdQuiet text={w.empty.activity} />
              )}
            </HouseholdCard>
          ) : null}
          {earlier.length ? (
            <HouseholdCard title={w.activity.earlier}>
              <Events events={earlier} onOpen={base.go} />
            </HouseholdCard>
          ) : null}
          <HouseholdCard title={w.activity.reasons}>
            {view.reasons.length ? (
              view.reasons.map((reason, i) => <Reason key={reason.id} reason={reason} first={i === 0} />)
            ) : (
              <HouseholdQuiet text={w.activity.noReasons} />
            )}
          </HouseholdCard>
        </>
      ) : null}
    </View>
  );
}

/** A timeline: each event's round picture, its time, title and lines; one with a room opens it. */
function Events({
  events,
  onOpen,
}: {
  events: readonly HouseholdEvent[];
  onOpen: (to: HouseholdLink) => void;
}) {
  const theme = useTheme();
  return (
    <View style={{ paddingBottom: 4 }}>
      {events.map((e, i) => {
        const to = e.to;
        const body = (
          <>
            <HouseholdMark glyph={e.glyph} tone={e.tone} round />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text size={13} mono lh={1.45} color={theme.colors.mut}>
                {e.time}
              </Text>
              <Text size={17} weight={700} lh={1.3} style={{ marginVertical: 3 }}>
                {e.title}
              </Text>
              {e.lines.map((line) => (
                <Text key={line} size={15} lh={1.5} color={theme.colors.ink2}>
                  {line}
                </Text>
              ))}
            </View>
            {to ? (
              <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                <ChevronRight size={16} color={theme.colors.mut} strokeWidth={1.75} />
              </View>
            ) : null}
          </>
        );
        const style = {
          flexDirection: 'row' as const,
          gap: 14,
          paddingTop: 12,
          paddingBottom: 14,
          borderTopWidth: i === 0 ? 0 : 1,
          borderTopColor: theme.colors.line,
        };
        const spoken = [e.time, e.title, ...e.lines].join(', ');
        return to ? (
          <Touchable
            key={e.id}
            accessibilityRole="button"
            accessibilityLabel={spoken}
            feedback="wash"
            ringRadius={theme.radii.button}
            onPress={() => onOpen(to)}
            style={style}
          >
            {body}
          </Touchable>
        ) : (
          <View key={e.id} accessible accessibilityLabel={spoken} style={style}>
            {body}
          </View>
        );
      })}
    </View>
  );
}

/** A routine's decision: when and which routine, its original reason, the replies that came, and what wasn't kept. */
function Reason({ reason, first }: { reason: HouseholdReason; first: boolean }) {
  const theme = useTheme();
  return (
    <View
      style={{
        paddingTop: 12,
        paddingBottom: 14,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View accessible accessibilityLabel={`${reason.time}, ${reason.title}`}>
        <Text size={13} mono lh={1.45} color={theme.colors.mut}>
          {reason.time}
        </Text>
        <Text size={17} weight={700} lh={1.3} accessibilityRole="header" style={{ marginTop: 3 }}>
          {reason.title}
        </Text>
      </View>
      {reason.evidence ? <HouseholdText text={reason.evidence} top={6} /> : null}
      {reason.replies.map((reply) => (
        <HouseholdText key={reply} text={reply} top={6} />
      ))}
      {reason.notes.map((note) => (
        <View key={note} style={{ marginTop: 12 }}>
          <HouseholdNoticeView icon={CircleAlert} text={note} />
        </View>
      ))}
    </View>
  );
}
