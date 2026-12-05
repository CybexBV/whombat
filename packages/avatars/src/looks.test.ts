import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { AGENT_LOOKS, DEFAULT_AGENT_LOOK } from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import { CARD_URLS } from './cardUrls';
import { DAILY_URLS } from './dailyUrls';
import { FIGURE_URLS } from './figureUrls';
import { avatarFileOf, FACE_STATES } from './index';
import { cardFilesFor, dailyFilesFor, figureFilesFor, voiceUrlFor } from './lookArt';
import { AVATAR_LOOKS, avatarLookOf, DEFAULT_AVATAR_LOOK, FRIEND_LOOKS, friendOf } from './looks';
import { LOOK_SMALL_URLS, LOOK_STATE_URLS } from './lookUrls';
import { AVATAR_URLS, avatarUrl, SMALL_AVATAR_URL } from './urls';
import { VOICE_URLS } from './voiceUrls';

const LOOKS_DIR = join(import.meta.dirname, '../art/looks');
const SUMS = join(import.meta.dirname, '../art/looks/SHA256SUMS');

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

describe('looks', () => {
  it('are the contracts’ looks, Dusty first and by default', () => {
    expect([...AVATAR_LOOKS]).toEqual([...AGENT_LOOKS]);
    expect(DEFAULT_AVATAR_LOOK).toBe(DEFAULT_AGENT_LOOK);
    expect([...FRIEND_LOOKS]).toEqual(AVATAR_LOOKS.filter((l) => l !== 'dusty'));
  });

  it('draw Dusty for a look this version doesn’t know', () => {
    expect(avatarLookOf('dragon')).toBe('dusty');
    expect(avatarLookOf(undefined)).toBe('dusty');
    expect(avatarLookOf('clover')).toBe('clover');
    expect(friendOf('dusty')).toBeNull();
    expect(friendOf('bram')).toBe('bram');
  });

  it('name a friend’s files in its own folder', () => {
    expect(avatarFileOf('thinking', 'head')).toBe('dusty-thinking-head.webp');
    expect(avatarFileOf('thinking', 'head', 'penny')).toBe('looks/penny/penny-thinking-head.webp');
    expect(avatarFileOf('idle', 'bust-480', 'romy')).toBe('looks/romy/romy-idle-480.webp');
    expect(avatarFileOf('idle', 'small', 'clover')).toBe('looks/clover/clover-small.webp');
  });

  it('show a friend’s own picture where it has one, else Dusty’s', () => {
    for (const look of FRIEND_LOOKS) {
      for (const state of FACE_STATES) {
        const own = LOOK_STATE_URLS[look][state];
        expect(avatarUrl(state, 80, 'auto', look)).toBe(
          own ? own['bust-480'] : AVATAR_URLS[state]['bust-480'],
        );
      }
      expect(avatarUrl('idle', 20, 'auto', look)).toBe(LOOK_SMALL_URLS[look] ?? SMALL_AVATAR_URL);
    }
    expect(avatarUrl('idle', 80)).toBe(AVATAR_URLS.idle['bust-480']);
    expect(avatarUrl('idle', 80, 'auto', 'dusty')).toBe(AVATAR_URLS.idle['bust-480']);
  });

  it('keep Dusty’s welcome and burrow figures for every friend', () => {
    for (const look of FRIEND_LOOKS) {
      expect(figureFilesFor('welcome', look)).toBe(FIGURE_URLS.welcome);
      expect(figureFilesFor('spade', look)).toBe(FIGURE_URLS.spade);
    }
    expect(figureFilesFor('day')).toBe(FIGURE_URLS.day);
    expect(dailyFilesFor('kite')).toBe(DAILY_URLS.kite);
    expect(cardFilesFor('nas', 'dusty')).toBe(CARD_URLS.nas);
    expect(voiceUrlFor('neo', null)).toBe(VOICE_URLS.neo);
  });

  it('have every exported file byte for byte as export-art.sh wrote it', () => {
    const files = filesUnder(LOOKS_DIR).filter((f) => f.endsWith('.webp'));
    if (files.length === 0) return;
    const sums = new Map(
      readFileSync(SUMS, 'utf8')
        .trim()
        .split('\n')
        .map((line) => {
          const [sum, path] = line.split(/\s+/);
          return [path as string, sum as string];
        }),
    );
    for (const file of files) {
      const path = relative(LOOKS_DIR, file);
      expect(sums.get(path), path).toBe(createHash('sha256').update(readFileSync(file)).digest('hex'));
    }
    expect(sums.size).toBe(files.length);
  });
});
