/**
 * Account roles a caller's minor or this runtime doesn't know (docs/architecture/finance.md):
 * - Inventory test: every route and assistant read whose contract carries `AccountRole` (found from the contract
 *   schemas rather than listed by hand) masks unknown roles to none and passes strict contract validation.
 * - VAT return and balances read by an app below release B's minor equal a current app's after B's roles are written.
 * - Chart saves keep a hidden role when sending none (also in closed months), refuse replacing it or changing that
 *   account's type (`role_hidden`), and still clear roles the caller can see.
 * - The assistant's accounts card keeps a hidden role, shows no role change, adds the note that the role stays, and
 *   refuses a type change up front.
 * Needs Postgres: accounts, entries, approvals and changes are Postgres rows exercised through routes, commands and
 * MCP tools.
 */
import { randomBytes } from 'node:crypto';
import { AccountRole, api, MCP_TOOLS, newId } from '@whombat/core';
import {
  FINANCE_AI_READING_MINOR,
  FINANCE_ANSWERS_MINOR,
  FINANCE_EENMANSZAAK_MINOR,
  FINANCE_FORMS_MINOR,
  FINANCE_ICP_MINOR,
  FINANCE_MINOR,
  FINANCE_VAT_FILED_MINOR,
} from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import {
  FINANCE_ROLES_SCHEMA,
  knownRelease,
  NewerAutomationsGate,
  recordRuntimeRelease,
  releaseSchema,
} from '../automations/release-gate';
import { decideApproval } from '../commands/approvals';
import { sendMessage } from '../commands/messages';
import {
  approvals,
  accounts as authAccounts,
  financeAccounts,
  financeAdminChanges,
  financeAdministrations,
  financeBankLines,
  financeBankStatements,
  financeDocuments,
  principals,
  runtimeReleases,
} from '../db/schema/index';
import { runApiHandler } from '../managed/dispatcher';
import { callTool } from '../mcp/server';
import { ROUTES } from '../routes/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { salesKit, taxedSale, untaxedSale } from '../test/finance-sales';
import { useTestServer } from '../test/harness';
import { agentTokenFor } from '../test/tokens';
import { financeCreateAdministration, financeSetEnabled } from './commands/settings';
import { ACCOUNT_ROLE_MINOR } from './roles';

/** An app from before release B: it knows none of B's roles. */
const PRE_B_MINOR = FINANCE_FORMS_MINOR - 1;

const t = useTestServer({ seed: true });
const db = () => t.services.db;
const { postSale } = salesKit(t, () => randomBytes(8).toString('hex'));
const BURROW = 'burrow-hq';
let ownerAccount: typeof authAccounts.$inferSelect;

/** Whether a Zod schema (or anything nested in it) carries `target` (`AccountRole`). */
function schemaCarries(schema: unknown, target: unknown, seen = new Set<unknown>()): boolean {
  if (!schema || typeof schema !== 'object' || seen.has(schema)) return false;
  if (schema === target) return true;
  seen.add(schema);
  const s = schema as { _zod?: { def?: Record<string, unknown> }; def?: Record<string, unknown> };
  const def = s._zod?.def ?? s.def;
  if (!def || typeof def.type !== 'string') return false;
  switch (def.type) {
    case 'object':
      return Object.values((def.shape as Record<string, unknown>) ?? {}).some((v) =>
        schemaCarries(v, target, seen),
      );
    case 'array':
      return schemaCarries(def.element, target, seen);
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'nonoptional':
    case 'readonly':
    case 'catch':
      return schemaCarries(def.innerType, target, seen);
    case 'pipe':
      return schemaCarries(def.in, target, seen) || schemaCarries(def.out, target, seen);
    case 'lazy':
      return schemaCarries((def.getter as (() => unknown) | undefined)?.(), target, seen);
    case 'union':
      return ((def.options as unknown[]) ?? []).some((v) => schemaCarries(v, target, seen));
    case 'intersection':
      return schemaCarries(def.left, target, seen) || schemaCarries(def.right, target, seen);
    case 'record':
      return schemaCarries(def.keyType, target, seen) || schemaCarries(def.valueType, target, seen);
    case 'tuple':
      return (
        ((def.items as unknown[]) ?? []).some((v) => schemaCarries(v, target, seen)) ||
        schemaCarries(def.rest, target, seen)
      );
    default:
      return false;
  }
}

const routeById = new Map(ROUTES.map((r) => [r.endpoint.id, r]));

async function apiCall(
  op: string,
  input: { params?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown },
  protocolMinor?: number,
) {
  const def = routeById.get(op);
  if (!def) throw new Error(`missing route ${op}`);
  const { body } = await runApiHandler(
    t.services,
    def,
    op,
    ownerAccount,
    {
      params: { burrow: BURROW, ...(input.params ?? {}) },
      query: input.query ?? {},
      body: input.body,
    },
    protocolMinor,
  );
  // biome-ignore lint/suspicious/noExplicitAny: endpoint response verified against contract by runApiHandler
  return body as any;
}

async function createBusiness(name: string, chart: 'nl_small_business' | 'empty' = 'nl_small_business') {
  const res = await t.commit(IDS.mara, financeCreateAdministration, {
    name,
    legalName: `${name} Voorbeeld B.V.`,
    legalForm: 'B.V.',
    country: 'NL',
    registrationId: null,
    vatId: null,
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
    formerNames: [],
    baseCurrency: 'EUR',
    fiscalYearStartMonth: 1,
    startDate: '2027-01-01',
    vatPeriod: 'quarter',
    officialFiler: 'accountant',
    officialFilerNote: null,
    chart,
  });
  if (res.status !== 'ok') throw new Error(`createBusiness failed: ${res.status}`);
  return res.result.id;
}

async function versionOf(adminId: string): Promise<number> {
  const [row] = await db()
    .select({ version: financeAdministrations.version })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, adminId));
  return row?.version ?? 0;
}

async function storedAccount(adminId: string, code: string) {
  const [row] = await db()
    .select()
    .from(financeAccounts)
    .where(and(eq(financeAccounts.adminId, adminId), eq(financeAccounts.code, code)));
  return row;
}

async function setRawRole(adminId: string, code: string, role: string | null) {
  await db()
    .update(financeAccounts)
    .set({ role })
    .where(and(eq(financeAccounts.adminId, adminId), eq(financeAccounts.code, code)));
}

async function postJournal(
  adminId: string,
  day: string,
  lines: {
    code: string;
    debit: number;
    credit: number;
    vatCode?: string | null;
    vatRate?: string | null;
    vatBase?: number | null;
  }[],
) {
  const rows = await db().select().from(financeAccounts).where(eq(financeAccounts.adminId, adminId));
  const idOf = (code: string) => {
    const id = rows.find((r) => r.code === code)?.id;
    if (!id) throw new Error(`unknown account ${code}`);
    return id;
  };
  const entryId = newId('financeEntry');
  await t.services.sql.begin(async (tx) => {
    const [{ next }] = (await tx`
      select coalesce(max(number), 0) + 1 as next from finance_entries where admin_id = ${adminId}
    `) as unknown as [{ next: number }];
    await tx`
      insert into finance_entries (id, burrow_id, admin_id, number, entry_date, kind, description, line_count, at)
      values (${entryId}, ${TEST_BURROW_ID}, ${adminId}, ${next}, ${day}, 'memorial', 'Test', ${lines.length}, now())
    `;
    for (const [i, l] of lines.entries()) {
      await tx`
        insert into finance_lines
          (id, burrow_id, entry_id, admin_id, line_no, account_id, debit, credit, description, vat_code, vat_rate, vat_base)
        values (${newId('financeLine')}, ${TEST_BURROW_ID}, ${entryId}, ${adminId}, ${i + 1},
          ${idOf(l.code)}, ${l.debit}, ${l.credit}, 'Test', ${l.vatCode ?? null}, ${l.vatRate ?? null}, ${l.vatBase ?? null})
      `;
    }
  });
}

async function ownerTurn(): Promise<AgentAuth> {
  const posted = await t.commit(IDS.mara, sendMessage, {
    conversationId: IDS.dmDusty,
    text: 'Check my accounts',
  });
  if (posted.status !== 'ok') throw new Error('post failed');
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
    trigger: 'dm',
    messageId: posted.result.id,
  });
  return { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
}

beforeAll(async () => {
  const [mara] = await db()
    .select({ accountId: principals.accountId })
    .from(principals)
    .where(eq(principals.id, IDS.mara));
  if (!mara?.accountId) throw new Error('owner principal missing');
  const [acc] = await db().select().from(authAccounts).where(eq(authAccounts.id, mara.accountId));
  if (!acc) throw new Error('owner account missing');
  ownerAccount = acc;
  await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
});

describe('inventory: every route and assistant read carrying AccountRole masks hidden roles', () => {
  it('discovers every route and assistant tool from the contract schemas and masks roles the caller doesn’t know', async () => {
    const endpointsWithRole = Object.values(api)
      .flatMap((group) => Object.values(group as Record<string, { id: string; response: unknown }>))
      .filter((ep) => schemaCarries(ep.response, AccountRole))
      .map((ep) => ep.id)
      .sort();
    const toolsWithRole = Object.entries(MCP_TOOLS)
      .filter(([, def]) => schemaCarries(def.output, AccountRole))
      .map(([name]) => name)
      .sort();

    // Every discovered route and tool has a check below; adding a new contract with AccountRole fails here until
    // it is masked and checked.
    const adminId = await createBusiness('InventoryBV');
    const emptyId = await createBusiness('InventoryEmptyBV', 'empty');
    await setRawRole(adminId, '1190', 'transit');
    // Also seed an equity account with a future role (`future_custom_role`) still hidden from this runtime and the assistant.
    const vSeed = await versionOf(adminId);
    await apiCall(
      'finance.accountsUpsert',
      {
        params: { administrationId: adminId },
        body: {
          expectedVersion: vSeed,
          accounts: [
            {
              code: '0560',
              name: 'Privé-opnamen',
              type: 'equity',
              rgsCode: null,
              defaultVatCode: null,
              role: null,
              activeFrom: null,
              activeUntil: null,
            },
            {
              code: '0580',
              name: 'Toekomstige rol',
              type: 'equity',
              rgsCode: null,
              defaultVatCode: null,
              role: null,
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
      },
      FINANCE_FORMS_MINOR,
    );
    await setRawRole(adminId, '0560', 'private_withdrawals');
    await setRawRole(adminId, '0580', 'future_custom_role');
    await db()
      .update(financeAdministrations)
      .set({ skippedRoles: ['vat_settlement', 'private_withdrawals', 'future_custom_role'] })
      .where(eq(financeAdministrations.id, adminId));
    await postJournal(adminId, '2027-01-15', [
      { code: '1190', debit: 10000, credit: 0 },
      { code: '1100', debit: 0, credit: 10000 },
    ]);
    await postJournal(adminId, '2027-01-16', [
      { code: '0560', debit: 5000, credit: 0 },
      { code: '0580', debit: 2000, credit: 0 },
      { code: '1100', debit: 0, credit: 7000 },
    ]);

    const routeChecks: Record<string, () => Promise<void>> = {
      'finance.accountsList': async () => {
        const current = await apiCall(
          'finance.accountsList',
          { params: { administrationId: adminId }, query: { limit: 200 } },
          PRE_B_MINOR,
        );
        expect(current.accounts.find((a: { code: string }) => a.code === '1190')?.role).toBeNull();
        expect(current.accounts.find((a: { code: string }) => a.code === '0560')?.role).toBeNull();
        expect(current.accounts.find((a: { code: string }) => a.code === '1100')?.role).toBe('bank');

        const answersMinor = await apiCall(
          'finance.accountsList',
          { params: { administrationId: adminId }, query: { limit: 200 } },
          FINANCE_ANSWERS_MINOR,
        );
        expect(answersMinor.accounts.find((a: { code: string }) => a.code === '0560')?.role).toBeNull();
        expect(answersMinor.accounts.find((a: { code: string }) => a.code === '0580')?.role).toBeNull();

        const ezMinor = await apiCall(
          'finance.accountsList',
          { params: { administrationId: adminId }, query: { limit: 200 } },
          FINANCE_EENMANSZAAK_MINOR,
        );
        expect(ezMinor.accounts.find((a: { code: string }) => a.code === '0560')?.role).toBe(
          'private_withdrawals',
        );
        expect(ezMinor.accounts.find((a: { code: string }) => a.code === '0580')?.role).toBeNull();

        const older = await apiCall(
          'finance.accountsList',
          { params: { administrationId: adminId }, query: { limit: 200 } },
          FINANCE_MINOR - 1,
        );
        expect(older.accounts.every((a: { role: string | null }) => a.role === null)).toBe(true);
      },
      'finance.accountsUpsert': async () => {
        const v = await versionOf(adminId);
        const current = await apiCall(
          'finance.accountsUpsert',
          {
            params: { administrationId: adminId },
            body: {
              expectedVersion: v,
              accounts: [
                {
                  code: '1190',
                  name: 'Kruisposten A',
                  type: 'asset',
                  rgsCode: null,
                  defaultVatCode: null,
                  role: null,
                  activeFrom: null,
                  activeUntil: null,
                },
              ],
            },
          },
          PRE_B_MINOR,
        );
        expect(current.accounts[0]?.role).toBeNull();
        expect((await storedAccount(adminId, '1190'))?.role).toBe('transit');

        const v2 = await versionOf(adminId);
        const older = await apiCall(
          'finance.accountsUpsert',
          {
            params: { administrationId: adminId },
            body: {
              expectedVersion: v2,
              accounts: [
                {
                  code: '1100',
                  name: 'Bank A',
                  type: 'asset',
                  rgsCode: null,
                  defaultVatCode: null,
                  role: null,
                  activeFrom: null,
                  activeUntil: null,
                },
              ],
            },
          },
          FINANCE_MINOR - 1,
        );
        expect(older.accounts[0]?.role).toBeNull();
        expect((await storedAccount(adminId, '1100'))?.role).toBe('bank');
      },
      'finance.accountsApplyTemplate': async () => {
        const v = await versionOf(emptyId);
        const older = await apiCall(
          'finance.accountsApplyTemplate',
          {
            params: { administrationId: emptyId },
            body: { expectedVersion: v, template: 'nl_small_business' },
          },
          FINANCE_MINOR - 1,
        );
        expect(older.accounts.length).toBeGreaterThan(0);
        expect(older.accounts.every((a: { role: string | null }) => a.role === null)).toBe(true);
        // Stored rows still have their real template roles.
        expect((await storedAccount(emptyId, '1100'))?.role).toBe('bank');
      },
      'finance.reportsLedger': async () => {
        const current = await apiCall(
          'finance.reportsLedger',
          {
            query: {
              administrationId: adminId,
              accountCode: '1190',
              from: '2027-01-01',
              to: '2027-03-31',
              limit: 50,
            },
          },
          PRE_B_MINOR,
        );
        expect(current.account.role).toBeNull();

        const older = await apiCall(
          'finance.reportsLedger',
          {
            query: {
              administrationId: adminId,
              accountCode: '1100',
              from: '2027-01-01',
              to: '2027-03-31',
              limit: 50,
            },
          },
          FINANCE_MINOR - 1,
        );
        expect(older.account.role).toBeNull();
      },
      'finance.administrationsList': async () => {
        const preB = await apiCall('finance.administrationsList', {}, PRE_B_MINOR);
        const preRow = preB.administrations.find((a: { id: string }) => a.id === adminId);
        expect(preRow?.skippedRoles).toBeUndefined();

        const b = await apiCall('finance.administrationsList', {}, FINANCE_FORMS_MINOR);
        const bRow = b.administrations.find((a: { id: string }) => a.id === adminId);
        expect(bRow?.skippedRoles).toEqual(['vat_settlement']);

        const ez = await apiCall('finance.administrationsList', {}, FINANCE_EENMANSZAAK_MINOR);
        const ezRow = ez.administrations.find((a: { id: string }) => a.id === adminId);
        expect(ezRow?.skippedRoles).toEqual(['vat_settlement', 'private_withdrawals']);
      },
      'finance.administrationsGet': async () => {
        const preB = await apiCall(
          'finance.administrationsGet',
          { params: { administrationId: adminId } },
          PRE_B_MINOR,
        );
        expect(preB.administration.skippedRoles).toBeUndefined();

        const b = await apiCall(
          'finance.administrationsGet',
          { params: { administrationId: adminId } },
          FINANCE_FORMS_MINOR,
        );
        expect(b.administration.skippedRoles).toEqual(['vat_settlement']);
      },
      'finance.administrationsCreate': async () => {
        const preB = await apiCall(
          'finance.administrationsCreate',
          {
            body: {
              name: 'InvCreatePreB',
              legalName: 'InvCreatePreB B.V.',
              legalForm: 'B.V.',
              country: 'NL',
              registrationId: null,
              vatId: null,
              vatTaxNumber: null,
              tradeNames: [],
              addresses: [],
              formerNames: [],
              baseCurrency: 'EUR',
              fiscalYearStartMonth: 1,
              startDate: '2027-01-01',
              vatPeriod: 'quarter',
              officialFiler: 'accountant',
              officialFilerNote: null,
              chart: 'empty',
            },
          },
          PRE_B_MINOR,
        );
        expect(preB.administration.skippedRoles).toBeUndefined();

        const b = await apiCall(
          'finance.administrationsCreate',
          {
            body: {
              name: 'InvCreateB',
              legalName: 'InvCreateB B.V.',
              legalForm: 'B.V.',
              formKind: 'bv',
              vatFiling: 'returns',
              country: 'NL',
              registrationId: null,
              vatId: null,
              vatTaxNumber: null,
              tradeNames: [],
              addresses: [],
              formerNames: [],
              baseCurrency: 'EUR',
              fiscalYearStartMonth: 1,
              startDate: '2027-01-01',
              vatPeriod: 'quarter',
              officialFiler: 'accountant',
              officialFilerNote: null,
              chart: 'empty',
            },
          },
          FINANCE_FORMS_MINOR,
        );
        expect(b.administration.skippedRoles).toEqual([]);
      },
      'finance.administrationsUpdate': async () => {
        const v1 = await versionOf(adminId);
        const preB = await apiCall(
          'finance.administrationsUpdate',
          {
            params: { administrationId: adminId },
            body: { expectedVersion: v1, changes: { registrationId: '11223344' } },
          },
          PRE_B_MINOR,
        );
        expect(preB.administration.skippedRoles).toBeUndefined();

        const v2 = await versionOf(adminId);
        const b = await apiCall(
          'finance.administrationsUpdate',
          {
            params: { administrationId: adminId },
            body: { expectedVersion: v2, changes: { registrationId: '11223345' } },
          },
          FINANCE_FORMS_MINOR,
        );
        expect(b.administration.skippedRoles).toEqual(['vat_settlement']);
      },
      'finance.aiReadingSet': async () => {
        const v1 = await versionOf(adminId);
        const preB = await apiCall(
          'finance.aiReadingSet',
          {
            params: { administrationId: adminId },
            body: { expectedVersion: v1, enabled: false, provider: null, model: null },
          },
          PRE_B_MINOR,
        );
        expect(preB.administration.skippedRoles).toBeUndefined();

        const v2 = await versionOf(adminId);
        const current = await apiCall(
          'finance.aiReadingSet',
          {
            params: { administrationId: adminId },
            body: { expectedVersion: v2, enabled: false, provider: null, model: null },
          },
          FINANCE_AI_READING_MINOR,
        );
        expect(current.administration.skippedRoles).toEqual(['vat_settlement', 'private_withdrawals']);
      },
      'finance.korEnd': async () => {
        // Two businesses on KOR whose second sale takes 2026 turnover past €20,000: one ended by an app before
        // release B, one by today's app.
        const korBusiness = async (name: string) => {
          const res = await t.commit(IDS.mara, financeCreateAdministration, {
            name,
            legalName: `${name} Voorbeeld`,
            legalForm: 'Eenmanszaak',
            formKind: 'eenmanszaak',
            country: 'NL',
            registrationId: null,
            vatId: null,
            vatTaxNumber: null,
            tradeNames: [],
            addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
            formerNames: [],
            baseCurrency: 'EUR',
            fiscalYearStartMonth: 1,
            startDate: '2025-01-01',
            vatPeriod: 'quarter',
            vatFiling: 'kor',
            vatSchemes: [{ startsOn: '2025-01-01', endsOn: null, scheme: 'kor' }],
            officialFiler: 'accountant',
            officialFilerNote: null,
            chart: 'nl_small_business',
          });
          if (res.status !== 'ok') throw new Error(`korBusiness failed: ${res.status}`);
          const id = res.result.id;
          await postSale(id, '2026-02-01', untaxedSale(1_990_000));
          await postSale(id, '2026-03-02', taxedSale(20_000));
          return id;
        };
        const endKor = async (id: string, minor: number) =>
          apiCall(
            'finance.korEnd',
            {
              params: { administrationId: id },
              body: { expectedVersion: await versionOf(id), crossingDay: '2026-03-02' },
            },
            minor,
          );

        const preB = await endKor(await korBusiness('InvKorEndPreB'), PRE_B_MINOR);
        expect(preB.administration.skippedRoles).toBeUndefined();

        const currentId = await korBusiness('InvKorEnd');
        const current = await endKor(currentId, FINANCE_ICP_MINOR);
        const read = await apiCall(
          'finance.administrationsGet',
          { params: { administrationId: currentId } },
          FINANCE_ICP_MINOR,
        );
        expect(current.administration.skippedRoles).toEqual(read.administration.skippedRoles);
        expect(current.administration.vatSchemes.at(-1)).toEqual({
          startsOn: '2026-03-02',
          endsOn: null,
          scheme: 'standard',
        });
      },
      'finance.bankAnswers': async () => {
        // Seed a bank account + line on `adminId` and remove `vat_settlement` role so VAT's `missingRole` is checked.
        const vatAcc = await storedAccount(adminId, '1540');
        if (vatAcc) {
          await db().update(financeAccounts).set({ role: null }).where(eq(financeAccounts.id, vatAcc.id));
        }
        const bankAcc = await apiCall(
          'finance.bankAccountsUpsert',
          {
            params: { administrationId: adminId },
            body: {
              iban: 'NL42INGB0001234567',
              name: 'Inventory Bank',
              currency: 'EUR',
              accountCode: '1100',
            },
          },
          FINANCE_ANSWERS_MINOR,
        );
        const now = new Date();
        const docId = newId('financeDocument');
        const sha = randomBytes(32).toString('hex');
        await db()
          .insert(financeDocuments)
          .values({
            id: docId,
            burrowId: TEST_BURROW_ID,
            sha256: sha,
            size: 16,
            mediaType: 'application/xml',
            originalName: 'inv-roles-stmt.xml',
            path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
            firstSource: 'upload',
            receivedAt: now,
            createdAt: now,
            updatedAt: now,
          });
        const stmtId = newId('financeStatement');
        await db().insert(financeBankStatements).values({
          id: stmtId,
          burrowId: TEST_BURROW_ID,
          adminId,
          bankAccountId: bankAcc.bankAccount.id,
          documentId: docId,
          statementRef: 'INV-ROLES-1',
          fromDate: '2027-02-01',
          toDate: '2027-02-01',
          openingBalance: 50_000,
          closingBalance: 40_000,
          currency: 'EUR',
          createdAt: now,
        });
        const lineId = newId('financeBankLine');
        await db()
          .insert(financeBankLines)
          .values({
            id: lineId,
            burrowId: TEST_BURROW_ID,
            adminId,
            bankAccountId: bankAcc.bankAccount.id,
            statementId: stmtId,
            bookingDate: '2027-02-01',
            valueDate: '2027-02-01',
            amount: -10_000,
            currency: 'EUR',
            counterpartyName: 'Belastingdienst',
            counterpartyIban: 'NL04RABO0200112244',
            description: 'OB Q4',
            endToEndId: null,
            lineHash: randomBytes(16).toString('hex'),
            status: 'new',
            createdAt: now,
            updatedAt: now,
            waitingSince: now,
          });

        const preB = await apiCall('finance.bankAnswers', { params: { bankLineId: lineId } }, PRE_B_MINOR);
        const vatPreB = preB.choices.find((c: { answer: string }) => c.answer === 'vat');
        expect(vatPreB?.missingRole).toBeNull();

        const current = await apiCall(
          'finance.bankAnswers',
          { params: { bankLineId: lineId } },
          FINANCE_ANSWERS_MINOR,
        );
        const vatCurrent = current.choices.find((c: { answer: string }) => c.answer === 'vat');
        expect(vatCurrent?.missingRole).toBe('vat_settlement');

        if (vatAcc) {
          await db()
            .update(financeAccounts)
            .set({ role: 'vat_settlement' })
            .where(eq(financeAccounts.id, vatAcc.id));
        }
      },
      'finance.reportsAccountant': async () => {
        // Eenmanszaak with a balance on 0700 carrying a hidden future role (`private_withdrawals`).
        const ezId = await createBusiness('InventoryEz', 'nl_small_business');
        const ezV = await versionOf(ezId);
        await apiCall(
          'finance.administrationsUpdate',
          {
            params: { administrationId: ezId },
            body: { expectedVersion: ezV, changes: { formKind: 'eenmanszaak' } },
          },
          FINANCE_ANSWERS_MINOR,
        );
        const ezV2 = await versionOf(ezId);
        await apiCall(
          'finance.accountsUpsert',
          {
            params: { administrationId: ezId },
            body: {
              expectedVersion: ezV2,
              accounts: [
                {
                  code: '0700',
                  name: 'Rekening-courant',
                  type: 'asset',
                  rgsCode: null,
                  defaultVatCode: null,
                  role: null,
                  activeFrom: null,
                  activeUntil: null,
                },
              ],
            },
          },
          FINANCE_ANSWERS_MINOR,
        );
        await setRawRole(ezId, '0700', 'private_withdrawals');
        await postJournal(ezId, '2027-02-05', [
          { code: '0700', debit: 12_500, credit: 0 },
          { code: '1100', debit: 0, credit: 12_500 },
        ]);
        const current = await apiCall(
          'finance.reportsAccountant',
          { query: { administrationId: ezId, from: '2027-01-01', to: '2027-03-31' } },
          FINANCE_ANSWERS_MINOR,
        );
        const left = current.items.find(
          (i: { kind: string; accountCode?: string }) =>
            i.kind === 'left_behind_balance' && i.accountCode === '0700',
        );
        expect(left).toBeDefined();
        expect(left?.role).toBeNull();
      },
      'finance.vatFiling': async () => {
        // A route from its own minor on: every role a settlement can ask for is known from before it, so no caller
        // of the route has one to hide, and the role it asks for is named as it is.
        for (const role of ['vat_settlement', 'suspense', 'rounding']) {
          expect(ACCOUNT_ROLE_MINOR[role], role).not.toBeNull();
          expect(ACCOUNT_ROLE_MINOR[role] ?? Number.POSITIVE_INFINITY, role).toBeLessThanOrEqual(
            FINANCE_VAT_FILED_MINOR,
          );
        }
        const created = await apiCall(
          'finance.administrationsCreate',
          {
            body: {
              name: 'InventoryVatFiled',
              legalName: 'InventoryVatFiled B.V.',
              legalForm: 'B.V.',
              formKind: 'bv',
              vatFiling: 'returns',
              country: 'NL',
              registrationId: null,
              vatId: null,
              vatTaxNumber: null,
              tradeNames: [],
              addresses: [],
              formerNames: [],
              baseCurrency: 'EUR',
              fiscalYearStartMonth: 1,
              startDate: '2025-01-01',
              vatPeriod: 'quarter',
              officialFiler: 'accountant',
              officialFilerNote: null,
              chart: 'nl_small_business',
            },
          },
          FINANCE_VAT_FILED_MINOR,
        );
        const filedId = created.administration.id as string;
        await postJournal(filedId, '2025-02-10', [
          { code: '1300', debit: 12_100, credit: 0 },
          { code: '8000', debit: 0, credit: 10_000, vatCode: 'nl_high', vatRate: '21', vatBase: 10_000 },
          { code: '1500', debit: 0, credit: 2_100, vatCode: 'nl_high', vatRate: '21', vatBase: 10_000 },
        ]);
        await db()
          .update(financeAccounts)
          .set({ role: null })
          .where(and(eq(financeAccounts.adminId, filedId), eq(financeAccounts.role, 'vat_settlement')));
        const view = await apiCall(
          'finance.vatFiling',
          { query: { administrationId: filedId, period: '2025-Q1' } },
          FINANCE_VAT_FILED_MINOR,
        );
        expect(view.blocks).toContainEqual({ kind: 'role', role: 'vat_settlement' });
        expect(view.preview).toEqual({ kind: 'missing', role: 'vat_settlement' });
      },
      'finance.todo': async () => {
        const preB = await apiCall('finance.todo', { query: { limit: 20 } }, PRE_B_MINOR);
        expect(preB.strips).toBeUndefined();

        const b = await apiCall('finance.todo', { query: { limit: 20 } }, FINANCE_FORMS_MINOR);
        expect(Array.isArray(b.strips)).toBe(true);
      },
    };

    const auth = await ownerTurn();
    const toolChecks: Record<string, () => Promise<void>> = {
      finance_overview: async () => {
        const res = await callTool(t.services, auth, 'finance_overview', { administrationId: adminId });
        expect(res.isError, JSON.stringify(res)).not.toBe(true);
        // biome-ignore lint/suspicious/noExplicitAny: verified against MCP output schema by callTool
        const out = res.structuredContent as any;
        expect(out.administration.accounts.find((a: { code: string }) => a.code === '0580')?.role).toBeNull();
        expect(out.administration.accounts.find((a: { code: string }) => a.code === '0560')?.role).toBe(
          'private_withdrawals',
        );
        expect(out.administration.accounts.find((a: { code: string }) => a.code === '1190')?.role).toBe(
          'transit',
        );
        expect(out.administration.accounts.find((a: { code: string }) => a.code === '1100')?.role).toBe(
          'bank',
        );
      },
      finance_report: async () => {
        const res = await callTool(t.services, auth, 'finance_report', {
          administrationId: adminId,
          report: 'ledger',
          accountCode: '0580',
          from: '2027-01-01',
          to: '2027-03-31',
        });
        expect(res.isError, JSON.stringify(res)).not.toBe(true);
        // biome-ignore lint/suspicious/noExplicitAny: verified against MCP output schema by callTool
        const out = res.structuredContent as any;
        expect(out.ledger.account.role).toBeNull();
      },
    };

    expect(endpointsWithRole).toEqual(Object.keys(routeChecks).sort());
    expect(toolsWithRole).toEqual(Object.keys(toolChecks).sort());

    for (const id of endpointsWithRole) {
      const check = routeChecks[id];
      if (!check) throw new Error(`missing check for ${id}`);
      await check();
    }
    for (const name of toolsWithRole) {
      const check = toolChecks[name];
      if (!check) throw new Error(`missing check for ${name}`);
      await check();
    }
  });
});

describe('VAT return and balances equality across minors after new roles are written', () => {
  it('gives an older app the exact same VAT return and balances as a current app', async () => {
    const adminId = await createBusiness('ReportsParityBV');
    // Add equity accounts for private_withdrawals and private_deposits.
    const v = await versionOf(adminId);
    await apiCall('finance.accountsUpsert', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: v,
        accounts: [
          {
            code: '0560',
            name: 'Privé-opnamen',
            type: 'equity',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
          {
            code: '0570',
            name: 'Privé-stortingen',
            type: 'equity',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    const rows = await db().select().from(financeAccounts).where(eq(financeAccounts.adminId, adminId));
    const codeOf = (role: string) => rows.find((r) => r.role === role)?.code as string;

    // Post Q1 entries: sale, purchase, EU reverse-charge purchase, plus movements on all 5 future-role accounts.
    await postJournal(adminId, '2027-01-10', [
      { code: codeOf('receivables'), debit: 121000, credit: 0 },
      { code: '8000', debit: 0, credit: 100000, vatCode: 'nl_high', vatRate: '21', vatBase: 100000 },
      {
        code: codeOf('vat_payable'),
        debit: 0,
        credit: 21000,
        vatCode: 'nl_high',
        vatRate: '21',
        vatBase: 100000,
      },
    ]);
    await postJournal(adminId, '2027-01-15', [
      { code: '4200', debit: 50000, credit: 0, vatCode: 'nl_high', vatRate: '21', vatBase: 50000 },
      {
        code: codeOf('vat_receivable'),
        debit: 10500,
        credit: 0,
        vatCode: 'nl_high',
        vatRate: '21',
        vatBase: 50000,
      },
      { code: codeOf('payables'), debit: 0, credit: 60500 },
    ]);
    await postJournal(adminId, '2027-01-20', [
      { code: '4500', debit: 20000, credit: 0, vatCode: 'eu_services', vatRate: '21', vatBase: 20000 },
      {
        code: codeOf('vat_receivable'),
        debit: 4200,
        credit: 0,
        vatCode: 'eu_services',
        vatRate: '21',
        vatBase: 20000,
      },
      {
        code: codeOf('vat_reverse_charge'),
        debit: 0,
        credit: 4200,
        vatCode: 'eu_services',
        vatRate: '21',
        vatBase: 20000,
      },
      { code: codeOf('payables'), debit: 0, credit: 20000 },
    ]);
    await postJournal(adminId, '2027-02-01', [
      { code: '1190', debit: 30000, credit: 0 },
      { code: '1540', debit: 10000, credit: 0 },
      { code: '1800', debit: 15000, credit: 0 },
      { code: '0560', debit: 5000, credit: 0 },
      { code: '0570', debit: 0, credit: 2000 },
      { code: '1100', debit: 0, credit: 58000 },
    ]);

    const vatBefore = await apiCall(
      'finance.reportsVat',
      { query: { administrationId: adminId, period: '2027-Q1' } },
      PRE_B_MINOR,
    );
    const tbBefore = await apiCall(
      'finance.reportsTrialBalance',
      { query: { administrationId: adminId, from: '2027-01-01', to: '2027-03-31' } },
      PRE_B_MINOR,
    );

    // Write release B's five new roles straight into the rows.
    await setRawRole(adminId, '1190', 'transit');
    await setRawRole(adminId, '1540', 'vat_settlement');
    await setRawRole(adminId, '1800', 'vpb_payable');
    await setRawRole(adminId, '0560', 'private_withdrawals');
    await setRawRole(adminId, '0570', 'private_deposits');

    const vatCurrent = await apiCall(
      'finance.reportsVat',
      { query: { administrationId: adminId, period: '2027-Q1' } },
      PRE_B_MINOR,
    );
    const vatOlder = await apiCall(
      'finance.reportsVat',
      { query: { administrationId: adminId, period: '2027-Q1' } },
      FINANCE_MINOR,
    );
    const tbCurrent = await apiCall(
      'finance.reportsTrialBalance',
      { query: { administrationId: adminId, from: '2027-01-01', to: '2027-03-31' } },
      PRE_B_MINOR,
    );
    const tbOlder = await apiCall(
      'finance.reportsTrialBalance',
      { query: { administrationId: adminId, from: '2027-01-01', to: '2027-03-31' } },
      FINANCE_MINOR,
    );

    expect(vatOlder).toEqual(vatCurrent);
    expect(vatCurrent).toEqual(vatBefore);
    expect(tbOlder).toEqual(tbCurrent);
    expect(tbCurrent).toEqual(tbBefore);

    const ledgerCurrent = await apiCall(
      'finance.reportsLedger',
      {
        query: {
          administrationId: adminId,
          accountCode: '1190',
          from: '2027-01-01',
          to: '2027-03-31',
          limit: 50,
        },
      },
      PRE_B_MINOR,
    );
    const ledgerOlder = await apiCall(
      'finance.reportsLedger',
      {
        query: {
          administrationId: adminId,
          accountCode: '1190',
          from: '2027-01-01',
          to: '2027-03-31',
          limit: 50,
        },
      },
      FINANCE_MINOR,
    );
    expect(ledgerOlder).toEqual(ledgerCurrent);
    expect(ledgerOlder.account.role).toBeNull();
    expect(ledgerOlder.rows.at(-1)?.balance).toBe(30000);
  });
});

describe('chart saves and the assistant accounts card on hidden roles', () => {
  it('keeps hidden roles on none, refuses replacement or type change, and clears visible roles', async () => {
    const adminId = await createBusiness('SaveRulesBV');
    await setRawRole(adminId, '1190', 'transit');
    await setRawRole(adminId, '1540', 'vat_settlement');
    await postJournal(adminId, '2027-01-15', [
      { code: '1190', debit: 10000, credit: 0 },
      { code: '1100', debit: 0, credit: 10000 },
    ]);
    // Close January: renaming 1190 (sending role: null) must still succeed because its hidden role does not change.
    await apiCall('finance.periodsClose', {
      params: { administrationId: adminId, period: '2027-01' },
    });

    const v1 = await versionOf(adminId);
    const renamed = await apiCall(
      'finance.accountsUpsert',
      {
        params: { administrationId: adminId },
        body: {
          expectedVersion: v1,
          accounts: [
            {
              code: '1190',
              name: 'Kruisposten renamed',
              type: 'asset',
              rgsCode: null,
              defaultVatCode: null,
              role: null,
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
      },
      PRE_B_MINOR,
    );
    expect(renamed.accounts[0]?.name).toBe('Kruisposten renamed');
    expect(renamed.accounts[0]?.role).toBeNull();
    expect((await storedAccount(adminId, '1190'))?.role).toBe('transit');
    const [change] = await db()
      .select()
      .from(financeAdminChanges)
      .where(
        and(
          eq(financeAdminChanges.adminId, adminId),
          eq(financeAdminChanges.version, renamed.administrationVersion),
        ),
      );
    expect(change?.changed).toEqual({
      'accounts.1190': {
        from: { name: 'Kruisposten' },
        to: { name: 'Kruisposten renamed' },
      },
    });

    // Replacing a hidden role with another role is refused with role_hidden.
    const v2 = await versionOf(adminId);
    await expect(
      apiCall(
        'finance.accountsUpsert',
        {
          params: { administrationId: adminId },
          body: {
            expectedVersion: v2,
            accounts: [
              {
                code: '1540',
                name: 'Afdracht btw',
                type: 'liability',
                rgsCode: null,
                defaultVatCode: null,
                role: 'bank_costs',
                activeFrom: null,
                activeUntil: null,
              },
            ],
          },
        },
        PRE_B_MINOR,
      ),
    ).rejects.toMatchObject({
      code: 'conflict',
      extra: { details: { code: 'role_hidden', accountCode: '1540', field: 'role' } },
    });
    expect((await storedAccount(adminId, '1540'))?.role).toBe('vat_settlement');

    // Changing the type of an unbooked account with a hidden role is refused with role_hidden.
    await expect(
      apiCall(
        'finance.accountsUpsert',
        {
          params: { administrationId: adminId },
          body: {
            expectedVersion: v2,
            accounts: [
              {
                code: '1540',
                name: 'Afdracht btw',
                type: 'expense',
                rgsCode: null,
                defaultVatCode: null,
                role: null,
                activeFrom: null,
                activeUntil: null,
              },
            ],
          },
        },
        PRE_B_MINOR,
      ),
    ).rejects.toMatchObject({
      code: 'conflict',
      extra: { details: { code: 'role_hidden', accountCode: '1540', field: 'type' } },
    });
    expect((await storedAccount(adminId, '1540'))?.type).toBe('liability');
    expect((await storedAccount(adminId, '1540'))?.role).toBe('vat_settlement');

    // A role the saving app's minor can't see is kept; a caller that can see it clears it as today.
    const suspenseRow = (
      await db().select().from(financeAccounts).where(eq(financeAccounts.adminId, adminId))
    ).find((a) => a.role === 'suspense');
    if (!suspenseRow) throw new Error('suspense account missing');
    const v3 = await versionOf(adminId);
    await apiCall(
      'finance.accountsUpsert',
      {
        params: { administrationId: adminId },
        body: {
          expectedVersion: v3,
          accounts: [
            {
              code: suspenseRow.code,
              name: 'Suspense older',
              type: suspenseRow.type,
              rgsCode: null,
              defaultVatCode: null,
              role: null,
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
      },
      FINANCE_MINOR - 1,
    );
    expect((await storedAccount(adminId, suspenseRow.code))?.role).toBe('suspense');

    const v4 = await versionOf(adminId);
    await apiCall(
      'finance.accountsUpsert',
      {
        params: { administrationId: adminId },
        body: {
          expectedVersion: v4,
          accounts: [
            {
              code: suspenseRow.code,
              name: 'Suspense cleared',
              type: suspenseRow.type,
              rgsCode: null,
              defaultVatCode: null,
              role: null,
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
      },
      FINANCE_MINOR,
    );
    expect((await storedAccount(adminId, suspenseRow.code))?.role).toBeNull();
  });

  it('assistant accounts card shows no role change, adds the role-stays note, preserves the role on approval, and refuses type changes', async () => {
    const adminId = await createBusiness('AssistantCardBV');
    const v0 = await versionOf(adminId);
    await apiCall(
      'finance.accountsUpsert',
      {
        params: { administrationId: adminId },
        body: {
          expectedVersion: v0,
          accounts: [
            {
              code: '0560',
              name: 'Privé-opnamen',
              type: 'equity',
              rgsCode: null,
              defaultVatCode: null,
              role: null,
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
      },
      FINANCE_FORMS_MINOR,
    );
    await setRawRole(adminId, '0560', 'future_custom_role');
    const auth = await ownerTurn();

    // Renaming 0560 through finance_settings (tools.ts sends role: null via AccountRole.nullable().catch(null)):
    const v = await versionOf(adminId);
    const asked = await callTool(t.services, auth, 'finance_settings', {
      setting: {
        change: 'upsert_accounts',
        administrationId: adminId,
        expectedVersion: v,
        accounts: [{ code: '0560', name: 'Privé-opnamen via Dusty', type: 'equity' }],
      },
    });
    expect(asked.isError, JSON.stringify(asked)).not.toBe(true);
    // biome-ignore lint/suspicious/noExplicitAny: verified against MCP output schema
    const body = asked.structuredContent as any;
    expect(body.status).toBe('pending_approval');

    const [card] = await db().select().from(approvals).where(eq(approvals.id, body.approvalId));
    if (!card) throw new Error('approval card missing');
    const lines = card.whatHappens ?? [];
    // Shows the rename, never shows a role change arrow, and notes that the role stays.
    expect(lines.some((l) => l.includes('0560') && l.includes('Privé-opnamen via Dusty'))).toBe(true);
    expect(lines.some((l) => /role.*→/i.test(l))).toBe(false);
    expect(lines.some((l) => l.includes('0560') && /role stays/i.test(l))).toBe(true);

    // Owner approves the card: rename saves and the unknown future role stays in Postgres.
    const approved = await t.commit(IDS.mara, decideApproval, { number: card.number, decision: 'approve' });
    expect(approved.status).toBe('ok');
    await t.services.background.settle();
    const after = await storedAccount(adminId, '0560');
    expect(after?.name).toBe('Privé-opnamen via Dusty');
    expect(after?.role).toBe('future_custom_role');

    // Trying to change the type of an account with a hidden role is refused up front without creating a card.
    const v2 = await versionOf(adminId);
    const refused = await callTool(t.services, auth, 'finance_settings', {
      setting: {
        change: 'upsert_accounts',
        administrationId: adminId,
        expectedVersion: v2,
        accounts: [{ code: '0560', name: 'Privé-opnamen via Dusty', type: 'expense' }],
      },
    });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toMatchObject({
      error: {
        code: 'conflict',
        details: { code: 'role_hidden', accountCode: '0560', field: 'type' },
      },
    });
  });
});

describe('the release gate marker for release B roles', () => {
  it('reads FINANCE_ROLES_SCHEMA from runtime_releases', async () => {
    const prev = 'whombat-20261202.1';
    const b0 = 'whombat-20261203.1';
    const b = 'whombat-20261204.1';
    // A release before B0 recorded migration 0074.
    await db()
      .insert(runtimeReleases)
      .values({
        releaseId: prev,
        version: '0.1.0',
        schema: '0074_finance_draft_origin',
        firstStartedAt: new Date('2026-12-02T06:00:00Z'),
      })
      .onConflictDoNothing();
    // B0 records itself with the current build's newest migration: the marker or one after it, as later releases add
    // migrations of their own.
    await recordRuntimeRelease(db(), { WHOMBAT_RELEASE_ID: b0 }, new Date('2026-12-03T06:00:00Z'));
    const recorded = await releaseSchema(db(), b0);
    expect(recorded !== null && recorded >= FINANCE_ROLES_SCHEMA).toBe(true);

    const gateFor = (from: string) => {
      const g = new NewerAutomationsGate(
        { NODE_ENV: 'production', WHOMBAT_RELEASE_ID: b },
        (id) => knownRelease(db(), id),
        (id) => releaseSchema(db(), id),
      );
      g.follow(() => ({
        state: 'Healthy',
        current: b,
        candidate: null,
        lastCheckedAt: null,
        deferredReason: null,
        failure: null,
        lastUpdate: { release: b, from, at: '2026-12-04T06:00:00Z' },
      }));
      return g;
    };

    expect(await gateFor(prev).financeRolesReady()).toBe(false);
    expect(await gateFor(b0).financeRolesReady()).toBe(true);
  });
});
