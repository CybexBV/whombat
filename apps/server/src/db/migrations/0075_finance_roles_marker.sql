ALTER TABLE "finance_administrations" ADD COLUMN "form_kind" text;--> statement-breakpoint
ALTER TABLE "finance_administrations" ADD COLUMN "vat_filing" text;--> statement-breakpoint
ALTER TABLE "finance_administrations" ADD COLUMN "vat_cash_scheme" boolean;--> statement-breakpoint
ALTER TABLE "finance_administrations" ADD COLUMN "skipped_roles" jsonb;--> statement-breakpoint
ALTER TABLE "finance_bank_lines" ADD COLUMN "ignored_at" timestamp with time zone;