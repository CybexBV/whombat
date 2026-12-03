ALTER TABLE "finance_bank_lines" ADD COLUMN "transaction_count" integer;--> statement-breakpoint
ALTER TABLE "finance_proposals" ADD COLUMN "origin" jsonb;--> statement-breakpoint
ALTER TABLE "finance_proposals" ADD COLUMN "edited" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_proposals" ADD COLUMN "lines_by" text;