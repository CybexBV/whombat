import { act, renderHook } from '@testing-library/react';
import type { DeskLayout } from '@whombat/client/desk';
import { describe, expect, it } from 'vitest';
import { useScreenEditor } from './useScreenEditor';

const baseLayout = (): DeskLayout => ({
  pages: [
    {
      id: 'p_1',
      name: 'Main',
      layouts: {
        '8x5': [{ id: 'w_clock', type: 'clock', x: 0, y: 0, w: 2, h: 2, opts: {} }],
      },
      last: '8x5',
    },
  ],
  turn: 'touch',
  size: 'normal',
});

describe('useScreenEditor markSaved', () => {
  it('replaces saved and live draft when no edits occurred while saving', () => {
    const initial = baseLayout();
    const { result } = renderHook(() =>
      useScreenEditor(initial, { width: 1280, height: 752 }, () => undefined),
    );

    act(() => {
      result.current.renamePage(0, 'Renamed');
    });
    expect(result.current.dirty).toBe(true);
    const submitted = result.current.state.draft;
    const serverNormalized: DeskLayout = { ...submitted, turn: 'touch' };

    act(() => {
      result.current.markSaved(serverNormalized, submitted);
    });
    expect(result.current.dirty).toBe(false);
    expect(result.current.state.saved).toBe(serverNormalized);
    expect(result.current.state.draft).toBe(serverNormalized);
  });

  it('preserves intervening edits and keeps dirty true when draft changed during save', () => {
    const initial = baseLayout();
    const { result } = renderHook(() =>
      useScreenEditor(initial, { width: 1280, height: 752 }, () => undefined),
    );

    // Edit 1 is submitted for save.
    act(() => {
      result.current.renamePage(0, 'First name');
    });
    const submitted = result.current.state.draft;

    // Edit 2 happens while save is still in flight.
    act(() => {
      result.current.renamePage(0, 'Second name');
    });
    expect(result.current.state.draft.pages[0]?.name).toBe('Second name');

    // Save for Edit 1 completes: saved baseline updates, but Edit 2 stays in live draft.
    act(() => {
      result.current.markSaved(submitted, submitted);
    });
    expect(result.current.state.saved.pages[0]?.name).toBe('First name');
    expect(result.current.state.draft.pages[0]?.name).toBe('Second name');
    expect(result.current.dirty).toBe(true);
  });
});
