// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import {
  ContractAdvisorInput,
  ContractAdvisorOutput,
  EnergyProvidersOutput,
  HOME_CONTRACT_ADVISOR_MINOR,
} from '@whombat/home-api/v2';
import { CONTRACT_ADVISOR_CALL_EXAMPLES, ENERGY_PROVIDER_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { advisorInput, comparison, comparisonResults } from './contractAdvisor';
import { useContractAdvisor } from './contractAdvisorReact';
import { contractAdvisorWords } from './contractAdvisorWords';
import { createFakeHomeApp } from './fake';

const example = CONTRACT_ADVISOR_CALL_EXAMPLES['energy.advisor'];
const input = ContractAdvisorInput.parse(example.input);
const list = EnergyProvidersOutput.parse(ENERGY_PROVIDER_CALL_EXAMPLES['energy.providers'].output);
const now = () => new Date('2026-12-21T11:00:00Z');

describe('Home contract advisor', () => {
  it('limits requests to admins on a recent box and never changes the saved contract', async () => {
    for (const [session, code] of [
      [createFakeHomeApp({ now, as: 'member' }).session, 'not_allowed'],
      [createFakeHomeApp({ now, minor: HOME_CONTRACT_ADVISOR_MINOR - 1 }).session, 'unknown_call'],
    ] as const)
      await expect(session.call('energy.advisor', input)).rejects.toMatchObject({ code });
    const { session } = createFakeHomeApp({ now, as: 'owner' });
    const saved = await session.call('energy.contract', {});
    expect(ContractAdvisorOutput.parse(await session.call('energy.advisor', input))).toEqual(example.output);
    expect(await session.call('energy.contract', {})).toEqual(saved);
  });
  it('keeps zero, unknown and conditional fees distinct and checks Dutch decimal entries', () => {
    const draft = comparison('2027-01-03');
    expect(draft.from).toBe('2027-01-01');
    draft.offers = [
      { kind: 'fixed', name: 'A', supply: '0,15', bonus: '50', monthly: '0' },
      { kind: 'catalogue', plan: list.plans[0], revision: 3, settlement: 'hour' },
    ];
    const parsed = advisorInput(draft, '2027-01-03');
    expect(parsed?.offers[0]).toMatchObject({ terms: { supply: 0.15 }, bonus: { amount: 50 }, monthly: 0 });
    expect(parsed?.offers[0]?.bonus?.eligible).toBeUndefined();
    expect(parsed?.offers[1]?.monthly).toBeUndefined();
    expect(parsed?.offers[1]?.terms).toMatchObject({ id: 'linden-dynamic', revision: 3 });
    expect(advisorInput({ ...draft, until: '2027-01-03' }, '2027-01-03')).toBeNull();
    expect(advisorInput({ ...draft, ev: true }, '2027-01-03')).toBeNull();
  });
  it('ranks measured results only, shows savings against offer one and never declares a sole complete offer cheapest', () => {
    const output = ContractAdvisorOutput.parse(example.output);
    const [first, second] = output.results;
    if (!first || !second) throw new Error('incomplete example');
    first.battery = second.measured;
    const nl = contractAdvisorWords('nl');
    const report = comparisonResults(output, 'nl');
    expect(report.summary).toContain(second.name);
    expect(report.rows[0]?.savings).toContain('1,21');
    expect(report.rows[0]?.explanation).toContain(nl.buy);
    expect(report.rows[1]?.simulations[0]).toContain(nl.storage);
    second.measured = first.measured;
    expect(comparisonResults(output, 'nl').summary).toBe(nl.tie);
    second.measured = { bill: null, issues: ['prices'] };
    expect(comparisonResults(output, 'nl').summary).toBe(nl.insufficient);
    expect(comparisonResults(output, 'nl').rows[1]?.details).toContain(nl.missing.prices);
  });
  it('removes private draft data immediately on a new visit even if the API object stays the same', () => {
    const api = createFakeHomeApp({ now, as: 'admin' }).session;
    const hook = renderHook(
      (visit: number) =>
        useContractAdvisor(api, { today: list.day, list, visit, supported: true, live: () => true }),
      { initialProps: 1 },
    );
    act(() => hook.result.current.begin());
    const pick = hook.result.current.groups[1]?.controls.find(
      (c) => c.kind === 'button' && c.label.includes('Linden'),
    );
    if (pick?.kind !== 'button') throw new Error('missing plan');
    act(() => pick.run());
    expect(hook.result.current.groups[1]?.controls.some((c) => c.kind === 'link')).toBe(true);
    hook.rerender(2);
    expect(hook.result.current.open).toBe(false);
    expect(hook.result.current.groups).toEqual([]);
  });
});
