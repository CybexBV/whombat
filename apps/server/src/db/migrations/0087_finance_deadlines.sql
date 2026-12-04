CREATE TABLE "finance_deadline_filers" (
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"kind" text NOT NULL,
	"filer" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "finance_deadline_filers_pk" PRIMARY KEY("admin_id","kind")
);
--> statement-breakpoint
CREATE TABLE "finance_deadlines" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"kind" text NOT NULL,
	"period" text NOT NULL,
	"due_date" date,
	"note" text,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_opening_item_dates" (
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"item_ref" text NOT NULL,
	"due_date" date NOT NULL,
	"import_id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "finance_opening_item_dates_pk" PRIMARY KEY("import_id","item_ref")
);
--> statement-breakpoint
ALTER TABLE "finance_imports" ADD COLUMN "opening_dates_revision" integer;--> statement-breakpoint
ALTER TABLE "finance_deadline_filers" ADD CONSTRAINT "finance_deadline_filers_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_deadline_filers" ADD CONSTRAINT "finance_deadline_filers_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_deadlines" ADD CONSTRAINT "finance_deadlines_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_deadlines" ADD CONSTRAINT "finance_deadlines_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_opening_item_dates" ADD CONSTRAINT "finance_opening_item_dates_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_opening_item_dates" ADD CONSTRAINT "finance_opening_item_dates_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_opening_item_dates" ADD CONSTRAINT "finance_opening_item_dates_import_id_finance_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."finance_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_deadlines_admin_kind_period_idx" ON "finance_deadlines" USING btree ("admin_id","kind","period");--> statement-breakpoint
CREATE INDEX "finance_deadlines_burrow_idx" ON "finance_deadlines" USING btree ("burrow_id","admin_id");--> statement-breakpoint
CREATE INDEX "finance_opening_item_dates_admin_idx" ON "finance_opening_item_dates" USING btree ("admin_id","item_ref");