/** The message box's buttons beside the text: the “+” for what can go in a message. */

import { useState } from 'react';
import { Platform, View } from 'react-native';
import { plusLabel } from '../data/chatInbox';
import { useI18n } from '../i18n';
import { useTheme } from '../theme/theme';
import { type AddChoice, AddSheet } from './attachments';
import { Plus } from './icons';
import { hasNativeMenu, NativeMenu } from './nativeMenu';
import { useAfterSheet } from './sheet';
import { Touchable } from './Touchable';
import { hitSlopFor } from './touchTarget';

/**
 * The box's “+”: what can go in a message, in one place. iPhone: iOS's own menu from the button; elsewhere a sheet,
 * whose pick waits until it is down on iOS (a screen it opens can't show under it).
 */
export function PlusButton({
  choices,
  onPick,
  disabled,
}: {
  choices: readonly AddChoice[];
  onPick: ((id: string) => void) | undefined;
  disabled: boolean | undefined;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const after = useAfterSheet();
  const label = plusLabel(
    choices.map((c) => c.id),
    rawLocale,
  );
  const face = <Plus size={20} color={theme.colors.ink2} strokeWidth={1.75} />;
  const round = {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  } as const;
  if (hasNativeMenu && !disabled)
    return (
      <NativeMenu
        spec={{
          title: null,
          reactions: null,
          more: null,
          sections: [choices.map((c) => ({ id: c.id, title: c.label, icon: c.symbol }))],
        }}
        onPick={(id) => onPick?.(id)}
        trigger="tap"
        label={label}
        // iOS's menu button is a native view, which takes no hitSlop: it is 44 wide and tall itself, pulled back
        // by its margin so the 32 circle sits where it always did.
        style={{ width: 44, height: 44, margin: -6, alignItems: 'center', justifyContent: 'center' }}
      >
        <View style={round}>{face}</View>
      </NativeMenu>
    );
  return (
    <>
      <Touchable
        onPress={() => setOpen(true)}
        disabled={disabled}
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        feedback="wash"
        ringRadius={16}
        hitSlop={hitSlopFor(32)}
        style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' }}
      >
        {face}
      </Touchable>
      <AddSheet
        visible={open}
        choices={choices}
        label={label}
        onClose={() => setOpen(false)}
        onDismissed={after.onDismissed}
        onPick={(id) => {
          setOpen(false);
          if (Platform.OS === 'ios') after.later(() => onPick?.(id));
          else onPick?.(id);
        }}
      />
    </>
  );
}
