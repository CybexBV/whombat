/** The personal phone sheet uses the foreground recording adapter and leaves every write behind a tap. */
import {
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homePowers,
  homeSessionApi,
  homeSpeechWords,
  LocalSpeechError,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { encodeWav, type VoiceRecorder } from '@whombat/client/voice';
import { AppState, type AppStateStatus } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { renderOnPhone } from '../../test/render';
import { HomeSpeechButton } from './HomeSpeech';

const mock = vi.hoisted(() => ({
  recorder: {
    start: vi.fn<VoiceRecorder['start']>(),
    stop: vi.fn<VoiceRecorder['stop']>(),
    cancel: vi.fn<VoiceRecorder['cancel']>(),
  },
  interrupted: vi.fn(() => true),
}));
vi.mock('../../voice/homeRecorder', () => ({
  homeRecorder: () => mock.recorder,
  homeVoiceInterrupted: mock.interrupted,
}));
vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../navigation/appNavigation', () => ({ useAppNavigation: () => ({}) }));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
});

async function draw(locale: string, route: 'own_link' | 'home_network' = 'home_network') {
  mock.recorder.start.mockResolvedValue(undefined);
  mock.recorder.cancel.mockResolvedValue(undefined);
  mock.recorder.stop.mockImplementation(async () => encodeWav(Int16Array.of(17, 26, 10)));
  const fake = createFakeHomeApp({ room: 'ordinary', clock: 'trusted', route });
  const entry = fake.entry();
  const state = fake.connection.state();
  const name = homeBoxName(entry);
  const app = homeAppApi(() => fake.session);
  const calls = vi.spyOn(app, 'call');
  const w = homeSpeechWords(locale);
  const here: HomeBoxHere = {
    box: fake.box,
    entry,
    name,
    connection: fake.connection,
    state,
    app,
    view: homeConnectionView(state, { home: name, hadOpen: true, ways: 1, app: 'phone' }, locale),
    api: homeSessionApi({ app, status: () => homeBoxStatus(entry, state, { openedAt: null }) }),
    role: 'owner',
    powers: homePowers('owner'),
    forget: () => {},
  };
  const page = await renderOnPhone(<HomeSpeechButton here={here} />, { locale });
  const press = async (label: string) => {
    const button = page.buttons().findLast((b) => b.label === label);
    if (!button || button.disabled) throw Error(`Missing button ${label}`);
    await button.press();
  };
  const input = () => page.all('TextInput').find((el) => el.props.testID === 'home-speech-input');
  const type = (text: string) =>
    act(() => {
      input()?.props.onChangeText(text);
    });
  await press(w.title);
  return { page, w, press, input, type, calls, here };
}

it('opens without listening, explains a denied microphone in Dutch and still takes a typed question', async () => {
  const { page, w, calls, press, type } = await draw('nl-NL');
  try {
    expect(mock.recorder.start).not.toHaveBeenCalled();
    mock.recorder.start.mockRejectedValueOnce(new LocalSpeechError('microphone'));
    await press(w.speak);
    expect(page.texts()).toContain(w.problem.microphone);
    expect(calls.mock.calls).toEqual([['voice.listen', { op: 'status' }]]);
    type(w.example);
    await press(w.submit);
    expect(page.texts()).toContain(w.followUp);
    expect(calls.mock.calls.some(([name]) => name === 'targets')).toBe(true);
  } finally {
    await page.unmount();
  }
});

it('offers the transcript for correction and withdraws a preview as soon as the person edits it', async () => {
  vi.useFakeTimers();
  const { page, w, input, press, type, calls } = await draw('en');
  try {
    await press(w.speak);
    expect(page.texts()).toContain(w.phase.recording);
    await press(w.stop);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(input()?.props.value).toBe(w.example);
    expect(page.texts()).toContain(w.transcript);
    type('Turn off the reading lamp');
    await press(w.submit);
    expect(page.texts()).toContain(w.preview);
    await press(w.edit);
    expect(input()?.props.value).toBe('Turn off the reading lamp');
    expect(page.texts()).not.toContain(w.preview);
    expect(calls.mock.calls.some(([name]) => name === 'targets.choose')).toBe(false);
  } finally {
    await page.unmount();
  }
});

it('releases the mic in the background, except for the Android permission prompt', async () => {
  const changes = new Set<(state: AppStateStatus) => void>();
  vi.spyOn(AppState, 'addEventListener').mockImplementation((type, listener) => {
    if (type === 'change') changes.add(listener);
    return {
      remove: () => {
        changes.delete(listener);
      },
    };
  });
  const { page, w, press } = await draw('en');
  try {
    let granted!: () => void;
    mock.recorder.start.mockReturnValueOnce(
      new Promise((resolve) => {
        granted = resolve;
      }),
    );
    await press(w.speak);
    const background = () =>
      act(() => {
        for (const listener of changes) listener('background');
      });
    mock.interrupted.mockReturnValueOnce(false);
    background();
    expect(page.texts()).toContain(w.phase.preparing);
    await act(async () => granted());
    expect(page.texts()).toContain(w.phase.recording);
    background();
    expect(mock.recorder.cancel).toHaveBeenCalledOnce();
    expect(mock.recorder.stop).not.toHaveBeenCalled();
    expect(page.texts()).not.toContain(w.phase.recording);
  } finally {
    await page.unmount();
  }
});

it('shows only typing over Link and closes on losing the resident session', async () => {
  const { page, w, input, here } = await draw('en', 'own_link');
  try {
    expect(page.texts()).not.toContain(w.speak);
    expect(input()).toBeDefined();
    await page.rerender(<HomeSpeechButton here={{ ...here, state: { phase: 'connecting' } }} />);
    expect(input()).toBeUndefined();
    expect(page.texts()).not.toContain(w.title);
  } finally {
    await page.unmount();
  }
});
