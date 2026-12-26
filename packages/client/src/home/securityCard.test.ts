import type { SecurityCard, SecurityCardItem } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { securityCardView } from './securityCard';

const NOW = Date.parse('2026-12-24T09:00:00.000Z');

const item = (over: Partial<SecurityCardItem> = {}): SecurityCardItem => ({
  findingId: 'sfd_1',
  name: 'chromium',
  state: 'open',
  importance: 'extra high',
  severity: 'critical',
  why: 'A page it opens could take over the container.',
  places: [
    {
      name: 'flaresolverr on nas-01',
      href: '/things/server:nas-01',
      installed: '152.0.7977.82-1~deb12u1',
      canUpdate: true,
    },
  ],
  fixed: '156.0.8078.159-1~deb12u1',
  fix: 'Update to 156.0.8078.159-1~deb12u1',
  counts: { critical: 150, high: 250, medium: 0, low: 0, unknown: 0, exploited: 2, more: true },
  advisories: [{ id: 'CVE-2026-157312', url: 'https://www.cve.org/CVERecord?id=CVE-2026-157312' }],
  ...over,
});

const card = (over: Partial<SecurityCard> = {}): SecurityCard => ({
  kind: 'security',
  title: 'A webpage could take over FlareSolverr',
  summary: null,
  items: [item()],
  plan: null,
  ...over,
});

const plan = (
  state: 'waiting' | 'doing' | 'done' | 'gone',
  at = NOW,
  failed = false,
): SecurityCard['plan'] => ({
  name: 'nas-01',
  state,
  steps: ['Update chromium (flaresolverr on nas-01)'],
  title: null,
  summary: null,
  research: failed ? { key: 'security:lkr_1', state: 'failed', at: new Date(at).toISOString() } : null,
  at: new Date(at).toISOString(),
});

describe('securityCardView', () => {
  it('shows how far behind it is, how many problems there are, and offers the update', () => {
    const view = securityCardView(card(), NOW);
    expect(view).toMatchObject({
      phase: 'open',
      tone: 'bad',
      text: 'A page it opens could take over the container.',
      single: true,
      update: { findingIds: ['sfd_1'] },
      how: null,
    });
    const [row] = view.rows;
    expect(row).toMatchObject({ level: 4, live: expect.any(String), canUpdate: true });
    expect(row?.track).toMatchObject({ from: '152.0.7977.82', to: '156.0.8078.159', marks: 3, done: false });
    expect(row?.track?.behind).toContain('4');
    expect(row?.bar?.total).toContain('400+');
    expect(row?.bar?.parts.map((p) => [p.severity, p.count])).toEqual([
      ['critical', 150],
      ['high', 250],
    ]);
  });

  it('asks how instead when Whombat can’t update it there', () => {
    const [place] = item().places;
    const view = securityCardView(
      card({ items: [item({ places: [{ ...(place as NonNullable<typeof place>), canUpdate: false }] })] }),
      NOW,
    );
    expect(view).toMatchObject({ update: null, how: { text: expect.stringContaining('chromium') } });
  });

  it('follows the update until the fix is in, and says so when it isn’t', () => {
    const phase = (p: SecurityCard['plan'], state: SecurityCardItem['state'] = 'open') =>
      securityCardView(card({ items: [item({ state })], plan: p }), NOW);
    expect(phase(plan('waiting'))).toMatchObject({ phase: 'open', steps: null });
    expect(phase(plan('doing'))).toMatchObject({ phase: 'updating', update: null, status: { busy: true } });
    expect(phase(plan('done', NOW - 60_000))).toMatchObject({ phase: 'checking', update: null });
    // The box compared again since, and the old version is still there.
    expect(phase(plan('done', NOW - 3 * 60 * 60_000))).toMatchObject({
      phase: 'failed',
      update: { findingIds: ['sfd_1'] },
    });
    expect(phase(plan('gone', NOW, true))).toMatchObject({ phase: 'failed' });
    const fixed = phase(plan('done'), 'fixed');
    expect(fixed).toMatchObject({
      phase: 'fixed',
      tone: 'ok',
      text: null,
      update: null,
      how: null,
      status: null,
    });
    expect(fixed.rows[0]).toMatchObject({ bar: null, live: null, track: { done: true } });
    expect(phase(null, 'ignored')).toMatchObject({ phase: 'ignored', tone: 'mut', update: null });
  });

  it('says there is nothing to update to yet, also after an update that brought nothing', () => {
    const waiting = item({ places: item().places.map((p) => ({ ...p, canUpdate: false, waiting: true })) });
    for (const p of [null, plan('done', NOW - 3 * 60 * 60_000)])
      expect(securityCardView(card({ items: [waiting], plan: p }), NOW)).toMatchObject({
        phase: 'waiting',
        live: expect.any(String),
        update: null,
        status: { busy: false },
        how: { text: expect.stringContaining('flaresolverr on nas-01') },
      });
    // One that waits doesn't hold back one that can be updated.
    const both = securityCardView(card({ items: [waiting, item({ findingId: 'sfd_2' })] }), NOW);
    expect(both).toMatchObject({ phase: 'open', update: { findingIds: ['sfd_2'] }, how: null });
  });

  it('asks its question on a phone, which has no Intl.ListFormat', () => {
    const [place] = item().places;
    const at = (name: string, waiting: boolean) => ({
      ...(place as NonNullable<typeof place>),
      name,
      canUpdate: false,
      waiting,
    });
    const blocked = (waiting: boolean) => [
      item({ name: 'php8.4', places: [at('checkmk on nas-01', waiting)] }),
      item({ findingId: 'sfd_2', name: 'openssl', places: [at('grafana on nas-02', waiting)] }),
    ];
    const real = Intl.ListFormat;
    try {
      (Intl as { ListFormat?: unknown }).ListFormat = undefined;
      for (const [locale, and] of [
        ['en', 'and'],
        ['nl', 'en'],
      ] as const)
        for (const items of [
          blocked(true),
          blocked(false),
          // One Whombat can update beside the ones it can't.
          [item({ findingId: 'sfd_3' }), ...blocked(false)],
        ]) {
          const { how } = securityCardView(card({ items }), NOW, locale);
          expect(how?.text).toContain(`php8.4 ${and} openssl`);
          expect(how?.text).toContain(`checkmk on nas-01 ${and} grafana on nas-02`);
        }
    } finally {
      (Intl as { ListFormat?: unknown }).ListFormat = real;
    }
  });

  it('says whose versions they are when the software is built into an app that is up to date', () => {
    const places = item().places.map((p) => ({
      ...p,
      canUpdate: false,
      waiting: true,
      inside: 'flaresolverr',
    }));
    const view = securityCardView(card({ items: [item({ places })] }), NOW);
    expect(view.status?.text).toContain('newest flaresolverr');
    expect(view.rows[0]).toMatchObject({
      inside: 'flaresolverr',
      track: {
        fromLabel: expect.stringContaining('chromium'),
        toLabel: expect.stringContaining('chromium'),
      },
    });
  });

  it('counts only what is still open when there are several', () => {
    const [place] = item().places;
    const view = securityCardView(
      card({
        items: [
          item(),
          item({ findingId: 'sfd_2', importance: 'high', state: 'fixed' }),
          item({
            findingId: 'sfd_3',
            places: [{ ...(place as NonNullable<typeof place>), canUpdate: false }],
          }),
        ],
      }),
      NOW,
    );
    expect(view).toMatchObject({ single: false, update: { findingIds: ['sfd_1'] }, how: expect.any(Object) });
    expect(view.update?.label).toContain('1');
  });

  it('draws no versions or bar it doesn’t know', () => {
    const view = securityCardView(
      card({
        items: [
          item({
            fixed: null,
            fix: 'Restart to finish the update',
            counts: { critical: 1, high: 0, medium: 0, low: 0, unknown: 0, exploited: 0, more: false },
          }),
        ],
      }),
      NOW,
    );
    expect(view.rows[0]).toMatchObject({
      track: null,
      fix: 'Restart to finish the update',
      bar: null,
      live: null,
    });
  });
});
