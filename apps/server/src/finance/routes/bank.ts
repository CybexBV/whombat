/**
 * Finance's bank routes (docs/architecture/finance.md): statements, their lines and what is done with a line. The
 * statements and lines are the imports part's: they answer `not_built` until then. What the owner does with a line
 * (`bank.act`: set aside, bring back, ask for a draft) is booking's (`../commands/booking`).
 */
import { api } from '@whombat/core';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { toFinanceBankLine } from '../booking/bank-lines';
import { proposalView } from '../booking/proposals';
import { financeBankAct } from '../commands/booking';
import { financeNotBuilt, financeRoute } from '../module';

const F = api.finance;

export const financeBankRoutes: RouteDef[] = [
  financeNotBuilt(F.bankStatements),
  financeNotBuilt(F.bankLines),

  financeRoute(F.bankAct, async (ctx) => {
    const out = await commitAs(ctx, financeBankAct, { bankLineId: ctx.params.bankLineId, act: ctx.body });
    return {
      line: toFinanceBankLine(out.line),
      proposal: out.proposal ? await proposalView(ctx.services.db, out.proposal) : null,
    };
  }),
];
