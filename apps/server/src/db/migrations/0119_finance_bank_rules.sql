CREATE TABLE "finance_bank_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"party_key" text NOT NULL,
	"party_iban" text,
	"name" text,
	"direction" text NOT NULL,
	"currency" text NOT NULL,
	"answer" jsonb NOT NULL,
	"largest" bigint NOT NULL,
	"uses" integer DEFAULT 0 NOT NULL,
	"last_used_at" timestamp with time zone,
	"made_at" timestamp with time zone NOT NULL,
	"made_by" text,
	"stopped_at" timestamp with time zone,
	"stopped_by" text
);
--> statement-breakpoint
ALTER TABLE "finance_bank_rules" ADD CONSTRAINT "finance_bank_rules_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_rules" ADD CONSTRAINT "finance_bank_rules_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_rules" ADD CONSTRAINT "finance_bank_rules_made_by_principals_id_fk" FOREIGN KEY ("made_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_rules" ADD CONSTRAINT "finance_bank_rules_stopped_by_principals_id_fk" FOREIGN KEY ("stopped_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_bank_rules_active_idx" ON "finance_bank_rules" USING btree ("admin_id","party_key","direction","currency") WHERE "finance_bank_rules"."stopped_at" is null;--> statement-breakpoint
CREATE INDEX "finance_bank_rules_burrow_idx" ON "finance_bank_rules" USING btree ("burrow_id");