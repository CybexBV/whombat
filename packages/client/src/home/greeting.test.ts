import type { LookResearch, NeedsYouItem } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { homeWidgetStatus, type StatusInput, WIDGET_EMPTY_COPY } from './greeting';

const TZ = 'Europe/Amsterdam';
const local = (hhmm: string) => new Date(`2026-10-30T${hhmm}:00+01:00`).toISOString();

const quiet = { needsYou: 0, working: 0, problems: 0 };

const failed: Pick<NeedsYouItem, 'kind' | 'severity' | 'title' | 'research'> = {
  kind: 'alert',
  severity: 'bad',
  title: 'The disk array on blackbox has failed',
};
const approval: Pick<NeedsYouItem, 'kind' | 'severity' | 'title' | 'research'> = {
  kind: 'approval',
  severity: 'bad',
  title: 'Restart arnica-prod-nest-01 on pve-02?',
};
const research = (state: LookResearch['state'], title?: string): LookResearch => ({
  key: 'server:blackbox',
  state,
  ...(title ? { title } : {}),
  at: local('09:00'),
});

describe('home-screen widget status', () => {
  const at1405 = local('14:05');

  it('matches calm tone and phrasing across every state', () => {
    const cases: { input: StatusInput; status: string; tone: 'ok' | 'warn' | 'bad' }[] = [
      { input: { summary: quiet }, status: 'All good', tone: 'ok' },
      { input: { summary: { ...quiet, needsYou: 1 } }, status: '1 thing needs you', tone: 'warn' },
      { input: { summary: { ...quiet, needsYou: 3 } }, status: '3 things need you', tone: 'warn' },
      { input: { summary: { ...quiet, problems: 1 } }, status: 'Keeping an eye on 1 thing', tone: 'warn' },
      { input: { summary: { ...quiet, problems: 2 } }, status: 'Keeping an eye on 2 things', tone: 'warn' },
      {
        input: { summary: { needsYou: 2, working: 0, problems: 1 }, needsYou: [approval, failed] },
        status: '2 things need you',
        tone: 'bad',
      },
      {
        input: { summary: quiet, things: [{ name: 'pve-01', status: 'offline' }] },
        status: '1 thing is offline',
        tone: 'bad',
      },
      {
        input: {
          summary: quiet,
          things: [
            { name: 'pve-01', status: 'offline' },
            { name: 'nas-01', status: 'offline' },
          ],
        },
        status: '2 things are offline',
        tone: 'bad',
      },
      {
        input: { summary: quiet, things: [{ name: 'blackbox', status: 'bad' }] },
        status: '1 thing isn’t working',
        tone: 'bad',
      },
      {
        input: {
          summary: quiet,
          needsYou: [{ ...failed, research: research('looking') }],
        },
        status: '1 thing isn’t working',
        tone: 'bad',
      },
    ];
    for (const c of cases) {
      const widget = homeWidgetStatus(
        { ...c.input, generatedAt: at1405 },
        { boxName: 'Home', timeZone: TZ, now: new Date(at1405) },
      );
      expect(widget.tone).toBe(c.tone);
      expect(widget.status).toBe(c.status);
    }
  });

  it('never leaks thread titles, alert titles, research titles or service names', () => {
    const sensitive: StatusInput & { generatedAt: string } = {
      summary: { needsYou: 2, working: 1, problems: 2 },
      needsYou: [
        {
          kind: 'alert',
          severity: 'bad',
          title: 'Private payroll database failed on blackbox',
          research: research('found', 'Secret NVMe drive serial 9981 dropped'),
        },
        approval,
      ],
      things: [
        { name: 'secret-nas-01', status: 'offline' },
        { name: 'clinic-portal', status: 'bad' },
      ],
      generatedAt: at1405,
    };
    const widget = homeWidgetStatus(sensitive, { boxName: 'Home', timeZone: TZ, now: new Date(at1405) });
    const serialized = JSON.stringify(widget);
    for (const leaked of [
      'payroll',
      'blackbox',
      'NVMe',
      '9981',
      'arnica',
      'pve-02',
      'secret-nas-01',
      'clinic-portal',
    ]) {
      expect(serialized).not.toContain(leaked);
    }
    expect(widget.boxName).toBe('Home');
    expect(widget.status).toBe('2 things need you');
    expect(widget.tone).toBe('bad');
  });

  it('stores the status timestamp and normalizes the box name', () => {
    const widget = homeWidgetStatus(
      { summary: quiet, generatedAt: at1405 },
      { boxName: '  Home \n Box  ', timeZone: TZ, now: new Date(at1405) },
    );
    expect(widget.boxName).toBe('Home Box');
    expect(widget.updatedAt).toBe(Date.parse(at1405));
    expect(widget.timeZone).toBe(TZ);
    expect('asOf' in widget).toBe(false);
    expect('asOfEarlier' in widget).toBe(false);
    expect('asOfDay' in widget).toBe(false);
  });

  it('falls back to Whombat when the box has no name and to now when generatedAt is missing or invalid', () => {
    const now = new Date(at1405);
    const widget = homeWidgetStatus(
      { summary: quiet, generatedAt: 'not-a-date' },
      { boxName: '   ', timeZone: TZ, now },
    );
    expect(widget.boxName).toBe(WIDGET_EMPTY_COPY.boxName);
    expect(widget.updatedAt).toBe(now.getTime());
  });
});
