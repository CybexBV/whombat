/** What saving the rename prompt sends: the typed name trimmed and cut to a title's length, null, or nothing. */
import { THREAD_TITLE_MAX } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { renameChange, renameCurrent } from './threadTitle';

describe('saving a thread’s rename', () => {
  it('sends the typed name trimmed, and nothing when it is the same', () => {
    const auto = renameCurrent({ text: 'Heat pump schedule', by: 'auto' });
    expect(renameChange('  Heat pump   winter plan ', auto)).toEqual({ title: 'Heat pump winter plan' });
    expect(renameChange(' Heat pump schedule ', auto)).toBeNull();
  });

  it('gives Whombat’s title back for an emptied name a person gave, and sends nothing otherwise', () => {
    expect(renameChange('   ', renameCurrent({ text: 'Winter plan', by: 'person' }))).toEqual({
      title: null,
    });
    expect(renameChange('', renameCurrent({ text: 'Heat pump schedule', by: 'auto' }))).toBeNull();
    expect(renameChange('', renameCurrent(null))).toBeNull();
  });

  it('cuts a name typed without a limit (iOS’s prompt) to a title’s length', () => {
    const change = renameChange('x'.repeat(THREAD_TITLE_MAX + 20), renameCurrent(null));
    expect(change?.title).toHaveLength(THREAD_TITLE_MAX);
  });
});
