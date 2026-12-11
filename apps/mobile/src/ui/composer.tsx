/**
 * The chat composer: the pill input ("Ask Dusty anything", 46dp, radius 23, send button on the right), its "+" menu,
 * attachment chips, voice typing bar, and the bottom bar that rests on the keyboard and lines up across split panes.
 *
 * The text field grows up to 40 % of the screen, bounded by the height actually left inside `KeyboardAvoidingView`
 * above the keyboard (less any cards, chips, popups or notes sharing that space), so a long message scrolls inside
 * the box instead of growing down behind the keyboard.
 */

import { autocorrectComposerMention, type UploadItem } from '@whombat/client';
import type { MentionTarget } from '@whombat/core';
import { type ReactNode, useContext, useEffect, useId, useRef, useState } from 'react';
import { Platform, useWindowDimensions, View, type ViewStyle } from 'react-native';
import Reanimated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { canSend } from '../data/attachments';
import { composerAboveMaxHeight, composerMaxHeight } from '../data/chatInbox';
import { useI18n, useMobileT } from '../i18n';
import { ComposerLineContext, GlassBarRoomContext } from '../navigation/panes';
import { Text } from '../theme/Text';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { textMetrics } from '../theme/type';
import { useComposerVoice, type VoiceSource } from '../voice/useComposerVoice';
import { MicButton, VoiceBar } from '../voice/VoiceBar';
import { type AddChoice, UploadChips } from './attachments';
import { PlusButton } from './composerButtons';
import { haptic } from './haptics';
import { ArrowUp } from './icons';
import { ABOVE_KEYBOARD, type BelowComposer, composerBottomPadding } from './insets';
import { useKeyboardPadding, useKeyboardRoom } from './keyboard';
import { useBelowScreen } from './screenBottom';
import { Touchable } from './Touchable';

const NO_TARGETS: readonly MentionTarget[] = [];
const NO_ADDS: readonly AddChoice[] = [];
/** The pill's 32dp buttons over its bottom: in the middle of its 44dp row on one line, and kept there as it grows. */
const BUTTON_LIFT = (44 - 32) / 2;
/** Vertical bar chrome around the text field: top hairline (1), top padding (10), pill top & bottom borders (2). */
const BAR_STATIC_CHROME = 1 + 10 + 2;

/**
 * The send button's look, the same in Chat, threads and Automations: with nothing to send an outline in `line2` with a
 * `mut` arrow; with something, filled `btn` with a `btnfg` arrow.
 */
export function sendLook(
  theme: ReturnType<typeof useTheme>,
  ready: boolean,
): { box: ViewStyle; arrow: string } {
  return {
    box: {
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: ready ? theme.colors.btn : 'transparent',
      borderWidth: ready ? 0 : 1,
      borderColor: theme.colors.line2,
    },
    arrow: ready ? theme.colors.btnfg : theme.colors.mut,
  };
}

/**
 * After a correction replaced the text (same length), the caret goes back where it was: the field may otherwise move
 * it to the end when the new text arrives.
 */
export function keepCaret(field: { current: TextInput | null }, caret: number): void {
  requestAnimationFrame(() => field.current?.setSelection(caret, caret));
}

/**
 * Pill composer: "Ask Dusty anything", 46dp, radius 23, send button on the right. With `adds`, one "+" on the left opens
 * what can go in (a photo or a file, the saved prompts: iOS's own menu on iPhone, a sheet elsewhere); files' chips sit
 * above the pill, and Send works with files alone once they are up. Return types a new line (lists, code blocks,
 * paragraphs) and the button sends (MX-02). What is typed is handed to `onTextChange` (the kept draft) and `keptDraft`
 * comes back into an empty composer. With `voice`, the mic of voice typing before Send (docs/decisions/dictation.md
 * DT-01): while it records the pill is the recording bar, and the words go in at the cursor, never sent by themselves; a
 * failure shows under the pill for a moment. `above` draws over the pill from the text (the prompts a `/` word matches).
 */
export function Composer({
  placeholder,
  onSend,
  disabled,
  adds = NO_ADDS,
  onAdd,
  attachments = [],
  onRemoveAttachment,
  onRetryAttachment,
  canRetryAttachment = () => true,
  fill = null,
  mentionTargets = NO_TARGETS,
  keptDraft = '',
  onTextChange,
  tool = null,
  voice: voiceSource = null,
  voiceKey,
  note = null,
  focusKey = 0,
  above,
  occupiedAbove = 0,
  onChromeHeight,
}: {
  placeholder: string;
  /**
   * Over the pill, from what is typed: the person's prompts that match a `/` word (prompts-phone.md), or channel
   * mentions; nothing while voice typing records. Receives the height cap that keeps the pill above the keyboard.
   */
  above?: (text: string, maxHeight: number) => ReactNode;
  /** Under the reply box, quietly: "A reply opens it again." in a settled thread (chat-settle.md AP-6154). */
  note?: string | null;
  /** A new number puts the cursor in the box (a new chat the person asked for); 0 leaves it where it is. */
  focusKey?: number;
  /** Sends the text. */
  onSend: (text: string) => void;
  disabled?: boolean;
  /** What the "+" offers: the photo / file choices (docs/decisions/bp-attachments.md), the saved prompts; none, no "+". */
  adds?: readonly AddChoice[];
  onAdd?: (id: string) => void;
  attachments?: readonly UploadItem[];
  onRemoveAttachment?: (localId: string) => void;
  onRetryAttachment?: (localId: string) => void;
  /** Whether a failed chip offers Retry (not for a file that can never go up as it is). */
  canRetryAttachment?: (localId: string) => boolean;
  /** Puts this text in the composer (a suggestion, AP-231); a new `seq` fills it again. */
  fill?: { text: string; seq: number } | null;
  /** Who `@Name` means: `@neo ` is corrected to `@Neo ` as it is typed (AP-607, Whombat MS-C03). */
  mentionTargets?: readonly MentionTarget[];
  /** What was typed here and not sent (MX-02): shown when the composer is still empty. */
  keptDraft?: string;
  /** Every change of the text, to keep it as the draft. */
  onTextChange?: (text: string) => void;
  /** In the pill before the "+": the Chat's "what answers" icon (chat-runtime-icon.md AP-2962). */
  tool?: ReactNode;
  /** Where voice typing's recordings go; null: no mic. */
  voice?: VoiceSource | null;
  /** Which draft this is (a conversation, a thread): a recording for another one is dropped. Default `placeholder`. */
  voiceKey?: string;
  /** Height taken by sibling views above the composer inside the same `KeyboardAvoidingView` (cards, outbox, etc.). */
  occupiedAbove?: number;
  /** Reports the bar's own non-text height (padding, borders, upload chips, error/note) so siblings can budget space. */
  onChromeHeight?: (height: number) => void;
}) {
  const { tClient } = useI18n();
  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const below = useBelowScreen();
  const glassRoom = useContext(GlassBarRoomContext);
  const composerBelow: BelowComposer = below === 'edge' ? 'nothing' : below;
  const rest = composerBottomPadding(insets.bottom, composerBelow, glassRoom);
  const room = useKeyboardRoom();
  const [text, setText] = useState(keptDraft);
  // The latest text, ahead of React's re-render: two quick changes (Enter picking a mention, then another key) must read
  // the text the first one left, and a send clears it at once.
  const draft = useRef(keptDraft);
  const field = useRef<TextInput>(null);
  useEffect(() => {
    if (!fill) return;
    draft.current = fill.text;
    setText(fill.text);
    // Words put in are for writing on; an emptied box (a prompt sent for the person) leaves the keyboard as it is.
    if (fill.text) field.current?.focus();
  }, [fill]);
  useEffect(() => {
    if (focusKey) field.current?.focus();
  }, [focusKey]);
  // A draft read from the device after this opened goes in, unless something was typed meanwhile (MX-02).
  useEffect(() => {
    if (!keptDraft || draft.current) return;
    draft.current = keptDraft;
    setText(keptDraft);
  }, [keptDraft]);
  const textChanged = useRef(onTextChange);
  textChanged.current = onTextChange;
  useEffect(() => {
    textChanged.current?.(text);
  }, [text]);
  // Where the cursor is, for the words voice typing puts in, and how they go in.
  const selection = useRef({ start: keptDraft.length, end: keptDraft.length });
  const commit = (next: string, at: { start: number; end: number }) => {
    draft.current = next;
    selection.current = at;
    setText(next);
    keepCaret(field, at.start);
  };
  const voice = useComposerVoice(voiceSource, {
    ownerKey: voiceKey ?? placeholder,
    text,
    selection: () => selection.current,
    commit,
  });
  const listening = voice.active;
  const sendable = canSend(text, attachments);
  const send = () => {
    const value = draft.current.trim();
    if (disabled || listening || !canSend(value, attachments)) return;
    draft.current = '';
    haptic('send');
    onSend(value);
    setText('');
  };
  const input = textMetrics({ size: 15.5 });
  const windowHeight = useWindowDimensions().height;
  // Measure non-input parts of the bar independently so their heights never form a cycle with `maxHeight`.
  const [popupHeight, setPopupHeight] = useState(0);
  const [chipsHeight, setChipsHeight] = useState(0);
  const [belowHeight, setBelowHeight] = useState(0);
  const hasChips = !!onRemoveAttachment && !!onRetryAttachment && attachments.length > 0;
  const hasBelow = !!voice.error || !!note;
  const activeChipsHeight = hasChips ? chipsHeight : 0;
  const activeBelowHeight = hasBelow ? belowHeight : 0;
  const barChrome = BAR_STATIC_CHROME + (room.keyboardOpen ? ABOVE_KEYBOARD : rest);
  const ownChrome = barChrome + activeChipsHeight + activeBelowHeight;
  const chromeReported = useRef(onChromeHeight);
  chromeReported.current = onChromeHeight;
  useEffect(() => {
    chromeReported.current?.(ownChrome);
  }, [ownChrome]);
  const aboveMaxHeight = composerAboveMaxHeight(
    room.available !== null ? { available: room.available, occupied: occupiedAbove + ownChrome } : null,
  );
  const popupNode = above && !listening ? above(text, aboveMaxHeight) : null;
  const activePopupHeight = popupNode ? popupHeight : 0;
  // A long message grows the box up to 40 % of the screen, bounded by the room left above the keyboard.
  const maxHeight = composerMaxHeight(
    windowHeight,
    room.available !== null
      ? { available: room.available, occupied: occupiedAbove + ownChrome + activePopupHeight }
      : null,
  );
  const resting = !text && attachments.length === 0 && !listening;
  const plus = adds.length > 0 && !!onAdd;
  return (
    <ComposerBar resting={resting} rest={rest}>
      {popupNode ? (
        <View
          onLayout={(e) => {
            const h = Math.round(e.nativeEvent.layout.height);
            setPopupHeight((prev) => (prev === h ? prev : h));
          }}
        >
          {popupNode}
        </View>
      ) : null}
      {hasChips ? (
        <View
          onLayout={(e) => {
            const h = Math.round(e.nativeEvent.layout.height);
            setChipsHeight((prev) => (prev === h ? prev : h));
          }}
        >
          <UploadChips
            items={attachments}
            onRemove={onRemoveAttachment}
            onRetry={onRetryAttachment}
            canRetry={canRetryAttachment}
          />
        </View>
      ) : null}
      {/* The buttons keep to the last line as a draft grows; on one line they sit in the middle, 6dp off the bottom. */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'flex-end',
          gap: 10,
          minHeight: 46,
          paddingLeft: tool || plus ? 7 : 16,
          paddingRight: 8,
          borderRadius: 23,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          backgroundColor: theme.colors.sf,
        }}
      >
        {listening ? <VoiceBar voice={voice} /> : null}
        {(tool || plus) && !listening ? (
          // The icons sit closer to each other than to the field (the mockup's 4dp).
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: BUTTON_LIFT }}>
            {tool}
            {plus ? <PlusButton choices={adds} onPick={onAdd} disabled={disabled} /> : null}
          </View>
        ) : null}
        <TextInput
          ref={field}
          value={text}
          onChangeText={(v) => {
            const fixed = autocorrectComposerMention({ previous: draft.current, next: v }, mentionTargets);
            draft.current = fixed?.text ?? v;
            setText(draft.current);
            if (fixed) keepCaret(field, fixed.caret);
          }}
          onSelectionChange={(e) => {
            selection.current = e.nativeEvent.selection;
          }}
          placeholder={placeholder}
          placeholderTextColor={theme.colors.mut}
          // VoiceOver reads the placeholder itself; a label the same would say it twice.
          accessibilityLabel={Platform.OS === 'ios' ? undefined : placeholder}
          multiline
          submitBehavior="newline"
          editable={!disabled}
          selectionColor={theme.colors.brand}
          cursorColor={theme.colors.ink}
          style={{
            // Kept while voice typing records (its text and cursor stay), out of sight.
            display: listening ? 'none' : 'flex',
            flex: 1,
            maxHeight,
            paddingVertical: 11,
            paddingHorizontal: 0,
            color: theme.colors.ink,
            fontFamily: input.fontFamily,
            fontSize: input.fontSize,
            lineHeight: input.lineHeight,
            includeFontPadding: false,
            textAlignVertical: 'center',
          }}
        />
        {listening ? null : (
          <>
            <View style={{ marginBottom: BUTTON_LIFT }}>
              <MicButton voice={voice} disabled={disabled} />
            </View>
            <Touchable
              onPress={send}
              disabled={!sendable}
              accessibilityLabel={tClient('reports.send')}
              accessibilityHint={
                attachments.some((a) => a.state === 'uploading')
                  ? tMobile('ui.waits-for-the-upload-to-finish')
                  : undefined
              }
              accessibilityState={{ disabled: !sendable }}
              ringRadius={16}
              // 44dp with the mic's beside it, the two not overlapping across the 10dp between them.
              hitSlop={{ top: 6, bottom: 6, left: 5, right: 7 }}
              style={{
                width: 32,
                height: 32,
                borderRadius: 16,
                marginBottom: BUTTON_LIFT,
                ...sendLook(theme, sendable).box,
              }}
            >
              <ArrowUp size={18} color={sendLook(theme, sendable).arrow} strokeWidth={2.25} />
            </Touchable>
          </>
        )}
      </View>
      {hasBelow ? (
        <View
          onLayout={(e) => {
            const h = Math.round(e.nativeEvent.layout.height);
            setBelowHeight((prev) => (prev === h ? prev : h));
          }}
        >
          {voice.error ? (
            <Text
              size={13}
              lh={1.4}
              color={theme.colors.bad}
              accessibilityLiveRegion="polite"
              style={{ paddingTop: 6 }}
            >
              {voice.error}
            </Text>
          ) : null}
          {note ? (
            <Text size={12} lh={1.4} color={theme.colors.mut} style={{ paddingTop: 6, paddingHorizontal: 8 }}>
              {note}
            </Text>
          ) : null}
        </View>
      ) : null}
    </ComposerBar>
  );
}

/**
 * The bar a reply box sits in: a hairline over it, the room the gesture area or the tab bar needs under it, and on the
 * keyboard while that is up, moving with it. With two pages it is as tall as the tallest bar at rest, so the lines over
 * the boxes meet across the divider; `resting` says whether what is in it is at rest now (nothing typed, attached or
 * recording).
 */
function ComposerBar({ resting, rest, children }: { resting: boolean; rest: number; children: ReactNode }) {
  const theme = useTheme();
  const line = useContext(ComposerLineContext);
  const report = line?.report;
  const id = useId();
  useEffect(() => (report ? () => report(id, null) : undefined), [report, id]);
  // With the keyboard up the gesture area is under it: the box sits on the keyboard, and travels with it.
  const padding = useKeyboardPadding(rest, ABOVE_KEYBOARD);
  const inner = useRef(0);
  const reportRest = () => {
    if (report && resting && inner.current) report(id, inner.current + 10 + rest + 1);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: what is in the bar reports through its own layout
  useEffect(reportRest, [rest]);
  return (
    <Reanimated.View
      style={[
        {
          paddingHorizontal: 14,
          borderTopWidth: 1,
          borderTopColor: theme.colors.line,
          backgroundColor: theme.colors.bg,
        },
        padding,
      ]}
    >
      {/* The bars line up at rest; the keyboard takes only the room under the box, so nothing grows over it. */}
      <View
        style={{
          minHeight: line ? line.height - rest - 1 : undefined,
          justifyContent: 'flex-end',
          paddingTop: 10,
        }}
      >
        <View
          onLayout={(e) => {
            inner.current = e.nativeEvent.layout.height;
            reportRest();
          }}
        >
          {children}
        </View>
      </View>
    </Reanimated.View>
  );
}
