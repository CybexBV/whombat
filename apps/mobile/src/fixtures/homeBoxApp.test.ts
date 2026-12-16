import { homeAppApi } from '@whombat/client/home-box-app';
import { expect, it } from 'vitest';
import { demoHomeApp } from './homeBoxApp';

it('loads the phone demo’s Home and Routines tabs with the same household', async () => {
  const box = demoHomeApp();
  const app = homeAppApi(() => box.connection.session());
  expect((await app.call('plans', {})).goals.length).toBeGreaterThan(0);
  expect((await app.call('rules.decisions', {})).decisions.length).toBeGreaterThan(0);
  expect((await app.call('targets', {})).targets.length).toBeGreaterThan(0);
});
