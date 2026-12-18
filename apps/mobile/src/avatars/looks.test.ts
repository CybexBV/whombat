/** The agent's look on the phone: a friend's own pictures where the phone bundles them, Dusty's where it doesn't. */
import { describe, expect, it, vi } from 'vitest';
import { CARD_FILES, cardFileFor } from './cardFiles';
import { DAILY_FILES, dailyFileFor } from './dailyFiles';
import { FIGURE_FILES } from './figureFiles';
import { figureFileFor } from './figureLooks';
import { AVATAR_FILES, avatarSource, SMALL_AVATAR_FILE } from './files';
import { VOICE_FILES, voiceFileFor } from './voiceFiles';

// Penny as `export-art.sh` will bundle her, with only some of her pictures painted; Clover with none yet.
vi.mock('./lookFiles', () => {
  const head = {
    'bust-160': 'penny-idle-160.webp',
    'bust-480': 'penny-idle-480.webp',
    head: 'penny-idle-head.webp',
  };
  return {
    LOOK_STATE_FILES: { penny: { idle: head }, clover: {}, bram: {}, romy: {} },
    LOOK_SMALL_FILES: { penny: 'penny-small.webp' },
    LOOK_FIGURE_FILES: { penny: { morning: 'penny-morning@3x.webp' }, clover: {}, bram: {}, romy: {} },
    LOOK_DAILY_FILES: { penny: { fishing: 'penny-fishing@3x.webp' }, clover: {}, bram: {}, romy: {} },
    LOOK_CARD_FILES: { penny: { nas: 'penny-nas@3x.webp' }, clover: {}, bram: {}, romy: {} },
    LOOK_VOICE_FILES: { penny: { dusty: 'penny-plain.webp' }, clover: {}, bram: {}, romy: {} },
  };
});

describe('a friend’s pictures', () => {
  it('draw the friend where the phone has the picture', () => {
    expect(avatarSource('idle', 40, 'auto', 'penny')).toBe('penny-idle-160.webp');
    expect(avatarSource('idle', 112, 'auto', 'penny')).toBe('penny-idle-480.webp');
    expect(avatarSource('idle', 32, 'auto', 'penny')).toBe('penny-idle-head.webp');
    expect(avatarSource('thinking', 24, 'auto', 'penny')).toBe('penny-small.webp');
    expect(figureFileFor('morning', 'penny')).toBe('penny-morning@3x.webp');
    expect(dailyFileFor('fishing', 'penny')).toBe('penny-fishing@3x.webp');
    expect(cardFileFor('nas', 'penny')).toBe('penny-nas@3x.webp');
    expect(voiceFileFor('dusty', 'penny')).toBe('penny-plain.webp');
  });

  it('show Dusty’s where the friend has none (the welcome, a picture not painted yet), and for Dusty', () => {
    expect(avatarSource('thinking', 40, 'auto', 'penny')).toBe(AVATAR_FILES.thinking['bust-160']);
    expect(avatarSource('idle', 40, 'auto', 'clover')).toBe(AVATAR_FILES.idle['bust-160']);
    expect(avatarSource('idle', 24, 'auto', 'clover')).toBe(SMALL_AVATAR_FILE);
    expect(figureFileFor('welcome', 'penny')).toBe(FIGURE_FILES.welcome);
    expect(figureFileFor('morning', 'clover')).toBe(FIGURE_FILES.morning);
    expect(dailyFileFor('kite', 'penny')).toBe(DAILY_FILES.kite);
    expect(cardFileFor('rack', 'penny')).toBe(CARD_FILES.rack);
    expect(voiceFileFor('hazel', 'penny')).toBe(VOICE_FILES.hazel);
    for (const look of ['dusty', null, undefined] as const) {
      expect(avatarSource('idle', 40, 'auto', look)).toBe(AVATAR_FILES.idle['bust-160']);
      expect(figureFileFor('morning', look)).toBe(FIGURE_FILES.morning);
      expect(voiceFileFor('dusty', look)).toBe(VOICE_FILES.dusty);
    }
  });
});
