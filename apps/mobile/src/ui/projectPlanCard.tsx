/**
 * A software project's plan as its card in the chat, on the phone (Whombat docs/decisions/projects.md): the project's
 * start and end, never a second live status (the strip on top of the thread says what is happening now). What it is
 * (“Project · acme/shop”), its title and goal, how many steps and who builds and reviews them, and Open project. Before
 * the person's Go ahead it lists the steps to read first and says it waits for them; once it ended, how it ended.
 * Open project is 44pt (iOS) / 48dp (Android).
 */
import { type ProjectPlanCardView, projectPlanWords } from '@whombat/client';
import { Platform, View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from './primitives';
import { StateMark } from './projectCard';

export function ProjectPlanCard({ view, onOpen }: { view: ProjectPlanCardView; onOpen?: () => void }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const w = projectPlanWords(rawLocale);
  const waits = view.roadmap !== null;
  const ended = view.outcome !== null;
  const spoken = [view.kind, view.title, view.goal, waits ? view.state : null, view.outcome, view.meta]
    .filter(Boolean)
    .join('. ');
  return (
    <View
      testID="project-plan-card"
      style={{
        alignSelf: 'stretch',
        gap: 6,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
        paddingVertical: 12,
        paddingHorizontal: 14,
      }}
    >
      <View accessible accessibilityLabel={spoken} style={{ gap: 6 }}>
        <Text
          size={11}
          weight={500}
          mono
          tracking={0.06}
          uppercase
          color={theme.colors.mut}
          numberOfLines={1}
        >
          {view.kind}
        </Text>
        <Text size={16} weight={700} lh={1.25} numberOfLines={2}>
          {view.title}
        </Text>
        {view.goal ? (
          <Text size={13.5} lh={1.42} color={theme.colors.ink2} numberOfLines={2}>
            {view.goal}
          </Text>
        ) : null}
        {waits ? (
          // Before the work: it waits for the person's Go ahead (or is still being planned).
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 2 }}>
            <StateMark tone={view.tone} />
            <Text
              size={13}
              weight={500}
              color={view.tone === 'warn' ? theme.colors.warnText : theme.colors.mut}
              testID="project-plan-state"
            >
              {view.state}
            </Text>
          </View>
        ) : null}
        {view.roadmap?.length ? (
          <View testID="project-plan-roadmap" style={{ gap: 6, paddingTop: 4 }}>
            {view.roadmap.map((s) => (
              <View key={s.n} style={{ flexDirection: 'row', gap: 8 }}>
                <Text
                  size={12.5}
                  weight={600}
                  mono
                  color={theme.colors.mut}
                  style={{ minWidth: 16, paddingTop: 1 }}
                >
                  {String(s.n)}
                </Text>
                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                  <Text size={14} weight={500} lh={1.3}>
                    {s.title}
                  </Text>
                  {s.who ? (
                    <Text size={12} lh={1.35} color={theme.colors.mut}>
                      {s.who}
                    </Text>
                  ) : null}
                </View>
              </View>
            ))}
          </View>
        ) : null}
        {ended ? (
          <Text size={13.5} weight={500} color={theme.colors.ink2} testID="project-plan-outcome">
            {view.outcome}
          </Text>
        ) : null}
        {view.meta ? (
          <Text size={12} mono lh={1.4} color={theme.colors.mut}>
            {view.meta}
          </Text>
        ) : null}
      </View>
      {onOpen ? (
        <Button
          label={w.open}
          onPress={onOpen}
          accessibilityLabel={`${w.open}: ${view.title}`}
          // Android's 48dp target, iOS's 44pt.
          style={{ marginTop: 6, minHeight: Platform.OS === 'android' ? 48 : 44 }}
        />
      ) : null}
    </View>
  );
}
