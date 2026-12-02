/**
 * The message box's buttons beside the text: the “+” for what can go in a message, and the smiley that puts an emoji in
 * at the cursor.
 */

import { useState } from 'react';
import { Platform, type TextInput, View } from 'react-native';
import { plusLabel } from '../data/chatInbox';
import { insertAtSelection } from '../data/emojiText';
import { useI18n, useMobileT } from '../i18n';
import { useTheme } from '../theme/theme';
import { type AddChoice, AddSheet } from './attachments';
import { Plus, Smile } from './icons';
import { EmojiSheet, useRecentEmoji } from './messageMenu';
import { hasNativeMenu, NativeMenu } from './nativeMenu';
import { useAfterSheet } from './sheet';
import { Touchable } from './Touchable';
import { hitSlopFor } from './touchTarget';

type Selection = { start: number; end: number };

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
        style={round}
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

/**
 * The smiley: it opens every emoji (the reactions' sheet, titled for the message), and the one picked goes into what is
 * being typed at the cursor, in place of a selection. The recent list is the reactions' own, so what was used lately
 * shows first in both.
 */
export function EmojiButton({
  draft,
  selection,
  field,
  commit,
  disabled,
}: {
  /** The composer's latest text and cursor, ahead of React's re-render. */
  draft: { current: string };
  selection: { current: Selection };
  field: { current: TextInput | null };
  /** Puts the new text in the box with the caret at `at`. */
  commit: (next: string, at: Selection) => void;
  disabled: boolean | undefined;
}) {
  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const [recent, remember] = useRecentEmoji();
  const after = useAfterSheet();
  const pick = (char: string) => {
    setOpen(false);
    if (disabled) return;
    remember(char);
    const next = insertAtSelection(draft.current, selection.current, char);
    const at = { start: next.caret, end: next.caret };
    commit(next.text, at);
    // The keyboard comes back once the sheet is down (iOS focuses nothing under a sheet still showing), with the caret
    // after the emoji, so typing carries on where it was.
    after.later(() => {
      field.current?.focus();
      requestAnimationFrame(() => field.current?.setSelection(at.start, at.end));
    });
  };
  return (
    <>
      <Touchable
        onPress={() => setOpen(true)}
        disabled={disabled}
        accessibilityLabel={tMobile('ui.add-an-emoji')}
        accessibilityState={{ expanded: open }}
        feedback="wash"
        ringRadius={16}
        hitSlop={hitSlopFor(32)}
        style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' }}
      >
        <Smile size={18} color={theme.colors.ink2} strokeWidth={1.75} />
      </Touchable>
      <EmojiSheet
        visible={open}
        label={tMobile('ui.emoji-for-your-message')}
        recent={recent}
        onClose={() => setOpen(false)}
        onDismissed={after.onDismissed}
        onPick={pick}
      />
    </>
  );
}
