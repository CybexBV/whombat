import {
  AndroidKeyCode,
  AndroidKeyEventAction,
  AndroidKeyEventMeta,
  AndroidMotionEventAction,
  AndroidMotionEventButton,
  ScrcpyPointerId,
} from '@yume-chan/scrcpy';
import { describe, expect, it, vi } from 'vitest';
import { mapClientPointToVideo, type PixelControlWriter, PixelInputAdapter } from './inputAdapter';

function createMockController(options?: { delayWrite?: () => Promise<void> }) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const wrap =
    (method: string) =>
    async (...args: unknown[]) => {
      if (options?.delayWrite) await options.delayWrite();
      calls.push({ method, args });
    };

  const controller: PixelControlWriter = {
    injectTouch: vi.fn(wrap('injectTouch')),
    injectScroll: vi.fn(wrap('injectScroll')),
    injectKeyCode: vi.fn(wrap('injectKeyCode')),
    injectText: vi.fn(wrap('injectText')),
    backOrScreenOn: vi.fn(wrap('backOrScreenOn')),
    expandNotificationPanel: vi.fn(wrap('expandNotificationPanel')),
    expandSettingPanel: vi.fn(wrap('expandSettingPanel')),
    collapseNotificationPanel: vi.fn(wrap('collapseNotificationPanel')),
    rotateDevice: vi.fn(wrap('rotateDevice')),
  };
  return { controller, calls };
}

function fakeCanvas(rect: { left: number; top: number; width: number; height: number }): HTMLCanvasElement {
  const el = document.createElement('canvas');
  el.getBoundingClientRect = () =>
    ({
      ...rect,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({}),
    }) as DOMRect;
  return el;
}

function makePointerEvent(
  type: string,
  init: {
    pointerId?: number;
    pointerType?: string;
    clientX: number;
    clientY: number;
    button?: number;
    buttons?: number;
    pressure?: number;
  },
): PointerEvent {
  const event = new Event(type, { cancelable: true }) as unknown as Record<string, unknown>;
  event.pointerId = init.pointerId ?? 1;
  event.pointerType = init.pointerType ?? 'mouse';
  event.clientX = init.clientX;
  event.clientY = init.clientY;
  event.button = init.button ?? 0;
  event.buttons = init.buttons ?? 1;
  event.pressure = init.pressure ?? 0.5;
  return event as unknown as PointerEvent;
}

describe('mapClientPointToVideo', () => {
  it('handles exact fit, horizontal letterboxing, vertical letterboxing, and edge clamping', () => {
    // Portrait phone 1000x2000 inside a wide 800x400 canvas -> rendered video is 200x400 centered at x=[300..500].
    const rect = { left: 10, top: 20, width: 800, height: 400 };
    const video = { width: 1000, height: 2000 };

    // Left letterbox bar is outside.
    const outside = mapClientPointToVideo(10 + 100, 20 + 200, rect, video);
    expect(outside?.inside).toBe(false);
    expect(outside?.x).toBe(0);

    // Center of rendered video maps to center of device screen.
    const center = mapClientPointToVideo(10 + 400, 20 + 200, rect, video);
    expect(center).toEqual({ x: 500, y: 1000, inside: true });

    // Vertical letterboxing: landscape 2000x1000 inside 400x800 -> rendered 400x200 at y=[300..500].
    const vRect = { left: 0, top: 0, width: 400, height: 800 };
    const landscape = { width: 2000, height: 1000 };
    expect(mapClientPointToVideo(200, 100, vRect, landscape)?.inside).toBe(false);
    expect(mapClientPointToVideo(200, 400, vRect, landscape)).toEqual({ x: 1000, y: 500, inside: true });
  });
});

describe('PixelInputAdapter', () => {
  it('refuses new input as soon as the safety reading expires, even before detach', async () => {
    const { controller } = createMockController();
    const adapter = new PixelInputAdapter({ controller, initialVideoSize: { width: 1080, height: 2400 } });
    const canvas = fakeCanvas({ left: 0, top: 0, width: 540, height: 1200 });
    let safe = true;
    const detach = adapter.attachCanvas(canvas, { allowInput: () => safe });
    safe = false;
    canvas.dispatchEvent(makePointerEvent('pointerdown', { clientX: 10, clientY: 20 }));
    const wheel = new WheelEvent('wheel', { clientX: 10, clientY: 20, deltaY: 30, cancelable: true });
    canvas.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(false);
    adapter.pressBack();
    adapter.pressHome();
    await adapter.flush();
    expect(controller.injectTouch).not.toHaveBeenCalled();
    expect(controller.injectKeyCode).not.toHaveBeenCalled();
    expect(controller.backOrScreenOn).not.toHaveBeenCalled();
    detach();
  });

  it('drops a whole queued tap if the phone locks but always finishes a press in flight', async () => {
    let resume!: () => void;
    let safe = true;
    const first = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const { controller, calls } = createMockController({ delayWrite: () => first });
    const adapter = new PixelInputAdapter({ controller, initialVideoSize: { width: 1080, height: 2400 } });
    const canvas = fakeCanvas({ left: 0, top: 0, width: 540, height: 1200 });
    const detach = adapter.attachCanvas(canvas, { captureKeyboard: true, allowInput: () => safe });
    adapter.pressHome();
    adapter.pressBack();
    adapter.pressPower();
    canvas.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA' }));
    canvas.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, clientX: 10, clientY: 20 }));
    safe = false;
    canvas.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyA' }));
    canvas.dispatchEvent(makePointerEvent('pointerup', { pointerId: 1, clientX: 10, clientY: 20 }));
    resume();
    await adapter.flush();
    expect(calls.map((c) => c.args[0])).toEqual([
      expect.objectContaining({ keyCode: AndroidKeyCode.AndroidHome, action: AndroidKeyEventAction.Down }),
      expect.objectContaining({ keyCode: AndroidKeyCode.AndroidHome, action: AndroidKeyEventAction.Up }),
    ]);
    detach();
  });

  it('handles mouse, multi-touch pointers, wheel scrolling, keyboard events, and navigation buttons with zero clipboard API', async () => {
    const { controller, calls } = createMockController();
    const adapter = new PixelInputAdapter({
      controller,
      initialVideoSize: { width: 1080, height: 2400 },
    });

    // No clipboard or PIN automation methods exist.
    expect('setClipboard' in adapter).toBe(false);
    expect('syncClipboard' in adapter).toBe(false);
    expect('unlockWithPin' in adapter).toBe(false);

    const canvas = fakeCanvas({ left: 0, top: 0, width: 540, height: 1200 });
    const detach = adapter.attachCanvas(canvas, { captureKeyboard: true });

    // Two simultaneous touch fingers (multi-touch for mobile browsers).
    canvas.dispatchEvent(
      makePointerEvent('pointerdown', { pointerId: 11, pointerType: 'touch', clientX: 270, clientY: 600 }),
    );
    canvas.dispatchEvent(
      makePointerEvent('pointerdown', { pointerId: 12, pointerType: 'touch', clientX: 135, clientY: 300 }),
    );
    expect(adapter.stats.activePointers).toBe(2);

    canvas.dispatchEvent(
      makePointerEvent('pointerup', { pointerId: 11, pointerType: 'touch', clientX: 270, clientY: 600 }),
    );
    canvas.dispatchEvent(
      makePointerEvent('pointercancel', { pointerId: 12, pointerType: 'touch', clientX: 135, clientY: 300 }),
    );
    expect(adapter.stats.activePointers).toBe(0);

    // Mouse down -> up uses ScrcpyPointerId.Mouse.
    canvas.dispatchEvent(
      makePointerEvent('pointerdown', {
        pointerId: 1,
        pointerType: 'mouse',
        clientX: 270,
        clientY: 600,
        button: 0,
        buttons: 1,
      }),
    );
    canvas.dispatchEvent(
      makePointerEvent('pointerup', {
        pointerId: 1,
        pointerType: 'mouse',
        clientX: 270,
        clientY: 600,
        button: 0,
        buttons: 0,
      }),
    );

    // Wheel scroll down (positive deltaY) maps to negative Android scrollY.
    const wheel = new WheelEvent('wheel', {
      clientX: 270,
      clientY: 600,
      deltaX: 0,
      deltaY: 200,
      deltaMode: 0,
      cancelable: true,
    });
    canvas.dispatchEvent(wheel);

    // Keyboard down + up with Shift modifier.
    canvas.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA', shiftKey: true, cancelable: true }));
    canvas.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyA', shiftKey: true, cancelable: true }));

    // Navigation & hardware buttons + bounded interactive IME text.
    adapter.pressBack();
    adapter.pressHome();
    adapter.pressAppSwitch();
    adapter.pressPower();
    adapter.rotateDevice();
    expect(adapter.sendInteractiveText('hi\x00\x1f!')).toBe(true);
    expect(adapter.sendInteractiveText('\x00\x01')).toBe(false);

    await adapter.flush();

    expect(calls[0]).toEqual({
      method: 'injectTouch',
      args: [
        {
          action: AndroidMotionEventAction.Down,
          pointerId: 11n,
          pointerX: 540,
          pointerY: 1200,
          videoWidth: 1080,
          videoHeight: 2400,
          pressure: 0.5,
          actionButton: AndroidMotionEventButton.Primary,
          buttons: AndroidMotionEventButton.Primary,
        },
      ],
    });
    expect(calls[3]?.args[0]).toMatchObject({
      action: AndroidMotionEventAction.Cancel,
      pointerId: 12n,
    });
    expect(calls[4]?.args[0]).toMatchObject({
      action: AndroidMotionEventAction.Down,
      pointerId: ScrcpyPointerId.Mouse,
    });
    expect(calls.find((c) => c.method === 'injectScroll')?.args[0]).toMatchObject({
      scrollX: -0,
      scrollY: -2,
    });
    expect(calls.find((c) => c.method === 'injectKeyCode')?.args[0]).toEqual({
      action: AndroidKeyEventAction.Down,
      keyCode: AndroidKeyCode.KeyA,
      repeat: 0,
      metaState: AndroidKeyEventMeta.Shift,
    });
    expect(calls.some((c) => c.method === 'backOrScreenOn')).toBe(true);
    expect(calls.find((c) => c.method === 'injectText')?.args).toEqual(['hi!']);

    detach();
    adapter.dispose();
  });

  it('coalesces rapid pointer moves, bounds queue while preserving release events, and releases stuck inputs on blur', async () => {
    let unblockFirst!: () => void;
    let blockNext = true;
    const { controller, calls } = createMockController({
      delayWrite: () => {
        if (!blockNext) return Promise.resolve();
        blockNext = false;
        return new Promise<void>((resolve) => {
          unblockFirst = resolve;
        });
      },
    });

    const adapter = new PixelInputAdapter({
      controller,
      initialVideoSize: { width: 1000, height: 2000 },
      maxQueueLength: 8,
    });
    const canvas = fakeCanvas({ left: 0, top: 0, width: 500, height: 1000 });
    const detach = adapter.attachCanvas(canvas, { captureKeyboard: true, releaseOnBlur: true });

    // Start drag (blocks inside first injectTouch).
    canvas.dispatchEvent(
      makePointerEvent('pointerdown', { pointerId: 1, pointerType: 'mouse', clientX: 50, clientY: 100 }),
    );
    // Fire 20 rapid moves while writer is busy — should coalesce to latest coordinates.
    for (let i = 1; i <= 20; i += 1) {
      canvas.dispatchEvent(
        makePointerEvent('pointermove', {
          pointerId: 1,
          pointerType: 'mouse',
          clientX: 50 + i * 5,
          clientY: 100 + i * 5,
        }),
      );
    }
    // Also hold a key down, then blur window to trigger automatic release of both pointer and key.
    canvas.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', cancelable: true }));

    unblockFirst();
    await adapter.flush();

    expect(adapter.stats.coalescedMoves).toBeGreaterThanOrEqual(19);
    expect(adapter.stats.activePointers).toBe(1);
    expect(adapter.stats.activeKeys).toBe(1);

    // Blur releases both held pointer and held key cleanly.
    window.dispatchEvent(new Event('blur'));
    await adapter.flush();
    expect(adapter.stats.activePointers).toBe(0);
    expect(adapter.stats.activeKeys).toBe(0);
    expect(
      calls.some(
        (c) =>
          c.method === 'injectTouch' &&
          (c.args[0] as { action: number }).action === AndroidMotionEventAction.Up,
      ),
    ).toBe(true);
    expect(
      calls.some(
        (c) =>
          c.method === 'injectKeyCode' &&
          (c.args[0] as { action: number; keyCode: number }).action === AndroidKeyEventAction.Up &&
          (c.args[0] as { keyCode: number }).keyCode === AndroidKeyCode.KeyW,
      ),
    ).toBe(true);

    detach();
    adapter.dispose();
  });
});
