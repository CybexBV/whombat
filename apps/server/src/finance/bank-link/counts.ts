/**
 * What the bank link's first month needs counted (docs/architecture/finance.md, “The bank link”): per month, how many
 * lines the link brought, how many of them are booked, and how many were paid before their invoice was booked: a line
 * whose booking settles an open item whose invoice (a purchase, sales or credit note entry in the journal, not a
 * reversal) was first posted after the line came in. A draft doesn't count: only what the journal holds dates the
 * invoice. That last count, against a tenth of the lines, says whether re-matching after bookings (A2) is worth
 * building. Counts only, never an amount, a name or an IBAN. Reads only; the root socket shows it.
 */
import { sql } from 'drizzle-orm';
import type { Db } from '../../db/client';

export interface BankLinkMonth {
  month: string;
  lines: number;
  booked: number;
  paidBeforeBooked: number;
}

/** The last `months` months that have lines from the link, oldest first. */
export async function bankLinkMonths(db: Db, burrowId: string, months = 3): Promise<BankLinkMonth[]> {
  const rows = await db.execute<{
    month: string;
    lines: number;
    booked: number;
    paid_before_booked: number;
  }>(sql`
    select to_char(l.booking_date, 'YYYY-MM') as month,
      count(*)::int as lines,
      count(*) filter (where l.status = 'booked')::int as booked,
      count(*) filter (where exists (
        select 1
        from finance_proposals p, jsonb_array_elements(p.lines) pl
        where p.bank_line_id = l.id
          and p.status in ('draft', 'approved', 'posted')
          and pl->>'itemRef' is not null
          and (
            select min(e.at)
            from finance_entries e
            join finance_lines fl on fl.entry_id = e.id
            where e.admin_id = p.admin_id
              and e.kind in ('purchase', 'sales', 'credit_note')
              and e.reverses_entry_id is null
              and fl.item_ref = pl->>'itemRef'
          ) > l.created_at
      ))::int as paid_before_booked
    from finance_bank_lines l
    where l.burrow_id = ${burrowId} and l.provider_tx_id is not null
    group by 1
    order by 1 desc
    limit ${months}
  `);
  return [...rows]
    .map((r) => ({
      month: r.month,
      lines: Number(r.lines),
      booked: Number(r.booked),
      paidBeforeBooked: Number(r.paid_before_booked),
    }))
    .reverse();
}
