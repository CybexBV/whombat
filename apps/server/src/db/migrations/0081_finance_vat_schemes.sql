CREATE TABLE "finance_vat_schemes" (
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"scheme" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "finance_vat_schemes_pk" PRIMARY KEY("admin_id","starts_on"),
	CONSTRAINT "finance_vat_schemes_scheme" CHECK ("finance_vat_schemes"."scheme" in ('standard', 'kor', 'exempt')),
	CONSTRAINT "finance_vat_schemes_span" CHECK ("finance_vat_schemes"."ends_on" is null or "finance_vat_schemes"."ends_on" >= "finance_vat_schemes"."starts_on")
);
--> statement-breakpoint
ALTER TABLE "finance_vat_schemes" ADD CONSTRAINT "finance_vat_schemes_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_vat_schemes" ADD CONSTRAINT "finance_vat_schemes_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_vat_schemes_burrow_idx" ON "finance_vat_schemes" USING btree ("burrow_id","admin_id");--> statement-breakpoint
ALTER TABLE "finance_proposals" ADD COLUMN "vat_set_under" jsonb;--> statement-breakpoint
ALTER TABLE "finance_administrations" ADD COLUMN "vat_schemes_caught_up_at" timestamp with time zone;