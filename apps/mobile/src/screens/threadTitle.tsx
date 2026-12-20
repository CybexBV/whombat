/**
 * Rename and Refresh title for a thread's row (Whombat thread-titles.md), in Chat's list, Feedback's, a channel's and
 * Settled. Rename asks for the name in iOS's own prompt on iPhone and in a small sheet elsewhere; an empty field gives
 * the thread the assistant's title again, and the same name sends nothing. Refresh title asks Whombat for a new title
 * and says only what the row can't show (the title still fits, or it couldn't make one); a new title shows in the row
 * by itself. A refusal is the app's toast. Offered only where the Whombat gives threads titles (`titles`).
 */
import { retitleToast, threadTitleWords } from '@whombat/client';
import { useRenameThread, useRetitleThread, useThreadTitles } from '@whombat/client/react';
import { THREAD_TITLE_MAX, type ThreadTitle } from '@whombat/core';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, Alert, Platform, View } from 'react-native';
import { useBurrowBase } from '../data/BurrowProvider';
import {
  type RenameCurrent,
  renameChange,
  renameCurrent,
  type ThreadTitleActionId,
} from '../data/threadTitle';
import { showToast } from '../data/toast';
import { useAgentWords } from '../data/useAgent';
import { useI18n } from '../i18n';
import { FormField } from '../ui/formField';
import { Button } from '../ui/primitives';
import { Sheet } from '../ui/sheet';

/** Android's buttons: Material's 48dp touch target. */
const BUTTON_HEIGHT = 48;

export interface ThreadTitleActions {
  /** Whether the Whombat gives threads titles: only then are Rename and Refresh title offered. */
  titles: boolean;
  /** Rename or Refresh title for a thread, with the title it has now. */
  act: (rootId: string, id: ThreadTitleActionId, title: ThreadTitle | null | undefined) => void;
  /** The rename sheet (not on iPhone, which asks in its own prompt): drawn once by the screen. */
  sheet: ReactNode;
}

/** A list's title actions, for the threads of the person's Chat or Feedback, or of a channel (`channel`). */
export function useThreadTitleActions(channel: string | null, destination?: string): ThreadTitleActions {
  const { rawLocale } = useI18n();
  const { slug } = useBurrowBase();
  const assistant = useAgentWords().Name;
  const titles = useThreadTitles();
  const words = useMemo(() => threadTitleWords(rawLocale), [rawLocale]);
  const { mutate: rename } = useRenameThread(slug, {
    locale: rawLocale,
    onRefused: (text) => showToast(text),
  });
  const { mutate: retitle } = useRetitleThread(slug, {
    onDone: (outcome) => {
      const text = retitleToast(outcome, rawLocale);
      if (text) showToast(text);
    },
  });
  const [editing, setEditing] = useState<{ rootId: string; current: RenameCurrent } | null>(null);

  const save = useCallback(
    (rootId: string, current: RenameCurrent, typed: string) => {
      const change = renameChange(typed, current);
      if (change) rename({ rootId, channel, title: change.title });
    },
    [rename, channel],
  );

  const act = useCallback(
    (rootId: string, id: ThreadTitleActionId, title: ThreadTitle | null | undefined) => {
      if (id === 'retitle') {
        // The row changes by itself; a screen reader hears that it is under way.
        AccessibilityInfo.announceForAccessibility(words.refreshing);
        retitle({ rootId, channel });
        return;
      }
      const current = renameCurrent(title);
      if (Platform.OS === 'ios' && Alert.prompt)
        Alert.prompt(
          words.rename,
          [destination, words.renameHint(assistant)].filter(Boolean).join('\n'),
          [
            { text: words.cancel, style: 'cancel' },
            { text: words.save, onPress: (typed?: string) => save(rootId, current, typed ?? '') },
          ],
          'plain-text',
          current.text,
        );
      else setEditing({ rootId, current });
    },
    [words, assistant, retitle, channel, save, destination],
  );

  const sheet = (
    <RenameThreadSheet
      current={editing?.current ?? null}
      assistant={assistant}
      destination={destination}
      onClose={() => setEditing(null)}
      onSave={(typed) => {
        const target = editing;
        setEditing(null);
        if (target) save(target.rootId, target.current, typed);
      }}
    />
  );
  return { titles, act, sheet };
}

/**
 * Rename a thread elsewhere than iPhone: the name in a field (“Thread name”, the hint under it), Cancel and Save.
 * Save, or the keyboard's done, while the name would change something.
 */
export function RenameThreadSheet({
  current,
  assistant,
  destination,
  onSave,
  onClose,
}: {
  /** The thread's title now; null when the sheet is closed. */
  current: RenameCurrent | null;
  /** The assistant's name, which names the thread when the field is left empty. */
  assistant: string;
  destination?: string | undefined;
  onSave: (typed: string) => void;
  onClose: () => void;
}) {
  const { rawLocale } = useI18n();
  const words = threadTitleWords(rawLocale);
  const [draft, setDraft] = useState('');
  useEffect(() => {
    if (current) setDraft(current.text);
  }, [current]);
  const changes = current !== null && renameChange(draft, current) !== null;
  return (
    <Sheet
      visible={current !== null}
      onClose={onClose}
      title={words.rename.toUpperCase()}
      label={words.rename}
      closeLabel={words.cancel}
    >
      <View style={{ paddingHorizontal: 18, gap: 10 }}>
        <FormField
          label={words.renameLabel}
          hint={[destination, words.renameHint(assistant)].filter(Boolean).join('\n')}
          value={draft}
          onChangeText={setDraft}
          maxLength={THREAD_TITLE_MAX}
          autoFocus
          returnKeyType="done"
          onSubmitEditing={() => (changes ? onSave(draft) : onClose())}
        />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button
            label={words.cancel}
            variant="secondary"
            onPress={onClose}
            style={{ flex: 1, minHeight: BUTTON_HEIGHT }}
          />
          <Button
            label={words.save}
            disabled={!changes}
            onPress={() => onSave(draft)}
            style={{ flex: 1, minHeight: BUTTON_HEIGHT }}
          />
        </View>
      </View>
    </Sheet>
  );
}
