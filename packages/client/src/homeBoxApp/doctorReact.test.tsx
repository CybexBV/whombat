// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { HOME_INSIGHTS_MINOR, HomeDoctorIncident, HomeDoctorReport } from '@whombat/home-api/v2';
import { INSIGHTS_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import type { HomeConnectionState } from './connection';
import { homeDoctorAvailable, homeDoctorView, homeDoctorWords } from './doctor';
import { useHomeDoctor } from './doctorReact';

afterEach(cleanup);

const o = { locale: 'nl-NL', timeZone: 'Europe/Amsterdam' };
const w = homeDoctorWords(o.locale);
const owner: Extract<HomeConnectionState, { phase: 'open' }> = {
  phase: 'open',
  api: { major: 2, minor: HOME_INSIGHTS_MINOR },
  route: 'own_link',
  reach: null,
  you: { role: 'owner', name: 'Mara', person: 'mara' },
};
const report = HomeDoctorReport.parse(INSIGHTS_CALL_EXAMPLES['health.doctor'].output);
const issue = HomeDoctorIncident.parse(report.incidents[0]);
const empty = { ...report, incidents: [] };

describe('Home Doctor on Rooms', () => {
  it('only uses the owner in a current session on a supporting box', () => {
    expect(homeDoctorAvailable(owner)).toBe(true);
    expect(homeDoctorAvailable({ ...owner, route: 'home_network' })).toBe(true);
    for (const role of ['admin', 'member'] as const)
      expect(homeDoctorAvailable({ ...owner, you: { ...owner.you, role } })).toBe(false);
    expect(homeDoctorAvailable(undefined)).toBe(false);
    expect(homeDoctorAvailable({ phase: 'connecting' })).toBe(false);
    expect(homeDoctorAvailable({ ...owner, api: { major: 2, minor: HOME_INSIGHTS_MINOR - 1 } })).toBe(false);
    expect(homeDoctorAvailable({ ...owner, api: { major: 3, minor: HOME_INSIGHTS_MINOR } })).toBe(false);
  });

  it('distinguishes repeats from recoveries and shows the scope of each check in the home’s time', () => {
    const view = homeDoctorView(
      {
        ...report,
        incidents: [
          { ...issue, id: 'past', status: 'recovered' },
          { ...issue, id: 'watch', status: 'watching', affected: [] },
          { ...issue, occurrences: 4, affected: ['Hal', 'Keuken'] },
        ],
      },
      o,
    );
    expect(view.checked).toContain('14:00');
    expect(view.rows.map((r) => r.label)).toEqual([w.status.open, w.status.watching, w.status.recovered]);
    expect(view.rows[0]?.detail).toContain(w.occurrences(4));
    expect(view.rows[0]?.impact).toBe('Hal en Keuken');
    expect(view.rows[1]?.impact).toBe(w.noImpact);
    expect(view.rows[2]?.steps).toEqual([]);
  });

  it('never gives an all-clear on a missing, old or partial check or suggests a fix from old evidence', () => {
    expect(homeDoctorView(empty, o).clear).toBe(true);
    for (const change of [{ checkedAt: null }, { stale: true }, { truncated: true }])
      expect(homeDoctorView({ ...empty, ...change }, o).clear).toBe(false);
    const old = homeDoctorView({ ...report, truncated: true, stale: true }, o);
    expect(old.warnings).toEqual([w.stale, w.partial]);
    expect(old.rows[0]?.evidence).toEqual(issue.evidence);
    expect(old.rows[0]?.steps).toEqual([]);
  });

  it('only reads on request and keeps a check open for the box’s confirmation of recovery', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(report)
      .mockResolvedValueOnce(report)
      .mockResolvedValueOnce({
        ...report,
        checkedAt: '2026-12-12T15:00:00Z',
        incidents: [{ ...issue, status: 'recovered' }],
      });
    const app: HomeAppApi = { call };
    const { result } = renderHook(() => useHomeDoctor({ app, state: owner, role: 'owner' }, o));
    expect(call).not.toHaveBeenCalled();
    await act(async () => result.current?.toggle());
    act(() => result.current?.select(issue.id));
    expect(result.current?.view?.rows[0]?.steps).toEqual(issue.steps);
    await act(async () => result.current?.refresh());
    expect(result.current?.progress).toBe(w.unchanged);
    await act(async () => result.current?.refresh());
    expect(result.current?.selected).toEqual(issue.id);
    expect(result.current?.view?.rows[0]?.status).toBe('recovered');
    expect(call.mock.calls).toEqual(Array(3).fill(['health.doctor', { language: 'nl' }]));
  });

  it('does not infer recovery from a missing row or leave advice visible on a failed refresh', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(report)
      .mockResolvedValueOnce(empty)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(report);
    const app: HomeAppApi = { call };
    const { result } = renderHook(() => useHomeDoctor({ app, state: owner, role: 'owner' }, o));
    await act(async () => result.current?.toggle());
    act(() => result.current?.select(issue.id));
    await act(async () => result.current?.refresh());
    expect(result.current?.progress).toBe(w.missing);
    await act(async () => result.current?.refresh());
    expect(result.current?.view).toBeNull();
    expect(result.current?.refreshLabel).toBe(w.retry);
    await act(async () => result.current?.refresh());
    expect(result.current?.view?.rows[0]?.id).toBe(issue.id);
  });

  it('drops the report and the entry when the box refuses the call', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(report)
      .mockRejectedValueOnce(new HomeBoxV2Error({ code: 'unknown_call', call: 'health.doctor' }));
    const app: HomeAppApi = { call };
    const { result } = renderHook(() => useHomeDoctor({ app, state: owner, role: 'owner' }, o));
    await act(async () => result.current?.toggle());
    expect(result.current?.view?.rows).toHaveLength(1);
    await act(async () => result.current?.refresh());
    expect(result.current).toBeNull();
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('discards late results after closing, changing language or losing the owner session', async () => {
    let finish!: (r: HomeDoctorReport) => void;
    const call = vi
      .fn()
      .mockReturnValueOnce(
        new Promise<HomeDoctorReport>((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValue(empty);
    let same = true;
    const app: HomeAppApi = { call, reviewSession: () => () => same };
    const { result, rerender } = renderHook(
      ({ state, locale }: { state: HomeConnectionState; locale: string }) =>
        useHomeDoctor({ app, state, role: 'owner' }, { locale }),
      { initialProps: { state: owner, locale: 'nl' } },
    );
    act(() => result.current?.toggle());
    expect(result.current?.reading).toBe(true);
    act(() => result.current?.toggle());
    await act(async () => result.current?.toggle());
    await act(async () => finish(report));
    expect(result.current?.view?.rows).toEqual([]);
    rerender({ state: owner, locale: 'en' });
    expect(result.current?.expanded).toBe(false);
    await act(async () => result.current?.toggle());
    expect(call).toHaveBeenLastCalledWith('health.doctor', { language: 'en' });
    same = false;
    rerender({ state: owner, locale: 'en' });
    expect(result.current?.view).toBeNull();
    rerender({ state: { ...owner, you: { ...owner.you, role: 'member' } }, locale: 'en' });
    expect(result.current).toBeNull();
  });
});
