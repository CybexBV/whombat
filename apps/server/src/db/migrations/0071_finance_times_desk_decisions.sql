ALTER TABLE "finance_bank_statements" ADD COLUMN "from_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "finance_bank_statements" ADD COLUMN "to_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "decided_at_desk" boolean;