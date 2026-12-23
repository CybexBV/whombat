/**
 * Adding a Matter device on the phone: the pairing code field is named by its label, never by an example code a
 * screen reader would read instead.
 */
import { homeDeviceSetupWords, homeEverydayWords } from '@whombat/client/home-box-app';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { renderOnPhone } from '../../test/render';
import { AddDeviceFlow } from './HomeAddDevice';

const nav = vi.hoisted(() => ({ dispatch: vi.fn(), navigate: vi.fn() }));
vi.mock('../../navigation/appNavigation', () => ({ useAppNavigation: () => nav }));
vi.mock('@react-navigation/native', () => ({
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
}));
vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));

const camera = vi.hoisted(() => ({ read: null as null | ((text: string) => string | null) }));
vi.mock('../../managed/QrScanner', () => ({
  QrScanner: ({ onScanned }: { onScanned: (text: string) => string | null }) => {
    camera.read = onScanned;
    return null;
  },
}));

const o = { locale: 'en', now: new Date('2026-12-16T14:20:00Z'), timeZone: 'Europe/Amsterdam' };

/** A Home box that never answers: the flow is drawn as it is before anything is asked of it. */
const here = {
  api: { call: () => new Promise(() => {}) },
  app: { call: () => new Promise(() => {}) },
  connection: { onLive: () => () => {} },
  state: { phase: 'connecting' },
  powers: { setUp: true, decide: true },
} as unknown as HomeBoxHere;

describe('adding a Matter device on the phone', () => {
  it('names the pairing code field by its label alone', async () => {
    const w = homeDeviceSetupWords('en').matter;
    const screen = await renderOnPhone(
      <AddDeviceFlow here={here} o={o} flow={{ kind: 'matter' }} close={() => {}} />,
    );
    const code = screen.all('TextInput').find((n) => n.props.accessibilityLabel === w.code);
    expect(code).toBeDefined();
    expect(code?.props.placeholder).toBeUndefined();
    expect(code?.props).toMatchObject({
      secureTextEntry: true,
      autoComplete: 'off',
      importantForAutofill: 'no',
    });
    expect(code?.props.accessibilityHint).toBe(w.codeHint);
    // The guide for a device that pairs only over Bluetooth is one press away.
    const open = homeEverydayWords('en').matter.open;
    expect(screen.buttons().some((b) => b.label === open)).toBe(true);
    await screen.unmount();
  });

  it('puts a camera result in the private field and waits for one confirmation before commissioning', async () => {
    const w = homeDeviceSetupWords('en').matter;
    const call = vi.fn(async () => {
      throw new Error('No answer');
    });
    const state = here.state;
    const home = { ...here, app: { call }, connection: { ...here.connection, state: () => state } };
    const screen = await renderOnPhone(
      <AddDeviceFlow here={home} o={o} flow={{ kind: 'matter' }} close={() => {}} />,
    );
    const field = () => screen.all('TextInput').find((n) => n.props.accessibilityLabel === w.code);
    const button = (label: string) => screen.buttons().find((b) => b.label === label);
    try {
      expect(camera.read).toBeNull();
      await button(w.scan)?.press();
      await screen.settle();
      expect(camera.read).toBeTypeOf('function');
      const qr = 'MT:Y.K9042C00KA0648G00';
      await act(async () => {
        expect(camera.read?.(qr)).toBeNull();
      });
      expect(field()?.props.value === qr).toBe(true);
      expect(call).not.toHaveBeenCalled();
      expect(button(w.start)?.disabled).toBe(false);
      await button(w.start)?.press();
      await screen.settle();
      expect(call).toHaveBeenCalledTimes(1);
      expect(field()?.props.value).toBe('');
    } finally {
      camera.read = null;
      await screen.unmount();
    }
  });
});
