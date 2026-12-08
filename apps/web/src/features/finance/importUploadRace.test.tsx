import { fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceImport } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

const f = api.finance;
const HOLD = 'fad_fxholding';

const uploads = vi.hoisted(() => ({
  pending: new Map<string, { resolve: (docId: string) => void }>(),
}));

vi.mock('@whombat/client/finance/react', async (original) => {
  const actual = await original<typeof import('@whombat/client/finance/react')>();
  return {
    ...actual,
    useFinanceUpload: () => ({
      upload: (source: { name: string }) =>
        new Promise<{ uploadId: string; documentId: string; duplicate: boolean }>((resolve) => {
          uploads.pending.set(source.name, {
            resolve: (documentId) =>
              resolve({ uploadId: `fup_${source.name}`, documentId, duplicate: false }),
          });
        }),
    }),
  };
});

afterEach(() => {
  uploads.pending.clear();
});

const stubImport = (body: { documentId: string; kind: string; target?: string }): FinanceImport => ({
  id: `fim_${body.documentId}`,
  administrationId: HOLD,
  kind: body.kind as FinanceImport['kind'],
  target: (body.target as FinanceImport['target']) ?? 'books',
  status: 'previewed',
  documentId: body.documentId,
  preview: {
    from: '2026-01-01',
    to: '2026-12-31',
    counts: {
      accounts: 1,
      accountsNew: 0,
      entries: 1,
      lines: 2,
      openItems: 0,
      statements: 0,
      bankLines: 0,
      bankLinesNew: 0,
      payrollRuns: 0,
    },
    totals: { debit: 1000, credit: 1000 },
    problems: [],
  },
  progress: { done: 0, total: 0 },
  error: null,
  summary: null,
  createdAt: '2026-12-02T10:00:00.000Z',
  finishedAt: null,
});

describe('ImportTab upload ordering and live controls', () => {
  it('previews with the target chosen while the file was still uploading', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const previews: Array<{ documentId: string; kind: string; target?: string }> = [];
    const call = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === f.importsPreview.id) {
        const body = (input as { body: { documentId: string; kind: string; target?: string } }).body;
        previews.push(body);
        return { status: 201, body: { import: stubImport(body) }, requestId: 'req_preview' };
      }
      return call(ep, input, options);
    });

    renderApp(`/finance/import?kind=xaf&admin=${HOLD}`, services);
    const input = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('input[type="file"]');
      if (!el) throw new Error('missing file input');
      return el;
    });
    await user.upload(input, new File(['<auditfile/>'], 'audit.xaf', { type: 'text/xml' }));
    await waitFor(() => expect(uploads.pending.has('audit.xaf')).toBe(true));

    // Switch target while upload is still in flight.
    const refBtn = document.querySelector<HTMLButtonElement>('[data-target="reference"]');
    expect(refBtn).toBeTruthy();
    await user.click(refBtn as HTMLButtonElement);

    uploads.pending.get('audit.xaf')?.resolve('fdc_audit_1');
    await waitFor(() => expect(previews).toHaveLength(1));
    expect(previews[0]).toMatchObject({ documentId: 'fdc_audit_1', kind: 'xaf', target: 'reference' });
  });

  it('ignores an earlier dropped file that finishes uploading after a newer drop', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    const previews: Array<{ documentId: string; kind: string; target?: string }> = [];
    const call = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === f.importsPreview.id) {
        const body = (input as { body: { documentId: string; kind: string; target?: string } }).body;
        previews.push(body);
        return { status: 201, body: { import: stubImport(body) }, requestId: 'req_preview' };
      }
      return call(ep, input, options);
    });

    renderApp(`/finance/import?kind=camt053&admin=${HOLD}`, services);
    const dropZone = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-finance-import] section[aria-label]');
      if (!el) throw new Error('missing drop zone');
      return el;
    });

    const first = new File(['<Document>1</Document>'], 'first.xml', { type: 'text/xml' });
    const second = new File(['<Document>2</Document>'], 'second.xml', { type: 'text/xml' });
    fireEvent.drop(dropZone, { dataTransfer: { files: [first] } });
    await waitFor(() => expect(uploads.pending.has('first.xml')).toBe(true));

    fireEvent.drop(dropZone, { dataTransfer: { files: [second] } });
    await waitFor(() => expect(uploads.pending.has('second.xml')).toBe(true));

    // Second file finishes first; first file finishes afterward and must be ignored.
    uploads.pending.get('second.xml')?.resolve('fdc_second');
    await waitFor(() => expect(previews).toHaveLength(1));
    expect(previews[0]?.documentId).toBe('fdc_second');

    uploads.pending.get('first.xml')?.resolve('fdc_first');
    await new Promise((r) => setTimeout(r, 20));
    expect(previews).toHaveLength(1);
    expect(dropZone.textContent).toContain('second.xml');
  });
});
