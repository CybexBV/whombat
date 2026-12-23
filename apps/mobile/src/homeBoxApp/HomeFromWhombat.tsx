/**
 * What a person's own Whombat is already connected to can come along to Home, but not from here: the Home app holds no
 * session with a Whombat, and both boxes are asked in one browser tab. So the phone says it in a line, with the way there.
 */
import { fillWords } from '@whombat/client/home-box-app';
import { View } from 'react-native';
import { useMobileT } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ExternalLink } from '../ui/icons';
import { QuietButton } from './connectorLook';
import { HomeWebHandoffSheet } from './HomeQuestionHandoff';
import type { HomeBoxHere } from './here';
import { useHomeWebHandoff } from './questionHost';

export function HomeFromWhombat({ here, line }: { here: HomeBoxHere; line: string }) {
  const theme = useTheme();
  const { t } = useMobileT();
  const web = useHomeWebHandoff({ box: here.box, home: here.name, page: { kind: 'agent' } });
  const h = web.handoff;
  if (!h) return null;
  const fill = (text: string) => fillWords(text, { site: new URL(h.url).host, home: here.name });
  return (
    <View testID="home-from-whombat">
      <Text size={14} lh={1.5} color={theme.colors.mut}>
        {line}
      </Text>
      <QuietButton
        icon={ExternalLink}
        label={t('homeConnect.bringOpen')}
        hint={t('homeConnect.askWebHint')}
        onPress={web.start}
      />
      <HomeWebHandoffSheet
        web={{
          ...web,
          handoff: {
            ...h,
            title: t('homeConnect.bringTitle'),
            lines: [fill(t('homeConnect.bringLead')), t('homeConnect.bringPick')],
          },
        }}
      />
    </View>
  );
}
