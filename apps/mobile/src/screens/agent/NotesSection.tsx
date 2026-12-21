/**
 * The notes in the assistant's Memory part (mobile-parity.md MQ-01; one-agent.md AP-4970; hermes-engine-app.md AP-5272;
 * the web's Notes in Memory; Whombat hermes-engine.md HE-39; one-person-android.md AP-5762): what the agent should know
 * in every chat — one text you write, as a row (“Add a note”, or the note with when you changed it last) that opens it
 * in a sheet to write (the count, Save and Cancel). Beside what it remembers about you, so what it knows is in one place.
 */

import { memoryText, settingsAssistantWords } from '@whombat/client';
import { useAgentNotes, useSetAgentNotes } from '@whombat/client/react';
import { memoryUsageText } from '@whombat/core';
import { useState } from 'react';
import { View } from 'react-native';
import { notesCopy, notesCount, notesEdit, notesMeta } from '../../data/agentParity';
import { useBurrowBase, useNow } from '../../data/BurrowProvider';
import { useI18n, useMobileT } from '../../i18n';
import { FormField, FormMessage } from '../../ui/formField';
import { BookOpen } from '../../ui/icons';
import { PlaceCard, PlaceRow } from '../../ui/place';
import { Button, ErrorState, SectionLabel, SkeletonRows } from '../../ui/primitives';
import { Sheet } from '../../ui/sheet';
import { errorText, showNotice } from '../feedback';
import type { PartProps } from './parts';

export function NotesSection({ profile }: Pick<PartProps, 'profile'>) {
  const { rawLocale } = useI18n();
  const memoryTextHere = memoryText(rawLocale);

  const { t: tMobile } = useMobileT();
  const { slug, timeZone } = useBurrowBase();
  const now = useNow();
  const copy = notesCopy(profile.agent.name, rawLocale);
  const query = useAgentNotes({ params: { burrow: slug } });
  const save = useSetAgentNotes(slug);
  const [editing, setEditing] = useState(false);
  const data = query.data;
  const meta = data ? notesMeta(data, timeZone, now, rawLocale) : null;

  // One row, as the reference has it: the note (or “Add a note”), a press opens it to write.
  const W = settingsAssistantWords(profile.agent.name, rawLocale).notes;
  const shortText = data?.text
    ? data.text.length > 90
      ? `${data.text.slice(0, 90).trimEnd()}…`
      : data.text
    : '';
  return (
    <>
      <View style={{ paddingTop: 10, paddingHorizontal: 16 }}>
        {!data ? (
          query.error ? (
            <ErrorState text={memoryTextHere.loadFailed} onRetry={() => void query.refetch()} />
          ) : (
            <SkeletonRows count={2} lines={1} label={tMobile('screens.loading-the-notes')} />
          )
        ) : (
          <View>
            <SectionLabel>{W.everyChat.toUpperCase()}</SectionLabel>
            <PlaceCard>
              <PlaceRow
                first
                icon={BookOpen}
                title={shortText || W.add}
                line={data.text ? [W.editLine, meta].filter(Boolean).join(' · ') : W.addLine}
                label={
                  data.text
                    ? [W.editLine, data.text, meta, memoryUsageText(data.used, data.limit, rawLocale)]
                        .filter(Boolean)
                        .join('. ')
                    : `${W.add}. ${W.addLine}`
                }
                onPress={() => {
                  if (!save.isPending) setEditing(true);
                }}
              />
            </PlaceCard>
          </View>
        )}
      </View>
      <NotesEditor
        visible={editing}
        text={data?.text ?? ''}
        copy={copy}
        saving={save.isPending}
        onClose={() => setEditing(false)}
        onSave={(text) =>
          new Promise<string | null>((resolve) =>
            save.mutate(
              { params: { burrow: slug }, body: { text } },
              {
                onSuccess: (result) => {
                  if (result.status !== 'ok') return resolve(memoryTextHere.failed);
                  showNotice(memoryTextHere.notesSaved);
                  resolve(null);
                },
                onError: (error) => resolve(errorText(error, rawLocale)),
              },
            ),
          )
        }
      />
    </>
  );
}

/** Edit the notes: their text in a box, the count, Save and Cancel. */
function NotesEditor({
  visible,
  text: saved,
  copy,
  saving,
  onClose,
  onSave,
}: {
  visible: boolean;
  text: string;
  copy: ReturnType<typeof notesCopy>;
  saving: boolean;
  onClose: () => void;
  onSave: (text: string) => Promise<string | null>;
}) {
  const { rawLocale } = useI18n();
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  // Opening starts from the saved notes.
  if (visible && !shown) {
    setShown(true);
    setText(saved);
    setProblem(null);
  }
  const close = () => {
    setShown(false);
    onClose();
  };
  const save = async () => {
    const edit = notesEdit(saved, text, rawLocale);
    if (edit.kind === 'too_long') return setProblem(edit.problem);
    if (edit.kind === 'unchanged') return close();
    const result = await onSave(edit.text);
    if (result) setProblem(result);
    else close();
  };
  return (
    <Sheet visible={visible} onClose={close} title={copy.title} label={copy.edit}>
      <View style={{ paddingHorizontal: 22, gap: 12 }}>
        <FormField
          label={copy.tab}
          value={text}
          onChangeText={(next) => {
            setText(next);
            if (problem) setProblem(null);
          }}
          multiline
          placeholder={copy.placeholder}
          hint={notesCount(text, rawLocale)}
          autoFocus
        />
        <FormMessage text={problem} />
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button label={copy.cancel} variant="secondary" onPress={close} style={{ flex: 1 }} />
          <Button label={copy.save} busy={saving} onPress={() => void save()} style={{ flex: 1 }} />
        </View>
      </View>
    </Sheet>
  );
}
