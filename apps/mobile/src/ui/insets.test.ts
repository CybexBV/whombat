import { describe, expect, it } from 'vitest';
import {
  ABOVE_KEYBOARD,
  composerBottomPadding,
  keyboardOverlap,
  keyboardPadding,
  keyboardRoom,
  screenBottomRoom,
  screenTopRoom,
  TAB_BAR_SYSTEM_GAP,
  TOP_EDGE_ROOM,
  tabBarBottomPadding,
} from './insets';

describe('the room above a screen’s first row', () => {
  it('is the status bar’s inset, and a room of its own where nothing of the system’s is above the window', () => {
    // An iPhone's status bar and an Android phone's.
    expect(screenTopRoom(59)).toBe(59);
    expect(screenTopRoom(24)).toBe(24);
    // The iPhone Duo keeps its clock down the side: the top row doesn't start on the screen's edge.
    expect(screenTopRoom(0)).toBe(TOP_EDGE_ROOM);
  });
});

describe('the tab bar’s bottom padding (AP-2750)', () => {
  it('keeps the labels clear of the system’s area, and is the mock’s 14 without one', () => {
    // A phone's gesture area (~24dp); stashed taskbars and three buttons take the same sum.
    expect(tabBarBottomPadding(24)).toBe(24 + TAB_BAR_SYSTEM_GAP);
    expect(tabBarBottomPadding(0)).toBe(14);
  });
});

describe('the composer’s bottom padding (AP-6254)', () => {
  it('keeps the home indicator clear on a page of its own, and sits 10 above a tab bar', () => {
    expect(composerBottomPadding(34, 'nothing')).toBe(34);
    expect(composerBottomPadding(0, 'nothing')).toBe(10);
    // Our own tab bar keeps the system's area itself.
    expect(composerBottomPadding(34, 'tab-bar')).toBe(10);
    // iOS's own tab bar covers the screen's bottom; before it is measured, at least the home indicator's room.
    expect(composerBottomPadding(34, 'glass-bar', 83)).toBe(93);
    expect(composerBottomPadding(34, 'glass-bar', 0)).toBe(44);
  });
});

describe('the room a screen’s bottom leaves for what covers it', () => {
  it('is nothing above our tab bar, the system’s area at the window’s edge, what iOS’s tab bar covers', () => {
    expect(screenBottomRoom(34, 'tab-bar')).toBe(0);
    expect(screenBottomRoom(34, 'edge')).toBe(34);
    expect(screenBottomRoom(34, 'glass-bar', 83)).toBe(83);
    expect(screenBottomRoom(34, 'glass-bar', 0)).toBe(34);
  });
});

describe('a bar resting on the keyboard', () => {
  it('moves from its rest padding to the gap above the keyboard with it, never past either end', () => {
    expect(keyboardPadding(34, ABOVE_KEYBOARD, 0)).toBe(34);
    expect(keyboardPadding(34, ABOVE_KEYBOARD, 1)).toBe(ABOVE_KEYBOARD);
    expect(keyboardPadding(30, 10, 0.5)).toBe(20);
    expect(keyboardPadding(30, 10, -0.2)).toBe(30);
    expect(keyboardPadding(30, 10, 1.4)).toBe(10);
  });
});

describe('the part of a screen the keyboard covers', () => {
  it('is the keyboard less what is under the screen, such as a tab bar, and never below nothing', () => {
    expect(keyboardOverlap(300, 800, 800)).toBe(300);
    expect(keyboardOverlap(300, 800, 720)).toBe(220);
    expect(keyboardOverlap(0, 800, 720)).toBe(0);
    expect(keyboardOverlap(50, 800, 720)).toBe(0);
  });
});

describe('the height inside a keyboard-avoiding view above the keyboard', () => {
  it('subtracts only the part of the view covered by the keyboard and never goes below zero', () => {
    // 751dp phone, 600dp below header + update banner, 332dp keyboard at window bottom.
    expect(keyboardRoom(600, 332, 751, 751)).toBe(268);
    expect(keyboardRoom(600, 0, 751, 751)).toBe(600);
    // Above an 80dp tab bar: the tab bar absorbs 80dp of the keyboard first.
    expect(keyboardRoom(600, 332, 751, 671)).toBe(348);
    // Keyboard taller than the container clamps at zero.
    expect(keyboardRoom(200, 332, 751, 751)).toBe(0);
  });
});
