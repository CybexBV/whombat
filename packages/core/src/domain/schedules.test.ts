/** Turns an agent schedules for itself (Whombat resourceful-agents.md RA-30, contracts 0.44.0). */
import { describe, expect, it } from 'vitest';
import { MCP_TOOLS, WHOMBAT_TOOL_NAMES } from '../contracts/mcp.js';
import { ScheduleToolInput, ScheduleToolOutput } from '../contracts/mcp-schedules.js';
import { DispatchContext } from '../contracts/runner.js';
import { MessageCard, PostableCard, StoredCard } from './cards.js';
import {
  type AgentSchedule,
  describeScheduleWhen,
  nextScheduleRun,
  SCHEDULE_PROMPT_MAX,
  ScheduleWhen,
  scheduleActions,
  scheduleCardText,
  scheduleCardTitle,
  scheduleEndsAt,
  scheduleLimitProblem,
  schedulePromptLine,
  scheduleReportProblem,
  scheduleReportTitle,
  scheduleWhenProblem,
} from './schedules.js';

const NOW = '2026-10-03T10:00:00.000Z';
const AMS = 'Europe/Amsterdam';

const schedule: AgentSchedule = {
  id: 'sch_deploycheck',
  agentId: 'prn_dusty',
  conversationId: 'cnv_billing-v2',
  threadRootId: 'msg_billing-neo-1125',
  prompt: 'Check the staging deploy finished.\nIf not, look at the logs.',
  when: { kind: 'every', minutes: 30 },
  status: 'active',
  endedReason: null,
  nextAt: '2026-10-03T10:30:00.000Z',
  endsAt: '2027-01-01T10:00:00.000Z',
  runs: 0,
  lastRunAt: null,
  createdAt: NOW,
};

describe('when a schedule runs (RA-30)', () => {
  it('runs a one-off once, at its time', () => {
    const at = { kind: 'at', at: '2026-10-03T12:30:00+02:00' } as const;
    expect(nextScheduleRun(at, NOW)).toBe('2026-10-03T10:30:00.000Z');
    expect(nextScheduleRun(at, '2026-10-03T10:30:00.000Z')).toBeNull();
    expect(scheduleEndsAt(at, NOW)).toBeNull();
  });

  it('runs every N minutes from when it was made', () => {
    const every = { kind: 'every', minutes: 30 } as const;
    expect(nextScheduleRun(every, NOW, { anchor: NOW })).toBe('2026-10-03T10:30:00.000Z');
    expect(nextScheduleRun(every, '2026-10-03T10:31:00.000Z', { anchor: NOW })).toBe(
      '2026-10-03T11:00:00.000Z',
    );
    expect(nextScheduleRun(every, NOW)).toBe('2026-10-03T10:30:00.000Z');
    expect(scheduleEndsAt(every, NOW)).toBe('2027-01-01T10:00:00.000Z');
  });

  it('reads cron in its zone, through DST', () => {
    const daily = { kind: 'cron', expr: '0 9 * * *', zone: AMS } as const;
    // 09:00 in Amsterdam is 07:00Z in summer time, 08:00Z in winter.
    expect(nextScheduleRun(daily, NOW)).toBe('2026-10-04T07:00:00.000Z');
    expect(nextScheduleRun(daily, '2026-10-24T08:00:00.000Z')).toBe('2026-10-25T08:00:00.000Z');
    // 02:30 on the spring-forward night doesn't exist: it runs shifted, at 03:30.
    const night = { kind: 'cron', expr: '30 2 * * *', zone: AMS } as const;
    expect(nextScheduleRun(night, '2027-03-27T12:00:00.000Z')).toBe('2027-03-28T01:30:00.000Z');
    expect(nextScheduleRun({ kind: 'cron', expr: '0 9 * * *', zone: 'Mars/Olympus' }, NOW)).toBeNull();
  });

  it('refuses a past or far one-off, a bad or too frequent cron', () => {
    expect(scheduleWhenProblem({ kind: 'at', at: '2026-10-03T09:00:00Z' }, NOW)).toMatch(/has passed/);
    expect(scheduleWhenProblem({ kind: 'at', at: '2028-01-01T09:00:00Z' }, NOW)).toMatch(/a year ahead/);
    expect(scheduleWhenProblem({ kind: 'at', at: '2026-10-03T11:00:00Z' }, NOW)).toBeNull();
    expect(scheduleWhenProblem({ kind: 'every', minutes: 5 }, NOW)).toBeNull();
    expect(scheduleWhenProblem({ kind: 'cron', expr: '*/5 * * * *', zone: AMS }, NOW)).toBeNull();
    expect(scheduleWhenProblem({ kind: 'cron', expr: '* * * * *', zone: AMS }, NOW)).toMatch(/5 minutes/);
    expect(scheduleWhenProblem({ kind: 'cron', expr: '0 9 * *', zone: AMS }, NOW)).toMatch(/five fields/);
    expect(scheduleWhenProblem({ kind: 'cron', expr: '0 9 * * *', zone: 'Nowhere/Here' }, NOW)).toMatch(
      /is not a time zone/,
    );
    expect(scheduleWhenProblem({ kind: 'cron', expr: '0 9 30 2 *', zone: AMS }, NOW)).toMatch(/never runs/);
    expect(ScheduleWhen.safeParse({ kind: 'every', minutes: 4 }).success).toBe(false);
    expect(ScheduleWhen.safeParse({ kind: 'at', at: '2026-10-03 12:00' }).success).toBe(false);
  });

  it('keeps the agent to 20 active schedules', () => {
    expect(scheduleLimitProblem(19)).toBeNull();
    expect(scheduleLimitProblem(20)).toContain('20');
  });

  it('says when it runs as people read it', () => {
    expect(describeScheduleWhen({ kind: 'at', at: '2026-10-04T07:00:00Z' }, AMS, NOW)).toBe(
      'Once, Sun 4 Oct at 09:00',
    );
    expect(describeScheduleWhen({ kind: 'every', minutes: 120 }, AMS)).toBe('Every 2 hours');
    const cron = (expr: string, zone = AMS) => describeScheduleWhen({ kind: 'cron', expr, zone }, AMS);
    expect(cron('30 8 * * 1-5')).toBe('Every weekday at 08:30');
    expect(cron('0 9 * * 4,1')).toBe('Every Monday and Thursday at 09:00');
    expect(cron('0 9 1 * *')).toBe('On the 1st of every month at 09:00');
    expect(cron('*/15 * * * *')).toBe('Every 15 minutes');
    // Another zone is named; what words can't say is never shown as the expression.
    expect(cron('0 16 * * 5', 'America/New_York')).toBe('Every Friday at 16:00 (New York time)');
    expect(cron('0 9 1 1 *')).toBe('On its own schedule');
  });
});

describe('the schedule card and tab (RA-30)', () => {
  const view = schedule;

  it('is a server-made card that an agent can’t post', () => {
    expect(MessageCard.parse({ kind: 'schedule', scheduleId: schedule.id })).toEqual({
      kind: 'schedule',
      scheduleId: schedule.id,
      schedule: null,
    });
    expect(StoredCard.safeParse({ kind: 'schedule', scheduleId: schedule.id }).success).toBe(true);
    expect(PostableCard.safeParse({ kind: 'schedule', scheduleId: schedule.id }).success).toBe(false);
    expect(scheduleCardTitle('Neo', view)).toBe('Neo scheduled: Check the staging deploy finished.');
    expect(scheduleCardTitle('Neo', null)).toBe('Neo scheduled a task');
    expect(scheduleCardText({ schedule: view }, AMS)).toBe('[schedule: Every 30 minutes; active]');
    expect(scheduleCardText({ schedule: null }, AMS)).toBe('[schedule]');
    expect(schedulePromptLine('x'.repeat(100), 10)).toBe('xxxxxxxxx…');
  });

  it('offers Pause, Resume (a paused or expired one) and Remove', () => {
    expect(scheduleActions(schedule)).toEqual({ pause: true, resume: false, remove: true });
    expect(scheduleActions({ status: 'paused', endedReason: null })).toEqual({
      pause: false,
      resume: true,
      remove: true,
    });
    expect(scheduleActions({ status: 'ended', endedReason: 'expired' })).toEqual({
      pause: false,
      resume: true,
      remove: false,
    });
    expect(scheduleActions({ status: 'ended', endedReason: 'cancelled' })).toEqual({
      pause: false,
      resume: false,
      remove: false,
    });
  });
});

describe('a recurring report (report-threads.md)', () => {
  it('has a title of plain words that names its thread', () => {
    expect(scheduleReportTitle('  **Battery** savings\n')).toBe('Battery savings');
    expect(scheduleReportTitle('[Energy](https://example.com) # report')).toBe(
      'Energy (https://example.com) report',
    );
    expect(scheduleReportTitle('**')).toBe('');
    const long = scheduleReportTitle('word '.repeat(20));
    expect([...long]).toHaveLength(60);
    expect(long.endsWith('…')).toBe(true);
  });

  it('repeats', () => {
    expect(scheduleReportProblem({ kind: 'at', at: '2026-10-04T07:00:00Z' })).toMatch(/repeats/);
    expect(scheduleReportProblem({ kind: 'cron', expr: '5 22 * * *', zone: AMS })).toBeNull();
    expect(scheduleReportProblem({ kind: 'every', minutes: 1440 })).toBeNull();
  });
});

describe('the schedule tool and the scheduled turn (RA-30)', () => {
  it('creates, lists and cancels, needs no key and is listed', () => {
    const tool = MCP_TOOLS.schedule;
    expect(tool.requiredKey).toBeNull();
    expect(WHOMBAT_TOOL_NAMES).toContain('schedule');
    const ok = (input: unknown) => ScheduleToolInput.safeParse(input).success;
    expect(ok({ action: 'create', when: { kind: 'every', minutes: 30 }, prompt: 'Check the deploy.' })).toBe(
      true,
    );
    expect(ok({ action: 'create', when: { kind: 'every', minutes: 30 } })).toBe(false);
    expect(ok({ action: 'create', prompt: 'Check.' })).toBe(false);
    expect(
      ok({
        action: 'create',
        when: { kind: 'every', minutes: 30 },
        prompt: 'x'.repeat(SCHEDULE_PROMPT_MAX + 1),
      }),
    ).toBe(false);
    expect(ok({ action: 'list' })).toBe(true);
    expect(ok({ action: 'cancel' })).toBe(false);
    expect(ok({ action: 'cancel', scheduleId: 'sch_x' })).toBe(true);
    // A report (report-threads.md): on create, or later with the schedule and its title.
    expect(
      ok({
        action: 'create',
        when: { kind: 'every', minutes: 1440 },
        prompt: 'Sum up.',
        report: 'Battery savings',
      }),
    ).toBe(true);
    expect(ok({ action: 'report', scheduleId: 'sch_x', report: 'Battery savings' })).toBe(true);
    expect(ok({ action: 'report', scheduleId: 'sch_x' })).toBe(false);
    expect(ok({ action: 'report', report: 'Battery savings' })).toBe(false);
    expect(ok({ action: 'report', scheduleId: 'sch_x', report: 'x'.repeat(61) })).toBe(false);
    expect(
      ScheduleToolOutput.safeParse({ status: 'ok', schedule: null, schedules: [], others: 2 }).success,
    ).toBe(true);
    expect(
      ScheduleToolOutput.safeParse({ status: 'invalid', problems: ['That time has passed.'] }).success,
    ).toBe(true);
  });

  it('wakes the agent with trigger schedule and what it told itself', () => {
    const part = DispatchContext.shape.schedule.parse({
      id: schedule.id,
      prompt: schedule.prompt,
      when: schedule.when,
      runs: 3,
      nextAt: '2026-10-03T11:00:00.000Z',
    });
    expect(part?.runs).toBe(3);
    expect(
      DispatchContext.shape.notify.parse({ text: 'Backup finished: 12 GB.', fromDispatchId: 'dsp_a' })?.text,
    ).toBe('Backup finished: 12 GB.');
    expect(
      DispatchContext.shape.notify.safeParse({ text: 'x'.repeat(2001), fromDispatchId: 'dsp_a' }).success,
    ).toBe(false);
    expect(
      DispatchContext.shape.commands.parse({ productionServers: [], homeNetworks: [], lan: true })?.lan,
    ).toBe(true);
    expect(
      DispatchContext.shape.commands.safeParse({ productionServers: [], homeNetworks: [] }).success,
    ).toBe(false);
  });
});
