ALTER TABLE "finance_administrations" ADD COLUMN "ended_on" date;--> statement-breakpoint
ALTER TABLE "finance_counterparties" ADD COLUMN "default_vat_rate" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_counterparties" ADD COLUMN "supplier_choice" jsonb DEFAULT '{}'::jsonb NOT NULL;