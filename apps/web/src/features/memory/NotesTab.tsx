import { settingsAssistantWords, settingsDetailWords } from '@whombat/client';
import { useAgentNotes, useBootstrap, useSetAgentNotes } from '@whombat/client/react';
import { formatDate, memoryUsageText, notesCopy } from '@whombat/core';
import { AGENT_NOTES_MAX } from '@whombat/core/domain';
import { BookOpen } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { writeProblem } from '../../app/problem';
import { LoadErrorNote } from '../../app/runtime';
import { SkeletonRows } from '../../components/ListState';
import { useToast } from '../../components/Toast';
import { MEMORY_TEXT } from '../../i18n/clientWords';
import { useWebI18n } from '../../i18n/provider';
import type { SettingsTabProps } from '../agent/settings/AgentTab';
import { ButtonRow, Editor, Group, assistStyles as s, useEditorView } from '../agent/settings/AssistParts';

/** Characters as the server counts them: line endings as one, the ends trimmed. */
const usedOf = (text: string) => [...text.replace(/\r\n?/g, '\n').trim()].length;

/**
 * Settings → Personalization → Memory → **In every chat** (Whombat hermes-engine.md HE-39): one text the person writes —
 * how things are set up, what to keep in mind — that the assistant reads in every chat. The row shows it (or Add a
 * note) and opens it in an editor: the text with the characters used of 1,500, Cancel and Save (an empty text clears
 * it).
 */
export function NotesTab({ burrow, profile, onDirtyChange }: SettingsTabProps) {
  const { tag } = useWebI18n();
  const root = useRef<HTMLDivElement>(null);
  const [view, open, close] = useEditorView<'note'>(root);
  const { agent } = profile;
  const W = useMemo(() => settingsAssistantWords(agent.name, tag), [agent.name, tag]);
  const details = useMemo(() => settingsDetailWords(agent.name, tag), [agent.name, tag]);
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  const { data, error, refetch } = useAgentNotes({ params: { burrow } });
  const timeZone = bootstrap?.preferences.timeZone ?? bootstrap?.burrow.timeZone ?? 'Europe/Amsterdam';
  useEffect(() => {
    if (view === null) onDirtyChange(false);
  }, [view, onDirtyChange]);

  if (!data)
    return error ? (
      <LoadErrorNote error={error} message={MEMORY_TEXT.loadFailed} onRetry={() => void refetch()} />
    ) : (
      <SkeletonRows count={1} lines={1} />
    );

  if (view === 'note')
    return (
      <div ref={root}>
        <NoteEditor
          burrow={burrow}
          name={agent.name}
          saved={data.text}
          limit={data.limit}
          backLabel={W.common.back(details.memory.title)}
          onDirtyChange={onDirtyChange}
          onDone={close}
        />
      </div>
    );

  const note = data.text.trim();
  const changed =
    data.updatedAt != null ? formatDate(data.updatedAt, timeZone, { now: Date.now() }, tag) : null;
  return (
    <div ref={root} className={s.stack} data-agent-notes="">
      <Group label={W.notes.everyChat}>
        <ButtonRow
          icon={BookOpen}
          title={note ? <span data-note-text="">{note}</span> : W.notes.add}
          line={
            note
              ? changed
                ? `${W.notes.editLine} · ${W.notes.changed(changed)}`
                : W.notes.editLine
              : W.notes.addLine
          }
          opens="note"
          onOpen={() => open('note')}
        />
      </Group>
    </div>
  );
}

function NoteEditor({
  burrow,
  name,
  saved,
  limit,
  backLabel,
  onDirtyChange,
  onDone,
}: {
  burrow: string;
  name: string;
  saved: string;
  limit: number;
  backLabel: string;
  onDirtyChange: (dirty: boolean) => void;
  onDone: () => void;
}) {
  const { tag } = useWebI18n();
  const ids = useId();
  const toast = useToast();
  const copy = notesCopy(name, tag);
  const W = settingsAssistantWords(name, tag);
  const save = useSetAgentNotes(burrow);
  const [text, setText] = useState(saved);
  const [notice, setNotice] = useState<string | null>(null);
  const dirty = text !== saved;
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  const used = usedOf(text);
  const over = used > AGENT_NOTES_MAX;

  async function onSave() {
    if (over) return;
    setNotice(null);
    try {
      const result = await save.mutateAsync({ params: { burrow }, body: { text } });
      if (result.status !== 'ok') return setNotice(MEMORY_TEXT.failed);
      onDirtyChange(false);
      toast.show(MEMORY_TEXT.notesSaved);
      onDone();
    } catch (e) {
      setNotice(writeProblem(e));
    }
  }

  return (
    <Editor
      title={W.notes.title}
      backLabel={backLabel}
      onCancel={onDone}
      onSubmit={() => void onSave()}
      canSave={dirty && !over}
      saving={save.isPending}
      savingLabel={W.common.saving}
      cancelLabel={W.common.cancel}
      saveLabel={W.common.save}
      notice={notice}
      data="note"
    >
      <label className={s.field} htmlFor={`${ids}-text`}>
        {W.notes.label}
      </label>
      <textarea
        id={`${ids}-text`}
        className={s.textarea}
        aria-describedby={`${ids}-intro ${ids}-usage`}
        aria-invalid={over ? true : undefined}
        rows={6}
        value={text}
        placeholder={copy.placeholder}
        onChange={(e) => setText(e.target.value)}
      />
      <span className={s.hint} id={`${ids}-usage`} data-notes-usage="">
        {memoryUsageText(used, limit, tag)}
      </span>
      <span className={s.hint} id={`${ids}-intro`}>
        {copy.intro}
      </span>
    </Editor>
  );
}
