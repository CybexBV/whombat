import { AppState, type AppStateStatus, Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhombatVoice } from '../../modules/whombat-voice';
import { homeRecorder, homeVoiceInterrupted } from './homeRecorder';

const mic = vi.hoisted(() => ({
  isSupported: vi.fn(() => true),
  requestPermission: vi.fn(async () => ({ granted: true, canAskAgain: true })),
  startInMemory: vi.fn(async (_seconds: number, _id: number) => {}),
  stopInMemory: vi.fn(async (_id: number) => new Uint8Array(46)),
  cancelInMemory: vi.fn(async (_id: number) => {}),
  start: vi.fn(),
  stop: vi.fn(),
  addListener: vi.fn((_name: string, _listener: (event: Record<string, unknown>) => void) => ({
    remove: vi.fn(),
  })),
}));
vi.mock('expo', () => ({ requireOptionalNativeModule: () => mic }));

function listener(name: 'onEnd' | 'onLevel') {
  const callback = mic.addListener.mock.calls.findLast(([event]) => event === name)?.[1];
  if (!callback) throw new Error('Missing recorder listener');
  return callback;
}

function availableRecorder() {
  const recorder = homeRecorder();
  if (!recorder) throw new Error('Missing recorder');
  return recorder;
}

function started() {
  const id = mic.startInMemory.mock.lastCall?.[1];
  if (!id) throw new Error('Microphone never opened');
  return id;
}

describe('Home microphone', () => {
  let state: (value: AppStateStatus) => void;
  const remove = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(AppState, 'addEventListener').mockImplementation((_, change) => {
      state = change;
      return { remove };
    });
  });
  afterEach(async () => {
    await homeRecorder()?.cancel();
    expect(mic.start).not.toHaveBeenCalled();
    expect(mic.stop).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('hides the microphone on a build with only the cached recorder', () => {
    const start = mic.startInMemory;
    try {
      Reflect.deleteProperty(mic, 'startInMemory');
      expect(WhombatVoice.memoryRecorder()).toBeNull();
    } finally {
      mic.startInMemory = start;
    }
    expect(mic.requestPermission).not.toHaveBeenCalled();
  });

  it('asks only on start, ignores the Android permission pause and never opens a refused mic', async () => {
    const recorder = availableRecorder();
    expect(mic.requestPermission).not.toHaveBeenCalled();
    mic.requestPermission.mockResolvedValueOnce({ granted: false, canAskAgain: false });
    const ready = recorder.start({ maxSeconds: 15 });
    expect(homeVoiceInterrupted()).toBe(false);
    state('background');
    state('active');
    await expect(ready).rejects.toMatchObject({ problem: 'microphone' });
    expect(homeVoiceInterrupted()).toBe(true);
    expect(mic.startInMemory).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledOnce();
  });

  it('does not open the mic after a cancelled permission question', async () => {
    const recorder = availableRecorder();
    const ready = recorder.start({ maxSeconds: 15 });
    await recorder.cancel();
    await expect(ready).rejects.toMatchObject({ problem: 'cancelled' });
    expect(mic.startInMemory).not.toHaveBeenCalled();
  });

  it('drops a pending iOS start when the app backgrounds during the permission dialog', async () => {
    const recorder = availableRecorder();
    const os = Platform.OS;
    try {
      Object.assign(Platform, { OS: 'ios' });
      const onEnd = vi.fn();
      const ready = recorder.start({ maxSeconds: 15, onEnd });
      state('inactive');
      expect(onEnd).not.toHaveBeenCalled();
      state('background');
      await expect(ready).rejects.toMatchObject({ problem: 'cancelled' });
      expect(mic.startInMemory).not.toHaveBeenCalled();
      expect(onEnd).toHaveBeenCalledWith('error');
    } finally {
      Object.assign(Platform, { OS: os });
    }
  });

  it('cancels a late native start without affecting the next recording', async () => {
    const recorder = availableRecorder();
    let open!: () => void;
    let notify!: () => void;
    const starting = new Promise<void>((resolve) => {
      notify = resolve;
    });
    mic.startInMemory.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          open = resolve;
          notify();
        }),
    );
    const ready = recorder.start({ maxSeconds: 15 });
    await starting;
    const old = started();
    await recorder.cancel();
    await recorder.start({ maxSeconds: 15 });
    expect(started()).not.toBe(old);
    open();
    await expect(ready).rejects.toMatchObject({ problem: 'cancelled' });
    expect(mic.cancelInMemory).toHaveBeenLastCalledWith(old);
    await recorder.stop();
    expect(mic.stopInMemory).toHaveBeenCalledWith(started());
  });

  it('caps the capture, ignores old events and hands the native bytes to the caller only once', async () => {
    const recorder = availableRecorder();
    const onLevel = vi.fn();
    const onEnd = vi.fn();
    await recorder.start({ maxSeconds: 300, onLevel, onEnd });
    const id = started();
    expect(mic.startInMemory).toHaveBeenCalledWith(15, id);
    await expect(recorder.start({ maxSeconds: 15 })).rejects.toMatchObject({ problem: 'busy' });
    listener('onLevel')({ id, decibels: -30 });
    expect(onLevel).toHaveBeenCalledWith(0.5);
    const end = listener('onEnd');
    end({ reason: 'limit' });
    end({ id: id - 1, reason: 'error' });
    expect(onEnd).not.toHaveBeenCalled();
    end({ id, reason: 'limit' });
    expect(onEnd).toHaveBeenCalledWith('limit');
    const wav = new Uint8Array(46);
    mic.stopInMemory.mockResolvedValueOnce(wav);
    expect(await recorder.stop()).toBe(wav);
    expect(mic.stopInMemory).toHaveBeenCalledWith(id);
    await expect(recorder.stop()).rejects.toMatchObject({ problem: 'cancelled' });
    expect(remove).toHaveBeenCalledOnce();
    for (const result of mic.addListener.mock.results) expect(result.value.remove).toHaveBeenCalledOnce();
    await recorder.start({ maxSeconds: 3, onEnd });
    end({ id, reason: 'error' });
    expect(onEnd).toHaveBeenCalledOnce();
    expect(mic.startInMemory).toHaveBeenLastCalledWith(3, started());
  });

  it('cancels the recording on background even without a UI listener', async () => {
    const recorder = availableRecorder();
    const onEnd = vi.fn();
    await recorder.start({ maxSeconds: 15, onEnd });
    state('background');
    expect(mic.cancelInMemory).toHaveBeenCalledWith(started());
    expect(onEnd).toHaveBeenCalledWith('error');
    await expect(recorder.stop()).rejects.toMatchObject({ problem: 'cancelled' });
  });

  it('drops the capture after an interruption even if the microphone hit its limit first', async () => {
    const recorder = availableRecorder();
    const onEnd = vi.fn();
    await recorder.start({ maxSeconds: 15, onEnd });
    const end = listener('onEnd');
    end({ id: started(), reason: 'limit' });
    end({ id: started(), reason: 'error' });
    expect(onEnd.mock.calls).toEqual([['limit'], ['error']]);
    await expect(recorder.stop()).rejects.toMatchObject({ problem: 'cancelled' });
    expect(mic.stopInMemory).not.toHaveBeenCalled();
  });

  it('discards late audio when leaving as the native recorder stops', async () => {
    const recorder = availableRecorder();
    await recorder.start({ maxSeconds: 15 });
    const wav = new Uint8Array(46).fill(1);
    mic.stopInMemory.mockResolvedValueOnce(wav);
    const stopped = recorder.stop();
    state('background');
    await expect(stopped).rejects.toMatchObject({ problem: 'cancelled' });
    expect(wav.every((n) => n === 0)).toBe(true);
  });
});
