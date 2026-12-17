import { describe, expect, it } from 'vitest';
import {
  buildDigipoortAanleverRequest,
  buildDigipoortAanleverResponse,
  buildDigipoortStatussenResponse,
  buildHostileXxeXbrl,
  buildKvkIxbrlReportPackageZip,
  buildKvkIxbrlXhtml,
  buildObReturnXbrl,
  SYNTHETIC_ENTITIES,
} from '../fixtures';
import { readAccountantFile } from './index';
import type { AccountantRead } from './types';

function factByKey(read: AccountantRead, key: string) {
  return read.facts.find((f) => f.key === key);
}

describe('KvK Inline XBRL reader', () => {
  it('reads standalone iXBRL XHTML with scale, sign, ixt formats, dates and prior year', async () => {
    const read = await readAccountantFile({
      name: 'jaarrekening-2025.xhtml',
      bytes: buildKvkIxbrlXhtml(),
      mediaType: 'application/xhtml+xml',
    });
    expect(read).toMatchObject({
      kind: 'annual_accounts',
      topic: 'annual_accounts',
      role: 'main',
      readSource: 'ixbrl',
      sure: true,
      period: { from: '2025-01-01', to: '2025-12-31' },
      fiscalYear: 2025,
      pages: null,
      problems: [],
    });
    expect(read.identifiers.kvks).toEqual([SYNTHETIC_ENTITIES.vastgoed.kvk]);
    expect(read.identifiers.names).toEqual([SYNTHETIC_ENTITIES.vastgoed.name]);
    // 412,5 × 10^3 EUR = 412,500 EUR = 41,250,000 cents.
    expect(factByKey(read, 'annual.assets')).toEqual({
      key: 'annual.assets',
      value: { type: 'amount', amount: 41_250_000, currency: 'EUR' },
      evidence: { source: 'ixbrl', concept: 'Assets', context: 'c_cur_inst' },
    });
    expect(factByKey(read, 'annual.prev.assets')?.value).toEqual({
      type: 'amount',
      amount: 38_000_000,
      currency: 'EUR',
    });
    expect(factByKey(read, 'annual.equity')?.value).toEqual({
      type: 'amount',
      amount: 21_000_000,
      currency: 'EUR',
    });
    expect(factByKey(read, 'annual.prev.equity')?.value).toEqual({
      type: 'amount',
      amount: 19_000_000,
      currency: 'EUR',
    });
    // sign="-" on 12.450 EUR → -1,245,000 cents.
    expect(factByKey(read, 'annual.result_after_tax')?.value).toEqual({
      type: 'amount',
      amount: -1_245_000,
      currency: 'EUR',
    });
    expect(factByKey(read, 'annual.to')?.value).toEqual({ type: 'date', date: '2025-12-31' });
    expect(factByKey(read, 'annual.adopted_on')?.value).toEqual({ type: 'date', date: '2026-05-15' });
  });

  it('reads a KvK Inline XBRL report package ZIP from memory', async () => {
    const read = await readAccountantFile({
      name: 'kvk-jaarrekening-2025.zip',
      bytes: buildKvkIxbrlReportPackageZip(),
      mediaType: 'application/zip',
    });
    expect(read.kind).toBe('annual_accounts');
    expect(read.readSource).toBe('ixbrl');
    expect(read.sure).toBe(true);
    expect(factByKey(read, 'annual.assets')?.value).toEqual({
      type: 'amount',
      amount: 41_250_000,
      currency: 'EUR',
    });
  });

  it.each(['script', 'base', 'xml_base', 'event_handler', 'external_ref'] as const)(
    'refuses hostile iXBRL with %s: keeps entry-point kind, drops facts, sets readSource null and problem unsafe',
    async (hostile) => {
      const read = await readAccountantFile({
        name: `hostile-${hostile}.xhtml`,
        bytes: buildKvkIxbrlXhtml({ hostile }),
        mediaType: 'application/xhtml+xml',
      });
      expect(read).toMatchObject({
        kind: 'annual_accounts',
        topic: 'annual_accounts',
        role: 'main',
        readSource: null,
        sure: false,
        facts: [],
        pages: null,
      });
      expect(read.problems[0]?.code).toBe('unsafe');
    },
  );
});

describe('Digipoort XML reader', () => {
  it('reads aanleverResponse 500 (accepted) and 510 (refused), including SOAP envelopes', async () => {
    const accepted = await readAccountantFile({
      name: 'response-500.xml',
      bytes: buildDigipoortAanleverResponse({ statuscode: '500', soapWrapped: true }),
      mediaType: 'application/xml',
    });
    expect(accepted).toMatchObject({
      kind: 'submission_receipt',
      topic: 'vat',
      role: 'evidence',
      readSource: 'digipoort',
      sure: true,
      reference: 'DG-2026-00012345',
      stampedAt: '2026-10-15T14:32:10Z',
      submission: {
        status: 'accepted',
        code: '500',
        at: '2026-10-15T14:32:10Z',
        reference: 'DG-2026-00012345',
        answers: 'OB-2026-Q3-001',
        about: 'vat_return',
      },
    });
    expect(accepted.identifiers.vatNumbers).toEqual([SYNTHETIC_ENTITIES.holding.vat]);
    expect(factByKey(accepted, 'submission.status')?.value).toEqual({ type: 'text', text: 'accepted' });
    expect(factByKey(accepted, 'submission.status_code')?.value).toEqual({ type: 'text', text: '500' });

    const refused = await readAccountantFile({
      name: 'response-510.xml',
      bytes: buildDigipoortAanleverResponse({ statuscode: '510' }),
      mediaType: 'application/xml',
    });
    expect(refused.kind).toBe('submission_receipt');
    expect(refused.submission?.status).toBe('refused');
    expect(refused.submission?.code).toBe('510');
  });

  it('picks the latest StatusResultaat from getStatussenProcesResponse', async () => {
    const read = await readAccountantFile({
      name: 'statussen.xml',
      bytes: buildDigipoortStatussenResponse(),
      mediaType: 'application/xml',
    });
    expect(read).toMatchObject({
      kind: 'submission_receipt',
      role: 'evidence',
      readSource: 'digipoort',
      sure: true,
      reference: 'DG-2026-00054321',
      submission: {
        status: 'accepted',
        code: '500',
        at: '2026-04-10T09:01:05Z',
        reference: 'DG-2026-00054321',
      },
    });
    expect(read.identifiers.rsins).toEqual([SYNTHETIC_ENTITIES.holding.rsin]);
  });

  it('orders StatusResultaat times in UTC when they name their zone', async () => {
    const read = await readAccountantFile({
      name: 'statussen-zones.xml',
      bytes: buildDigipoortStatussenResponse({
        statuses: [
          { code: '500', at: '2026-04-10T10:30:00+02:00', description: 'Geaccepteerd' },
          { code: '510', at: '2026-04-10T09:00:00Z', description: 'Afgekeurd' },
        ],
      }),
      mediaType: 'application/xml',
    });
    // 10:30 in Amsterdam's summer time was 08:30 UTC: the refusal at 09:00 UTC came after it.
    expect(read.submission).toMatchObject({ status: 'refused', code: '510' });
  });

  it('unwraps aanleverRequest base64 berichtInhoud into the inner XBRL filing and rejects hostile inner XBRL', async () => {
    const inner = buildObReturnXbrl({ nt: 20, year: 2026 });
    const wrapped = buildDigipoortAanleverRequest(inner);
    const read = await readAccountantFile({
      name: 'aanlever-request.xml',
      bytes: wrapped,
      mediaType: 'application/xml',
    });
    expect(read).toMatchObject({
      kind: 'vat_return',
      topic: 'vat',
      role: 'main',
      readSource: 'xbrl',
      sure: true,
      period: { from: '2026-07-01', to: '2026-09-30' },
    });
    expect(factByKey(read, 'vat.1a.base')?.value).toEqual({
      type: 'amount',
      amount: 2_500_000,
      currency: 'EUR',
    });

    const hostileWrapped = buildDigipoortAanleverRequest(buildHostileXxeXbrl());
    const hostileRead = await readAccountantFile({
      name: 'aanlever-hostile.xml',
      bytes: hostileWrapped,
      mediaType: 'application/xml',
    });
    expect(hostileRead.readSource).toBeNull();
    expect(hostileRead.facts).toEqual([]);
    expect(hostileRead.problems).toContainEqual({ code: 'unsafe', at: 'doctype' });
  });
});
