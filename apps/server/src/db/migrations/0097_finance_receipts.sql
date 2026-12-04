CREATE TABLE "finance_item_waits" (
	"admin_id" text NOT NULL,
	"item_ref" text NOT NULL,
	"burrow_id" text NOT NULL,
	"until" date NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" text,
	CONSTRAINT "finance_item_waits_pk" PRIMARY KEY("admin_id","item_ref")
);
--> statement-breakpoint
ALTER TABLE "finance_dossiers" ADD COLUMN "receipt" jsonb;--> statement-breakpoint
ALTER TABLE "finance_item_waits" ADD CONSTRAINT "finance_item_waits_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_item_waits" ADD CONSTRAINT "finance_item_waits_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_item_waits" ADD CONSTRAINT "finance_item_waits_created_by_principals_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;