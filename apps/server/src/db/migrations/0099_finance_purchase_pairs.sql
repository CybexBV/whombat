CREATE TABLE "finance_purchase_pairs" (
	"dossier_id" text NOT NULL,
	"bank_line_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"answer" text NOT NULL,
	"dossier_version" integer NOT NULL,
	"cost_proposal_id" text NOT NULL,
	"cost_version" integer NOT NULL,
	"facts_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" text,
	CONSTRAINT "finance_purchase_pairs_pk" PRIMARY KEY("dossier_id","bank_line_id")
);
--> statement-breakpoint
ALTER TABLE "finance_purchase_pairs" ADD CONSTRAINT "finance_purchase_pairs_dossier_id_finance_dossiers_id_fk" FOREIGN KEY ("dossier_id") REFERENCES "public"."finance_dossiers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_purchase_pairs" ADD CONSTRAINT "finance_purchase_pairs_bank_line_id_finance_bank_lines_id_fk" FOREIGN KEY ("bank_line_id") REFERENCES "public"."finance_bank_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_purchase_pairs" ADD CONSTRAINT "finance_purchase_pairs_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_purchase_pairs" ADD CONSTRAINT "finance_purchase_pairs_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_purchase_pairs" ADD CONSTRAINT "finance_purchase_pairs_created_by_principals_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_purchase_pairs_line_idx" ON "finance_purchase_pairs" USING btree ("bank_line_id");