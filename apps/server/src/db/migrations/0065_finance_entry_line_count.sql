ALTER TABLE "finance_entries" ADD COLUMN "line_count" integer;--> statement-breakpoint
-- Hand-written (docs/decisions/finance.md): an entry keeps how many lines it was posted with, and the deferred
-- balance check holds it to that number, so no later transaction can add lines to a posted entry, not even a
-- balanced pair. Entries already in the journal get their own count; the header is append-only, so its guard steps
-- aside for this one fill and comes back in the same transaction.
ALTER TABLE "finance_entries" DISABLE TRIGGER finance_entries_no_update_or_delete;--> statement-breakpoint
UPDATE "finance_entries" e SET "line_count" = (SELECT count(*) FROM "finance_lines" l WHERE l.entry_id = e.id);--> statement-breakpoint
ALTER TABLE "finance_entries" ENABLE TRIGGER finance_entries_no_update_or_delete;--> statement-breakpoint
ALTER TABLE "finance_entries" ALTER COLUMN "line_count" SET NOT NULL;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.finance_entry_balanced() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  target text;
  posted_with integer;
  line_count bigint;
  debits numeric;
  credits numeric;
  strangers bigint;
BEGIN
  IF TG_TABLE_NAME = 'finance_entries' THEN
    target := NEW.id;
  ELSE
    target := NEW.entry_id;
  END IF;
  SELECT max(e.line_count), count(l.id), coalesce(sum(l.debit), 0), coalesce(sum(l.credit), 0),
         count(l.id) FILTER (WHERE l.admin_id <> e.admin_id OR a.admin_id <> e.admin_id)
    INTO posted_with, line_count, debits, credits, strangers
    FROM public.finance_entries e
    LEFT JOIN public.finance_lines l ON l.entry_id = e.id
    LEFT JOIN public.finance_accounts a ON a.id = l.account_id
   WHERE e.id = target;
  IF line_count < 2 THEN
    RAISE EXCEPTION 'finance entry % has % line(s): an entry needs at least two', target, line_count
      USING ERRCODE = 'check_violation';
  END IF;
  IF line_count <> posted_with THEN
    RAISE EXCEPTION 'finance entry % was posted with % lines and now has %: a posted entry takes no new lines',
      target, posted_with, line_count
      USING ERRCODE = 'check_violation', HINT = 'A posted entry is corrected by a reversal, never changed.';
  END IF;
  IF debits <> credits THEN
    RAISE EXCEPTION 'finance entry % does not balance: its debits and credits differ', target
      USING ERRCODE = 'check_violation';
  END IF;
  IF strangers > 0 THEN
    RAISE EXCEPTION 'finance entry % has lines or accounts of another administration', target
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
