CREATE TABLE "finance_setup_dismissals" (
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"key" text NOT NULL,
	"dismissed_at" timestamp with time zone NOT NULL,
	"dismissed_by" text,
	CONSTRAINT "finance_setup_dismissals_pk" PRIMARY KEY("admin_id","key")
);
--> statement-breakpoint
ALTER TABLE "finance_setup_dismissals" ADD CONSTRAINT "finance_setup_dismissals_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_setup_dismissals" ADD CONSTRAINT "finance_setup_dismissals_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_setup_dismissals" ADD CONSTRAINT "finance_setup_dismissals_dismissed_by_principals_id_fk" FOREIGN KEY ("dismissed_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;