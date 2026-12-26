/** A generated tone through the browser recorder. Only the fixture box supplies words. */
import type { Page } from '@playwright/test';
import { homeBoxPath, homeSpeechWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { expect, openApp, settle, THEMES, type Theme, test } from './support/harness';

const path = homeBoxPath(FAKE_HOME_BOX.key);

async function open(page: Page, theme: Theme, width: number, language: string, local = true) {
  await page.addInitScript((lan) => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-room', 'ordinary');
    localStorage.setItem('whombat:fixture-home-household', 'ready');
    localStorage.setItem('whombat:fixture-home-clock', 'trusted');
    if (lan) localStorage.setItem('whombat:fixture-home-speech', 'local');
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      async value() {
        const audio = new AudioContext();
        const signal = audio.createOscillator();
        const sink = audio.createMediaStreamDestination();
        signal.connect(sink);
        signal.start();
        await audio.resume();
        const [track] = sink.stream.getAudioTracks();
        if (!track) throw Error('missing test audio');
        const stop = track.stop.bind(track);
        track.stop = () => {
          stop();
          signal.stop();
          void audio.close();
          document.body.dataset.testMic = track.readyState;
        };
        document.body.dataset.testMic = track.readyState;
        return sink.stream;
      },
    });
  }, local);
  await openApp(page, { path: `${path}?lang=${language}`, theme, width, height: width < 720 ? 844 : 900 });
  const button = page.locator('[data-home-speech]:visible');
  await expect(button).toHaveAccessibleName(homeSpeechWords(language).title);
  return button;
}

for (const theme of THEMES) {
  for (const [width, language] of [
    [1440, 'en'],
    [390, 'nl'],
  ] as const) {
    test(`Ask Home listens, lets me correct and reviews a change (${theme} ${width})`, async ({
      page,
    }, info) => {
      const w = homeSpeechWords(language);
      const button = await open(page, theme, width, language);
      const shot = async (step: string) => {
        await settle(page);
        await page.screenshot({ path: info.outputPath(`${step}-${theme}-${width}.png`) });
      };
      await shot('open');
      await button.click();
      const sheet = page.locator('[data-household-sheet="speech"]');
      const press = (name: string) => sheet.getByRole('button', { name, exact: true }).click();
      const input = sheet.getByRole('textbox');
      await expect(sheet.getByRole('button', { name: w.submit })).toBeDisabled();
      await shot('ready');
      await press(w.speak);
      await expect(sheet.getByRole('timer')).toBeVisible();
      await expect
        .poll(() =>
          sheet
            .locator('[data-speech-phase="recording"] [aria-hidden] > div')
            .evaluateAll((bars) => bars.some((el) => Number.parseFloat((el as HTMLElement).style.width) > 2)),
        )
        .toBe(true);
      await shot('listening');
      await press(w.stop);
      await expect(input).toHaveValue(w.example);
      await expect(input).toHaveAccessibleName(w.transcript);
      await expect(page.locator('body')).toHaveAttribute('data-test-mic', 'ended');
      await expect(sheet.locator('[data-speech-reply]')).toHaveCount(0);
      await shot('heard');
      await input.fill(language === 'nl' ? 'Brandt de Reading lamp?' : 'Is the reading lamp on?');
      await press(w.submit);
      await expect(sheet.locator('[data-speech-reply="answer"]')).toContainText('Reading lamp');
      await input.fill(language === 'nl' ? 'Zet die uit' : 'Turn it off');
      await press(w.submit);
      const preview = sheet.locator('[data-speech-reply="preview"]');
      await expect(preview).toContainText('Reading lamp');
      await expect(preview.getByRole('button')).toHaveCount(2);
      await shot('review');
      expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await preview.getByRole('button').filter({ hasNotText: w.cancel }).click();
      await expect(sheet.locator('[data-speech-reply="done"]')).toContainText('Reading lamp');
      await input.fill(
        language === 'nl'
          ? 'Ik wil dat de woonkamer om zeven uur 21 graden is.'
          : 'I want the living room at 21°C by 7 AM',
      );
      await press(w.submit);
      await expect(sheet.locator('[data-speech-reply="answer"]')).toContainText('05:45');
      expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await shot('warmup');
      await press(w.clear);
      await press(w.speak);
      await expect(sheet.getByRole('timer')).toBeVisible();
      await press(w.cancel);
      await expect(input).toHaveValue('');
      await expect(page.locator('body')).toHaveAttribute('data-test-mic', 'ended');
      await page.keyboard.press('Escape');
      await expect(sheet).toHaveCount(0);
    });
  }
}

test('Link allows typing and the shared wall has no voice control', async ({ page }) => {
  const button = await open(page, 'light', 820, 'en', false);
  await button.click();
  const sheet = page.locator('[data-household-sheet="speech"]');
  const w = homeSpeechWords('en');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: w.speak })).toHaveCount(0);
  await sheet.getByRole('textbox').fill(w.example);
  await sheet.getByRole('button', { name: w.submit }).click();
  await expect(sheet.locator('[data-speech-reply="answer"]')).toBeVisible();
  await page.goto(`${path}/wall`);
  await expect(page.locator('[data-home-wall]')).toBeVisible();
  await expect(page.locator('[data-home-speech]')).toHaveCount(0);
});

test('dismissing the microphone permission and hiding the page both leave the mic off', async ({ page }) => {
  const button = await open(page, 'dark', 320, 'nl');
  const w = homeSpeechWords('nl');
  await button.click();
  const sheet = page.locator('[data-household-sheet="speech"]');
  const speak = sheet.getByRole('button', { name: w.speak });
  await expect(page.locator('body')).not.toHaveAttribute('data-test-mic', 'live');
  await speak.click();
  await expect(sheet.getByRole('timer')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('body')).toHaveAttribute('data-test-mic', 'ended');
  await button.click();
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')),
    });
  });
  await speak.click();
  await expect(sheet.getByRole('alert')).toHaveText(w.problem.microphone);
  await sheet.getByRole('textbox').fill(w.example);
  await sheet.getByRole('button', { name: w.submit }).click();
  await expect(sheet.locator('[data-speech-reply="answer"]')).toBeVisible();
  await sheet.getByRole('button', { name: w.edit }).click();
  await expect(sheet.getByRole('textbox')).toBeFocused();
  await expect(sheet.getByRole('textbox')).toHaveValue(w.example);
});

for (const theme of THEMES) {
  for (const [width, language] of [
    [1440, 'en'],
    [390, 'nl'],
  ] as const) {
    test(`Ask Home explains, simulates and saves a check and opens a comparison (${theme} ${width})`, async ({
      page,
    }, info) => {
      const w = homeSpeechWords(language);
      const nl = language === 'nl';
      const button = await open(page, theme, width, language);
      await button.click();
      const sheet = page.locator('[data-household-sheet="speech"]');
      const press = (name: string) => sheet.getByRole('button', { name, exact: true }).click();
      const ask = async (text: string) => {
        await sheet.getByRole('textbox').fill(text);
        await press(w.submit);
      };
      const shot = async (step: string) => {
        await settle(page);
        expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await page.screenshot({ path: info.outputPath(`${step}-${theme}-${width}.png`) });
      };
      await press(w.whyExample);
      await press(w.submit);
      const choices = sheet.locator('[data-speech-reply="clarify"]');
      await expect(choices).toContainText('Reading lamp');
      await shot('trace');
      await ask(nl ? 'Zorg dat dit nooit meer gebeurt' : 'Make sure that never happens again');
      await expect(choices).toContainText('02:30');
      await expect(choices).toContainText('Europe/Amsterdam');
      await shot('simulation');
      await choices.getByRole('button').first().click();
      const preview = sheet.locator('[data-speech-reply="preview"]');
      await expect(preview).toContainText('02:30');
      await shot('approve');
      await preview.getByRole('button').filter({ hasNotText: w.cancel }).click();
      await expect(sheet.locator('[data-speech-reply="done"]')).toBeVisible();
      await press(w.clear);
      await press(w.savedChecks);
      await press(w.submit);
      await expect(choices).toContainText(nl ? 'overslaan' : 'skip the request');
      await ask(
        nl
          ? 'Vergelijk energiecontracten'
          : 'Which electricity supplier would have been cheapest for my actual household?',
      );
      await sheet.locator('[data-speech-reply="answer"] button').click();
      const advisor = sheet.locator('[data-home-contract-advisor]');
      await expect(advisor).toBeVisible();
      await shot('compare');
      await press(w.back);
      await expect(advisor).toHaveCount(0);
      await expect(sheet.getByRole('textbox')).toHaveValue('');
    });
  }
}
