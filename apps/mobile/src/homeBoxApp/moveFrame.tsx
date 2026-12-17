/**
 * The frame of a page of Migrate from Home Assistant on the phone: the app's bar with Back, named after the step before,
 * and Later; what scrolls; the step's one button full width at the bottom. Apart from `moveParts.tsx`, so Home's card
 * and Settings' row don't load the screen's frame.
 */
import type { HomeMoveWords } from '@whombat/client/home-box-app';
import type { ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { HOME_SIDE } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { BackBar, Screen } from '../ui/headers';
import { useBottomRoom } from '../ui/screenBottom';
import { Touchable } from '../ui/Touchable';
import type { MoveBar } from './moveParts';

/**
 * A page of the move: the bar, what scrolls, and the foot with the step's note and its one button, full width at the
 * bottom.
 */
export function MoveFrame({
  w,
  bar,
  foot,
  children,
  testID,
}: {
  w: HomeMoveWords;
  bar: MoveBar;
  foot?: ReactNode;
  children: ReactNode;
  testID: string;
}) {
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  return (
    <Screen>
      {bar ? (
        <BackBar
          label={bar.back}
          onPress={bar.onBack}
          right={
            bar.later ? (
              <Touchable
                onPress={bar.later}
                feedback="fade"
                ringRadius={10}
                accessibilityRole="button"
                accessibilityLabel={w.later}
                testID="home-move-later"
                style={{ minHeight: 44, minWidth: 44, paddingHorizontal: 4, justifyContent: 'center' }}
              >
                <Text size={17} color={theme.colors.brand}>
                  {w.later}
                </Text>
              </Touchable>
            ) : undefined
          }
        />
      ) : (
        <View style={{ height: 52 }} />
      )}
      <ScrollView
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: HOME_SIDE,
          paddingTop: 6,
          paddingBottom: foot ? 20 : 28 + bottomRoom,
          gap: 14,
        }}
        testID={testID}
      >
        {children}
      </ScrollView>
      {foot ? (
        <View
          testID="home-move-foot"
          style={{
            paddingHorizontal: HOME_SIDE,
            paddingTop: 12,
            paddingBottom: 12 + bottomRoom,
            gap: 8,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
            backgroundColor: theme.colors.bg,
          }}
        >
          {foot}
        </View>
      ) : null}
    </Screen>
  );
}
