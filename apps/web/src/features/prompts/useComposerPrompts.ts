import { defaultSlashCommands } from '@whombat/client';
import { usePromptParts } from '@whombat/client/react';
import type { Prompt, PromptAi, PromptPart, PromptProject } from '@whombat/core';
import { useCallback, useMemo, useState } from 'react';
import { PROMPT_WORDS } from '../../i18n/clientWords';
import { useWebI18n } from '../../i18n/provider';
import type { ComposerPrompts } from '../messaging/Composer';
import {
  type UsePromptOverrides,
  usePromptModels,
  usePromptProjects,
  usePrompts,
  useRunCodePrompt,
  useUsePrompt,
} from './usePrompts';

export interface ComposerPromptsOptions {
  burrow: string;
  /** The person's Chat room; null: slash commands and prompts aren't offered here. */
  conversationId: string | null | undefined;
  /** In a thread's reply box: its first message, so a `/code` job is a reply there. */
  rootId?: string | null;
  /** After a `/code` job's message is posted (the room opens its thread, as after sending). */
  onPosted?: (where: { messageId: string; rootId: string }) => void;
}

/**
 * What a Chat composer needs to offer default `/` commands (`/code`, `/prompt`, `/automate`, `/remind`, `/remember`),
 * the saved prompts picker for `/prompt`, and the `/code` launcher modal (fetching T3 Code's projects and T3 Code's own
 * models & efforts only while `/code` is open).
 */
export function useComposerPrompts({ burrow, conversationId, rootId, onPosted }: ComposerPromptsOptions): {
  prompts: ComposerPrompts | null;
  /** The Whombat has prompts (Save as prompt is offered). */
  available: boolean;
  notice: string | null;
  clearNotice: () => void;
} {
  const { tag: locale } = useWebI18n();
  const offered = !!conversationId;
  const list = usePrompts(burrow, offered);
  const [codeOpen, setCodeOpen] = useState(false);
  const projects = usePromptProjects(burrow, offered && codeOpen);
  const models = usePromptModels(burrow, offered && codeOpen);
  const parts = usePromptParts(burrow, offered && codeOpen);
  const { run: runSaved } = useUsePrompt(burrow);
  const { run: runCustomPrompt } = useRunCodePrompt(burrow);
  const [notice, setNotice] = useState<string | null>(null);

  const use = useCallback(
    async (prompt: Prompt, project: PromptProject, overrides?: UsePromptOverrides) => {
      if (!conversationId) return false;
      setNotice(null);
      try {
        const where = await runSaved(prompt, { conversationId, rootId }, project, overrides);
        onPosted?.(where);
        return true;
      } catch {
        setNotice(PROMPT_WORDS.useFailed);
        return false;
      }
    },
    [conversationId, rootId, runSaved, onPosted],
  );

  const runCustom = useCallback(
    async (input: {
      project: PromptProject;
      text: string;
      ai: PromptAi | null;
      ownIt: boolean;
      merge: boolean;
      focus: PromptPart[];
      goOn: boolean;
      sameAi: boolean;
    }) => {
      if (!conversationId) return false;
      setNotice(null);
      try {
        const where = await runCustomPrompt({ conversationId, rootId }, input);
        onPosted?.(where);
        return true;
      } catch {
        setNotice(PROMPT_WORDS.useFailed);
        return false;
      }
    },
    [conversationId, rootId, runCustomPrompt, onPosted],
  );

  const commands = useMemo(
    () =>
      offered
        ? defaultSlashCommands({
            promptsAvailable: list.available,
            t3Connected: list.t3Connected !== false,
            locale,
          })
        : [],
    [offered, list.available, list.t3Connected, locale],
  );

  const prompts = useMemo<ComposerPrompts | null>(
    () =>
      offered
        ? {
            commands,
            list: list.prompts,
            projects,
            models,
            parts,
            goOnOffered: list.goOn,
            sameAiOffered: list.sameAi,
            onCodeOpen: setCodeOpen,
            use,
            runCustom,
          }
        : null,
    [offered, commands, list.prompts, projects, models, parts, list.goOn, list.sameAi, use, runCustom],
  );

  const clearNotice = useCallback(() => setNotice(null), []);
  return { prompts, available: offered && list.available, notice, clearNotice };
}
