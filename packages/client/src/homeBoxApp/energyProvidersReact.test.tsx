// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  type EnergyContractOutput,
  type EnergyProviderSelection,
  type EnergyProviderSetInput,
  type EnergyProvidersInput,
  EnergyProvidersOutput,
  energyProviderTaxForDay,
  HOME_ENERGY_PROVIDERS_MINOR,
} from '@whombat/home-api/v2';
import { ENERGY_PROVIDER_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import type { HomeAppApi } from './api';
import { type HomeEnergyContractOptions, useHomeEnergyContract } from './energyContractReact';
import { applyHomeLiveMessage } from './live';
import { makeHomeBoxQueryClient } from './reactBase';

const example = EnergyProvidersOutput.parse(ENERGY_PROVIDER_CALL_EXAMPLES['energy.providers'].output);
const saved = ENERGY_PROVIDER_CALL_EXAMPLES['energy.provider.set'].input.selection;
const owner: HomeEnergyContractOptions = {
  box: 'a',
  version: { major: 2, minor: HOME_ENERGY_PROVIDERS_MINOR },
  role: 'owner',
  connected: true,
  today: example.day,
};

function draw(options = owner) {
  const box = {
    person: 1,
    revision: 3,
    contract: { enabled: false, useForControl: false, versions: [] } as EnergyContractOutput,
    selection: null as EnergyProviderSelection | null,
    loseReply: false,
  };
  const writes: EnergyProviderSetInput[] = [];
  const calls: string[] = [];
  const reads: EnergyProvidersInput[] = [];
  const api: HomeAppApi = {
    reviewSession() {
      const was = box.person;
      return () => box.person === was;
    },
    call: (async (call: string, input: EnergyProvidersInput | EnergyProviderSetInput) => {
      calls.push(call);
      if (call === 'energy.contract') return box.contract;
      if (call === 'energy.providers') {
        const read = input as EnergyProvidersInput;
        reads.push(read);
        const day = read.day ?? example.day;
        const selection = box.selection && box.selection.effectiveFrom <= day ? box.selection : null;
        return {
          ...example,
          day,
          selection,
          revision: box.revision,
          appliedTax: selection && energyProviderTaxForDay(selection, day, example.taxes),
        };
      }
      if (call !== 'energy.provider.set') throw new Error(call);
      const write = input as EnergyProviderSetInput;
      writes.push(write);
      const { selection } = write;
      box.selection = selection;
      box.contract = {
        ...box.contract,
        versions: [{ effectiveFrom: selection.effectiveFrom, contract: null }],
      };
      if (box.loseReply) throw new Error('answer lost');
      return { selection };
    }) as HomeAppApi['call'],
  };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const hook = renderHook((o) => useHomeEnergyContract(api, o), { wrapper, initialProps: options });
  const provider = () => hook.result.current.provider;
  async function review() {
    await waitFor(() => expect(provider().results).toHaveLength(1));
    act(() => provider().begin());
    act(() => provider().select(saved.plan.id));
    act(() => provider().change('settlement', 'hour'));
    expect(provider().canReview).toBe(true);
    act(() => provider().review());
    expect(provider().canConfirm).toBe(true);
  }
  return { ...hook, box, qc, calls, reads, writes, provider, review };
}

describe('choosing a supplier through the contract editor', () => {
  it('only reads while open for an owner or admin with supplier support and preserves manual entry at 2.48', async () => {
    const h = draw({ ...owner, enabled: false });
    h.rerender({ ...owner, role: 'member' });
    h.rerender({ ...owner, connected: false });
    expect(h.calls).toEqual([]);
    h.rerender({ ...owner, version: { major: 2, minor: 48 } });
    await waitFor(() => expect(h.result.current.form).toBeTruthy());
    expect(h.calls).toEqual(['energy.contract']);
    expect(h.provider().supported).toBe(false);
    act(() => h.result.current.begin('set'));
    expect(h.result.current.form?.mode).toBe('set');
    h.rerender({ ...owner, role: 'admin' });
    await waitFor(() => expect(h.provider().results).toHaveLength(1));
    expect(h.result.current.dirty).toBe(false);
    expect(h.reads).toEqual([{ day: owner.today }]);
    act(() => h.result.current.edit({ enabled: true }));
    expect(h.provider().canBegin).toBe(false);
    h.unmount();
  });

  it('keeps dates separate from search, checks the date on Home and can switch to manual entry', async () => {
    const h = draw();
    await waitFor(() => expect(h.provider().canBegin).toBe(true));
    act(() => h.provider().begin());
    expect(h.provider().date).toBe(owner.today);
    act(() => h.provider().setDate('2026-02-29'));
    expect(h.provider().dateError).toBeTruthy();
    expect(h.provider().canManual).toBe(false);
    act(() => h.provider().setDate('2027-01-01'));
    await waitFor(() => expect(h.provider().results).toHaveLength(1));
    act(() => h.provider().setSearch('unknown'));
    expect(h.provider().results).toEqual([]);
    expect(h.reads).toEqual([{ day: owner.today }, { day: '2027-01-01' }]);
    act(() => h.provider().manual());
    expect(h.provider().open).toBe(false);
    expect(h.result.current.form).toMatchObject({ mode: 'set', effectiveFrom: '2027-01-01' });
    h.unmount();
  });

  it('sends one explicit confirmation without switches and reopens the saved date with its overrides', async () => {
    const h = draw();
    await h.review();
    const previous = h.provider().confirm;
    act(() => h.provider().back());
    expect(await previous()).toBe(false);
    expect(await h.provider().confirm()).toBe(false);
    act(() => h.provider().toggleAdvanced());
    act(() => h.provider().change('exportFeePerKwh', '0,005'));
    act(() => h.provider().review());
    expect(h.writes).toEqual([]);
    const confirm = h.provider().confirm;
    await act(async () => {
      expect(await Promise.all([confirm(), confirm()])).toEqual([true, false]);
    });
    expect(h.writes).toEqual([{ confirmed: true, selection: saved }]);
    expect(h.calls).not.toContain('energy.contract.set');
    await waitFor(() => expect(h.result.current.versions[0]?.label).toContain(saved.plan.supplier));
    expect(h.result.current.versions[0]?.provider).toBe(true);
    expect(h.result.current.canEnd).toBe(true);
    expect(h.provider().saved).toBe(true);
    act(() => h.provider().begin(saved.effectiveFrom));
    await waitFor(() => expect(h.provider().selected?.id).toBe(saved.plan.id));
    act(() => h.provider().toggleAdvanced());
    expect(h.provider().fields.find((field) => field.key === 'exportFeePerKwh')?.value).toBe('0.005');
    h.unmount();
  });

  it('blocks stale confirmations immediately on a live change and requires a fresh review after selection', async () => {
    const h = draw();
    await h.review();
    const confirm = h.provider().confirm;
    h.box.revision++;
    await act(async () => {
      applyHomeLiveMessage(h.qc, { kind: 'changed', what: ['settings'] });
      expect(await confirm()).toBe(false);
    });
    await waitFor(() => expect(h.provider().error).toBe(h.provider().words.changed));
    expect(h.provider().preview).toBeNull();
    act(() => h.provider().select(saved.plan.id));
    expect(h.provider().reviewing).toBe(false);
    expect(await h.provider().confirm()).toBe(false);
    expect(h.writes).toEqual([]);
    h.unmount();
  });

  it('drops the draft, contract and cached answers when the same wrapper changes person or visit', async () => {
    const h = draw();
    await h.review();
    const confirm = h.provider().confirm;
    h.box.person++;
    expect(await confirm()).toBe(false);
    h.rerender({ ...owner });
    expect(h.provider().selected).toBeNull();
    expect(h.provider().results).toEqual([]);
    expect(h.result.current.form).toBeNull();
    await h.review();
    const old = h.provider().confirm;
    h.rerender({ ...owner, enabled: false });
    expect(h.provider().open).toBe(false);
    h.rerender(owner);
    expect(await old()).toBe(false);
    expect(h.provider().preview).toBeNull();
    expect(h.writes).toEqual([]);
    h.unmount();
  });

  it('reads back a lost reply and never replays the write', async () => {
    const h = draw();
    await h.review();
    h.box.loseReply = true;
    const confirm = h.provider().confirm;
    await act(async () => {
      expect(await confirm()).toBe(false);
    });
    await waitFor(() => expect(h.provider().current).toContain(saved.plan.supplier));
    expect(h.provider().error).toBe(h.result.current.words.lost);
    expect(h.provider().canConfirm).toBe(false);
    expect(await confirm()).toBe(false);
    expect(h.writes).toHaveLength(1);
    h.unmount();
  });
});
