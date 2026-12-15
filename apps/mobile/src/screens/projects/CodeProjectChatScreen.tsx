/**
 * A project's chat with the assistant on the phone (docs/decisions/projects.md): the chat's own screens with the
 * project chat's conversation (`codeProjects.chat`, made on first use). The talk is at its top; each job and idea has
 * a thread of its own, which opens as any thread does. Over the box: How’s it going?, New idea and New job, which put
 * their first words in it; `/` and `+` offer the person's prompts and `/code`, run on this project.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { problemText } from '@whombat/client';
import { useCodeProject, useCodeProjectChat } from '@whombat/client/react';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { WhombatAvatar } from '../../avatars/Avatars';
import { useBurrowBase } from '../../data/BurrowProvider';
import { type CodeStart, startFill } from '../../data/codeProjects';
import { useAgentWords, useTheAgentHere } from '../../data/useAgent';
import { useI18n, useMobileT } from '../../i18n';
import type { RootStackParamList } from '../../navigation/routes';
import { useShowsConversation } from '../../navigation/ViewingReport';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ChatHeader, Screen } from '../../ui/headers';
import { ErrorState, QuietText, SkeletonRows } from '../../ui/primitives';
import { Touchable } from '../../ui/Touchable';
import { ChatView } from '../ChatView';

type Props = NativeStackScreenProps<RootStackParamList, 'CodeProjectChat'>;

/** The chips over the box, and the words each puts in it. */
const CHIPS = [
  { start: 'how', key: 'codeProjects.chat.how' },
  { start: 'idea', key: 'codeProjects.chat.idea' },
  { start: 'job', key: 'codeProjects.chat.job' },
] as const satisfies readonly { start: CodeStart; key: string }[];

export function CodeProjectChatScreen({ navigation, route }: Props) {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  const words = useAgentWords();
  const agent = useTheAgentHere();
  const { codeProjectId, title: titleParam, fill: fillParam, back: backParam } = route.params;
  const page = useCodeProject(slug, codeProjectId);
  const project = page.data?.project ?? null;
  const name = project?.name ?? titleParam ?? t('codeProjects.title');
  const chat = useCodeProjectChat(slug, codeProjectId);
  const known = page.data?.chat.conversationId ?? chat.data?.conversationId ?? null;
  // The chat is made the first time it opens: once the page says it has none, ask for it once.
  const asked = useRef(false);
  const makeChat = chat.mutate;
  useEffect(() => {
    if (known || asked.current || !page.data) return;
    asked.current = true;
    makeChat();
  }, [known, page.data, makeChat]);
  useShowsConversation(known, 'room');
  const [fill, setFill] = useState<{ text: string; seq: number } | null>(() =>
    fillParam ? { text: fillParam, seq: 1 } : null,
  );
  const put = (text: string) => setFill((f) => ({ text, seq: (f?.seq ?? 0) + 1 }));
  const goBack = () =>
    navigation.canGoBack()
      ? navigation.goBack()
      : navigation.navigate('CodeProject', { codeProjectId, title: name });
  const failed = chat.isError || (!!page.error && !page.data);
  return (
    <Screen>
      <ChatHeader
        onBack={goBack}
        backLabel={backParam ?? name}
        avatar={
          agent ? <WhombatAvatar size={30} label={agent.name} /> : <WhombatAvatar size={30} silhouette />
        }
        title={words.Name}
        subtitle={t('codeProjects.chat.subtitle', { project: name })}
        titleLabel={`${words.Name}, ${t('codeProjects.chat.subtitle', { project: name })}`}
      />
      {known ? (
        <ChatView
          conversationId={known}
          authors
          placeholder={t('codeProjects.chat.placeholder')}
          backLabel={name}
          ownRoom
          prompts={{ t3ProjectId: project?.t3ProjectId ?? null }}
          fillText={fill}
          composerTop={() => <Chips onPick={(start) => put(startFill(start, rawLocale))} />}
          renderEmpty={() => (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14 }}>
              {agent ? (
                <WhombatAvatar size={44} label={agent.name} />
              ) : (
                <WhombatAvatar size={44} silhouette />
              )}
              <QuietText>{t('codeProjects.chat.empty', { assistant: words.Name, project: name })}</QuietText>
            </View>
          )}
        />
      ) : failed ? (
        <ErrorState
          text={
            chat.error
              ? problemText(chat.error, t('codeProjects.chat.failed'), rawLocale)
              : t('codeProjects.chat.failed')
          }
          onRetry={() => {
            if (!page.data) void page.refetch();
            else makeChat();
          }}
        />
      ) : (
        <SkeletonRows count={6} avatarSize={24} lines={1} label={t('codeProjects.loading')} />
      )}
    </Screen>
  );
}

/** How’s it going?, New idea, New job: pills over the box, each at least 44pt tall to press. */
function Chips({ onPick }: { onPick: (start: CodeStart) => void }) {
  const theme = useTheme();
  const { t } = useMobileT();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      style={{ flexGrow: 0 }}
      contentContainerStyle={{ gap: 8, paddingHorizontal: 14, paddingTop: 2, paddingBottom: 8 }}
    >
      {CHIPS.map((chip) => (
        <Touchable
          key={chip.start}
          testID={`code-chip-${chip.start}`}
          onPress={() => onPick(chip.start)}
          feedback="wash"
          ringRadius={999}
          accessibilityRole="button"
          hitSlop={{ top: 7, bottom: 7 }}
          style={{
            paddingVertical: 6,
            paddingHorizontal: 12,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: theme.colors.line2,
            backgroundColor: theme.colors.sf,
          }}
        >
          <Text size={13.5}>{t(chip.key)}</Text>
        </Touchable>
      ))}
    </ScrollView>
  );
}
