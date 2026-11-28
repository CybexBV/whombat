/**
 * The agent's stored face (contracts `AgentFace`, Whombat docs/decisions/painted-dusty.md): every face is drawn as Dusty,
 * and the stored value chooses only the agent's way of talking, picked in Settings → Agent. Shared by the web and the
 * phone.
 */
import { AGENT_CHARACTERS, type AgentFace, agentCharacter, DEFAULT_AGENT_FACE } from '@whombat/core';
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
 * Each way of talking, as one line (Settings → Agent → Way of talking): the options themselves. The runtime's voices
 * (Whombat `packages/agent-runtime/src/persona/voices.ts`) are the way of talking itself and describe the same five:
 * change them together.
 */
export function agentFaceStyles(locale?: string | null): Readonly<Record<AgentFace, string>> {
  return Object.fromEntries(
    AGENT_CHARACTERS.map((c) => [c.face, agentFaceStyleIn(c.face, locale)]),
  ) as Record<AgentFace, string>;
}

export const AGENT_FACE_STYLES: Readonly<Record<AgentFace, string>> = agentFaceStyles();

/** How a face's voice talks: “Calm and a little mysterious, with the odd line from The Matrix.” */
export function agentFaceStyle(face: AgentFace): string {
  return agentFaceStyleIn(face);
}

/** The same, localized. */
export function agentFaceStyleIn(face: AgentFace, locale?: string | null): string {
  return clientTranslator(locale).t(`agent.face.style.${face}`);
}
