import { QueryClient } from '@tanstack/react-query';
import { Build, type BuilderStatus, type HomeCallName, homeAnswerOutput } from '@whombat/home-api/v2';
import {
  BUILD_READY,
  BUILDER_STATUS,
  DISCOVERED_2_9,
  CONNECTOR_CALL_EXAMPLES as examples,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it, vi } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import { applyHomeLiveMessage } from './live';
import { TeachingFlow } from './teachingFlow';

const device = DISCOVERED_2_9.airGradient;
const ready: BuilderStatus = { ...BUILDER_STATUS, build: Build.parse(BUILD_READY), cannot: null };
const idle: BuilderStatus = { ...ready, build: null };
const off = examples['builder.learning.set'].output;
const signedOut: BuilderStatus = { ...off, learning: true, cannot: 'signed_out' };

function start(role: 'owner' | 'admin', answers: Partial<Record<HomeCallName, unknown>> = {}, locale = 'en') {
  const calls = vi.fn((call: HomeCallName, _input: unknown) => {
    const value = answers[call] ?? examples[call as keyof typeof examples]?.output;
    if (value instanceof Error) throw value;
    return value;
  });
  const api: HomeAppApi = { call: async (call, input) => homeAnswerOutput(call, calls(call, input)) };
  const invalidate = vi.fn(async (_name: string) => {});
  const flow = new TeachingFlow(api, role, locale, () => {}, invalidate);
  const detach = flow.attach();
  return { flow, detach, invalidate, calls, view: (status: BuilderStatus = idle) => flow.view(status) };
}

describe('Teach Home on a person’s sealed connection', () => {
  it('lets admins ask after setup, but gives them no account controls or way to bypass prerequisites', async () => {
    const { view, calls } = start('admin');
    view().ask(device);
    for (const status of [off, signedOut, { ...idle, cannot: 'low_memory' as const }]) {
      const question = view(status).panel;
      expect(question?.settings?.toggle).toBeUndefined();
      expect(question?.settings?.action).toBeUndefined();
      expect(question?.primary?.disabled).toBe(true);
      await question?.primary?.run({});
    }
    expect(calls).not.toHaveBeenCalled();
    await view().panel?.primary?.run({});
    expect(calls).toHaveBeenCalledWith('connectors.build.start', { discovery: device.id, understood: true });
    const running = { ...BUILDER_STATUS, canCancel: false };
    expect(view(running).panel?.secondary).toEqual([]);
    expect(view(running).panel?.steps?.current).toBe(1);
    expect(view({ ...running, canCancel: true }).panel?.secondary).toHaveLength(1);
  });

  it('uses the cancellation permission from Home on a new session and drops detached requests', async () => {
    const { calls, view, detach } = start('admin');
    const running = { ...BUILDER_STATUS, canCancel: true };
    view(running).current?.run();
    const cancel = view(running).panel?.secondary?.[0];
    await cancel?.run();
    expect(calls).toHaveBeenCalledWith('connectors.build.cancel', { build: BUILDER_STATUS.build.build });
    detach();
    await cancel?.run();
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('submits the owner’s key once, never puts it in view state, and signs out through Home', async () => {
    const login = { ...examples['builder.signin.start'].output, method: 'api_key', url: null };
    const { view, calls } = start('owner', {
      'builder.signin.start': login,
      'builder.signin.submit': { ...login, state: 'signed_in' },
    });
    view(signedOut).settings.run();
    view(signedOut).panel?.settings?.action?.run();
    await view(signedOut).panel?.secondary?.[0]?.run();
    expect(view(signedOut).panel?.fields?.[0]?.secret).toBe(true);
    await view(signedOut).panel?.primary?.run({ credential: 'invalid' });
    expect(view(signedOut).panel?.error).toBeTruthy();
    expect(calls).toHaveBeenCalledTimes(1);
    const apiKey = 'sk-ant-example-only-for-this-test';
    await view(signedOut).panel?.primary?.run({ credential: apiKey });
    expect(calls).toHaveBeenCalledWith('builder.signin.submit', { signin: login.signin, apiKey });
    expect(JSON.stringify(view())).not.toContain(apiKey);
    await view().panel?.settings?.action?.run();
    expect(calls).toHaveBeenLastCalledWith('builder.signout', {});
  });

  it('resumes or cancels an open sign-in without opening an unrelated URL', async () => {
    const login = { ...examples['builder.signin.start'].output, url: 'https://claude.ai.invalid/oauth' };
    const { view, calls } = start('owner', { 'builder.signin.status': login });
    const signingIn: BuilderStatus = {
      ...signedOut,
      ai: { state: 'signing_in', method: 'subscription', signin: login.signin },
    };
    view(signingIn).settings.run();
    await view(signingIn).panel?.settings?.action?.run();
    expect(view(signingIn).panel?.link).toBeUndefined();
    expect(view(signingIn).panel?.error).toBeTruthy();
    await view(signingIn).panel?.secondary?.[0]?.run();
    expect(calls).toHaveBeenLastCalledWith('builder.signin.cancel', { signin: login.signin });
    expect(view(signedOut).panel?.kind).toBe('settings');
  });

  it.each([
    ['en', 'didn’t match'],
    ['nl', 'niet overeen'],
  ])('explains a refused Claude file at sign-in and build in %s', async (locale, words) => {
    const problem = 'client_unverified';
    const { view } = start(
      'owner',
      {
        'builder.signin.start': {
          ...examples['builder.signin.start'].output,
          state: 'failed',
          problem,
          url: null,
        },
      },
      locale,
    );
    view(signedOut).settings.run();
    view(signedOut).panel?.settings?.action?.run();
    await view(signedOut).panel?.primary?.run({});
    expect(view(signedOut).panel?.error).toContain(words);
    const failed: BuilderStatus = { ...idle, build: { ...BUILDER_STATUS.build, state: 'failed', problem } };
    view(failed).current?.run();
    expect(view(failed).panel?.detail).toContain(words);
  });

  it('explains failure in Dutch and asks for fresh consent on retry', async () => {
    const { view, calls } = start(
      'admin',
      { 'connectors.build.start': new HomeBoxV2Error({ code: 'connector', problem: 'learning_off' }) },
      'nl-NL',
    );
    const failed: BuilderStatus = {
      ...idle,
      build: { ...BUILDER_STATUS.build, state: 'failed', problem: 'cannot_read' },
    };
    view(failed).current?.run();
    expect(view(failed).panel?.detail).toContain('uitlezen');
    view(failed).panel?.primary?.run({});
    expect(view(failed).panel?.kind).toBe('ask');
    expect(view(failed).panel?.notice).toContain('meetwaarden');
    expect(calls).not.toHaveBeenCalled();
    await view(failed).panel?.primary?.run({});
    expect(view(failed).panel?.error).toContain('staat uit');
  });

  it('completes device setup with a private answer and a wait step, then refreshes devices', async () => {
    const completed = examples['connectors.enable'].output;
    const step = {
      ...completed,
      state: 'step',
      index: 1,
      of: 2,
      step: { kind: 'fields', fields: [{ key: 'pin', label: 'PIN', secret: true, pattern: null }] },
    };
    const responses: Partial<Record<HomeCallName, unknown>> = {
      'connectors.enable': step,
      'connectors.setup.step': { ...step, index: 2, step: { kind: 'wait', label: 'Reading' } },
    };
    const { view, calls, flow, invalidate } = start('owner', responses);
    view(ready).current?.run();
    expect(view(ready).panel?.groups?.map((g) => g.rows.length)).toEqual([2, 3, 1]);
    await view(ready).panel?.primary?.run({ name: 'Air' });
    expect(view(ready).panel?.fields?.[0]).toMatchObject({ key: 'pin', secret: true });
    await view(ready).panel?.primary?.run({ pin: '1234' });
    expect(calls).toHaveBeenLastCalledWith('connectors.setup.step', {
      setup: step.setup,
      answers: { pin: '1234' },
    });
    expect(JSON.stringify(view(ready))).not.toContain('1234');
    expect(view(ready).panel?.primary).toBeUndefined();
    responses['connectors.setup.step'] = completed;
    const wait = flow.waiting;
    if (!wait) throw new Error('Expected a wait step');
    await flow.advanceWait(wait);
    await flow.advanceWait(wait);
    expect(calls).toHaveBeenCalledTimes(3);
    expect(view().panel?.kind).toBe('done');
    expect(invalidate).toHaveBeenCalledWith('discovery');
    expect(invalidate).toHaveBeenCalledWith('devices');
  });

  it('refreshes caller-specific status for live progress and account changes', () => {
    const qc = new QueryClient();
    const key = [QUERY_ROOT, 'homeBox', { call: 'builder.status' }, { person: 'alex', role: 'admin' }];
    qc.setQueryData(key, idle);
    applyHomeLiveMessage(qc, { kind: 'connector_build', ...BUILDER_STATUS.build });
    expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
    qc.setQueryData(key, idle);
    applyHomeLiveMessage(qc, { kind: 'changed', what: ['builder'] });
    expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
    qc.clear();
  });
});
