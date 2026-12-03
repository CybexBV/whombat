CREATE TABLE "finance_fx_currencies" (
	"burrow_id" text NOT NULL,
	"currency" text NOT NULL,
	"state" text NOT NULL,
	"covered_through" date,
	"checked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "finance_fx_currencies_burrow_id_currency_pk" PRIMARY KEY("burrow_id","currency")
);
--> statement-breakpoint
CREATE TABLE "finance_fx_rates" (
	"burrow_id" text NOT NULL,
	"currency" text NOT NULL,
	"day" date NOT NULL,
	"quote" text NOT NULL,
	CONSTRAINT "finance_fx_rates_burrow_id_currency_day_pk" PRIMARY KEY("burrow_id","currency","day")
);
--> statement-breakpoint
ALTER TABLE "finance_proposals" ADD COLUMN "fx_date" date;--> statement-breakpoint
ALTER TABLE "finance_proposals" ADD COLUMN "fx_from" text;--> statement-breakpoint
ALTER TABLE "finance_fx_currencies" ADD CONSTRAINT "finance_fx_currencies_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_fx_rates" ADD CONSTRAINT "finance_fx_rates_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;