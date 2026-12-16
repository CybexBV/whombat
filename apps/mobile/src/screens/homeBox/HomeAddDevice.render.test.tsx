/**
 * Adding a Matter device on the phone: the pairing code field is named by its label, never by an example code a
 * screen reader would read instead.
 */
import { homeDeviceSetupWords, homeEverydayWords } from '@whombat/client/home-box-app';
import { describe, expect, it, vi } from 'vitest';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { renderOnPhone } from '../../test/render';
import { AddDeviceFlow } from './HomeAddDevice';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));

const o = { locale: 'en', now: new Date('2026-12-16T14:20:00Z'), timeZone: 'Europe/Amsterdam' };

/** A Home box that never answers: the flow is drawn as it is before anything is asked of it. */
const here = {
  api: { call: () => new Promise(() => {}) },
  app: { call: () => new Promise(() => {}) },
  connection: { onLive: () => () => {} },
} as unknown as HomeBoxHere;

describe('adding a Matter device on the phone', () => {
  it('names the pairing code field by its label alone', async () => {
    const w = homeDeviceSetupWords('en').matter;
    const screen = await renderOnPhone(
      <AddDeviceFlow here={here} o={o} flow={{ kind: 'matter' }} onBack={() => {}} />,
    );
    const code = screen.all('TextInput').find((n) => n.props.accessibilityLabel === w.code);
    expect(code).toBeDefined();
    expect(code?.props.placeholder).toBeUndefined();
    expect(code?.props.accessibilityHint).toBe(w.codeHint);
    // The guide for a device that pairs only over Bluetooth is one press away.
    const open = homeEverydayWords('en').matter.open;
    expect(screen.buttons().some((b) => b.label === open)).toBe(true);
  });
});
