/** Where a turn starts in its session after it ran, so the post-answer review counts only this turn's work. */
import { describe, expect, it } from 'vitest';
import { formatCompactionSummaryMessage } from './compress/index.js';
import type { ModelMessage } from './model/types.js';
import { turnStartIndex } from './turn-runner.js';

const user = (content: string): ModelMessage => ({ role: 'user', content });
const assistant = (content: string): ModelMessage => ({ role: 'assistant', content });

describe('turnStartIndex', () => {
  const before = [
    user('Earlier question.'),
    assistant('Earlier answer.'),
    user('Another.'),
    assistant('Done.'),
  ];

  it('starts where the session ended before the turn when nothing was compacted', () => {
    const after = [...before, user('Check the disk.'), assistant('It is fine.')];
    expect(turnStartIndex(before, after, 'Check the disk.')).toBe(4);
  });

  it('starts at the turn’s own prompt after a compaction shortened the history', () => {
    const after = [
      formatCompactionSummaryMessage('## Goal\nKeep the boxes healthy.'),
      assistant('Understood.'),
      user('Check the disk.'),
      assistant('It is fine.'),
    ];
    expect(turnStartIndex(before, after, 'Check the disk.')).toBe(2);
  });

  it('starts right after the summary when the prompt itself was summarised', () => {
    const after = [
      user('Earlier question.'),
      formatCompactionSummaryMessage('## Goal\nCheck the disk.'),
      assistant('Checked half of it.'),
      assistant('All fine.'),
    ];
    expect(turnStartIndex(before, after, 'Check the disk.')).toBe(2);
  });
});
