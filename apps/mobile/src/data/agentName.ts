/**
 * Settings → Agent → Name and look on the phone: the agent's name with Save — checked as the server does, the reserved
 * “Whombat” and the form, no “taken” (there is no other agent on the Whombat; another Whombat's agent of the same name
 * is only a hint) — and its way of talking (the stored face, which only chooses the voice; a pick saves). Who it is
 * (`theAgentOf`) and the words that mean it (`agentWords`: “Ask Neo…”, “Way of talking”) are `@whombat/client`'s, the
 * web's too. Pure.
 */
import { agentFaceStyleIn, agentTalkName } from '@whombat/client';
import {
  AGENT_NAME_PATTERN,
  agentNameFormText,
  agentNameReservedText,
  isReservedAgentName,
  TALK_FACES,
  type TalkFace,
} from '@whombat/core';
import { mobileTranslator } from '../i18n/translate';

/** The part's own words: the name field's label and Save. */
export function nameAndFaceText(locale?: string) {
  const { t } = mobileTranslator(locale);
  return { name: t('data.agentName.name'), save: t('data.agentName.save') };
}

/** The four ways of talking offered, in `TALK_FACES` order: each its short name and the line that says how it talks. */
export function talkChoices(locale?: string): { value: TalkFace; name: string; title: string }[] {
  return TALK_FACES.map((value) => ({
    value,
    name: agentTalkName(value, locale),
    title: agentFaceStyleIn(value, locale),
  }));
}

/** The name from the field: trimmed. */
export function cleanAgentName(draft: string): string {
  return draft.trim();
}

/** Whether Save does anything: a name that isn't the one it has. */
export function canSaveName(draft: string, current: string): boolean {
  const name = cleanAgentName(draft);
  return name.length > 0 && name !== current;
}

/**
 * What is wrong with a new name before it is sent, in the server's own words: not “Whombat”
 * (`AGENT_NAME_RESERVED_TEXT`), one capitalised word (`AGENT_NAME_FORM_TEXT`). The server checks again on save.
 */
export function agentNameProblem(draft: string, locale?: string): string | null {
  const name = cleanAgentName(draft);
  if (isReservedAgentName(name)) return agentNameReservedText(locale);
  if (!AGENT_NAME_PATTERN.test(name)) return agentNameFormText(locale);
  return null;
}

/**
 * The field's message for a refusal of `agent.update`: the server's words for `name` (or `face`, or `look`), else its
 * message.
 */
export function updateRefusalText(
  error: { fields?: Record<string, readonly string[]>; message?: string } | null | undefined,
  field: 'name' | 'face' | 'look',
): string | null {
  if (!error) return null;
  const fields = error.fields ?? {};
  const first = (fields[field] ?? fields[`body.${field}`])?.[0];
  return first ?? (error.message?.trim() || null);
}
