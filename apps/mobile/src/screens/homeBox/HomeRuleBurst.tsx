/**
 * A rule's burst on the phone (Home API 2.37, `RuleRow.burst`; the words and what they say in
 * `@whombat/client/home-box`'s `homeRuleBurstView`): one run of a part of the rule could send more commands at once
 * than routines may, so the Home box refuses that run before its first command and won't switch the rule on. Under the
 * rule's row a note in the rule's amber says which part, how many, the limit and its window, what it means now and what
 * to do, with Edit to fix for those who can; on the rule's page a card says the same with the repair's steps. The
 * switch can't go on meanwhile (`HomeRuleSwitch`'s `held`); it says why and still goes off. Nothing here paces, changes
 * or switches anything by itself: the person edits, reviews and saves the repair as any change. Colours only from the
 * theme; the text grows with the phone's text size.
 */
import { type HomeRuleBurstView, homeRuleBurstWords } from '@whombat/client/home-box';
import { View } from 'react-native';
import { homeFill } from '../../data/homeSection';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Pencil, TriangleAlert } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { warnWash } from './controls';
import { HomeCard, HomeCardHead } from './parts';

/** Edit to fix: 44 tall, filled on the page, quiet under a row. */
function EditToFix({
  view,
  name,
  locale,
  primary,
  onPress,
}: {
  view: HomeRuleBurstView;
  name: string;
  locale: string | null | undefined;
  primary: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const w = homeRuleBurstWords(locale);
  if (view.repair !== 'edit') return null;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={homeFill(w.editSpoken, { name })}
      feedback={primary ? 'fade' : 'wash'}
      ringRadius={10}
      onPress={onPress}
      testID="home-rule-burst-edit"
      style={{
        minHeight: 44,
        borderRadius: 10,
        paddingHorizontal: primary ? 14 : 8,
        marginLeft: primary ? 0 : -8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        alignSelf: primary ? 'stretch' : 'flex-start',
        gap: 7,
        backgroundColor: primary ? theme.colors.btn : 'transparent',
      }}
    >
      <Pencil size={16} color={primary ? theme.colors.btnfg : theme.colors.ink2} strokeWidth={1.9} />
      <Text size={primary ? 14 : 13.5} weight={600} color={primary ? theme.colors.btnfg : theme.colors.ink2}>
        {w.edit}
      </Text>
    </Touchable>
  );
}

/**
 * The note under a rule's row, read whole by a screen reader: the heading, what is over, what it means now and what to
 * do; Edit to fix under it where the reader can change this rule here (`onEdit`).
 */
export function HomeRuleBurstNote({
  view,
  name,
  locale,
  onEdit,
}: {
  view: HomeRuleBurstView;
  name: string;
  locale: string | null | undefined;
  onEdit?: (() => void) | null;
}) {
  const theme = useTheme();
  return (
    <View
      testID="home-rule-burst"
      style={{
        borderRadius: 10,
        backgroundColor: warnWash(theme).bg,
        paddingVertical: 8,
        paddingHorizontal: 11,
      }}
    >
      <View
        accessible
        accessibilityLabel={view.spoken}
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
            {[view.over, view.effect, view.repairLine, view.offStill].filter(Boolean).join(' ')}
          </Text>
        </View>
      </View>
      {onEdit ? (
        <View style={{ marginTop: 4, paddingLeft: 23 }}>
          <EditToFix view={view} name={name} locale={locale} primary={false} onPress={onEdit} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * The card on a rule's page: what is over and what it means now, then the repair's steps and Edit to fix for those who
 * can make it here, or the one thing they can do instead.
 */
export function HomeRuleBurstCard({
  view,
  name,
  locale,
  onEdit,
}: {
  view: HomeRuleBurstView;
  name: string;
  locale: string | null | undefined;
  onEdit?: (() => void) | null;
}) {
  const theme = useTheme();
  const line = (text: string, muted = false) => (
    <Text size={14} lh={1.5} color={muted ? theme.colors.mut : theme.colors.ink2}>
      {text}
    </Text>
  );
  return (
    <HomeCard>
      <View testID="home-rule-burst-card">
        <HomeCardHead icon={TriangleAlert} warn title={view.title} sub={`“${view.partName}”`} />
        <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 10 }}>
          {line(view.over)}
          {line(view.offStill ? `${view.effect} ${view.offStill}` : view.effect)}
          {view.repairSteps.length ? (
            <View accessibilityRole="list" style={{ gap: 6 }}>
              {view.repairSteps.map((step) => (
                <View key={step} style={{ flexDirection: 'row', gap: 8 }}>
                  <Text size={14} lh={1.5} color={theme.colors.mut} accessibilityElementsHidden>
                    •
                  </Text>
                  <Text size={14} lh={1.5} color={theme.colors.ink2} style={{ flex: 1 }}>
                    {step}
                  </Text>
                </View>
              ))}
            </View>
          ) : (
            line(view.repairLine)
          )}
          {view.repair === 'edit' ? line(view.repairNote, true) : null}
          {onEdit ? <EditToFix view={view} name={name} locale={locale} primary onPress={onEdit} /> : null}
        </View>
      </View>
    </HomeCard>
  );
}
