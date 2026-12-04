CREATE TABLE "finance_tax_assessments" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"kind" text NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"amount" bigint NOT NULL,
	"paid" bigint,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by" text,
	CONSTRAINT "finance_tax_assessments_kind" CHECK ("finance_tax_assessments"."kind" in ('vpb', 'income_tax')),
	CONSTRAINT "finance_tax_assessments_span" CHECK ("finance_tax_assessments"."period_to" >= "finance_tax_assessments"."period_from")
);
--> statement-breakpoint
CREATE TABLE "finance_vat_filings" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"period_key" text NOT NULL,
	"filed_on" date NOT NULL,
	"filed_by" text NOT NULL,
	"five_g" bigint,
	"computed_five_g" bigint,
	"computed_five_g_cents" bigint,
	"rubrics" jsonb NOT NULL,
	"manual" jsonb NOT NULL,
	"cutoff_entry_number" integer NOT NULL,
	"settlement_proposal_id" text,
	"quiet_accounts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"change_found_on" date,
	"included_corrections" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" text,
	"withdrawn_at" timestamp with time zone,
	CONSTRAINT "finance_vat_filings_filed_by" CHECK ("finance_vat_filings"."filed_by" in ('owner', 'accountant'))
);
--> statement-breakpoint
CREATE TABLE "finance_vat_settled_periods" (
	"entry_id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"period_key" text NOT NULL,
	"counted_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "finance_dossiers" ADD COLUMN "arrived_on" date;--> statement-breakpoint
ALTER TABLE "finance_proposals" ADD COLUMN "rule_day" date;--> statement-breakpoint
ALTER TABLE "finance_tax_assessments" ADD CONSTRAINT "finance_tax_assessments_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_tax_assessments" ADD CONSTRAINT "finance_tax_assessments_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_tax_assessments" ADD CONSTRAINT "finance_tax_assessments_updated_by_principals_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_vat_filings" ADD CONSTRAINT "finance_vat_filings_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_vat_filings" ADD CONSTRAINT "finance_vat_filings_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_vat_filings" ADD CONSTRAINT "finance_vat_filings_settlement_proposal_id_finance_proposals_id_fk" FOREIGN KEY ("settlement_proposal_id") REFERENCES "public"."finance_proposals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_vat_filings" ADD CONSTRAINT "finance_vat_filings_created_by_principals_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_vat_settled_periods" ADD CONSTRAINT "finance_vat_settled_periods_entry_id_finance_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."finance_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_vat_settled_periods" ADD CONSTRAINT "finance_vat_settled_periods_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_vat_settled_periods" ADD CONSTRAINT "finance_vat_settled_periods_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_tax_assessments_year_idx" ON "finance_tax_assessments" USING btree ("admin_id","kind","period_from");--> statement-breakpoint
CREATE INDEX "finance_tax_assessments_burrow_idx" ON "finance_tax_assessments" USING btree ("burrow_id","admin_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_vat_filings_live_idx" ON "finance_vat_filings" USING btree ("admin_id","period_key") WHERE "finance_vat_filings"."withdrawn_at" is null;--> statement-breakpoint
CREATE INDEX "finance_vat_filings_burrow_idx" ON "finance_vat_filings" USING btree ("burrow_id","admin_id");--> statement-breakpoint
CREATE INDEX "finance_vat_settled_periods_admin_idx" ON "finance_vat_settled_periods" USING btree ("admin_id","period_key");