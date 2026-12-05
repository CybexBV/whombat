import { describe, expect, it } from 'vitest';
import { aiLine, assistantLine, demoApplianceLine, managedApplianceLine, settingsTabDot } from './list';

const dusty = { name: 'Dusty', provider: 'claude' as const };
const claude = { name: 'Claude Code', tone: 'ok' as const, status: 'Signed in', trouble: false };
const chatgpt = { name: 'ChatGPT', tone: 'mut' as const, status: 'Not signed in', trouble: false };

describe('the assistant’s line', () => {
  it('says what it runs on, and an AI sign-in in trouble', () => {
    expect(assistantLine({ agent: dusty, ai: [claude, chatgpt] })).toEqual({
      value: 'Claude Code',
      tone: null,
    });
    expect(assistantLine({ agent: dusty, ai: [chatgpt] })).toMatchObject({ tone: 'warn' });
    expect(
      assistantLine({
        agent: dusty,
        ai: [claude, { ...chatgpt, tone: 'bad', status: 'Sign-in expired', trouble: true }],
      }),
    ).toMatchObject({ tone: 'bad', value: expect.stringContaining('ChatGPT') });
  });
});

describe('each row’s line (AP-2623)', () => {
  it('ai: a sign-in in trouble, none signed in, else who is', () => {
    expect(aiLine([claude, chatgpt])).toEqual({ value: 'Claude Code signed in', tone: null });
    expect(aiLine([chatgpt])).toMatchObject({ tone: 'warn' });
    expect(
      aiLine([claude, { ...chatgpt, tone: 'warn', trouble: true, status: 'Sign-in expired' }]),
    ).toMatchObject({
      tone: 'warn',
      value: expect.stringContaining('ChatGPT'),
    });
    expect(aiLine([])).toBeNull();
  });

  it('this Whombat: what needs the viewer, else update and backups', () => {
    expect(
      managedApplianceLine({
        needsYou: [],
        glance: [
          { key: 'update', dot: 'ok', title: 'About', state: 'Up to date' },
          { key: 'backups', dot: 'ok', title: 'Backed up' },
        ],
      }),
    ).toEqual({ value: 'Up to date · Backed up', tone: null });
    // A failed update says so, not the name of the page it opens.
    expect(
      managedApplianceLine({
        needsYou: [],
        glance: [{ key: 'update', dot: 'bad', title: 'About', state: 'The last update didn’t work' }],
      }),
    ).toEqual({ value: 'The last update didn’t work', tone: 'bad' });
    expect(
      managedApplianceLine({ needsYou: [{ dot: 'warn', title: 'Backups are off' }], glance: [] }),
    ).toEqual({ value: 'Backups are off', tone: 'warn' });
    expect(demoApplianceLine('managed')).toBeNull();
    expect(demoApplianceLine('fixtures')?.value).toBeTruthy();
  });

  it('says “Update ready” once while an update waits for the owner', () => {
    const waiting = {
      needsYou: [],
      glance: [
        { key: 'update', dot: 'warn' as const, title: 'About', state: 'Update ready' },
        { key: 'backups', dot: 'ok' as const, title: 'Backed up' },
      ],
    };
    expect(managedApplianceLine(waiting, '0.312.0')).toEqual({ value: 'Update ready', tone: 'warn' });
    // Before anything that merely waits, after anything broken.
    expect(
      managedApplianceLine({ ...waiting, needsYou: [{ dot: 'warn', title: 'Backups are off' }] }, '0.312.0'),
    ).toMatchObject({ value: 'Update ready' });
    expect(
      managedApplianceLine(
        { ...waiting, needsYou: [{ dot: 'bad', title: 'The last backup failed' }] },
        '0.312.0',
      ),
    ).toEqual({ value: 'The last backup failed', tone: 'bad' });
    expect(managedApplianceLine(waiting)).toEqual({ value: 'Update ready', tone: 'warn' });
  });
});

describe('the Settings tab’s dot (AP-2624)', () => {
  it('shows what needs the viewer (the AI sign-in’s trouble among it) before a newer app', () => {
    expect(settingsTabDot({ agent: null, appliance: null, update: false })).toBeNull();
    expect(settingsTabDot({ agent: null, appliance: null, update: true })).toBe('ok');
    expect(settingsTabDot({ agent: { value: 'x', tone: 'warn' }, appliance: null, update: true })).toBe(
      'warn',
    );
    expect(
      settingsTabDot({
        agent: { value: 'x', tone: 'warn' },
        appliance: { value: 'y', tone: 'bad' },
        update: false,
      }),
    ).toBe('bad');
    // The AI sign-in’s trouble comes from the assistant’s line.
    const agent = assistantLine({
      agent: dusty,
      ai: [{ ...claude, tone: 'bad', trouble: true, status: 'Signed out' }],
    });
    expect(settingsTabDot({ agent, appliance: null, update: false })).toBe('bad');
  });
});
