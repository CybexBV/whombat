import { HOME_CALLS, NOTIFY_TEST_REFUSALS } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import type { HomeAppApi } from './api';
import { createFakeHomeNotify } from './fakeNotify';
import {
  homeNotifyTestLine,
  homeNotifyTestOf,
  homeNotifyTestSpoken,
  homePushArrived,
  sendHomeNotifyTest,
} from './notifyTest';
import { homeNotifyWords } from './words';

const ME = {
  person: 'hp_oooooooooooooooo',
  way: 'hw_phoneaaaaaaaaaa',
  wayName: 'Phone',
  role: 'member' as const,
};
const app = (answer: () => unknown) =>
  ({ call: async () => HOME_CALLS['notify.test'].output.parse(answer()) }) as unknown as HomeAppApi;

describe('testing this phone', () => {
  it('is there from Home API 2.59', () => {
    expect(homeNotifyTestSpoken({ major: 2, minor: 59 })).toBe(true);
    expect(homeNotifyTestSpoken({ major: 2, minor: 58 })).toBe(false);
    expect(homeNotifyTestSpoken(null)).toBe(false);
  });

  it('says sent and asks whether it rang; it arrived only once a push with the same ref came', async () => {
    const w = homeNotifyWords('en');
    const ref = 'abcdefghijklmnopqrstuv';
    await sendHomeNotifyTest(
      app(() => ({ status: 'sent', ref })),
      'box-a',
    );
    const line = () => homeNotifyTestLine(homeNotifyTestOf('box-a'), 'phone', w);
    expect(line()).toEqual({ text: `${w.test.sent} ${w.test.silent.phone}`, bad: false, turnOn: false });
    homePushArrived('another-push-of-the-home');
    expect(line()?.text).not.toContain(w.test.arrived.phone);
    homePushArrived(ref);
    expect(line()?.text).toBe(w.test.arrived.phone);
    // Another Home box's page says nothing of it, and an hour later neither does this one.
    expect(homeNotifyTestOf('box-b').status).toBe('idle');
    expect(homeNotifyTestOf('box-a', Date.now() + 3_600_000).status).toBe('idle');
  });

  it('has a sentence for each refusal in both languages, and offers to turn messages on where they are off', async () => {
    for (const locale of ['en', 'nl']) {
      const w = homeNotifyWords(locale);
      const said = new Set<string>();
      for (const why of NOTIFY_TEST_REFUSALS) {
        await sendHomeNotifyTest(
          app(() => ({ status: 'refused', why })),
          'box-c',
        );
        const line = homeNotifyTestLine(homeNotifyTestOf('box-c'), 'browser', w);
        expect(line).toMatchObject({ bad: true, turnOn: why === 'not_registered' });
        said.add(line?.text ?? '');
      }
      expect(said.size).toBe(NOTIFY_TEST_REFUSALS.length);
    }
  });

  it('never takes silence for a message sent', async () => {
    await sendHomeNotifyTest(
      app(() => {
        throw new Error('gone');
      }),
      'box-d',
    );
    const w = homeNotifyWords('en');
    expect(homeNotifyTestLine(homeNotifyTestOf('box-d'), 'phone', w)?.text).toBe(w.test.lost);
  });

  it('goes in the made-up home as on a real one: registered first, its Link on, a few at a time', () => {
    let link = true;
    const notify = createFakeHomeNotify({
      link: () => link,
      onAnswer: () => undefined,
      active: () => true,
      people: () => [],
    });
    const ask = () => {
      const out = notify.answer('notify.test', {}, ME);
      return HOME_CALLS['notify.test'].output.parse(out?.ok ? out.output : null);
    };
    expect(ask()).toEqual({ status: 'refused', why: 'not_registered' });
    notify.seed({ ...ME, name: 'Phone', kind: 'phone' });
    link = false;
    expect(ask()).toEqual({ status: 'refused', why: 'link_off' });
    link = true;
    for (let i = 0; i < 3; i++) expect(ask().status).toBe('sent');
    expect(ask()).toEqual({ status: 'refused', why: 'too_soon' });
  });
});
