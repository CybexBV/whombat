ALTER TABLE "finance_accounts" ADD COLUMN "revenue_kind" text;--> statement-breakpoint
ALTER TABLE "finance_administrations" ADD COLUMN "icp_period" text;--> statement-breakpoint
ALTER TABLE "finance_administrations" ADD COLUMN "icp_yearly_permit" boolean;--> statement-breakpoint
ALTER TABLE "finance_administrations" ADD COLUMN "icp_yearly_permit_due" date;--> statement-breakpoint
ALTER TABLE "finance_administrations" ADD COLUMN "eu_kor" boolean;--> statement-breakpoint
ALTER TABLE "finance_administrations" ADD COLUMN "eu_kor_countries" jsonb;--> statement-breakpoint
ALTER TABLE "finance_administrations" ADD COLUMN "distance_sales_foreign_vat" boolean;--> statement-breakpoint
ALTER TABLE "finance_administrations" ADD COLUMN "distance_sales_opted_foreign" boolean;--> statement-breakpoint
ALTER TABLE "finance_administrations" ADD COLUMN "kor_ended_on" date;