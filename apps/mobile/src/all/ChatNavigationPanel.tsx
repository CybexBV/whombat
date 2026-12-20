import { channelGroupWords } from '@whombat/client/unified';
import { useEffect, useRef } from 'react';
import { ScrollView, type View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useI18n, useMobileT } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { LinedHeader } from '../ui/headers';
import { X } from '../ui/icons';
import { focusRowSoon, registerRowFocus } from '../ui/rowFocus';
import { Touchable } from '../ui/Touchable';
import { TAB_TOP_HEIGHT } from '../ui/topRow';
import type { ChatBox } from './ChatDestination';
import { ChannelDrawer } from './ChatNavigationDrawer';
import { useAllData } from './dataContext';
import { type ChannelSelection, GroupedChannels } from './GroupedChannels';

const CLOSE = 'chat-channels-close';

export default function ChannelPanel({
  box,
  dismiss,
  ...selection
}: ChannelSelection & {
  box: ChatBox | null;
  dismiss: (() => void) | null;
}) {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { colors, radii } = useTheme();
  const data = useAllData();
  const ref = useRef<View>(null);
  const insets = useSafeAreaInsets();
  useEffect(() => registerRowFocus(CLOSE, ref), []);
  const words = channelGroupWords(rawLocale);
  const boxes = new Map<string, ChatBox>(data?.boxes.map((b) => [b.device, b]));
  if (box) boxes.set(box.device, box);
  const panel = (onClose?: () => void) => (
    <>
      <LinedHeader
        minHeight={TAB_TOP_HEIGHT}
        style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 6 }}
      >
        <Text size={19} weight={700} tracking={-0.01} accessibilityRole="header" style={{ flex: 1 }}>
          {words.channels}
        </Text>
        {onClose ? (
          <Touchable
            ref={ref}
            accessibilityLabel={t('all.closeChannels')}
            feedback="wash"
            ringRadius={radii.pill}
            onPress={onClose}
            style={{ minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}
          >
            <X size={21} color={colors.ink2} strokeWidth={1.75} />
          </Touchable>
        ) : null}
      </LinedHeader>
      <ScrollView
        accessibilityLabel={words.channels}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: insets.bottom }}
        keyboardShouldPersistTaps="handled"
        scrollsToTop={false}
      >
        {data ? <GroupedChannels data={data} boxes={boxes} selection={selection} /> : null}
      </ScrollView>
    </>
  );
  return dismiss ? (
    <ChannelDrawer onDismiss={dismiss} onShown={() => focusRowSoon(CLOSE, 0)}>
      {panel}
    </ChannelDrawer>
  ) : (
    panel()
  );
}
