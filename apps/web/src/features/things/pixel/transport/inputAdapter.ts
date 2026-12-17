/**
 * Bounded scrcpy input adapter for desktop and mobile browsers.
 *
 * Translates unified PointerEvents (mouse, touch, multi-touch, stylus), WheelEvents, KeyboardEvents,
 * and explicit Android navigation/hardware buttons into scrcpy control messages.
 *
 * Intentionally excludes clipboard syncing, PIN automation, and keyguard bypasses.
 */

import {
  AndroidKeyCode,
  AndroidKeyEventAction,
  AndroidKeyEventMeta,
  AndroidMotionEventAction,
  AndroidMotionEventButton,
  type ScrcpyControlMessageWriter,
  ScrcpyPointerId,
} from '@yume-chan/scrcpy';
import type { PixelVideoSize } from './videoDecoder';

export const MAX_ACTIVE_POINTERS = 10;
export const MAX_ACTIVE_KEYS = 16;
export const DEFAULT_MAX_INPUT_QUEUE = 64;
const MAX_INTERACTIVE_TEXT_CHARS = 64;
const MAX_SCROLL_UNITS = 16;

/** Structural subset of `ScrcpyControlMessageWriter` used by this adapter (no clipboard methods). */
export type PixelControlWriter = Pick<
  ScrcpyControlMessageWriter,
  | 'injectTouch'
  | 'injectScroll'
  | 'injectKeyCode'
  | 'injectText'
  | 'backOrScreenOn'
  | 'expandNotificationPanel'
  | 'expandSettingPanel'
  | 'collapseNotificationPanel'
  | 'rotateDevice'
>;

export interface PixelInputAdapterOptions {
  readonly controller: PixelControlWriter;
  readonly initialVideoSize?: PixelVideoSize;
  readonly maxQueueLength?: number;
  readonly onError?: (error: unknown) => void;
}

export interface AttachCanvasInputOptions {
  readonly allowInput?: () => boolean;
  /** Also listen for keydown/keyup on the canvas (requires `tabIndex` on the canvas element). */
  readonly captureKeyboard?: boolean;
  /** Release pressed pointers and keys automatically when the window loses focus. */
  readonly releaseOnBlur?: boolean;
}

export interface MappedVideoPoint {
  readonly x: number;
  readonly y: number;
  readonly inside: boolean;
}

export interface PixelInputStats {
  readonly sentEvents: number;
  readonly coalescedMoves: number;
  readonly droppedEvents: number;
  readonly activePointers: number;
  readonly activeKeys: number;
}

interface Press {
  sent: boolean;
}

interface ActivePointer extends Press {
  readonly domPointerId: number;
  readonly scrcpyPointerId: bigint;
  readonly pointerType: string;
  x: number;
  y: number;
  buttons: number;
}

interface QueuedCommand {
  readonly priority: 'normal' | 'release';
  readonly press?: Press;
  readonly requiresPress?: Press;
  readonly coalesceKey?: string;
  run: () => Promise<void>;
}

const KEY_CODE_MAP: Readonly<Record<string, AndroidKeyCode>> = {
  KeyA: AndroidKeyCode.KeyA,
  KeyB: AndroidKeyCode.KeyB,
  KeyC: AndroidKeyCode.KeyC,
  KeyD: AndroidKeyCode.KeyD,
  KeyE: AndroidKeyCode.KeyE,
  KeyF: AndroidKeyCode.KeyF,
  KeyG: AndroidKeyCode.KeyG,
  KeyH: AndroidKeyCode.KeyH,
  KeyI: AndroidKeyCode.KeyI,
  KeyJ: AndroidKeyCode.KeyJ,
  KeyK: AndroidKeyCode.KeyK,
  KeyL: AndroidKeyCode.KeyL,
  KeyM: AndroidKeyCode.KeyM,
  KeyN: AndroidKeyCode.KeyN,
  KeyO: AndroidKeyCode.KeyO,
  KeyP: AndroidKeyCode.KeyP,
  KeyQ: AndroidKeyCode.KeyQ,
  KeyR: AndroidKeyCode.KeyR,
  KeyS: AndroidKeyCode.KeyS,
  KeyT: AndroidKeyCode.KeyT,
  KeyU: AndroidKeyCode.KeyU,
  KeyV: AndroidKeyCode.KeyV,
  KeyW: AndroidKeyCode.KeyW,
  KeyX: AndroidKeyCode.KeyX,
  KeyY: AndroidKeyCode.KeyY,
  KeyZ: AndroidKeyCode.KeyZ,
  Digit0: AndroidKeyCode.Digit0,
  Digit1: AndroidKeyCode.Digit1,
  Digit2: AndroidKeyCode.Digit2,
  Digit3: AndroidKeyCode.Digit3,
  Digit4: AndroidKeyCode.Digit4,
  Digit5: AndroidKeyCode.Digit5,
  Digit6: AndroidKeyCode.Digit6,
  Digit7: AndroidKeyCode.Digit7,
  Digit8: AndroidKeyCode.Digit8,
  Digit9: AndroidKeyCode.Digit9,
  Numpad0: AndroidKeyCode.Numpad0,
  Numpad1: AndroidKeyCode.Numpad1,
  Numpad2: AndroidKeyCode.Numpad2,
  Numpad3: AndroidKeyCode.Numpad3,
  Numpad4: AndroidKeyCode.Numpad4,
  Numpad5: AndroidKeyCode.Numpad5,
  Numpad6: AndroidKeyCode.Numpad6,
  Numpad7: AndroidKeyCode.Numpad7,
  Numpad8: AndroidKeyCode.Numpad8,
  Numpad9: AndroidKeyCode.Numpad9,
  NumpadEnter: AndroidKeyCode.NumpadEnter,
  NumpadAdd: AndroidKeyCode.NumpadAdd,
  NumpadSubtract: AndroidKeyCode.NumpadSubtract,
  NumpadMultiply: AndroidKeyCode.NumpadMultiply,
  NumpadDivide: AndroidKeyCode.NumpadDivide,
  NumpadDecimal: AndroidKeyCode.NumpadDecimal,
  Enter: AndroidKeyCode.Enter,
  Backspace: AndroidKeyCode.Backspace,
  Delete: AndroidKeyCode.Delete,
  Tab: AndroidKeyCode.Tab,
  Space: AndroidKeyCode.Space,
  Escape: AndroidKeyCode.Escape,
  ArrowUp: AndroidKeyCode.ArrowUp,
  ArrowDown: AndroidKeyCode.ArrowDown,
  ArrowLeft: AndroidKeyCode.ArrowLeft,
  ArrowRight: AndroidKeyCode.ArrowRight,
  Home: AndroidKeyCode.Home,
  End: AndroidKeyCode.End,
  PageUp: AndroidKeyCode.PageUp,
  PageDown: AndroidKeyCode.PageDown,
  Insert: AndroidKeyCode.Insert,
  Comma: AndroidKeyCode.Comma,
  Period: AndroidKeyCode.Period,
  Slash: AndroidKeyCode.Slash,
  Backslash: AndroidKeyCode.Backslash,
  Semicolon: AndroidKeyCode.Semicolon,
  Quote: AndroidKeyCode.Quote,
  Backquote: AndroidKeyCode.Backquote,
  Minus: AndroidKeyCode.Minus,
  Equal: AndroidKeyCode.Equal,
  BracketLeft: AndroidKeyCode.BracketLeft,
  BracketRight: AndroidKeyCode.BracketRight,
  ShiftLeft: AndroidKeyCode.ShiftLeft,
  ShiftRight: AndroidKeyCode.ShiftRight,
  ControlLeft: AndroidKeyCode.ControlLeft,
  ControlRight: AndroidKeyCode.ControlRight,
  AltLeft: AndroidKeyCode.AltLeft,
  AltRight: AndroidKeyCode.AltRight,
  MetaLeft: AndroidKeyCode.MetaLeft,
  MetaRight: AndroidKeyCode.MetaRight,
  CapsLock: AndroidKeyCode.CapsLock,
};

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Map a client viewport coordinate onto device video coordinates, accounting for
 * CSS scaling and `object-fit: contain` letterboxing.
 */
export function mapClientPointToVideo(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>,
  videoSize: PixelVideoSize,
): MappedVideoPoint | null {
  if (rect.width <= 0 || rect.height <= 0 || videoSize.width <= 0 || videoSize.height <= 0) {
    return null;
  }

  const videoAspect = videoSize.width / videoSize.height;
  const rectAspect = rect.width / rect.height;

  let renderWidth = rect.width;
  let renderHeight = rect.height;
  let offsetX = 0;
  let offsetY = 0;

  if (rectAspect > videoAspect) {
    renderWidth = rect.height * videoAspect;
    offsetX = (rect.width - renderWidth) / 2;
  } else if (rectAspect < videoAspect) {
    renderHeight = rect.width / videoAspect;
    offsetY = (rect.height - renderHeight) / 2;
  }

  const relX = clientX - rect.left - offsetX;
  const relY = clientY - rect.top - offsetY;
  const inside = relX >= 0 && relX <= renderWidth && relY >= 0 && relY <= renderHeight;

  const x = clamp(Math.round((relX / renderWidth) * videoSize.width), 0, Math.max(0, videoSize.width - 1));
  const y = clamp(Math.round((relY / renderHeight) * videoSize.height), 0, Math.max(0, videoSize.height - 1));

  return { x, y, inside };
}

/** Translate DOM mouse buttons bitmask into Android MotionEvent buttons. */
export function mapDomButtonsToAndroid(domButtons: number): number {
  let out = 0;
  if (domButtons & 1) out |= AndroidMotionEventButton.Primary;
  if (domButtons & 2) out |= AndroidMotionEventButton.Secondary;
  if (domButtons & 4) out |= AndroidMotionEventButton.Tertiary;
  if (domButtons & 8) out |= AndroidMotionEventButton.Back;
  if (domButtons & 16) out |= AndroidMotionEventButton.Forward;
  return out;
}

function mapDomButtonToAndroid(domButton: number): number {
  switch (domButton) {
    case 0:
      return AndroidMotionEventButton.Primary;
    case 1:
      return AndroidMotionEventButton.Tertiary;
    case 2:
      return AndroidMotionEventButton.Secondary;
    case 3:
      return AndroidMotionEventButton.Back;
    case 4:
      return AndroidMotionEventButton.Forward;
    default:
      return AndroidMotionEventButton.None;
  }
}

/** Compute Android KeyEvent meta bitmask from a DOM KeyboardEvent. */
export function mapDomMetaToAndroid(
  event: Pick<KeyboardEvent, 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>,
): AndroidKeyEventMeta {
  let meta = AndroidKeyEventMeta.None as number;
  if (event.shiftKey) meta |= AndroidKeyEventMeta.Shift;
  if (event.ctrlKey) meta |= AndroidKeyEventMeta.Ctrl;
  if (event.altKey) meta |= AndroidKeyEventMeta.Alt;
  if (event.metaKey) meta |= AndroidKeyEventMeta.Meta;
  return meta as AndroidKeyEventMeta;
}

/** Look up the AndroidKeyCode corresponding to a DOM `KeyboardEvent.code`. */
export function mapDomCodeToAndroidKeyCode(code: string): AndroidKeyCode | null {
  return KEY_CODE_MAP[code] ?? null;
}

export class PixelInputAdapter {
  readonly #controller: PixelControlWriter;
  readonly #maxQueueLength: number;
  readonly #onError?: (error: unknown) => void;
  readonly #activePointers = new Map<number, ActivePointer>();
  readonly #activeKeys = new Map<AndroidKeyCode, Press>();
  readonly #queue: QueuedCommand[] = [];
  readonly #detachers = new Set<() => void>();

  #videoSize: PixelVideoSize;
  #allowInput?: () => boolean;
  #draining = false;
  #disposed = false;
  #sentEvents = 0;
  #coalescedMoves = 0;
  #droppedEvents = 0;

  constructor(options: PixelInputAdapterOptions) {
    this.#controller = options.controller;
    this.#videoSize = options.initialVideoSize ?? { width: 0, height: 0 };
    this.#maxQueueLength = Math.max(8, options.maxQueueLength ?? DEFAULT_MAX_INPUT_QUEUE);
    this.#onError = options.onError;
  }

  get videoSize(): PixelVideoSize {
    return this.#videoSize;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  get stats(): PixelInputStats {
    return {
      sentEvents: this.#sentEvents,
      coalescedMoves: this.#coalescedMoves,
      droppedEvents: this.#droppedEvents,
      activePointers: this.#activePointers.size,
      activeKeys: this.#activeKeys.size,
    };
  }

  /** Update video dimensions whenever the Pixel rotates or stream resolution changes. */
  setVideoSize(size: PixelVideoSize): void {
    if (size.width <= 0 || size.height <= 0) return;
    this.#videoSize = { width: size.width, height: size.height };
  }

  /** Attach DOM pointer, wheel, and optional keyboard listeners to a canvas element. */
  attachCanvas(canvas: HTMLCanvasElement, options: AttachCanvasInputOptions = {}): () => void {
    if (this.#disposed) return () => {};

    if (options.allowInput) this.#allowInput = options.allowInput;
    const onPointerDown = (e: PointerEvent) => {
      if (options.allowInput && !options.allowInput()) return;
      if (e.button === 2) e.preventDefault();
      this.handlePointerDown(e, canvas);
    };
    const onPointerMove = (e: PointerEvent) => {
      this.handlePointerMove(e, canvas);
    };
    const onPointerUp = (e: PointerEvent) => {
      this.handlePointerUp(e, canvas, false);
    };
    const onPointerCancel = (e: PointerEvent) => {
      this.handlePointerUp(e, canvas, true);
    };
    const onWheel = (e: WheelEvent) => {
      this.handleWheel(e, canvas);
    };
    const onContextMenu = (e: Event) => {
      e.preventDefault();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      this.handleKeyDown(e);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      this.handleKeyUp(e);
    };
    const onBlur = () => {
      void this.releaseAllInputs();
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerCancel);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', onContextMenu);

    if (options.captureKeyboard) {
      canvas.addEventListener('keydown', onKeyDown);
      canvas.addEventListener('keyup', onKeyUp);
    }

    const releaseOnBlur = options.releaseOnBlur ?? true;
    if (releaseOnBlur && typeof globalThis.addEventListener === 'function') {
      globalThis.addEventListener('blur', onBlur);
    }

    let detached = false;
    const detach = () => {
      if (detached) return;
      detached = true;
      this.#detachers.delete(detach);
      if (options.allowInput && this.#allowInput === options.allowInput) this.#allowInput = () => false;
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContextMenu);
      if (options.captureKeyboard) {
        canvas.removeEventListener('keydown', onKeyDown);
        canvas.removeEventListener('keyup', onKeyUp);
      }
      if (releaseOnBlur && typeof globalThis.removeEventListener === 'function') {
        globalThis.removeEventListener('blur', onBlur);
      }
      void this.releaseAllInputs();
    };

    this.#detachers.add(detach);
    return detach;
  }

  handlePointerDown(event: PointerEvent, target: Element): boolean {
    if (this.#disposed || (this.#allowInput && !this.#allowInput())) return false;
    if (this.#activePointers.size >= MAX_ACTIVE_POINTERS && !this.#activePointers.has(event.pointerId)) {
      this.#droppedEvents += 1;
      return false;
    }

    const mapped = mapClientPointToVideo(
      event.clientX,
      event.clientY,
      target.getBoundingClientRect(),
      this.#videoSize,
    );
    if (!mapped?.inside) return false;

    const isMouse = event.pointerType === 'mouse';
    const scrcpyPointerId = isMouse ? ScrcpyPointerId.Mouse : BigInt(Math.max(0, event.pointerId));
    const actionButton = isMouse ? mapDomButtonToAndroid(event.button) : AndroidMotionEventButton.Primary;
    const buttons = isMouse
      ? mapDomButtonsToAndroid(event.buttons) || actionButton
      : AndroidMotionEventButton.Primary;
    const pressure = clamp(event.pressure > 0 ? event.pressure : 1, 0, 1);

    try {
      if ('setPointerCapture' in target && typeof target.setPointerCapture === 'function') {
        target.setPointerCapture(event.pointerId);
      }
    } catch {
      // Mobile browsers may reject pointer capture if the pointer ended synchronously.
    }

    const pointer = {
      sent: false,
      domPointerId: event.pointerId,
      scrcpyPointerId,
      pointerType: event.pointerType,
      x: mapped.x,
      y: mapped.y,
      buttons,
    };
    this.#activePointers.set(event.pointerId, pointer);

    const { width: videoWidth, height: videoHeight } = this.#videoSize;
    this.#enqueue({
      priority: 'normal',
      press: pointer,
      run: () =>
        this.#controller.injectTouch({
          action: AndroidMotionEventAction.Down,
          pointerId: scrcpyPointerId,
          pointerX: mapped.x,
          pointerY: mapped.y,
          videoWidth,
          videoHeight,
          pressure,
          actionButton,
          buttons,
        }),
    });
    return true;
  }

  handlePointerMove(event: PointerEvent, target: Element): boolean {
    if (this.#disposed || (this.#allowInput && !this.#allowInput())) return false;
    const active = this.#activePointers.get(event.pointerId);
    if (!active) return false;

    const mapped = mapClientPointToVideo(
      event.clientX,
      event.clientY,
      target.getBoundingClientRect(),
      this.#videoSize,
    );
    if (!mapped) return false;

    active.x = mapped.x;
    active.y = mapped.y;
    const isMouse = active.pointerType === 'mouse';
    const buttons = isMouse ? mapDomButtonsToAndroid(event.buttons) : AndroidMotionEventButton.Primary;
    active.buttons = buttons;
    const pressure = clamp(event.pressure > 0 ? event.pressure : 1, 0, 1);
    const { width: videoWidth, height: videoHeight } = this.#videoSize;

    this.#enqueue({
      priority: 'normal',
      requiresPress: active,
      coalesceKey: `move:${active.domPointerId}`,
      run: () =>
        this.#controller.injectTouch({
          action: AndroidMotionEventAction.Move,
          pointerId: active.scrcpyPointerId,
          pointerX: mapped.x,
          pointerY: mapped.y,
          videoWidth,
          videoHeight,
          pressure,
          actionButton: AndroidMotionEventButton.None,
          buttons,
        }),
    });
    return true;
  }

  handlePointerUp(event: PointerEvent, target: Element, cancelled: boolean): boolean {
    if (this.#disposed) return false;
    const active = this.#activePointers.get(event.pointerId);
    if (!active) return false;
    this.#activePointers.delete(event.pointerId);

    try {
      if ('releasePointerCapture' in target && typeof target.releasePointerCapture === 'function') {
        target.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore if pointer capture was already released.
    }

    const mapped = mapClientPointToVideo(
      event.clientX,
      event.clientY,
      target.getBoundingClientRect(),
      this.#videoSize,
    );
    const x = mapped?.x ?? active.x;
    const y = mapped?.y ?? active.y;
    const isMouse = active.pointerType === 'mouse';
    const actionButton = isMouse ? mapDomButtonToAndroid(event.button) : AndroidMotionEventButton.Primary;
    const buttons = isMouse ? mapDomButtonsToAndroid(event.buttons) : AndroidMotionEventButton.None;
    const { width: videoWidth, height: videoHeight } = this.#videoSize;

    this.#enqueue({
      priority: 'release',
      requiresPress: active,
      run: () =>
        this.#controller.injectTouch({
          action: cancelled ? AndroidMotionEventAction.Cancel : AndroidMotionEventAction.Up,
          pointerId: active.scrcpyPointerId,
          pointerX: x,
          pointerY: y,
          videoWidth,
          videoHeight,
          pressure: 0,
          actionButton,
          buttons,
        }),
    });
    return true;
  }

  handleWheel(event: WheelEvent, target: Element): boolean {
    if (this.#disposed || (this.#allowInput && !this.#allowInput())) return false;
    const mapped = mapClientPointToVideo(
      event.clientX,
      event.clientY,
      target.getBoundingClientRect(),
      this.#videoSize,
    );
    if (!mapped?.inside) return false;

    event.preventDefault();
    const scale = event.deltaMode === 1 ? 1 / 3 : event.deltaMode === 2 ? 4 : 1 / 100;
    const scrollX = clamp(-event.deltaX * scale, -MAX_SCROLL_UNITS, MAX_SCROLL_UNITS);
    const scrollY = clamp(-event.deltaY * scale, -MAX_SCROLL_UNITS, MAX_SCROLL_UNITS);
    if (scrollX === 0 && scrollY === 0) return false;

    const buttons = mapDomButtonsToAndroid(event.buttons);
    const { width: videoWidth, height: videoHeight } = this.#videoSize;
    this.#enqueue({
      priority: 'normal',
      coalesceKey: 'wheel',
      run: () =>
        this.#controller.injectScroll({
          pointerX: mapped.x,
          pointerY: mapped.y,
          videoWidth,
          videoHeight,
          scrollX,
          scrollY,
          buttons,
        }),
    });
    return true;
  }

  handleKeyDown(event: KeyboardEvent): boolean {
    if (this.#disposed || (this.#allowInput && !this.#allowInput())) return false;
    const keyCode = mapDomCodeToAndroidKeyCode(event.code);
    if (keyCode === null) return false;
    if (!this.#activeKeys.has(keyCode) && this.#activeKeys.size >= MAX_ACTIVE_KEYS) {
      this.#droppedEvents += 1;
      return false;
    }

    event.preventDefault();
    const press = this.#activeKeys.get(keyCode) ?? { sent: false };
    this.#activeKeys.set(keyCode, press);
    const metaState = mapDomMetaToAndroid(event);
    const repeat = event.repeat ? 1 : 0;

    this.#enqueue({
      priority: 'normal',
      press,
      run: () =>
        this.#controller.injectKeyCode({
          action: AndroidKeyEventAction.Down,
          keyCode,
          repeat,
          metaState,
        }),
    });
    return true;
  }

  handleKeyUp(event: KeyboardEvent): boolean {
    if (this.#disposed) return false;
    const keyCode = mapDomCodeToAndroidKeyCode(event.code);
    if (keyCode === null) return false;
    const press = this.#activeKeys.get(keyCode);
    if (!press) return false;
    this.#activeKeys.delete(keyCode);

    event.preventDefault();
    const metaState = mapDomMetaToAndroid(event);

    this.#enqueue({
      priority: 'release',
      requiresPress: press,
      run: () =>
        this.#controller.injectKeyCode({
          action: AndroidKeyEventAction.Up,
          keyCode,
          repeat: 0,
          metaState,
        }),
    });
    return true;
  }

  /** Send a discrete press-and-release of an Android hardware/navigation key. */
  sendKeyTap(keyCode: AndroidKeyCode, metaState: AndroidKeyEventMeta = AndroidKeyEventMeta.None): void {
    if (this.#disposed) return;
    this.#enqueue({
      priority: 'normal',
      // Queue a tap as one operation. Only a press that reached the phone needs a release.
      run: async () => {
        const key = { keyCode, repeat: 0, metaState };
        await this.#controller.injectKeyCode({ ...key, action: AndroidKeyEventAction.Down });
        await this.#controller.injectKeyCode({ ...key, action: AndroidKeyEventAction.Up });
      },
    });
  }

  /** Android Back button (also wakes screen via scrcpy's native backOrScreenOn without unlocking keyguard). */
  pressBack(): void {
    if (this.#disposed) return;
    this.#enqueue({
      priority: 'normal',
      run: async () => {
        await this.#controller.backOrScreenOn(AndroidKeyEventAction.Down);
        await this.#controller.backOrScreenOn(AndroidKeyEventAction.Up);
      },
    });
  }

  pressHome(): void {
    this.sendKeyTap(AndroidKeyCode.AndroidHome);
  }

  pressAppSwitch(): void {
    this.sendKeyTap(AndroidKeyCode.AndroidAppSwitch);
  }

  pressVolumeUp(): void {
    this.sendKeyTap(AndroidKeyCode.VolumeUp);
  }

  pressVolumeDown(): void {
    this.sendKeyTap(AndroidKeyCode.VolumeDown);
  }

  /** Toggle screen power (shows lock screen when locked; never bypasses Android keyguard). */
  pressPower(): void {
    this.sendKeyTap(AndroidKeyCode.Power);
  }

  rotateDevice(): void {
    if (this.#disposed) return;
    this.#enqueue({ priority: 'normal', run: () => this.#controller.rotateDevice() });
  }

  expandNotifications(): void {
    if (this.#disposed) return;
    this.#enqueue({ priority: 'normal', run: () => this.#controller.expandNotificationPanel() });
  }

  expandSettings(): void {
    if (this.#disposed) return;
    this.#enqueue({ priority: 'normal', run: () => this.#controller.expandSettingPanel() });
  }

  collapsePanels(): void {
    if (this.#disposed) return;
    this.#enqueue({ priority: 'normal', run: () => this.#controller.collapseNotificationPanel() });
  }

  /**
   * Forward one short interactive IME text chunk (intended for mobile virtual keyboards where
   * `KeyboardEvent.code` is `'Unidentified'`). Strips ASCII control bytes and enforces a 64-char cap.
   */
  sendInteractiveText(text: string): boolean {
    if (this.#disposed || (this.#allowInput && !this.#allowInput())) return false;
    let cleaned = '';
    for (const ch of text) {
      const code = ch.charCodeAt(0);
      if (code >= 0x20 && code !== 0x7f) {
        cleaned += ch;
      }
      if (cleaned.length >= MAX_INTERACTIVE_TEXT_CHARS) break;
    }
    if (!cleaned) return false;
    this.#enqueue({
      priority: 'normal',
      run: () => this.#controller.injectText(cleaned),
    });
    return true;
  }

  /** Release every currently held pointer and key so touches or modifiers never stay stuck. */
  async releaseAllInputs(): Promise<void> {
    const pointers = [...this.#activePointers.values()];
    this.#activePointers.clear();
    const keys = [...this.#activeKeys];
    this.#activeKeys.clear();

    const { width: videoWidth, height: videoHeight } = this.#videoSize;
    for (const pointer of pointers) {
      if (videoWidth <= 0 || videoHeight <= 0) continue;
      this.#enqueue({
        priority: 'release',
        requiresPress: pointer,
        run: () =>
          this.#controller.injectTouch({
            action: AndroidMotionEventAction.Up,
            pointerId: pointer.scrcpyPointerId,
            pointerX: pointer.x,
            pointerY: pointer.y,
            videoWidth,
            videoHeight,
            pressure: 0,
            actionButton: AndroidMotionEventButton.None,
            buttons: AndroidMotionEventButton.None,
          }),
      });
    }

    for (const [keyCode, press] of keys) {
      this.#enqueue({
        priority: 'release',
        requiresPress: press,
        run: () =>
          this.#controller.injectKeyCode({
            action: AndroidKeyEventAction.Up,
            keyCode,
            repeat: 0,
            metaState: AndroidKeyEventMeta.None,
          }),
      });
    }

    await this.flush();
  }

  /** Wait until all currently queued input commands have finished writing. */
  async flush(): Promise<void> {
    while (this.#draining || this.#queue.length > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    for (const detach of [...this.#detachers]) {
      detach();
    }
    this.#detachers.clear();
    this.#disposed = true;
    this.#queue.length = 0;
    this.#activePointers.clear();
    this.#activeKeys.clear();
  }

  #enqueue(cmd: QueuedCommand): void {
    if (this.#disposed) return;

    if (cmd.priority !== 'release' && this.#allowInput && !this.#allowInput()) {
      this.#droppedEvents++;
      return;
    }
    if (cmd.coalesceKey) {
      for (let i = this.#queue.length - 1; i >= 0; i -= 1) {
        const existing = this.#queue[i];
        if (existing?.coalesceKey === cmd.coalesceKey && existing.requiresPress === cmd.requiresPress) {
          existing.run = cmd.run;
          this.#coalescedMoves += 1;
          return;
        }
      }
    }

    if (this.#queue.length >= this.#maxQueueLength) {
      // Drop the oldest non-release entry first so pointer-up and key-up events are preserved.
      const dropIndex = this.#queue.findIndex((item) => item.priority !== 'release');
      if (dropIndex !== -1) {
        this.#queue.splice(dropIndex, 1);
        this.#droppedEvents += 1;
      } else {
        this.#droppedEvents += 1;
        return;
      }
    }

    this.#queue.push(cmd);
    if (!this.#draining) {
      void this.#drain();
    }
  }

  async #drain(): Promise<void> {
    this.#draining = true;
    try {
      while (!this.#disposed && this.#queue.length > 0) {
        const next = this.#queue.shift();
        if (!next) break;
        // A slow link can keep input queued past the last safe reading. Always let go of held keys.
        if (next.priority !== 'release' && this.#allowInput && !this.#allowInput()) {
          this.#droppedEvents++;
          continue;
        }
        try {
          // A press that expired or was evicted leaves no held input on Android.
          if (next.requiresPress && !next.requiresPress.sent) continue;
          if (next.press) next.press.sent = true;
          await next.run();
          this.#sentEvents += 1;
        } catch (error) {
          this.#onError?.(error);
          if (this.#disposed) break;
        }
      }
    } finally {
      this.#draining = false;
    }
  }
}
