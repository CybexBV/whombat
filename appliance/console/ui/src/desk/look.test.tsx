import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Translation } from '../i18n/react';
import { translator } from '../i18n/translate';
import { parseState } from '../lib/api';
import type { Client } from '../lib/client';
import { Desk } from './Desk';
import { DeskLook } from './parts';

const client = {
  state: vi.fn<Client['state']>(),
  post: vi.fn<Client['post']>(),
  get: vi.fn<Client['get']>(),
  blob: vi.fn<Client['blob']>(),
} satisfies Client;

const now = new Date().toISOString();

/** The box's screen for a paired desk whose agent the runtime sent with this `assistant`. */
function screen(assistant: Record<string, unknown>): string {
  const state = parseState({
    mode: 'console',
    desk: {
      v: 1,
      now,
      paired: {
        person: { name: 'John', initial: 'J', tone: 3 },
        assistant,
        timeZone: 'Europe/Amsterdam',
        lockedView: 'everything',
        night: 'dim',
        quiet: false,
        voice: true,
      },
      pairing: null,
      lock: { state: 'locked' },
      glance: {
        status: { text: '1 thing needs you.' },
        // An ask: the glance's agent says it, with its face beside the words.
        needsYou: { count: 1, items: [{ number: 7, kind: 'approval', title: 'Restart Plex?', at: now }] },
        working: null,
        done: [],
        servers: [],
        moreServers: 0,
        tiles: [],
      },
      power: null,
      talk: null,
    },
  });
  if (state?.mode !== 'console' || !state.desk) throw new Error('expected a paired desk');
  return renderToStaticMarkup(
    <Translation.Provider value={translator('en-GB')}>
      <DeskLook desk={state.desk}>
        <Desk state={state} desk={state.desk} offset={0} client={client} refresh={() => {}} />
      </DeskLook>
    </Translation.Provider>,
  );
}

/** The agent's faces on the screen: the look each draws and the colour it sits on. */
const faces = (html: string) =>
  [...html.matchAll(/<img [^>]*data-avatar=[^>]*>/g)].map(([img]) => ({
    look: /data-look="([^"]*)"/.exec(img)?.[1],
    src: /src="([^"]*)"/.exec(img)?.[1] ?? '',
    background: /background:([^;"]*)/.exec(img)?.[1],
  }));

describe('the agent’s look on the box’s screen', () => {
  it('draws the character the runtime names, on a quiet surface', () => {
    const shown = faces(screen({ name: 'Penny', face: 'dusty', look: 'penny' }));
    expect(shown).not.toHaveLength(0);
    for (const face of shown) {
      expect(face.look).toBe('penny');
      expect(face.src).toContain('looks/penny/');
      expect(face.background).toBe('var(--sf2)');
    }
  });

  it('draws Dusty on his colour when the look is missing or one this page doesn’t know', () => {
    for (const assistant of [
      { name: 'Neo', face: 'neo' },
      { name: 'Neo', face: 'neo', look: 'astronaut' },
    ]) {
      const shown = faces(screen(assistant));
      expect(shown).not.toHaveLength(0);
      for (const face of shown) {
        expect(face.look).toBe('dusty');
        expect(face.src).not.toContain('looks/');
        expect(face.background).toBe('var(--face-dusty)');
      }
    }
  });
});
