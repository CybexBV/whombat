import {
  composerMentionTargets,
  type SlashCommand,
  type UploadItem,
  uploadStatusText,
} from '@whombat/client';
import type { PromptParts } from '@whombat/client/react';
import type { VoiceTypingView } from '@whombat/client/voice/react';
import type { Principal, Prompt, PromptAi, PromptPart, PromptProject } from '@whombat/core';
import { ArrowUp, Paperclip, Smile } from 'lucide-react';
import {
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { PROMPT_WORDS } from '../../i18n/clientWords';
import { liveT } from '../../i18n/live';
import { useWebI18n, type WebTranslator } from '../../i18n/provider';
import { CodeJobModal } from '../prompts/CodeJobModal';
import { PromptPicker } from '../prompts/PromptPicker';
import { PROMPT_WEB_WORDS, type SlashOption, slashOptions } from '../prompts/promptsModel';
import type { PromptModelsState, PromptProjectsState, UsePromptOverrides } from '../prompts/usePrompts';
import { useComposerVoice } from '../voice/useComposerVoice';
import { MicButton, VoiceBar, voiceBarShown } from '../voice/VoiceBar';
import styles from './Composer.module.css';
import { type EmojiAnchor, EmojiPicker } from './emoji/EmojiPicker';
import { rememberEmoji } from './emoji/recentEmoji';
import { activeMention, insertMention, mentionMatches } from './mentionList';
import { messageFits, tooLongNote } from './messageLimit';
import { activeCommand, insertAtSelection, insertTrigger, type SkillCommand } from './model';
import { PrincipalAvatar } from './PrincipalAvatar';
import { useMentionAutocorrect } from './useMentionAutocorrect';

/** A chip in the composer: an upload in flight, ready to send, or failed (docs/decisions/bp-attachments.md). */
export type ComposerAttachment = UploadItem;

/**
 * Default `/` commands, saved prompts (`/prompt`) and T3 Code launcher (`/code`) offered above skills in Chat:
 * commands are shown first, `/prompt` opens the saved everyday prompts picker, and `/code` opens the modal with
 * Prompt → Project → T3 Code's own Model & effort.
 */
export interface ComposerPrompts {
  commands: readonly SlashCommand[];
  list: readonly Prompt[];
  projects: PromptProjectsState;
  models: PromptModelsState;
  /** The chosen project's main parts for `/code`'s step after the project; absent: no such step. */
  parts?: PromptParts;
  /** The box takes “Go on with its recommendations” on a run: `/code` offers the switch. */
  goOnOffered?: boolean;
  /** The box takes “Helpers use the same AI” on a run: `/code` offers the switch. */
  sameAiOffered?: boolean;
  onCodeOpen: (open: boolean) => void;
  use: (prompt: Prompt, project: PromptProject, overrides?: UsePromptOverrides) => Promise<boolean>;
  runCustom: (input: {
    project: PromptProject;
    text: string;
    ai: PromptAi | null;
    ownIt: boolean;
    merge: boolean;
    focus: PromptPart[];
    goOn: boolean;
    sameAi: boolean;
  }) => Promise<boolean>;
}

export interface ComposerProps {
  /** "Message #billing-v2", "Comment on PR #482", "Message Dusty". */
  placeholder: string;
  /** A persistent label when several Whombats can have the same room or thread. */
  destination?: string | undefined;
  value: string;
  onValueChange: (value: string) => void;
  /** Enter or Send with a non-empty draft. */
  onSubmit: (text: string) => void;
  /**
   * Who `@Name` can mean, for its case only (`@neo ` becomes `@Neo `, AP-607). There is no `@` list: a message in Chat
   * always reaches the agent (Whombat one-agent.md OA-07; app one-agent.md AP-4949).
   */
  mentionables: readonly Principal[];
  /**
   * Who `@` offers in a list as it is typed: a channel's people and the assistant (members-channels.md). Absent or
   * empty: no list (Chat, where a message always reaches the assistant).
   */
  mentionList?: readonly Principal[] | null;
  viewerId?: string;
  /** `+ file`, paste and drop: null when uploads are unavailable (the chip is disabled with a tooltip). */
  onPickFiles?: ((files: File[]) => void) | null;
  attachments?: readonly ComposerAttachment[];
  /** × on a chip: cancel an upload in flight, or remove the file (by `localId`). */
  onRemoveAttachment?: (localId: string) => void;
  onRetryAttachment?: (localId: string) => void;
  /** Inline note under the tools ("Mention @Neo to use /docx."); announced politely. */
  notice?: ReactNode;
  /** Focus the input when this changes (e.g. after a DM suggestion fills it). */
  focusKey?: unknown;
  /**
   * The agent's enabled skills `/` offers (skills-library.md SL-09; the channels' `/topic` and `/invite` went with them,
   * OA-04). Sending one is the parent's
   * (`useSend` with the same list).
   */
  skills?: readonly SkillCommand[];
  /** The person's prompts, above the skills; absent: none (another room, a box without prompts). */
  prompts?: ComposerPrompts | null;
  /** The line beside the tools, where a conversation has one. */
  hint?: string;
  /**
   * ↑ in the empty composer edits the viewer's newest message (a common chat convention; essentials-messages.md
   * AP-441). Returns true when it did, and the key does nothing else then.
   */
  onEditLast?: () => boolean;
  /**
   * Whether the `/ command` chip shows (default true). Hidden while the agent has no skills: `/` has nothing to offer
   * (WX-08).
   */
  commandTool?: boolean;
  /**
   * `chat` (the Chat room, Automations) and `reply` (a thread's reply box, WX-04): the one composer — one row of the
   * field, “File” with its paperclip, the model's mark, the mic and the round send; they differ only in their dock and
   * their words. `composer` (default): another room's card with the `/ command` and `+ file` chips and Send. The `/`
   * list, uploads, paste and ↑ work in all of them.
   */
  variant?: 'composer' | 'reply' | 'chat';
  /** Where the one composer sits: under a room's message column (default) or in a page's own column (Automations). */
  place?: 'room' | 'page';
  /**
   * What answers in Chat (chat-runtime.md AP-2690): the provider's mark as a button, after “File”. Null: none (another
   * room, a runtime without `chat.runtime`).
   */
  runtimeTool?: ReactNode;
  /**
   * The burrow a voice typing recording is sent for (docs/decisions/dictation.md DT-01): with it the composer has a mic
   * where the Whombat offers voice typing. Without it (stories, tests) none.
   */
  burrow?: string;
  /** Which draft this is (a conversation, a thread): a recording for another draft is dropped. Default `placeholder`. */
  voiceKey?: string;
  /**
   * What `/` opens in place of the `/` list (a project's chat: its Start something drawer): the one composer's `/`
   * button before the field, and `/` typed into the empty box, which stays empty.
   */
  slash?: { label: string; onOpen: () => void } | null;
  /**
   * A narrow panel (a project's chat): “File” is its paperclip alone and there is no emoji button (the system's picker
   * still works), so the field keeps its words.
   */
  compact?: boolean;
}
export const waitForUploads = () => liveT('chat.composer.waitForUploads');

/** What screen readers hear about the chips: counts, not every percent. */
function uploadsSummary(items: readonly ComposerAttachment[], { t, tp }: WebTranslator): string {
  if (!items.length) return '';
  const count = (state: ComposerAttachment['state']) => items.filter((a) => a.state === state).length;
  const parts = [
    count('uploading') && t('chat.composer.uploadingCount', { n: count('uploading') }),
    count('ready') && t('chat.composer.readyCount', { n: count('ready') }),
    count('failed') && t('chat.composer.failedCount', { n: count('failed') }),
  ].filter(Boolean);
  return `${tp('chat.composer.files', items.length)}: ${parts.join(', ')}`;
}

type Popover = { kind: 'command'; options: SlashOption[] } | null;

const NO_COMMANDS: readonly SlashCommand[] = [];

/**
 * Message composer (README "Composer"): 16px-radius card, 16px input, tool chips `/ command`, `+ file`, the hint and
 * Send. Enter sends, Shift+Enter adds a line. `/` at the start opens a command list; ↑/↓ move, Enter/Tab pick, Esc
 * closes. No `@ agent` chip; an `@` list only in a channel (`mentionList`, members-channels.md). With a `burrow`, the mic of voice typing before Send
 * (docs/decisions/dictation.md DT-01): while it records the row is the recording bar, and the words go in the draft.
 */
export function Composer(props: ComposerProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  if (props.burrow) return <VoiceComposer {...props} burrow={props.burrow} inputRef={inputRef} />;
  return <ComposerView {...props} inputRef={inputRef} voice={null} />;
}

/** A composer with voice typing (its hooks need the app's services, which a composer alone in a test hasn't). */
function VoiceComposer(
  props: ComposerProps & { burrow: string; inputRef: RefObject<HTMLTextAreaElement | null> },
) {
  const voice = useComposerVoice({
    burrow: props.burrow,
    ownerKey: props.voiceKey ?? props.placeholder,
    value: props.value,
    onValueChange: props.onValueChange,
    inputRef: props.inputRef,
  });
  return <ComposerView {...props} voice={voice} />;
}

function ComposerView({
  placeholder,
  destination,
  value,
  onValueChange,
  onSubmit,
  mentionables,
  mentionList = null,
  viewerId,
  onPickFiles = null,
  attachments = [],
  onRemoveAttachment,
  onRetryAttachment,
  notice,
  focusKey,
  skills = [],
  prompts = null,
  hint,
  onEditLast,
  commandTool = true,
  variant = 'composer',
  place = 'room',
  runtimeTool = null,
  slash = null,
  compact = false,
  inputRef,
  voice,
}: ComposerProps & { inputRef: RefObject<HTMLTextAreaElement | null>; voice: VoiceTypingView | null }) {
  const reply = variant === 'reply';
  const chat = variant === 'chat';
  // Chat, a Chat thread's reply box and Automations share one composer; other rooms keep the chip row.
  const one = reply || chat;
  // While voice typing records or works, its bar is the composer's row and the field waits hidden.
  const listening = voiceBarShown(voice);
  const fileRef = useRef<HTMLInputElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const words = useWebI18n();
  const { t } = words;
  const ids = useId();
  const listId = `${ids}-list`;
  // `@neo ` becomes `@Neo ` as it is typed.
  const hasMentionList = !!mentionList?.length;
  const targets = useMemo(() => composerMentionTargets(mentionables, viewerId), [mentionables, viewerId]);
  const autocorrect = useMentionAutocorrect(
    inputRef,
    targets,
    onValueChange,
    hasMentionList ? setCaret : undefined,
  );
  const hintId = `${ids}-hint`;
  const fileNoteId = `${ids}-file`;

  const commandList = prompts?.commands ?? NO_COMMANDS;
  // `/prompt` chosen: the popover switches to the saved everyday prompts list until Escape, a pick or a new draft.
  const [pickingPrompt, setPickingPrompt] = useState(false);
  // `/code` chosen: opens the T3 Code launcher modal (Prompt → Project → T3 Code model + effort).
  const [codeOpen, setCodeOpen] = useState(false);
  const command = activeCommand(value);
  const popoverKey = command ? `/${command.query}` : null;
  let popover: Popover = null;
  if (popoverKey && popoverKey !== dismissed && !pickingPrompt) {
    if (command && (skills.length > 0 || commandList.length > 0))
      popover = { kind: 'command', options: slashOptions(commandList, skills, command.query) };
  }
  const optionCount = popover?.options.length ?? 0;
  const activeIndex = optionCount ? Math.min(active, optionCount - 1) : -1;
  // `@` in a channel: who it can mean, while the caret is in an `@word` and no `/` list is open.
  const mention = !popover && !pickingPrompt && mentionList?.length ? activeMention(value, caret) : null;
  const mentionKey = mention ? `@${mention.start}:${mention.query}` : null;
  const mentionOptions =
    mention && mentionList && mentionKey !== dismissed
      ? mentionMatches(mentionList, mention.query, viewerId)
      : [];
  const mentionOpen = mentionOptions.length > 0;
  const mentionIndex = mentionOpen ? Math.min(active, mentionOptions.length - 1) : -1;
  const listOpen = (!!popover && optionCount > 0) || mentionOpen;
  const activeOption = popover ? activeIndex : mentionIndex;

  // Keep the highlighted option at the top whenever the query changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on every new query
  useEffect(() => setActive(0), [popoverKey, mentionKey]);
  // The highlighted row stays in view as ↑/↓ move through both groups.
  useEffect(() => {
    if (activeOption < 0) return;
    document.getElementById(`${listId}-${activeOption}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeOption, listId]);
  // Another draft closes the `/prompt` picker.
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes on every change of the draft
  useEffect(() => setPickingPrompt(false), [value]);
  const onCodeOpen = prompts?.onCodeOpen;
  useEffect(() => {
    if (!onCodeOpen) return;
    onCodeOpen(codeOpen);
    return () => onCodeOpen(false);
  }, [onCodeOpen, codeOpen]);

  // A long draft gets the box's whole width: once it runs past one line (or has a line break) the one composer's
  // buttons move under the text, and come back beside it when the box is empty again. Not before: a draft that
  // wrapped beside the buttons could fit on one line without them, and the buttons would jump back and forth.
  const [stacked, setStacked] = useState(false);
  // Cache computed lineHeight per textarea variant so typing avoids getComputedStyle on every keystroke.
  const lineHeightRef = useRef<{ one: boolean; value: number } | null>(null);
  // Remember the last applied height and layout state to avoid collapsing to `height: auto` on ordinary appends.
  const lastLayoutRef = useRef<{ value: string; stacked: boolean; listening: boolean; height: number }>({
    value: '',
    stacked: false,
    listening: false,
    height: 0,
  });
  // Grow with the draft up to about half the window, then scroll inside (CSS `max-height`); a paste grows it at once.
  // Measured again once the buttons moved under it (the text is wider then). Also applies a caret move queued by an
  // insertion.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the text or the row's layout changes
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const prev = lastLayoutRef.current;
    if (!value) {
      if (prev.height !== 0 || el.style.height !== '') el.style.height = '';
      if (one && stacked) setStacked(false);
      lastLayoutRef.current = { value, stacked: false, listening, height: 0 };
    } else {
      let cachedLine = lineHeightRef.current;
      if (!cachedLine || cachedLine.one !== one) {
        cachedLine = { one, value: Number.parseFloat(getComputedStyle(el).lineHeight) || 24 };
        lineHeightRef.current = cachedLine;
      }
      const line = cachedLine.value;
      const layoutFlipped = prev.stacked !== stacked || prev.listening !== listening;
      const mayHaveShrunk =
        layoutFlipped ||
        (prev.height > 0 &&
          (value.length < prev.value.length ||
            (!value.startsWith(prev.value) && !value.endsWith(prev.value))));
      if (mayHaveShrunk) el.style.height = 'auto';
      const sh = el.scrollHeight;
      const ch = el.clientHeight;
      let nextHeight = mayHaveShrunk ? 0 : prev.height;
      if (sh > 0 && (mayHaveShrunk || (prev.height === 0 ? sh > ch : sh > prev.height))) {
        if (mayHaveShrunk && sh <= line * 1.5 && !value.includes('\n')) {
          el.style.height = '';
          nextHeight = 0;
        } else {
          el.style.height = `${sh}px`;
          nextHeight = sh;
        }
      } else if (mayHaveShrunk) {
        el.style.height = '';
        nextHeight = 0;
      }
      if (one && !stacked && (value.includes('\n') || sh > line * 1.5)) setStacked(true);
      lastLayoutRef.current = { value, stacked, listening, height: nextHeight };
    }
    if (pendingCaret.current !== null) {
      el.setSelectionRange(pendingCaret.current, pendingCaret.current);
      if (hasMentionList) setCaret(pendingCaret.current);
      pendingCaret.current = null;
    }
  }, [value, stacked, one, listening]);

  useEffect(() => {
    if (focusKey === undefined) return;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    if (hasMentionList) setCaret(el.value.length);
  }, [focusKey, inputRef, hasMentionList]);

  const update = (next: { text: string; caret: number }) => {
    pendingCaret.current = next.caret;
    onValueChange(next.text);
    inputRef.current?.focus();
  };

  const choose = (index: number) => {
    if (!popover) return;
    const option = popover.options[index];
    if (!option) return;
    if (option.kind === 'skill') {
      update({ text: option.skill.insert, caret: option.skill.insert.length });
      return;
    }
    const cmd = option.command;
    if (cmd.kind === 'insert') {
      const text = cmd.insert ?? '';
      update({ text, caret: text.length });
      return;
    }
    if (cmd.kind === 'prompt' && prompts) {
      setPickingPrompt(true);
      return;
    }
    if (cmd.kind === 'code' && prompts) {
      pendingCaret.current = 0;
      onValueChange('');
      setCodeOpen(true);
    }
  };

  const chooseMention = (index: number) => {
    const target = mentionOptions[index];
    if (!mention || !target) return;
    update(insertMention(value, mention.start, caret, target, mentionList ?? []));
  };

  // The emoji button opens the reaction picker's grid; a pick goes in where the caret (or the selection) is.
  const [emojiAt, setEmojiAt] = useState<EmojiAnchor | null>(null);
  // The picker closes itself on any press outside it, the button included: a press on the button while it is open
  // only closes it, never opens it again at once.
  const emojiWasOpen = useRef(false);
  const toggleEmoji = (button: HTMLElement) => {
    if (emojiWasOpen.current) {
      emojiWasOpen.current = false;
      return;
    }
    const box = button.getBoundingClientRect();
    setEmojiAt({ left: box.left, right: box.right, top: box.top, bottom: box.bottom });
  };
  const pickEmoji = (char: string) => {
    const el = inputRef.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? start;
    rememberEmoji(char);
    update(insertAtSelection(value, start, end, char));
  };
  const emojiTool = (
    <button
      type="button"
      className={cx(styles.emojiButton, one && styles.emojiButtonChat)}
      aria-label={t('chat.composer.emoji')}
      aria-haspopup="dialog"
      aria-expanded={emojiAt !== null}
      title={t('chat.composer.emoji')}
      data-composer-emoji=""
      onPointerDown={() => {
        emojiWasOpen.current = emojiAt !== null;
      }}
      onClick={(event) => toggleEmoji(event.currentTarget)}
    >
      <Icon icon={Smile} size={one ? 18 : 16} />
    </button>
  );
  const emojiPickerEl = emojiAt && (
    <EmojiPicker
      anchor={emojiAt}
      label={t('emoji.forMessage')}
      quickLabel={t('emoji.common')}
      idle={t('emoji.pick')}
      onPick={pickEmoji}
      onClose={(restoreFocus) => {
        setEmojiAt(null);
        if (restoreFocus) inputRef.current?.focus();
      }}
    />
  );

  const closePicker = () => {
    setPickingPrompt(false);
    inputRef.current?.focus();
  };

  const uploading = attachments.some((a) => a.state === 'uploading');
  // Longer than this Whombat takes (AP-327): Send waits, the note says why.
  const tooLong = !messageFits(value.trim());
  const submit = () => {
    const text = value.trim();
    if (uploading || tooLong || listening) return;
    if (!text && !attachments.some((a) => a.state === 'ready')) return;
    onSubmit(text);
  };

  // Pasted files and screenshots become uploads; pasted text stays text.
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!onPickFiles) return;
    const files = [...(event.clipboardData?.files ?? [])];
    if (!files.length) return;
    event.preventDefault();
    onPickFiles(files);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    // Back in the field while `/prompt`'s picker is open: Escape goes back to the list, Enter waits for a prompt.
    if (pickingPrompt && (event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey))) {
      event.preventDefault();
      if (event.key === 'Escape') setPickingPrompt(false);
      return;
    }
    if (mentionOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setActive((mentionIndex + step + mentionOptions.length) % mentionOptions.length);
        return;
      }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        event.preventDefault();
        chooseMention(mentionIndex);
        return;
      }
      if (event.key === 'Escape') {
        // Close the list only; the shell must not close the pane behind it.
        event.preventDefault();
        setDismissed(mentionKey);
        return;
      }
    }
    if (popover && optionCount > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setActive((activeIndex + step + optionCount) % optionCount);
        return;
      }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        event.preventDefault();
        choose(activeIndex);
        return;
      }
    }
    if (
      event.key === 'ArrowUp' &&
      !value &&
      !attachments.length &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      onEditLast?.()
    ) {
      event.preventDefault();
      return;
    }
    if (popover && event.key === 'Escape') {
      // Close the list only; the shell must not close the pane or modal behind it.
      event.preventDefault();
      setDismissed(popoverKey);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  const onChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    if (slash && value === '' && event.target.value === '/') {
      slash.onOpen();
      return;
    }
    onValueChange(event.target.value);
    if (hasMentionList) setCaret(event.target.selectionStart ?? event.target.value.length);
    autocorrect(event, value);
  };

  const syncCaret = () => {
    if (!hasMentionList) return;
    const el = inputRef.current;
    if (el) setCaret(el.selectionStart ?? el.value.length);
  };

  const optionId = (i: number) => `${listId}-${i}`;

  const commandOptions = popover?.options.filter((o) => o.kind === 'command') ?? [];
  const skillOptions = popover?.options.filter((o) => o.kind === 'skill') ?? [];
  const optionRow = (o: SlashOption, i: number) => (
    <div
      key={o.kind === 'command' ? `c:${o.command.id}` : `s:${o.skill.name}`}
      id={optionId(i)}
      role="option"
      tabIndex={-1}
      aria-selected={i === activeIndex}
      className={cx(styles.option, i === activeIndex && styles.optionActive, styles.skillOption)}
      data-slash={o.kind}
      data-command={o.kind === 'command' ? o.command.id : undefined}
      onMouseDown={(e) => e.preventDefault()}
      onMouseEnter={() => setActive(i)}
      onClick={() => choose(i)}
      onKeyDown={() => {}}
    >
      {o.kind === 'command' ? (
        <>
          <span className={styles.skillHead}>
            <span className={styles.commandUsage}>/{o.command.name}</span>
          </span>
          <span className={styles.skillDescription} title={o.command.description}>
            {o.command.description}
          </span>
        </>
      ) : (
        <>
          <span className={styles.skillHead}>
            <span className={styles.commandUsage}>/{o.skill.name}</span>
          </span>
          <span className={styles.skillDescription} title={o.skill.description}>
            {o.skill.description}
          </span>
        </>
      )}
    </div>
  );

  const popoverEl =
    pickingPrompt && prompts ? (
      <div
        className={cx(styles.popover, reply && styles.popoverReply, styles.popoverWide)}
        data-prompt-picker=""
      >
        <PromptPicker
          prompts={prompts.list}
          onBack={closePicker}
          onPick={(chosen) => {
            setPickingPrompt(false);
            update({ text: chosen.text, caret: chosen.text.length });
          }}
        />
      </div>
    ) : popover ? (
      <div className={cx(styles.popover, reply && styles.popoverReply, styles.popoverWide)}>
        {optionCount === 0 ? (
          <>
            {commandList.length === 0 && (
              <span className={styles.popoverLabel}>{t('chat.composer.skillsLabel')}</span>
            )}
            <p className={styles.empty}>
              {commandList.length === 0 ? t('chat.composer.noSkill') : PROMPT_WEB_WORDS.nothing}
            </p>
          </>
        ) : commandOptions.length === 0 ? (
          <>
            <span className={styles.popoverLabel}>{t('chat.composer.skillsLabel')}</span>
            <div className={styles.options} role="listbox" id={listId} aria-label={t('chat.composer.skills')}>
              {skillOptions.map((o, i) => optionRow(o, i))}
            </div>
          </>
        ) : (
          <div
            className={styles.options}
            role="listbox"
            id={listId}
            aria-label={skillOptions.length ? PROMPT_WEB_WORDS.menuLabel : PROMPT_WORDS.commandsGroup}
          >
            {/* biome-ignore lint/a11y/useSemanticElements: a group of options inside the listbox */}
            <div role="group" aria-labelledby={`${listId}-commands`} className={styles.options}>
              <span id={`${listId}-commands`} className={styles.popoverLabel}>
                {PROMPT_WORDS.commandsGroup}
              </span>
              {commandOptions.map((o, i) => optionRow(o, i))}
            </div>
            {skillOptions.length > 0 && (
              // biome-ignore lint/a11y/useSemanticElements: a group of options inside the listbox
              <div
                role="group"
                aria-labelledby={`${listId}-skills`}
                className={cx(styles.options, styles.groupAfter)}
              >
                <span id={`${listId}-skills`} className={styles.popoverLabel}>
                  {t('chat.composer.skillsLabel')}
                </span>
                {skillOptions.map((o, i) => optionRow(o, commandOptions.length + i))}
              </div>
            )}
          </div>
        )}
      </div>
    ) : mentionOpen ? (
      <div className={cx(styles.popover, reply && styles.popoverReply)} data-mention-list="">
        <span className={styles.popoverLabel}>{t('mc.mentionLabel')}</span>
        <div className={styles.options} role="listbox" id={listId} aria-label={t('mc.mentionLabel')}>
          {mentionOptions.map((p, i) => (
            <div
              key={p.id}
              id={optionId(i)}
              role="option"
              tabIndex={-1}
              aria-selected={i === mentionIndex}
              className={cx(styles.option, i === mentionIndex && styles.optionActive)}
              data-mention-option={p.id}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => chooseMention(i)}
              onKeyDown={() => {}}
            >
              <PrincipalAvatar principal={p} size={24} />
              <span className={styles.mentionName}>{p.name}</span>
            </div>
          ))}
        </div>
      </div>
    ) : null;

  const attachmentsEl = attachments.length > 0 && (
    <ul
      className={cx(styles.attachments, reply && styles.replyAttachments)}
      aria-label={t('chat.composer.attachments')}
    >
      {attachments.map((a) => {
        const pct = Math.round(a.progress * 100);
        return (
          <li key={a.localId} className={cx(styles.attachment, a.state === 'failed' && styles.failed)}>
            <span className={styles.attachmentName} title={a.name}>
              {a.name}
            </span>
            <span className={styles.attachmentStatus} role={a.state === 'failed' ? 'alert' : undefined}>
              {uploadStatusText(a)}
            </span>
            {a.state === 'uploading' && (
              <span
                className={styles.progress}
                role="progressbar"
                aria-label={t('chat.composer.uploading', { name: a.name })}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={pct}
              >
                <span className={styles.progressFill} style={{ width: `${pct}%` }} />
              </span>
            )}
            {a.state === 'failed' && onRetryAttachment && (
              <button
                type="button"
                className={styles.retryAttachment}
                aria-label={t('chat.composer.retryFile', { name: a.name })}
                onClick={() => onRetryAttachment(a.localId)}
              >
                {t('chat.composer.retry')}
              </button>
            )}
            {onRemoveAttachment && (
              <button
                type="button"
                className={styles.removeAttachment}
                aria-label={t(
                  a.state === 'uploading' ? 'chat.composer.cancelFile' : 'chat.composer.removeFile',
                  {
                    name: a.name,
                  },
                )}
                title={a.state === 'uploading' ? t('common.cancel') : t('chat.composer.remove')}
                onClick={() => onRemoveAttachment(a.localId)}
              >
                ×
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );

  // `role="combobox"` on the wrapper, not the `<textarea>`: ARIA-in-HTML disallows overriding a textarea's implicit
  // "textbox" role (axe `aria-allowed-role`), so the combobox owner is this div (aria-owns reaches the listbox even though
  // it isn't a DOM descendant) and the textarea keeps its default textbox role plus the autocomplete wiring. The div is
  // never the focus target: the textarea inside receives and keeps focus, and a tabIndex here would add a redundant stop.
  const fieldEl = (
    // biome-ignore lint/a11y/useFocusableInteractive: the textarea inside takes and keeps focus (see above).
    <div
      role="combobox"
      hidden={(listening && !one) || undefined}
      aria-label={destination ?? placeholder}
      aria-haspopup="listbox"
      aria-owns={listOpen ? listId : undefined}
      aria-expanded={listOpen}
    >
      <textarea
        ref={inputRef}
        rows={1}
        className={one ? styles.chatInput : styles.input}
        value={value}
        placeholder={placeholder}
        aria-label={destination ?? placeholder}
        aria-describedby={one ? undefined : hintId}
        aria-autocomplete="list"
        aria-controls={listOpen ? listId : undefined}
        aria-activedescendant={listOpen && activeOption >= 0 ? optionId(activeOption) : undefined}
        onChange={onChange}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        onKeyUp={syncCaret}
        onClick={syncCaret}
        onSelect={syncCaret}
      />
    </div>
  );

  const fileInput = onPickFiles && (
    <input
      ref={fileRef}
      type="file"
      multiple
      hidden
      onChange={(e) => {
        const files = [...(e.target.files ?? [])];
        if (files.length) onPickFiles(files);
        e.target.value = '';
      }}
    />
  );
  const fileNote = !onPickFiles && (
    <span id={fileNoteId} className={styles.srOnly}>
      {t('chat.composer.uploadsUnavailable')}
    </span>
  );
  const fileTool = one ? (
    <>
      <button
        type="button"
        className={cx(styles.fileButton, !onPickFiles && styles.toolDisabled)}
        aria-disabled={!onPickFiles}
        aria-describedby={onPickFiles ? undefined : fileNoteId}
        aria-label={t('chat.composer.attach')}
        title={onPickFiles ? t('chat.composer.attach') : t('chat.composer.uploadsUnavailable')}
        data-composer-attach=""
        onClick={() => {
          if (onPickFiles) fileRef.current?.click();
        }}
      >
        <Icon icon={Paperclip} size={16} />
        {compact ? null : <span>{t('chat.composer.file')}</span>}
      </button>
      {fileNote}
      {fileInput}
    </>
  ) : (
    <>
      <button
        type="button"
        className={cx(styles.tool, !onPickFiles && styles.toolDisabled)}
        aria-disabled={!onPickFiles}
        aria-describedby={onPickFiles ? undefined : fileNoteId}
        title={onPickFiles ? t('chat.composer.attach') : t('chat.composer.uploadsUnavailable')}
        onClick={() => {
          if (onPickFiles) fileRef.current?.click();
        }}
      >
        {t('chat.composer.fileChip')}
      </button>
      {fileNote}
      {fileInput}
    </>
  );

  const summaryEl = (
    <span className={styles.srOnly} aria-live="polite" data-testid="upload-summary">
      {uploadsSummary(attachments, words)}
    </span>
  );

  const noteText = tooLong ? tooLongNote() : (voice?.error ?? notice);

  const codeModalEl = useMemo(
    () =>
      prompts ? (
        <CodeJobModal
          open={codeOpen}
          onOpenChange={setCodeOpen}
          prompts={prompts.list}
          projects={prompts.projects}
          models={prompts.models}
          {...(prompts.parts ? { parts: prompts.parts } : {})}
          goOnOffered={prompts.goOnOffered === true}
          sameAiOffered={prompts.sameAiOffered === true}
          onRunSaved={prompts.use}
          onRunCustom={prompts.runCustom}
        />
      ) : null,
    [prompts, codeOpen],
  );

  if (one) {
    // The one composer of Chat, its threads and Automations: the field, “File” with its paperclip, the model's mark and
    // the round send, which fills only once there is something to send. Only the words in the field differ by place.
    const ready = !!value.trim() || attachments.some((a) => a.state === 'ready');
    const held = uploading || tooLong;
    return (
      <div
        className={cx(
          reply ? styles.replyRoot : place === 'page' ? styles.pageDock : styles.chatDock,
          compact && styles.compact,
        )}
        data-composer={reply ? 'reply' : place === 'page' ? 'page' : 'chat'}
      >
        {codeModalEl}
        {emojiPickerEl}
        <div className={styles.chatCard}>
          {destination && (
            <div className={styles.destination} data-destination="" title={destination}>
              {destination}
            </div>
          )}
          {popoverEl}
          {attachmentsEl}
          {summaryEl}
          <div className={styles.chatRow} data-stacked={stacked || undefined}>
            <div className={styles.chatField} hidden={listening || undefined}>
              {fieldEl}
            </div>
            {listening ? (
              <VoiceBar voice={voice} size="chat" />
            ) : (
              <>
                {slash ? (
                  <button
                    type="button"
                    className={styles.slashButton}
                    aria-label={slash.label}
                    title={slash.label}
                    data-composer-slash=""
                    onClick={slash.onOpen}
                  >
                    /
                  </button>
                ) : null}
                {fileTool}
                {compact ? null : emojiTool}
                {runtimeTool}
                {voice ? <MicButton voice={voice} size="chat" /> : null}
                <button
                  type="button"
                  className={cx(styles.send, ready && !held && styles.sendReady)}
                  onClick={submit}
                  aria-label={t('chat.composer.send')}
                  aria-disabled={held || undefined}
                  title={
                    uploading
                      ? t('chat.composer.waitForUploads')
                      : tooLong
                        ? tooLongNote()
                        : t('chat.composer.send')
                  }
                  data-ready={(ready && !held) || undefined}
                >
                  <Icon icon={ArrowUp} size={18} />
                </button>
              </>
            )}
          </div>
        </div>
        <div className={reply ? styles.replyNotice : styles.chatNotice} aria-live="polite">
          {noteText}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.dock}>
      {codeModalEl}
      {emojiPickerEl}
      <div className={styles.card}>
        {popoverEl}
        {attachmentsEl}
        {summaryEl}
        {fieldEl}
        {listening ? <VoiceBar voice={voice} size="reply" /> : null}
        <div className={styles.tools} hidden={listening || undefined}>
          {commandTool && (
            <button
              type="button"
              className={styles.tool}
              data-composer-command=""
              onClick={() =>
                update(
                  value.trim() === ''
                    ? { text: '/', caret: 1 }
                    : insertTrigger(value, inputRef.current?.selectionStart ?? value.length, '/'),
                )
              }
            >
              {t('chat.composer.commandChip')}
            </button>
          )}
          {fileTool}
          {emojiTool}
          {voice ? <MicButton voice={voice} size="reply" /> : null}
          <span id={hintId} className={styles.hint}>
            {hint}
          </span>
          <Button
            variant="primary"
            size="md"
            padX={16}
            padY={7}
            onClick={submit}
            aria-disabled={uploading || tooLong || undefined}
            title={uploading ? t('chat.composer.waitForUploads') : tooLong ? tooLongNote() : undefined}
          >
            {t('chat.composer.send')}
          </Button>
        </div>
      </div>
      <div
        className={styles.notice}
        aria-live="polite"
        title={tooLong ? tooLongNote() : typeof notice === 'string' ? notice : undefined}
      >
        {noteText}
      </div>
    </div>
  );
}
