/**
 * What the assistant keeps in mind for a project (Whombat docs/decisions/projects-place.md): what it is for, who it is
 * for, what matters most, what is decided and what is ruled out. The person edits all five here.
 *
 * Someone else may save while the person edits (another tab, a member, the assistant in a chat). Nothing the person
 * typed is ever lost: before saving over a newer version, their edits are merged onto it field by field; where both
 * changed the same field, the person's words stay in the box and the other words show beside it to pick from. A save
 * the Whombat refuses because it changed in that instant keeps the form as it is, and the next save merges.
 */
import { useManageProject } from '@whombat/client/react';
import type { CodeProjectMemory, ProjectBoard } from '@whombat/core';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import s from './Board.module.css';
import { isConflict, MEMORY_FIELDS, type MemoryField, mergeMemory, sameMemory } from './boardModel';
import place from './Place.module.css';
import { type PlaceWords, pressFailed, SectionHead } from './parts';

/** The longest note the Whombat keeps per field. */
const NOTE_MAX = 2000;

export function ProjectMemory({
  burrow,
  codeProjectId,
  board,
  words,
}: {
  burrow: string;
  codeProjectId: string;
  board: Pick<ProjectBoard, 'memory' | 'revision'>;
  words: PlaceWords;
}) {
  const { t } = words;
  const [editing, setEditing] = useState(false);
  const empty = MEMORY_FIELDS.every((f) => !board.memory[f].trim());
  return (
    <section aria-labelledby="cp-memory" data-memory="">
      <SectionHead id="cp-memory">{t('cp.memory.title')}</SectionHead>
      {editing ? (
        <MemoryForm
          burrow={burrow}
          codeProjectId={codeProjectId}
          board={board}
          words={words}
          onDone={() => setEditing(false)}
        />
      ) : empty ? (
        <p className={place.note}>
          {t('cp.memory.empty')}{' '}
          <button type="button" className={cx(place.link, place.linkButton)} onClick={() => setEditing(true)}>
            {t('cp.memory.write')}
          </button>
        </p>
      ) : (
        <>
          <dl className={s.notes}>
            {MEMORY_FIELDS.map((f) => (
              <div key={f} className={s.noteRow}>
                <dt>{t(`cp.memory.field.${f}`)}</dt>
                <dd className={board.memory[f].trim() ? undefined : s.unset}>
                  {board.memory[f].trim() || t('cp.memory.notYet')}
                </dd>
              </div>
            ))}
          </dl>
          <div className={s.notesActs}>
            <Button size="sm" onClick={() => setEditing(true)}>
              {t('cp.memory.edit')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

function MemoryForm({
  burrow,
  codeProjectId,
  board,
  words,
  onDone,
}: {
  burrow: string;
  codeProjectId: string;
  board: Pick<ProjectBoard, 'memory' | 'revision'>;
  words: PlaceWords;
  onDone: () => void;
}) {
  const { t } = words;
  const toast = useToast();
  const ids = useId();
  const manage = useManageProject(burrow, codeProjectId);
  // What the person started from, and its revision: a newer board means someone else saved meanwhile.
  const [base, setBase] = useState<{ memory: CodeProjectMemory; revision: number }>(() => ({
    memory: board.memory,
    revision: board.revision,
  }));
  const [draft, setDraft] = useState<CodeProjectMemory>(board.memory);
  // Fields both sides changed: the other words, shown beside the person's own until they pick.
  const [theirs, setTheirs] = useState<Partial<Record<MemoryField, string>>>({});
  const [note, setNote] = useState<string | null>(null);

  const save = async () => {
    let memory = draft;
    let revision = base.revision;
    if (board.revision !== base.revision) {
      const merged = mergeMemory(base.memory, draft, board.memory);
      setBase({ memory: board.memory, revision: board.revision });
      setDraft(merged.memory);
      if (merged.conflicts.length) {
        setTheirs(Object.fromEntries(merged.conflicts.map((f) => [f, board.memory[f]])));
        setNote(t('cp.memory.changed'));
        return;
      }
      memory = merged.memory;
      revision = board.revision;
    }
    if (sameMemory(memory, board.memory) && revision === board.revision) {
      onDone();
      return;
    }
    try {
      await manage.mutateAsync({ revision, action: 'memory', memory });
      toast.show(t('cp.memory.saved'));
      onDone();
    } catch (err) {
      if (isConflict(err)) setNote(t('cp.memory.retry'));
      else toast.show(pressFailed(err, t('cp.failed')));
    }
  };

  const pick = (f: MemoryField, value: string | null) => {
    if (value !== null) setDraft((d) => ({ ...d, [f]: value }));
    setTheirs(({ [f]: _, ...rest }) => rest);
  };

  return (
    <form
      className={s.form}
      data-memory-form=""
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <p className={s.intro}>{t('cp.memory.intro')}</p>
      {note ? (
        <p className={s.banner} role="status">
          {note}
        </p>
      ) : null}
      <fieldset disabled={manage.isPending}>
        {MEMORY_FIELDS.map((f) => {
          const id = `${ids}-${f}`;
          const other = theirs[f];
          return (
            <div key={f} className={cx(s.noteField, other !== undefined && s.conflictField)}>
              <label htmlFor={id} className={s.noteLabel}>
                {t(`cp.memory.field.${f}`)}
              </label>
              <textarea
                id={id}
                className={s.textarea}
                value={draft[f]}
                maxLength={NOTE_MAX}
                rows={2}
                placeholder={t(`cp.memory.hint.${f}`)}
                aria-describedby={other !== undefined ? `${id}-theirs` : undefined}
                onChange={(e) => {
                  const value = e.target.value;
                  setDraft((d) => ({ ...d, [f]: value }));
                }}
              />
              {other !== undefined ? (
                <div className={s.theirs} id={`${id}-theirs`} data-theirs={f}>
                  <div>{t('cp.memory.theirs')}</div>
                  <div className={s.theirsText}>{other || t('cp.memory.notYet')}</div>
                  <div className={s.formActs}>
                    <Button size="sm" onClick={() => pick(f, other)}>
                      {t('cp.memory.useTheirs')}
                    </Button>
                    <Button size="sm" onClick={() => pick(f, null)}>
                      {t('cp.memory.keepMine')}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </fieldset>
      <div className={s.formActs}>
        <Button size="sm" variant="primary" type="submit" disabled={manage.isPending}>
          {t('cp.memory.save')}
        </Button>
        <Button size="sm" onClick={onDone}>
          {t('cp.memory.cancel')}
        </Button>
      </div>
    </form>
  );
}
