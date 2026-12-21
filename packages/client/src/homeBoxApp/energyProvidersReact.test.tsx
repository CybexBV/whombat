// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  type EnergyContractOutput,
  type EnergyProviderSelection,
  type EnergyProviderSetInput,
  type EnergyProvidersInput,
  EnergyProvidersOutput,
  energyProviderForDay,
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
const december = { ...saved, plan: { ...saved.plan, until: '2026-12-31' } };
const solar: EnergyProviderSelection = {
  ...saved,
  plan: { ...saved.plan, supplier: 'Zonneplan', exportRule: 'zonneplan' },
  overrides: { importMarkupPerKwh: 0.02 },
  zonneplan: { solar: true, battery: false, exportedKwhBeforeStart: 1200, maxExportKw: 4 },
};
const january = { ...saved.plan, id: 'january', from: '2027-01-01', importFee: 0.0242 };
const plans = [
  december.plan,
  january,
  { ...january, id: 'second-offer', plan: 'Dynamisch Plus' },
  { ...january, id: 'other', supplier: `${january.supplier} Plus` },
];
const owner: HomeEnergyContractOptions = {
  box: 'a',
  version: { major: 2, minor: HOME_ENERGY_PROVIDERS_MINOR },
  role: 'owner',
  connected: true,
  today: example.day,
};

function draw(options = owner, offers = example.plans, selections: EnergyProviderSelection[] = []) {
  const box = {
    person: 1,
    revision: 3,
    contract: {
      enabled: false,
      useForControl: false,
      versions: selections.map(({ effectiveFrom }) => ({ effectiveFrom, contract: null })),
    } as EnergyContractOutput,
    selections,
    taxes: example.taxes,
    loseReply: false,
    pauseList: null as Promise<void> | null,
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
        if (box.pauseList) await box.pauseList;
        const day = read.day ?? example.day;
        const selection = energyProviderForDay(day, box.contract.versions, box.selections);
        return {
          ...example,
          day,
          plans: offers,
          taxes: box.taxes,
          selection,
          revision: box.revision,
          appliedTax: selection && energyProviderTaxForDay(selection, day, box.taxes),
        };
      }
      if (call !== 'energy.provider.set') throw new Error(call);
      const write = input as EnergyProviderSetInput;
      writes.push(write);
      const { selection } = write;
      const { effectiveFrom } = selection;
      box.selections = [...box.selections.filter((s) => s.effectiveFrom !== effectiveFrom), selection];
      box.contract = {
        ...box.contract,
        versions: [
          ...box.contract.versions.filter((v) => v.effectiveFrom !== effectiveFrom),
          { effectiveFrom, contract: null },
        ].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom)),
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
  function pauseList() {
    let release = () => {};
    box.pauseList = new Promise<void>((resolve) => {
      release = resolve;
    });
    return () => {
      box.pauseList = null;
      release();
    };
  }
  async function review() {
    await waitFor(() => expect(provider().results).toHaveLength(1));
    act(() => provider().begin());
    act(() => provider().select(saved.plan.id));
    act(() => provider().change('settlement', 'hour'));
    expect(provider().canReview).toBe(true);
    act(() => provider().review());
    expect(provider().canConfirm).toBe(true);
  }
  return { ...hook, box, qc, calls, reads, writes, provider, review, pauseList };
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
    expect(h.writes).toEqual([{ confirmed: true, requireEmptyDate: true, selection: saved }]);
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

  it('offers the same supplier after saving and in Settings without choosing or confirming January', async () => {
    const h = draw(owner, plans);
    await h.review();
    expect(h.provider().summary).toContain('31 Dec 2026');
    await act(async () => {
      expect(await h.provider().confirm()).toBe(true);
    });
    await waitFor(() => expect(h.provider().nextPlan).toContain('1 Jan 2027'));
    expect(h.provider().current).toContain('31 Dec 2026');
    h.rerender({ ...owner, enabled: false });
    h.rerender(owner);
    await waitFor(() => expect(h.provider().nextPlan).toContain(january.supplier));
    act(() => h.provider().beginNext());
    await waitFor(() => expect(h.provider().results).toHaveLength(2));
    expect(h.reads.at(-1)).toEqual({ day: january.from });
    expect(h.provider().date).toBe(january.from);
    expect(h.provider().search).toBe(january.supplier);
    expect(h.provider().selected).toBeNull();
    expect(h.provider().results.map((r) => r.id)).toEqual(['january', 'second-offer']);
    act(() => h.provider().select('other'));
    expect(h.provider().selected).toBeNull();
    act(() => h.provider().select(january.id));
    expect(h.provider().canReview).toBe(false);
    act(() => h.provider().change('settlement', 'quarter'));
    act(() => h.provider().review());
    expect(h.writes).toHaveLength(1);
    await act(async () => {
      expect(await h.provider().confirm()).toBe(true);
    });
    expect(h.writes[1]).toEqual({
      confirmed: true,
      requireEmptyDate: true,
      selection: {
        plan: january,
        tax: example.taxes[1],
        effectiveFrom: january.from,
        settlement: 'quarter',
        autoTax: false,
        revision: 3,
      },
    });
    await waitFor(() => expect(h.result.current.versions).toHaveLength(2));
    expect(h.provider().nextPlan).toBeNull();
    expect(h.calls).not.toContain('energy.contract.set');
    h.unmount();
  });

  it('starts a fresh Zonneplan review when only the pinned tax ends and saves January separately', async () => {
    const h = draw(owner, [solar.plan, january], [solar]);
    await waitFor(() => expect(h.provider().nextPlan).toContain('1 Jan 2027'));
    expect(h.provider().current).toContain('31 Dec 2026');
    act(() => h.provider().beginNext());
    await waitFor(() => expect(h.provider().results.map((r) => r.id)).toEqual([solar.plan.id]));
    expect(h.provider().date).toBe(january.from);
    expect(h.provider().search).toBe(solar.plan.supplier);
    expect(h.provider().selected).toBeNull();
    expect(h.provider().replaces).toBe(false);
    act(() => h.provider().select(solar.plan.id));
    const field = (key: string) => h.provider().fields.find((f) => f.key === key)?.value;
    expect(field('settlement')).toBe('');
    expect(field('solar')).toBe('');
    expect(field('battery')).toBe('');
    expect(field('autoTax')).toBe(false);
    act(() => h.provider().change('settlement', 'quarter'));
    act(() => h.provider().change('solar', 'yes'));
    expect(h.provider().canReview).toBe(false);
    act(() => h.provider().change('battery', 'no'));
    expect(field('maxExportKw')).toBe('');
    expect(h.provider().preview?.rows[1]?.value).toBe('€0.2420');
    expect(h.provider().canConfirm).toBe(false);
    act(() => h.provider().review());
    expect(h.provider().summary).toContain('1 Jan 2027');
    expect(h.writes).toEqual([]);
    await act(async () => {
      expect(await h.provider().confirm()).toBe(true);
    });
    expect(h.writes).toEqual([
      {
        confirmed: true,
        requireEmptyDate: true,
        selection: {
          effectiveFrom: january.from,
          revision: 3,
          plan: solar.plan,
          tax: example.taxes[1],
          settlement: 'quarter',
          autoTax: false,
          zonneplan: { solar: true, battery: false, exportedKwhBeforeStart: 0 },
        },
      },
    ]);
    expect(h.box.selections).toEqual([solar, h.writes[0]?.selection]);
    expect(h.calls).not.toContain('energy.contract.set');
    await waitFor(() => expect(h.result.current.versions).toHaveLength(2));
    expect(h.provider().nextPlan).toBeNull();
    h.unmount();
  });

  it('can cancel the tax review and refuses a stale shortcut after automatic updates were enabled', async () => {
    const h = draw(owner, [solar.plan], [solar]);
    await waitFor(() => expect(h.provider().nextPlan).toBeTruthy());
    act(() => h.provider().beginNext());
    await waitFor(() => expect(h.provider().results).toHaveLength(1));
    act(() => h.provider().select(solar.plan.id));
    act(() => h.provider().cancel());
    await waitFor(() => expect(h.provider().nextPlan).toBeTruthy());
    expect(h.provider().selected).toBeNull();
    expect(h.box.selections).toEqual([solar]);
    const resume = h.pauseList();
    act(() => h.provider().beginNext());
    await waitFor(() => expect(h.provider().loading).toBe(true));
    h.box.selections = [{ ...solar, autoTax: true }];
    await act(async () => resume());
    await waitFor(() => expect(h.provider().dateError).toBe(h.provider().words.changed));
    expect(h.provider().results).toEqual([]);
    expect(h.provider().canManual).toBe(false);
    act(() => h.provider().cancel());
    await waitFor(() => expect(h.provider().current).toContain('31 Dec 2027'));
    expect(h.provider().nextPlan).toBeNull();
    act(() => h.provider().beginNext());
    expect(h.provider().open).toBe(false);
    expect(h.writes).toEqual([]);
    h.unmount();
  });

  it('blocks a stale tax review and protects a January change that arrives before the live message', async () => {
    const h = draw(owner, [solar.plan], [solar]);
    await waitFor(() => expect(h.provider().nextPlan).toBeTruthy());
    act(() => h.provider().beginNext());
    await waitFor(() => expect(h.provider().results).toHaveLength(1));
    const review = () => {
      act(() => h.provider().select(solar.plan.id));
      act(() => h.provider().change('settlement', 'hour'));
      act(() => h.provider().change('solar', 'no'));
      act(() => h.provider().change('battery', 'no'));
      act(() => h.provider().review());
      expect(h.provider().canConfirm).toBe(true);
    };
    review();
    const stale = h.provider().confirm;
    h.box.revision++;
    h.box.taxes = example.taxes.map((tax) => (tax.from === january.from ? { ...tax, vatPercent: 19 } : tax));
    await act(async () => {
      applyHomeLiveMessage(h.qc, { kind: 'changed', what: ['settings'] });
      expect(await stale()).toBe(false);
    });
    await waitFor(() => expect(h.provider().error).toBe(h.provider().words.changed));
    expect(h.provider().preview).toBeNull();
    review();
    expect(h.provider().details.some((row) => row.value === '19%')).toBe(true);
    h.box.contract = {
      ...h.box.contract,
      versions: [...h.box.contract.versions, { effectiveFrom: january.from, contract: null }],
    };
    await act(async () => {
      expect(await h.provider().confirm()).toBe(false);
    });
    await waitFor(() => expect(h.provider().dateError).toBe(h.provider().words.alreadyScheduled));
    expect(h.writes).toEqual([]);
    h.unmount();
  });

  it('protects another agreement scheduled while reviewing the next day', async () => {
    const h = draw(owner, plans, [december]);
    await waitFor(() => expect(h.provider().nextPlan).toBeTruthy());
    act(() => h.provider().beginNext());
    await waitFor(() => expect(h.provider().results).toHaveLength(2));
    act(() => h.provider().select(january.id));
    act(() => h.provider().change('settlement', 'hour'));
    act(() => h.provider().review());
    const confirm = h.provider().confirm;
    h.box.contract = {
      ...h.box.contract,
      versions: [...h.box.contract.versions, { effectiveFrom: january.from, contract: null }],
    };
    await act(async () => {
      applyHomeLiveMessage(h.qc, { kind: 'changed', what: ['settings'] });
      expect(await confirm()).toBe(false);
    });
    await waitFor(() => expect(h.provider().dateError).toBe(h.provider().words.alreadyScheduled));
    act(() => h.provider().select(january.id));
    expect(h.provider().selected).toBeNull();
    expect(h.provider().canManual).toBe(false);
    act(() => h.provider().cancel());
    await waitFor(() => expect(h.provider().current).toContain(january.supplier));
    expect(h.provider().nextPlan).toBeNull();
    expect(h.writes).toHaveLength(0);
    h.unmount();
  });

  it('can follow a short upcoming contract without hiding the supplier in force today', async () => {
    const active = { ...saved, plan: { ...saved.plan, supplier: 'Other Energy', id: 'other-energy' } };
    const upcoming = { ...december, effectiveFrom: '2026-12-25' };
    const h = draw(owner, [...plans, active.plan], [active, upcoming]);
    await waitFor(() => expect(h.provider().nextPlan).toContain(january.supplier));
    expect(h.provider().current).toContain(active.plan.supplier);
    expect(h.reads).toEqual([{ day: owner.today }, { day: upcoming.effectiveFrom }]);
    act(() => h.provider().beginNext());
    await waitFor(() => expect(h.provider().results).toHaveLength(2));
    expect(h.provider().date).toBe(january.from);
    expect(h.provider().selected).toBeNull();
    expect(h.writes).toHaveLength(0);
    h.unmount();
  });

  it('checks for a scheduled agreement even before its live message arrives', async () => {
    const h = draw(owner, plans, [december]);
    await waitFor(() => expect(h.provider().nextPlan).toBeTruthy());
    act(() => h.provider().beginNext());
    await waitFor(() => expect(h.provider().results).toHaveLength(2));
    act(() => h.provider().select(january.id));
    act(() => h.provider().change('settlement', 'hour'));
    act(() => h.provider().review());
    expect(h.provider().canConfirm).toBe(true);
    h.box.contract = {
      ...h.box.contract,
      versions: [...h.box.contract.versions, { effectiveFrom: january.from, contract: null }],
    };
    await act(async () => {
      expect(await h.provider().confirm()).toBe(false);
    });
    await waitFor(() => expect(h.provider().dateError).toBe(h.provider().words.alreadyScheduled));
    expect(h.writes).toEqual([]);
    h.unmount();
  });

  it('does not send an export limit hidden by a battery answer, even when reopening a new download', async () => {
    const plan = { ...saved.plan, supplier: 'Zonneplan', exportRule: 'zonneplan' } as const;
    const zonneplan = { solar: true, battery: false, exportedKwhBeforeStart: 0, maxExportKw: 3.125 };
    const { overrides: _, ...selection } = saved;
    const h = draw(owner, [plan], [{ ...selection, revision: 0, plan, zonneplan }]);
    await waitFor(() => expect(h.provider().current).toContain(plan.supplier));
    act(() => h.provider().begin(saved.effectiveFrom));
    const limit = () => h.provider().fields.find((field) => field.key === 'maxExportKw');
    await waitFor(() => expect(limit()?.value).toBe('3.125'));
    act(() => h.provider().change('maxExportKw', '4.5'));
    act(() => h.provider().change('battery', 'yes'));
    expect(limit()).toBeUndefined();
    act(() => h.provider().change('maxExportKw', '7'));
    act(() => h.provider().review());
    await act(async () => {
      expect(await h.provider().confirm()).toBe(true);
    });
    expect(h.writes[0]?.selection).toEqual({
      ...selection,
      plan,
      zonneplan: { solar: true, battery: true, exportedKwhBeforeStart: 0 },
    });
    h.unmount();
  });

  it('requires a new check of an old calculator fee after editing and sends only the reviewed terms', async () => {
    const offer = {
      ...saved.plan,
      settlement: 'quarter',
      offerDate: '2026-10-10',
      importFee: 0.013456789012345,
      feeSource: 'https://github.com/zhinees/energieprijzen-nl',
      feeLicense: 'https://creativecommons.org/licenses/by/4.0/',
    } as const;
    const h = draw(owner, [offer]);
    await waitFor(() => expect(h.provider().results).toHaveLength(1));
    act(() => h.provider().begin('2026-10-21'));
    await waitFor(() => expect(h.provider().results).toHaveLength(1));
    act(() => h.provider().select(offer.id));
    expect(h.provider().canReview).toBe(false);
    act(() => h.provider().change('checkedOffer', true));
    expect(h.provider().canReview).toBe(true);
    act(() => h.provider().toggleAdvanced());
    act(() => h.provider().change('customImport', true));
    act(() => h.provider().change('importMarkupPerKwh', '0,01987654321'));
    expect(h.provider().canReview).toBe(false);
    act(() => h.provider().change('checkedOffer', true));
    act(() => h.provider().change('autoTax', true));
    act(() => h.provider().review());
    expect(h.provider().summary).toContain('31 Dec 2027');
    act(() => h.provider().change('autoTax', false));
    await act(async () => {
      expect(await h.provider().confirm()).toBe(true);
    });
    expect(h.writes).toEqual([
      {
        confirmed: true,
        requireEmptyDate: true,
        selection: {
          plan: offer,
          tax: saved.tax,
          revision: 3,
          effectiveFrom: '2026-10-21',
          settlement: 'quarter',
          autoTax: true,
          overrides: { importMarkupPerKwh: 0.01987654321 },
        },
      },
    ]);
    h.unmount();
  });

  it('reopens a saved contract against the refreshed list when a read is already in flight', async () => {
    const h = draw(owner, example.plans, [saved]);
    await waitFor(() => expect(h.provider().current).toContain(saved.plan.supplier));
    const resume = h.pauseList();
    h.box.revision++;
    act(() => h.provider().refresh());
    await waitFor(() => expect(h.provider().loading).toBe(true));
    act(() => h.provider().begin(saved.effectiveFrom));
    expect(h.provider().open).toBe(true);
    expect(h.provider().selected).toBeNull();
    await act(async () => resume());
    await waitFor(() => expect(h.provider().selected?.id).toBe(saved.plan.id));
    expect(h.provider().error).toBeNull();
    expect(h.provider().canReview).toBe(true);
    h.unmount();
  });

  it('shows the saved rates when a new tax table prevents restoring the old plan', async () => {
    const h = draw(owner, example.plans, [saved]);
    await waitFor(() => expect(h.provider().current).toContain(saved.plan.supplier));
    h.box.revision++;
    h.box.taxes = [{ ...saved.tax, vatPercent: 19 }];
    act(() => applyHomeLiveMessage(h.qc, { kind: 'changed', what: ['settings'] }));
    await waitFor(() => expect(h.provider().current).toContain('unchanged'));
    act(() => h.provider().begin(saved.effectiveFrom));
    await waitFor(() => expect(h.provider().current).toContain('21%'));
    expect(h.provider().current).toContain('€0.005');
    expect(h.provider().selected).toBeNull();
    act(() => h.provider().select(saved.plan.id));
    expect(h.provider().details.some((row) => row.value === '19%')).toBe(true);
    expect(h.writes).toHaveLength(0);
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
