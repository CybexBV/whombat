/**
 * Start something on a project's page (docs/decisions/projects.md): `/code`'s sheet with the project chosen already,
 * under the assistant's three starts — talk through an idea, give it a job, plan something big — each of which opens
 * the project chat with its first words in the box. A prompt run from here goes into the project chat, where the
 * assistant runs it; nearby code starts off each time, and a project without a repository has no Merge.
 */
import type { CodeProjectRef, UsePromptResponse } from '@whombat/core';
import { View } from 'react-native';
import type { CodeStart } from '../../data/codeProjects';
import { usePrompts } from '../../data/usePrompts';
import { useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Touchable } from '../../ui/Touchable';
import { CodeJobSheet } from '../CodeJobSheet';

const STARTS = ['idea', 'job', 'big'] as const satisfies readonly CodeStart[];

export function StartSomethingSheet({
  visible,
  opening,
  project,
  conversationId,
  assistant,
  onClose,
  onStart,
  onUsed,
}: {
  visible: boolean;
  /** A new number each time it opens, so it starts fresh. */
  opening: number;
  project: CodeProjectRef;
  /** The project chat's conversation, where what starts here goes. */
  conversationId: string;
  assistant: string;
  onClose: () => void;
  onStart: (start: (typeof STARTS)[number]) => void;
  onUsed: (used: UsePromptResponse) => void;
}) {
  const { t } = useMobileT();
  const prompts = usePrompts(visible).prompts ?? [];
  return (
    <CodeJobSheet
      visible={visible}
      opening={opening}
      prompts={prompts}
      conversationId={conversationId}
      threadRootId={null}
      t3ProjectId={project.t3ProjectId}
      heading={{
        title: t('codeProjects.start.title'),
        subtitle: t('codeProjects.start.subtitle', { project: project.name, assistant }),
      }}
      starts={<Starts assistant={assistant} onStart={onStart} />}
      hasRepo={project.repo !== null}
      nearbyOff
      onClose={onClose}
      onUsed={onUsed}
    />
  );
}

/** The assistant's three starts, each a card that says WITH NEO over its title and what happens. */
function Starts({
  assistant,
  onStart,
}: {
  assistant: string;
  onStart: (start: (typeof STARTS)[number]) => void;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  const kicker = t('codeProjects.start.with', { assistant });
  return (
    <View style={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: 8, gap: 8 }}>
      {STARTS.map((start) => {
        const title = t(`codeProjects.start.${start}.title`, { assistant });
        const line = t(`codeProjects.start.${start}.line`, { assistant });
        return (
          <Touchable
            key={start}
            testID={`code-start-${start}`}
            onPress={() => onStart(start)}
            feedback="wash"
            ringRadius={12}
            accessibilityRole="button"
            accessibilityLabel={`${kicker}: ${title}. ${line}`}
            style={{
              minHeight: 44,
              gap: 4,
              paddingVertical: 12,
              paddingHorizontal: 14,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: theme.colors.line,
              backgroundColor: theme.colors.sf,
            }}
          >
            <Text size={10.5} weight={500} mono uppercase tracking={0.05} color={theme.colors.brand}>
              {kicker}
            </Text>
            <Text size={14.5} weight={600}>
              {title}
            </Text>
            <Text size={12.5} lh={1.4} color={theme.colors.mut}>
              {line}
            </Text>
          </Touchable>
        );
      })}
    </View>
  );
}
