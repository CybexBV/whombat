CREATE TABLE "finance_opening_gaps" (
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"part" text NOT NULL,
	"import_id" text NOT NULL,
	"since" timestamp with time zone NOT NULL,
	CONSTRAINT "finance_opening_gaps_pk" PRIMARY KEY("admin_id","part"),
	CONSTRAINT "finance_opening_gaps_part" CHECK ("finance_opening_gaps"."part" in ('balances', 'items'))
);
--> statement-breakpoint
ALTER TABLE "finance_bank_statements" ADD COLUMN "fingerprint" text;--> statement-breakpoint
ALTER TABLE "finance_payroll_runs" ADD COLUMN "fingerprint" text;--> statement-breakpoint
ALTER TABLE "finance_opening_gaps" ADD CONSTRAINT "finance_opening_gaps_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_opening_gaps" ADD CONSTRAINT "finance_opening_gaps_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_opening_gaps" ADD CONSTRAINT "finance_opening_gaps_import_id_finance_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."finance_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Hand-written (docs/decisions/finance.md): a payroll run keeps its own fingerprint, taken here from the one its import
-- kept, so a corrected run is recognised however many runs an import stored.
UPDATE "finance_payroll_runs" r SET "fingerprint" = i."progress" -> 'next' -> 'runHashes' ->> r."run_ref"
  FROM "finance_imports" i WHERE i."id" = r."import_id" AND r."fingerprint" IS NULL;--> statement-breakpoint
-- An opening import that posted part of its file and hasn't finished leaves that part of the opening open: one row per
-- part its file holds (an open-items CSV the items, any other CSV the balances, an audit file the balances and, when
-- it lists them, the items), unless a later import of that part finished after its last entry.
INSERT INTO "finance_opening_gaps" ("burrow_id", "admin_id", "part", "import_id", "since")
SELECT i."burrow_id", i."admin_id", p."part", i."id", now()
  FROM "finance_imports" i
  CROSS JOIN (VALUES ('balances'), ('items')) AS p("part")
 WHERE i."target" = 'books' AND i."kind" IN ('xaf', 'opening_csv') AND i."status" <> 'done'
   AND EXISTS (SELECT 1 FROM "finance_entries" e WHERE e."import_id" = i."id")
   AND CASE p."part"
         WHEN 'items' THEN coalesce((i."preview" -> 'counts' ->> 'openItems')::int, 0) > 0
         ELSE i."kind" = 'xaf' OR coalesce((i."preview" -> 'counts' ->> 'openItems')::int, 0) = 0
       END
   AND NOT EXISTS (
     SELECT 1 FROM "finance_imports" j
      WHERE j."admin_id" = i."admin_id" AND j."target" = 'books' AND j."kind" IN ('xaf', 'opening_csv')
        AND j."status" = 'done'
        AND j."finished_at" > (SELECT max(e."at") FROM "finance_entries" e WHERE e."import_id" = i."id")
        AND CASE p."part"
              WHEN 'items' THEN coalesce((j."preview" -> 'counts' ->> 'openItems')::int, 0) > 0
              ELSE j."kind" = 'xaf' OR coalesce((j."preview" -> 'counts' ->> 'openItems')::int, 0) = 0
            END)
ON CONFLICT DO NOTHING;
