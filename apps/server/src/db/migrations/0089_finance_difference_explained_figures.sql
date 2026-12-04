ALTER TABLE "finance_differences" ADD COLUMN "explained_ours" bigint;
--> statement-breakpoint
ALTER TABLE "finance_differences" ADD COLUMN "explained_theirs" bigint;
--> statement-breakpoint
UPDATE "finance_differences"
SET "explained_ours" = "ours", "explained_theirs" = "theirs"
WHERE "status" = 'explained' AND "explanation" IS NOT NULL AND "ours" <> "theirs";
--> statement-breakpoint
-- Hand-written (docs/decisions/finance.md): an explanation always carries the figures it was given for, whichever
-- release writes it. The release before this one explains a difference without knowing these columns, so the database
-- fills them from the row's figures whenever an explanation is written (the row becomes explained, or its words or its
-- time change). Compare's refreshes, which change only the figures and reopen the row, leave them as they were.
CREATE OR REPLACE FUNCTION public.finance_difference_explained_figures() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.status <> 'explained' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.explained_ours := NEW.ours;
    NEW.explained_theirs := NEW.theirs;
  ELSIF OLD.status IS DISTINCT FROM NEW.status
     OR OLD.explanation IS DISTINCT FROM NEW.explanation
     OR OLD.explained_at IS DISTINCT FROM NEW.explained_at THEN
    NEW.explained_ours := NEW.ours;
    NEW.explained_theirs := NEW.theirs;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER finance_difference_explained_figures
  BEFORE INSERT OR UPDATE ON public.finance_differences
  FOR EACH ROW EXECUTE FUNCTION public.finance_difference_explained_figures();
