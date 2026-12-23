/** What a person can press beside a step's words: a question, the maker's own page, something to copy. */
import { type StoryLink, storyLink } from '@whombat/client/home-box-app';
import { useState } from 'react';
import { View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { openSignInPage } from '../managed/openSignInPage';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { copyToClipboard } from '../ui/clipboard';
import { Check, Copy, ExternalLink } from '../ui/icons';
import { Touchable } from '../ui/Touchable';

export function QuestionPill({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      feedback="wash"
      ringRadius={22}
      onPress={onPress}
      style={{
        minHeight: 44,
        maxWidth: '100%',
        justifyContent: 'center',
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: 22,
        borderWidth: 1,
        borderColor: theme.colors.line2,
      }}
    >
      <Text size={14} weight={500} lh={1.3}>
        {label}
      </Text>
    </Touchable>
  );
}

/** The maker's own page on the device itself, in the browser over the app: closing it comes back to this step. */
export function MakerLink({ link, address }: { link: StoryLink | null; address: string | null }) {
  const theme = useTheme();
  const { t } = useMobileT();
  const [failed, setFailed] = useState(false);
  const url = storyLink(link, address);
  if (!link || !url) return null;
  return (
    <View style={{ gap: 6, alignItems: 'flex-start', maxWidth: '100%' }}>
      <SideButton
        icon={ExternalLink}
        label={link.label}
        accessibilityLabel={t('homeConnect.toBrowser', { label: link.label })}
        onPress={() => {
          setFailed(false);
          openSignInPage(url).catch(() => setFailed(true));
        }}
      />
      {failed ? (
        <Text size={13.5} lh={1.45} color={theme.colors.warnText} accessibilityLiveRegion="polite">
          {t('homeConnect.noBrowser', { address: url })}
        </Text>
      ) : null}
    </View>
  );
}

/** Words to paste somewhere else, exactly as they are. */
export function CopyText({ text }: { text: string }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const [copied, setCopied] = useState(false);
  return (
    <View style={{ gap: 4, alignItems: 'flex-start', maxWidth: '100%' }}>
      <SideButton
        icon={copied ? Check : Copy}
        mono
        label={text}
        accessibilityLabel={copied ? t('homeConnect.copied') : t('homeConnect.copy', { text })}
        onPress={() =>
          void copyToClipboard(text, t('homeConnect.copied'), rawLocale).then((went) => setCopied(went))
        }
      />
      {copied ? (
        <Text size={13.5} color={theme.colors.okText} accessibilityLiveRegion="polite">
          {t('homeConnect.copied')}
        </Text>
      ) : null}
    </View>
  );
}

function SideButton({
  icon: Icon,
  label,
  mono = false,
  accessibilityLabel,
  onPress,
}: {
  icon: typeof Copy;
  label: string;
  mono?: boolean;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      feedback="wash"
      ringRadius={12}
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        minHeight: 44,
        maxWidth: '100%',
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line2,
      }}
    >
      <Text size={mono ? 14 : 15} mono={mono} weight={mono ? 500 : 600} style={{ flexShrink: 1 }}>
        {label}
      </Text>
      <Icon size={16} color={theme.colors.mut} strokeWidth={1.9} />
    </Touchable>
  );
}
