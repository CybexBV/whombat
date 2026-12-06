/**
 * Finance's payment groups and the owner's rules (docs/architecture/finance.md, “Payment groups and rules”): one answer
 * for a party's group, the rules and what they booked, *Undo*, and the missing invoices for the accountant. Owner only
 * (`financeRoute`); every write goes through the commit pipeline (`../booking/payment-groups.ts`,
 * `../booking/payment-rules.ts`).
 */
import { api } from '@whombat/core';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { toFinanceBankLine } from '../bank/views';
import { accountNamesOf, toFinanceBankRule } from '../booking/payment-facts';
import { financeBankAnswerGroup } from '../booking/payment-groups';
import {
  financeBankRuleAdd,
  financeBankRuleStop,
  financeBankRuleUndo,
  listRules,
  ruleBookings,
} from '../booking/payment-rules';
import { dayIn } from '../dates';
import { financeRoute } from '../module';
import { missingInvoices } from '../reports/missing-invoices';

const F = api.finance;

export const financePaymentRuleRoutes: RouteDef[] = [
  financeRoute(F.bankAnswerGroup, async (ctx) => {
    const out = await commitAs(ctx, financeBankAnswerGroup, {
      bankLineId: ctx.params.bankLineId,
      ...ctx.body,
    });
    const names = out.rule
      ? await accountNamesOf(ctx.services.db, [out.rule.adminId])
      : new Map<string, string>();
    return {
      done: out.done,
      refused: out.refused,
      rule: out.rule ? toFinanceBankRule(out.rule, names) : null,
    };
  }),

  financeRoute(F.bankRules, async ({ access, services, query }) => ({
    rules: await listRules(services.db, access.burrow.id, query.administrationId),
  })),

  financeRoute(F.bankRuleAdd, async (ctx) => {
    const row = await commitAs(ctx, financeBankRuleAdd, ctx.body);
    return toFinanceBankRule(row, await accountNamesOf(ctx.services.db, [row.adminId]));
  }),

  financeRoute(F.bankRuleStop, async (ctx) => {
    const row = await commitAs(ctx, financeBankRuleStop, { ruleId: ctx.params.ruleId });
    return toFinanceBankRule(row, await accountNamesOf(ctx.services.db, [row.adminId]));
  }),

  financeRoute(F.bankRuleBooked, async ({ access, services, query, protocolMinor }) => ({
    bookings: await ruleBookings(
      services.db,
      access.burrow.id,
      query,
      { today: dayIn(services.clock(), access.burrow.timeZone), timeZone: access.burrow.timeZone },
      protocolMinor,
    ),
  })),

  financeRoute(F.bankRuleUndo, async (ctx) => {
    const out = await commitAs(ctx, financeBankRuleUndo, {
      proposalId: ctx.params.proposalId,
      idempotencyKey: ctx.body.idempotencyKey,
    });
    return { bankLine: toFinanceBankLine(out.line, ctx.protocolMinor) };
  }),

  financeRoute(F.missingInvoices, async ({ access, services, query }) => ({
    invoices: await missingInvoices(
      services.db,
      access.burrow.id,
      query.administrationId,
      query.from,
      query.to,
      dayIn(services.clock(), access.burrow.timeZone),
    ),
  })),
];
