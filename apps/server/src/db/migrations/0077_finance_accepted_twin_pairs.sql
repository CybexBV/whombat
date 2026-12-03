CREATE TABLE "finance_accepted_twin_pairs" (
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"dossier_a_id" text NOT NULL,
	"dossier_b_id" text NOT NULL,
	"kind_a" text NOT NULL,
	"kind_b" text NOT NULL,
	"counterparty_id" text NOT NULL,
	"invoice_number_norm_a" text,
	"invoice_number_norm_b" text,
	"currency" text,
	"total_gross" bigint,
	"issue_date" date,
	"ordinary_dossier_id" text,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" text,
	CONSTRAINT "finance_accepted_twin_pairs_pk" PRIMARY KEY("dossier_a_id","dossier_b_id"),
	CONSTRAINT "finance_accepted_twin_pairs_order" CHECK ("finance_accepted_twin_pairs"."dossier_a_id" COLLATE "C" < "finance_accepted_twin_pairs"."dossier_b_id" COLLATE "C")
);
--> statement-breakpoint
ALTER TABLE "finance_accepted_twin_pairs" ADD CONSTRAINT "finance_accepted_twin_pairs_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accepted_twin_pairs" ADD CONSTRAINT "finance_accepted_twin_pairs_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accepted_twin_pairs" ADD CONSTRAINT "finance_accepted_twin_pairs_dossier_a_id_finance_dossiers_id_fk" FOREIGN KEY ("dossier_a_id") REFERENCES "public"."finance_dossiers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accepted_twin_pairs" ADD CONSTRAINT "finance_accepted_twin_pairs_dossier_b_id_finance_dossiers_id_fk" FOREIGN KEY ("dossier_b_id") REFERENCES "public"."finance_dossiers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accepted_twin_pairs" ADD CONSTRAINT "finance_accepted_twin_pairs_counterparty_id_finance_counterparties_id_fk" FOREIGN KEY ("counterparty_id") REFERENCES "public"."finance_counterparties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accepted_twin_pairs" ADD CONSTRAINT "finance_accepted_twin_pairs_ordinary_dossier_id_finance_dossiers_id_fk" FOREIGN KEY ("ordinary_dossier_id") REFERENCES "public"."finance_dossiers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accepted_twin_pairs" ADD CONSTRAINT "finance_accepted_twin_pairs_created_by_principals_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_accepted_twin_pairs_a_idx" ON "finance_accepted_twin_pairs" USING btree ("admin_id","dossier_a_id");--> statement-breakpoint
CREATE INDEX "finance_accepted_twin_pairs_b_idx" ON "finance_accepted_twin_pairs" USING btree ("admin_id","dossier_b_id");