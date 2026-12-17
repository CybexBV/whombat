// @vitest-environment jsdom
/**
 * The move's ledger in React (Home API 2.24): an older box and a member are never asked, lists read on however short
 * their pages, a list the ledger changed under starts over, and an owner's change whose answer didn't come goes again
 * only on Try again, with the same request at the same revision, so the Home box never makes it twice.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { LedgerSummary, MigrationLedgerOutput } from '@whombat/home-api/v2';
import { LEDGER_EXAMPLES, LEDGER_REFS, LEDGER_ROWS, LEDGER_SUMMARY } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { applyHomeLiveMessage } from './live';
import { homeLedgerTaskAdd } from './migrationLedger';
import {
  useHomeLedger,
  useHomeLedgerChange,
  useHomeLedgerOriginal,
  useHomeLedgerOriginals,
} from './migrationLedgerReact';
import { makeHomeBoxQueryClient } from './react';

type Input = { action: string; after?: string; request?: string; revision?: number; [k: string]: unknown };

function stub(answer: (input: Input, n: number) => unknown) {
  const sent: Input[] = [];
  const api: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call !== 'migration.ledger') throw new Error(`unexpected call ${call}`);
      sent.push(input);
      return answer(input, sent.length);
    }) as HomeAppApi['call'],
  };
  return { api, sent };
}

function wrapperOf() {
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { qc, wrapper };
}

const freshSummary = (revision = 7): LedgerSummary => ({
  ...LEDGER_SUMMARY,
  revision,
  checked: new Date(Date.now() - 1000).toISOString(),
});
const summaryOut = (revision = 7): MigrationLedgerOutput => ({
  status: 'summary',
  summary: freshSummary(revision),
});
const V24 = { major: 2, minor: 24 } as const;

describe('who is asked', () => {
  it('never asks a box below 2.24, and keeps it on migration.status', () => {
    const { api, sent } = stub(() => summaryOut());
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () =>
        useHomeLedger(api, {
          version: { major: 2, minor: 23 },
          role: 'owner',
          route: 'home_network',
          connected: true,
        }),
      { wrapper },
    );
    expect(result.current.access).toEqual({ view: 'older' });
    expect(result.current.loading).toBe(false);
    expect(sent).toEqual([]);
  });

  it('never asks for a member', () => {
    const { api, sent } = stub(() => summaryOut());
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => useHomeLedger(api, { version: V24, role: 'member', route: 'home_network', connected: true }),
      { wrapper },
    );
    expect(result.current.access).toEqual({ view: 'unavailable', why: 'member' });
    expect(sent).toEqual([]);
  });

  it('lets the owner choose on the home network, and only read through a Whombat', async () => {
    const { api } = stub(() => summaryOut());
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(
      ({ route }: { route: 'home_network' | 'whombat' }) =>
        useHomeLedger(api, { version: V24, role: 'owner', route, connected: true }),
      { wrapper, initialProps: { route: 'home_network' } },
    );
    await waitFor(() => expect(result.current.access).toMatchObject({ view: 'ledger', choose: true }));
    rerender({ route: 'whombat' });
    expect(result.current.access).toMatchObject({ view: 'ledger', choose: false, readOnly: 'relay' });
  });

  it('reads again when the Home box says the move changed', async () => {
    const { api, sent } = stub(() => summaryOut());
    const { qc, wrapper } = wrapperOf();
    const { result } = renderHook(
      () => useHomeLedger(api, { version: V24, role: 'admin', route: 'home_network', connected: true }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.access.view).toBe('ledger'));
    expect(sent).toHaveLength(1);
    act(() => {
      applyHomeLiveMessage(qc, { kind: 'changed', what: ['migration'] });
    });
    await waitFor(() => expect(sent).toHaveLength(2));
  });
});

describe('lists a page at a time', () => {
  it('reads on while a page says there’s more, however few rows it had', async () => {
    const { api, sent } = stub((input) =>
      input.after === 'p2'
        ? {
            status: 'originals',
            revision: 7,
            rows: [LEDGER_ROWS.changedSource, LEDGER_ROWS.independent],
            next: null,
          }
        : { status: 'originals', revision: 7, rows: [LEDGER_ROWS.independent], next: 'p2' },
    );
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeLedgerOriginals(api, { changed: true }, 7), { wrapper });
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.more());
    await waitFor(() => expect(result.current.hasMore).toBe(false));
    // Each automation once, even when a page repeats one.
    expect(result.current.items.map((r) => r.ref)).toEqual([LEDGER_REFS.hallLights, LEDGER_REFS.bathroomFan]);
    expect(result.current.revision).toBe(7);
    expect(sent.map((s) => [s.action, s.changed, s.after])).toEqual([
      ['originals', true, undefined],
      ['originals', true, 'p2'],
    ]);
  });

  it('starts over from the first page when the ledger changed under its cursor, and says so', async () => {
    let revision = 7;
    const { api, sent } = stub((input) => {
      if (input.after === 'p2' && revision === 7) {
        revision = 8;
        return { status: 'refused', why: 'stale', revision: 8 };
      }
      return {
        status: 'originals',
        revision,
        rows: [LEDGER_ROWS.messages],
        next: revision === 7 ? 'p2' : null,
      };
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeLedgerOriginals(api, {}, null), { wrapper });
    await waitFor(() => expect(result.current.hasMore).toBe(true));
    act(() => result.current.more());
    await waitFor(() => expect(result.current.restarted).toBe(true));
    await waitFor(() => expect(result.current.revision).toBe(8));
    expect(result.current.error).toBeNull();
    expect(result.current.items).toHaveLength(1);
    expect(sent.map((s) => s.after ?? null)).toEqual([null, 'p2', null]);
  });

  it('reads one automation’s details when opened, and says a refusal', async () => {
    const { api } = stub((input) =>
      input.original === LEDGER_REFS.bathroomFan
        ? LEDGER_EXAMPLES.original.output
        : { status: 'refused', why: 'unknown_ref', revision: 7 },
    );
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(
      ({ ref }: { ref: string | null }) => useHomeLedgerOriginal(api, ref),
      {
        wrapper,
        initialProps: { ref: null as string | null },
      },
    );
    expect(result.current.fetchStatus).toBe('idle');
    rerender({ ref: LEDGER_REFS.bathroomFan });
    await waitFor(() => expect(result.current.data?.parts).toHaveLength(2));
    rerender({ ref: LEDGER_REFS.porchLight });
    await waitFor(() => expect(result.current.error).toMatchObject({ why: 'unknown_ref' }));
  });
});

describe('the owner’s changes', () => {
  const add = (revision: number, name = 'Landing wall switch turns on the hall lights') => {
    const made = homeLedgerTaskAdd(revision, { name, kind: 'switch', originals: [LEDGER_REFS.hallLights] });
    if (!made.ok) throw new Error('task');
    return made.change;
  };

  it('sends a lost change again only on Try again, with the same request and revision, and takes `again`', async () => {
    let lose = true;
    const { api, sent } = stub((input) => {
      if (input.action === 'summary') return summaryOut(8);
      if (lose) {
        lose = false;
        throw new Error('connection dropped');
      }
      return { ...LEDGER_EXAMPLES.taskAdd.output, request: input.request, again: true };
    });
    const { qc, wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeLedgerChange(api, 'box-a'), { wrapper });
    await act(() => result.current.send(add(7)));
    expect(result.current.state.status).toBe('lost');
    expect(sent).toHaveLength(1);
    await act(() => result.current.retry());
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[1]).toMatchObject({ action: 'task.add', revision: 7 });
    expect(result.current.state).toMatchObject({ status: 'saved', again: true });
    // The summary is the ledger the Home box answered with.
    const cached = qc.getQueryData<MigrationLedgerOutput>([
      'whombat',
      'homeBox',
      { call: 'migration.ledger' },
      { action: 'summary' },
    ]);
    expect(cached).toMatchObject({ status: 'summary', summary: { revision: 8 } });
  });

  it('keeps a lost change for Try again after its page is gone, and pressing the same change reuses its request', async () => {
    let lose = true;
    const { api, sent } = stub(() => {
      if (lose) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return LEDGER_EXAMPLES.taskAdd.output;
    });
    const { wrapper } = wrapperOf();
    const first = renderHook(() => useHomeLedgerChange(api, 'box-a'), { wrapper });
    await act(() => first.result.current.send(add(7)));
    expect(first.result.current.state.status).toBe('lost');
    first.unmount();
    const again = renderHook(() => useHomeLedgerChange(api, 'box-a'), { wrapper });
    expect(again.result.current.state.status).toBe('lost');
    lose = false;
    await act(() => again.result.current.send(add(7)));
    expect(sent[1]?.request).toBe(sent[0]?.request);
  });

  it('gives a different change a new request', async () => {
    const { api, sent } = stub(() => {
      throw new Error('connection dropped');
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeLedgerChange(api, 'box-a'), { wrapper });
    await act(() => result.current.send(add(7)));
    await act(() => result.current.send(add(7, 'Landing wall switch')));
    expect(sent).toHaveLength(2);
    expect(sent[1]?.request).not.toBe(sent[0]?.request);
  });

  it('lets a refused change go and reads the ledger again before the owner chooses again', async () => {
    const { api, sent } = stub((input) =>
      input.action === 'summary' ? summaryOut(8) : { status: 'refused', why: 'stale', revision: 8 },
    );
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => ({
        ledger: useHomeLedger(api, { version: V24, role: 'owner', route: 'home_network', connected: true }),
        change: useHomeLedgerChange(api, 'box-a'),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.ledger.access.view).toBe('ledger'));
    await act(() => result.current.change.send(add(7)));
    expect(result.current.change.state).toMatchObject({ status: 'refused', why: 'stale' });
    await waitFor(() => expect(sent.filter((s) => s.action === 'summary')).toHaveLength(2));
    // Nothing waits for Try again after a refusal: the next press is a new request.
    await act(() => result.current.change.send(add(7)));
    const adds = sent.filter((s) => s.action === 'task.add');
    expect(adds[1]?.request).not.toBe(adds[0]?.request);
  });

  it('forgets a lost change of another Home box when the box changes', async () => {
    const { api } = stub(() => {
      throw new Error('connection dropped');
    });
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(({ box }: { box: string }) => useHomeLedgerChange(api, box), {
      wrapper,
      initialProps: { box: 'box-a' },
    });
    await act(() => result.current.send(add(7)));
    expect(result.current.state.status).toBe('lost');
    rerender({ box: 'box-b' });
    await waitFor(() => expect(result.current.state.status).toBe('idle'));
  });
});
