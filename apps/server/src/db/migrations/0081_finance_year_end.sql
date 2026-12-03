CREATE TABLE "finance_year_ends" (
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"fiscal_year" integer NOT NULL,
	"answers" jsonb NOT NULL,
	"handed_over_at" timestamp with time zone,
	"version" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by" text,
	CONSTRAINT "finance_year_ends_admin_id_fiscal_year_pk" PRIMARY KEY("admin_id","fiscal_year")
);
--> statement-breakpoint
ALTER TABLE "finance_year_ends" ADD CONSTRAINT "finance_year_ends_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_year_ends" ADD CONSTRAINT "finance_year_ends_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_year_ends" ADD CONSTRAINT "finance_year_ends_updated_by_principals_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;