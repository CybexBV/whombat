/**
 * The agent's look and name ideas (Whombat docs/decisions/agent-looks.md), shared by Settings → the agent → Name and
 * look and onboarding's Meet your agent: five tiles, one per character (its 240 px idle bust on its own tint, its name
 * under it, the picked one ringed in its colour, “On Home” under one another Whombat uses), and a row of names to try.
 */
import { voiceUrlFor } from '@whombat/avatars/look-art';
import { agentLookAccent, agentLookBackground } from '@whombat/client';
import { tClient } from '@whombat/client/i18n';
import { AGENT_LOOKS, type AgentLook, agentLookCharacter } from '@whombat/core';
import type { CSSProperties } from 'react';
import { useWebI18n } from '../../../i18n/provider';
import own from './ProfileTab.module.css';

export interface LookTilesProps {
  /** The look shown picked. */
  value: AgentLook;
  onPick: (look: AgentLook) => void;
  /** The radios' group name (one per form). */
  name: string;
  /** The other Whombat whose agent already looks like this, for “On Home” under its tile; null when none does. */
  usedOn?: (look: AgentLook) => string | null;
  labelledBy?: string;
  describedBy?: string;
}

/** Five characters as a radio group; picking one calls `onPick` (the caller saves it, or keeps it for later). */
export function LookTiles({ value, onPick, name, usedOn, labelledBy, describedBy }: LookTilesProps) {
  const { tag } = useWebI18n();
  return (
    <div
      className={own.looks}
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      data-agent-looks=""
    >
      {AGENT_LOOKS.map((look) => {
        const character = agentLookCharacter(look);
        const elsewhere = usedOn?.(look) ?? null;
        const lineId = `${name}-${look}-used`;
        return (
          <label
            key={look}
            className={`${own.voice} ${own.look}`}
            data-selected={look === value}
            data-look-tile={look}
            // The character's own colour rings it when picked, the same in both themes.
            style={{ '--look-accent': agentLookAccent(look) } as CSSProperties}
          >
            <input
              type="radio"
              className={own.voiceRadio}
              name={name}
              value={look}
              checked={look === value}
              onChange={() => onPick(look)}
              aria-label={character.name}
              aria-describedby={elsewhere ? lineId : undefined}
            />
            <span className={own.voiceFace} style={{ background: agentLookBackground(look) }}>
              <img src={voiceUrlFor('dusty', look)} alt="" width={76} height={76} draggable={false} />
            </span>
            <span className={own.voiceName}>{character.name}</span>
            {elsewhere ? (
              <span id={lineId} className={own.lookUsed}>
                {tClient(tag, 'agent.look.usedOn', { whombat: elsewhere })}
              </span>
            ) : null}
            <span className={own.voiceTick}>
              <svg
                aria-hidden="true"
                viewBox="0 0 12 12"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M2.5 6.2 5 8.5l4.5-5" />
              </svg>
            </span>
          </label>
        );
      })}
    </div>
  );
}

/** “Ideas” and a few names to try: a tap fills the name field (the person still saves it). */
export function NameIdeas({ names, onPick }: { names: readonly string[]; onPick: (name: string) => void }) {
  const { tag } = useWebI18n();
  if (names.length === 0) return null;
  const label = tClient(tag, 'agent.name.ideas');
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of buttons named by its visible word, not a form section
    <div className={own.ideas} role="group" aria-label={label} data-name-ideas="">
      <span className={own.ideasLabel} aria-hidden="true">
        {label}
      </span>
      {names.map((idea) => (
        <button key={idea} type="button" className={own.idea} onClick={() => onPick(idea)}>
          {idea}
        </button>
      ))}
    </div>
  );
}
