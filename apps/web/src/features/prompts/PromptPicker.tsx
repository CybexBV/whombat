import { chatPrompts, promptPreview, promptsFor } from '@whombat/client';
import type { Prompt } from '@whombat/core';
import { ArrowLeft } from 'lucide-react';
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { PROMPT_WORDS } from '../../i18n/clientWords';
import c from '../messaging/Composer.module.css';
import styles from './PromptPicker.module.css';
import { PROMPT_WEB_WORDS } from './promptsModel';

export interface PromptPickerProps {
  /** All prompts on this Whombat; only everyday (non-repository) prompts are offered here. */
  prompts: readonly Prompt[];
  /** Escape or Back: the `/` commands list again. */
  onBack: () => void;
  /** Choosing a saved prompt puts its words in the composer draft. */
  onPick: (prompt: Prompt) => void;
}

/**
 * The `/` popover after choosing `/prompt`: lists your saved everyday prompts (non-repository), with search and
 * keyboard navigation (↑/↓ move, Enter inserts its words, Escape goes back).
 */
export function PromptPicker({ prompts, onBack, onPick }: PromptPickerProps) {
  const ids = useId();
  const listId = `${ids}-prompts`;
  const searchRef = useRef<HTMLInputElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(0);
  const everyday = useMemo(() => chatPrompts(prompts), [prompts]);
  const rows = useMemo(() => promptsFor(everyday, search), [everyday, search]);
  const activeIndex = rows.length ? Math.min(active, rows.length - 1) : -1;

  useEffect(() => {
    if (everyday.length > 0) searchRef.current?.focus();
    else backRef.current?.focus();
  }, [everyday.length]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: back to the top for every search
  useEffect(() => setActive(0), [search]);
  useEffect(() => {
    if (activeIndex >= 0)
      document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, listId]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onBack();
      return;
    }
    if (!rows.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((activeIndex + step + rows.length) % rows.length);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const chosen = rows[activeIndex];
      if (chosen) onPick(chosen);
    }
  };

  const optionId = (i: number) => `${listId}-${i}`;
  const w = PROMPT_WORDS.savedPicker;
  return (
    <div className={styles.picker}>
      <div className={styles.head}>
        <button
          ref={backRef}
          type="button"
          className={styles.back}
          aria-label={PROMPT_WEB_WORDS.back}
          title={PROMPT_WEB_WORDS.back}
          onClick={onBack}
          onKeyDown={everyday.length === 0 ? onKeyDown : undefined}
        >
          <Icon icon={ArrowLeft} size={15} />
        </button>
        <span className={styles.titles}>
          <span className={styles.title} id={`${ids}-title`}>
            {w.title}
          </span>
        </span>
      </div>
      {everyday.length === 0 ? (
        <p className={c.empty} role="status">
          {w.empty}
        </p>
      ) : (
        <>
          <input
            ref={searchRef}
            className={styles.search}
            type="text"
            value={search}
            placeholder={w.search}
            aria-label={w.search}
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={onKeyDown}
          />
          {rows.length === 0 ? (
            <p className={c.empty} role="status">
              {w.none}
            </p>
          ) : (
            <div className={c.options} role="listbox" id={listId} aria-labelledby={`${ids}-title`}>
              {rows.map((row, i) => (
                <div
                  key={row.id}
                  id={optionId(i)}
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === activeIndex}
                  className={cx(c.option, i === activeIndex && c.optionActive, c.skillOption)}
                  data-saved-prompt={row.id}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => onPick(row)}
                  onKeyDown={() => {}}
                >
                  <span className={c.skillHead}>
                    <span className={c.promptTitle}>{row.title}</span>
                  </span>
                  <span className={c.skillDescription} title={row.text}>
                    {promptPreview(row.text)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
