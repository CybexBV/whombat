/**
 * Help with the step a person is at (`connectorStage.tsx`): Home's own questions and their answers as a short
 * conversation, with what goes with an answer: a page of the maker, something to copy, the way back to the address
 * field. A question of the person's own goes to their assistant on the website, so the last line says that and opens
 * nothing by itself.
 */
import { connectorPageWords, type StoryQuestion } from '@whombat/client/home-box-app';
import type { ConnectorHelpHook } from '@whombat/client/home-box-app/react';
import { useEffect, useRef } from 'react';
import { AccessibilityInfo, Platform, type ScrollView, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ExternalLink } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Sheet, SheetScrollView, useAfterSheet } from '../ui/sheet';
import { useReducedMotion } from '../ui/useReducedMotion';
import { CopyText, MakerLink, QuestionPill } from './connectorActions';
import { QuietButton } from './connectorLook';
import type { Stage } from './connectorStage';
import type { useHomeAsk } from './HomeQuestion';
import { HomeWebHandoffSheet } from './HomeQuestionHandoff';

export function ConnectorHelpSheet({
  help,
  stage,
  ask,
}: {
  help: ConnectorHelpHook<StoryQuestion>;
  stage: Stage;
  ask: ReturnType<typeof useHomeAsk>;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const after = useAfterSheet();
  const still = useReducedMotion();
  const list = useRef<ScrollView>(null);
  const asked = new Set(help.log.filter((line) => line.by === 'person').map((line) => line.text));
  const left = help.answers.filter((one) => !asked.has(one.q));
  const last = help.log.at(-1);
  const said = last?.by === 'home' ? `${last.id}|${last.text}` : null;
  // TalkBack hears the answer from its live region. VoiceOver has none.
  useEffect(() => {
    if (said && Platform.OS === 'ios')
      AccessibilityInfo.announceForAccessibility(said.slice(said.indexOf('|') + 1));
  }, [said]);
  const leave = (then: () => void) => {
    help.close();
    after.later(then);
  };
  return (
    <>
      <Sheet
        visible={help.isOpen}
        onClose={help.close}
        onDismissed={after.onDismissed}
        label={help.title}
        title={help.title}
        closeLabel={help.w.close}
      >
        <SheetScrollView
          ref={list}
          onContentSizeChange={() => {
            if (help.log.length > 2) list.current?.scrollToEnd({ animated: !still });
          }}
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 24, gap: 14 }}
        >
          {help.log.map((line) =>
            line.by === 'person' ? (
              <View
                key={line.id}
                style={{
                  alignSelf: 'flex-end',
                  maxWidth: '88%',
                  paddingVertical: 9,
                  paddingHorizontal: 13,
                  borderRadius: 16,
                  borderBottomRightRadius: 4,
                  backgroundColor: theme.colors.sel,
                }}
              >
                <Text size={15} lh={1.4}>
                  {line.text}
                </Text>
              </View>
            ) : (
              <View key={line.id} style={{ gap: 10, alignItems: 'flex-start' }} testID="connector-answer">
                <Text size={15} lh={1.5} color={theme.colors.ink2} accessibilityLiveRegion="polite">
                  {line.text}
                </Text>
                {line.action?.copy ? <CopyText text={line.action.copy} /> : null}
                <MakerLink link={line.action?.link ?? null} address={stage.address.current} />
                {line.action?.toAddress && stage.toAddress.current ? (
                  <Button
                    variant="secondary"
                    label={connectorPageWords(rawLocale).button.fillIn}
                    onPress={() => leave(() => stage.toAddress.current?.())}
                    style={{ paddingHorizontal: 16 }}
                  />
                ) : null}
              </View>
            ),
          )}
          {left.length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {left.map((one) => (
                <QuestionPill key={one.q} label={one.q} onPress={one.ask} />
              ))}
            </View>
          ) : null}
          {ask ? (
            <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 8 }}>
              <QuietButton
                icon={ExternalLink}
                label={t('homeConnect.askWeb')}
                hint={t('homeConnect.askWebHint')}
                onPress={() => leave(ask.web.start)}
              />
              <Text size={13.5} lh={1.45} color={theme.colors.mut}>
                {t('homeConnect.askWebHint')}
              </Text>
            </View>
          ) : null}
          <Button variant="secondary" label={help.w.close} onPress={help.close} />
        </SheetScrollView>
      </Sheet>
      {ask ? <HomeWebHandoffSheet web={ask.web} /> : null}
    </>
  );
}
