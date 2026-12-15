/**
 * Default `/` commands, `/prompt` (saved everyday prompts) and `/code` (T3 Code launcher) in the person's Chat on the
 * phone. Typing `/` lists matching commands over the composer pill; `+` also opens Prompts and (when T3 Code is
 * connected at Manage) Run in T3 Code.
 */

import { chatPrompts, defaultSlashCommands, promptWords, type SlashCommand } from '@whombat/client';
import type { ChatRoom, UsePromptResponse } from '@whombat/core';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { CODE_ADD, PROMPTS_ADD, promptsHint } from '../data/chatInbox';
import { type PromptRow, promptRow, slashCommandRows } from '../data/prompts';
import { usePrompts } from '../data/usePrompts';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import type { AddChoice } from '../ui/attachments';
import { Code2, SquareSlash } from '../ui/icons';
import { Sheet, useAfterSheet } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { CodeJobSheet } from './CodeJobSheet';

export interface PromptsInChat {
  /** Opens your saved everyday prompts in a sheet (`+` → Prompts). */
  open: () => void;
  /** Opens the `/code` launcher sheet (`+` → Run in T3 Code). */
  openCode: () => void;
  /** Whether `/code` is offered here (prompts supported and T3 Code connected at Manage). */
  canCode: boolean;
  /** The person's own messages here offer Save as prompt (the Whombat supports prompts). */
  canSave: boolean;
  /** The `+` menu choices contributed by prompts and `/code`. */
  adds: AddChoice[];
  /** Handles a `+` menu choice if it belongs to prompts or `/code`. */
  onAdd: (id: string) => boolean;
  /** Over the pill: the default `/` commands matching the draft. */
  above: (text: string, maxHeight?: number) => ReactNode;
  /** The sheets: saved everyday prompts, and the `/code` T3 Code launcher. */
  sheets: ReactNode;
}

/**
 * Slash commands and prompts in a composer of the person's Chat (`room` 'chat'), its top level or a thread
 * (`threadRootId`); null elsewhere. `fill` puts text in the draft ('' empties it), `onUsed` gets the message posted
 * by `/code`. `t3ProjectId`: the project `/code` runs on, chosen from the start (a project's chat).
 */
export function usePromptsInChat({
  room,
  conversationId,
  threadRootId,
  fill,
  onUsed,
  t3ProjectId = null,
}: {
  room: ChatRoom | null;
  conversationId: string | null;
  threadRootId: string | null;
  fill: (text: string) => void;
  onUsed: (used: UsePromptResponse) => void;
  t3ProjectId?: string | null;
}): PromptsInChat | null {
  const { rawLocale } = useI18n();
  const promptWordsHere = promptWords(rawLocale);
  const here = usePrompts(room === 'chat');
  const prompts = here.prompts;
  const promptsAvailable = prompts !== null;
  const canCode = promptsAvailable && here.t3Connected !== false;
  const [listOpen, setListOpen] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);
  const [codeOpening, setCodeOpening] = useState(0);
  const after = useAfterSheet();

  const commands = useMemo(
    () =>
      room === 'chat'
        ? defaultSlashCommands({
            promptsAvailable,
            t3Connected: here.t3Connected !== false,
            locale: rawLocale,
          })
        : [],
    [room, promptsAvailable, here.t3Connected, rawLocale],
  );
  const everyday = useMemo(() => chatPrompts(prompts ?? []), [prompts]);
  const everydayById = useMemo(() => new Map(everyday.map((p) => [p.id, p])), [everyday]);

  const openCode = useCallback(() => {
    setCodeOpening((n) => n + 1);
    setCodeOpen(true);
  }, []);

  const chooseCommand = useCallback(
    (cmd: SlashCommand) => {
      if (cmd.kind === 'insert') {
        fill(cmd.insert ?? '');
        return;
      }
      if (cmd.kind === 'prompt') {
        fill('');
        setListOpen(true);
        return;
      }
      if (cmd.kind === 'code') {
        fill('');
        openCode();
      }
    },
    [fill, openCode],
  );

  const above = useCallback(
    (text: string, maxHeight = 232) => {
      const rows = slashCommandRows(commands, text);
      return rows ? <SlashList rows={rows} maxHeight={maxHeight} onPick={chooseCommand} /> : null;
    },
    [commands, chooseCommand],
  );

  const open = useCallback(() => setListOpen(true), []);
  const adds = useMemo<AddChoice[]>(
    () => [
      ...(canCode
        ? [
            {
              id: CODE_ADD,
              label: promptWordsHere.code.title,
              hint: promptWordsHere.code.hint,
              Icon: Code2,
              symbol: 'chevron.left.forwardslash.chevron.right',
            },
          ]
        : []),
      ...(promptsAvailable
        ? [
            {
              id: PROMPTS_ADD,
              label: promptWordsHere.title,
              hint: promptsHint(rawLocale),
              Icon: SquareSlash,
              symbol: 'slash.circle',
            },
          ]
        : []),
    ],
    [
      canCode,
      promptsAvailable,
      promptWordsHere.code.hint,
      promptWordsHere.code.title,
      promptWordsHere.title,
      rawLocale,
    ],
  );
  const onAdd = useCallback(
    (id: string) => {
      if (id === CODE_ADD) {
        openCode();
        return true;
      }
      if (id === PROMPTS_ADD) {
        open();
        return true;
      }
      return false;
    },
    [open, openCode],
  );

  if (room !== 'chat' || !conversationId) return null;
  return {
    canSave: promptsAvailable,
    canCode,
    open,
    openCode,
    adds,
    onAdd,
    above,
    sheets: (
      <>
        <Sheet
          visible={listOpen}
          onClose={() => setListOpen(false)}
          onDismissed={after.onDismissed}
          label={promptWordsHere.savedPicker.title}
          closeLabel={promptWordsHere.cancel}
          surface="sf"
          maxHeight="80%"
        >
          <SheetHead title={promptWordsHere.savedPicker.title} subtitle={null} />
          {everyday.length ? null : <QuietLine text={promptWordsHere.savedPicker.empty} />}
          <ScrollView keyboardShouldPersistTaps="handled">
            <PromptRows
              rows={everyday.map(promptRow)}
              onPick={(id) => {
                const chosen = everydayById.get(id);
                setListOpen(false);
                if (chosen) fill(chosen.text);
              }}
            />
          </ScrollView>
        </Sheet>
        <CodeJobSheet
          visible={codeOpen}
          opening={codeOpening}
          prompts={prompts ?? []}
          conversationId={conversationId}
          threadRootId={threadRootId}
          t3ProjectId={t3ProjectId}
          onClose={() => setCodeOpen(false)}
          onUsed={(used) => {
            setCodeOpen(false);
            fill('');
            onUsed(used);
          }}
        />
      </>
    ),
  };
}

/** Over the pill while the draft is a `/` word: the default commands that match. */
function SlashList({
  rows,
  maxHeight = 232,
  onPick,
}: {
  rows: readonly SlashCommand[];
  maxHeight?: number;
  onPick: (cmd: SlashCommand) => void;
}) {
  const { rawLocale } = useI18n();
  const promptWordsHere = promptWords(rawLocale);
  const theme = useTheme();
  return (
    <View
      accessibilityLabel={promptWordsHere.commandsGroup}
      style={{
        maxHeight,
        marginBottom: 8,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
        overflow: 'hidden',
      }}
    >
      <Text
        size={10.5}
        weight={500}
        mono
        uppercase
        tracking={0.06}
        color={theme.colors.mut}
        accessibilityRole="header"
        style={{ paddingHorizontal: 14, paddingTop: 10, paddingBottom: 4 }}
      >
        {promptWordsHere.commandsGroup}
      </Text>
      <ScrollView keyboardShouldPersistTaps="always">
        {rows.map((cmd, i) => (
          <Touchable
            key={cmd.id}
            onPress={() => onPick(cmd)}
            feedback="wash"
            accessibilityRole="button"
            accessibilityLabel={`/${cmd.name}. ${cmd.description}`}
            style={{
              minHeight: 48,
              justifyContent: 'center',
              gap: 2,
              paddingVertical: 8,
              paddingHorizontal: 14,
              borderTopWidth: i === 0 ? 0 : 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <Text size={14} weight={600} mono numberOfLines={1}>
              /{cmd.name}
            </Text>
            <Text size={12.5} lh={1.4} color={theme.colors.mut} numberOfLines={1}>
              {cmd.description}
            </Text>
          </Touchable>
        ))}
      </ScrollView>
    </View>
  );
}

/** Saved prompts as rows: the title over its first line, each one button. */
function PromptRows({ rows, onPick }: { rows: readonly PromptRow[]; onPick: (id: string) => void }) {
  const theme = useTheme();
  return (
    <View>
      {rows.map((r, i) => (
        <Touchable
          key={r.id}
          onPress={() => onPick(r.id)}
          feedback="wash"
          accessibilityRole="button"
          accessibilityLabel={r.label}
          style={{
            minHeight: 56,
            justifyContent: 'center',
            gap: 2,
            paddingVertical: 11,
            paddingHorizontal: 18,
            borderTopWidth: i === 0 ? 0 : 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <Text size={15.5} weight={600} numberOfLines={1}>
            {r.title}
          </Text>
          <Text size={13.5} lh={1.4} color={theme.colors.mut} numberOfLines={1}>
            {r.preview}
          </Text>
        </Touchable>
      ))}
    </View>
  );
}

/** A quiet line in a sheet (nothing to list yet). */
function QuietLine({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={13.5} lh={1.45} color={theme.colors.mut} style={{ paddingHorizontal: 18, paddingBottom: 12 }}>
      {text}
    </Text>
  );
}

/** A sheet's title (18/700) over its quiet line, as the AI sheet has them. */
function SheetHead({ title, subtitle }: { title: string; subtitle: string | null }) {
  const theme = useTheme();
  return (
    <View style={{ paddingHorizontal: 18, paddingTop: 4, paddingBottom: 12, gap: 3 }}>
      <Text size={18} weight={700} accessibilityRole="header">
        {title}
      </Text>
      {subtitle ? (
        <Text size={13.5} lh={1.4} color={theme.colors.mut} numberOfLines={2}>
          {subtitle}
        </Text>
      ) : null}
    </View>
  );
}
