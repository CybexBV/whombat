/**
 * Start something on a project's page (docs/decisions/projects.md): `/code`'s sheet with the project chosen already,
 * under the assistant's three starts — talk through an idea, give it a job, plan something big — each of which opens
 * the project chat with its first words in the box. A prompt run from here goes into the project chat, where the
 * assistant runs it.
 */
import type { CodeProjectRef, UsePromptResponse } from '@whombat/core';
import { View } from 'react-native';
import type { CodeStart } from '../../data/codeProjects';
import { usePrompts } from '../../data/usePrompts';
import { useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ChevronRight } from '../../ui/icons';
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
      onClose={onClose}
      onUsed={onUsed}
    />
  );
}

/** WITH NEO: the assistant's three starts, each a row of 44pt or more. */
function Starts({
  assistant,
  onStart,
}: {
  assistant: string;
  onStart: (start: (typeof STARTS)[number]) => void;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  return (
    <View style={{ paddingHorizontal: 8, paddingTop: 6, paddingBottom: 4 }}>
      <Text
        size={10.5}
        weight={500}
        mono
        uppercase
        tracking={0.06}
        color={theme.colors.mut}
        accessibilityRole="header"
        style={{ paddingHorizontal: 8, paddingBottom: 4 }}
      >
        {t('codeProjects.start.with', { assistant })}
      </Text>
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
            accessibilityLabel={`${title}. ${line}`}
            style={{
              minHeight: 52,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingVertical: 8,
              paddingHorizontal: 8,
              borderRadius: 12,
            }}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <Text size={15} weight={600}>
                {title}
              </Text>
              <Text size={13} color={theme.colors.mut}>
                {line}
              </Text>
            </View>
            <ChevronRight size={18} color={theme.colors.mut} strokeWidth={1.75} />
          </Touchable>
        );
      })}
    </View>
  );
}
