/**
 * The agent's stored face (contracts `AgentFace`, Whombat docs/decisions/painted-dusty.md): every face is drawn as Dusty,
 * and the stored value chooses only the agent's way of talking, picked in Settings → Agent. Shared by the web and the
 * phone.
 */
import {
  type AgentFace,
  agentCharacter,
  DEFAULT_AGENT_FACE,
  TALK_FACES,
  type TalkFace,
  talkingFace,
} from '@whombat/core';
import { clientTranslator } from './i18n/catalog';

/** The agent's stored face, which is its way of talking: its own, else Dusty's. */
export function agentFaceOf(agent: { face?: AgentFace | null | undefined } | null | undefined): AgentFace {
  return agent?.face ?? DEFAULT_AGENT_FACE;
}

/** The chip behind the agent's picture where a surface wants one: Dusty's colour at 14%, never a clip of the image. */
export const AGENT_FACE_BACKGROUND = `color-mix(in srgb, ${agentCharacter(DEFAULT_AGENT_FACE).accent} 14%, transparent)`;

/** The agent's own colour, where a surface marks it (a canvas cursor, a border): Dusty's. */
export const AGENT_ACCENT: string = agentCharacter(DEFAULT_AGENT_FACE).accent;

/**
 * Each way of talking offered, as one line (Settings → Agent → Way of talking): what the picked one says under the
 * choices. The runtime's voices (Whombat `packages/agent-runtime/src/persona/voices.ts`) are the way of talking itself
 * and describe the same four: change them together.
 */
export function agentFaceStyles(locale?: string | null): Readonly<Record<TalkFace, string>> {
  return Object.fromEntries(TALK_FACES.map((face) => [face, agentFaceStyleIn(face, locale)])) as Record<
    TalkFace,
    string
  >;
}

export const AGENT_FACE_STYLES: Readonly<Record<TalkFace, string>> = agentFaceStyles();

/** How a face's voice talks: “Calm and a little mysterious, with the odd line from The Matrix.” */
export function agentFaceStyle(face: AgentFace): string {
  return agentFaceStyleIn(face);
}

/** The same, localized. A face no longer offered talks plain, so it reads as plain's line. */
export function agentFaceStyleIn(face: AgentFace, locale?: string | null): string {
  return clientTranslator(locale).t(`agent.face.style.${talkingFace(face)}`);
}

/** A way of talking's short name, under its picture: “Plain”, “Technical”, “Mysterious”, “Direct”. */
export function agentTalkName(face: AgentFace, locale?: string | null): string {
  return clientTranslator(locale).t(`agent.talk.name.${talkingFace(face)}`);
}

/** The example under the choices: one question, and how the picked way of talking answers it. */
export interface AgentTalkSample {
  /** “How it sounds”. */
  label: string;
  /** “Did last night’s backup work?” */
  question: string;
  /** The answer in that voice. */
  answer: string;
}

export function agentTalkSample(face: AgentFace, locale?: string | null): AgentTalkSample {
  const tr = clientTranslator(locale);
  return {
    label: tr.t('agent.talk.sample.label'),
    question: tr.t('agent.talk.sample.question'),
    answer: tr.t(`agent.talk.sample.${talkingFace(face)}`),
  };
}
