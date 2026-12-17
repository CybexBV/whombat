CREATE TABLE "finance_accountant_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"name" text NOT NULL,
	"size" bigint NOT NULL,
	"sha256" text NOT NULL,
	"admin_hint" text,
	"status" text NOT NULL,
	"problem" jsonb,
	"manifest" jsonb,
	"added" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"made_at" timestamp with time zone NOT NULL,
	"made_by" text,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" text,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_accountant_groups" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"topic" text NOT NULL,
	"group_key" text NOT NULL,
	"period_from" date,
	"period_to" date,
	"period_key" text,
	"fiscal_year" integer,
	"main_file_id" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_accountant_files" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text,
	"document_id" text NOT NULL,
	"batch_id" text,
	"path" text,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"role" text NOT NULL,
	"topic" text NOT NULL,
	"read_source" text,
	"read_state" text NOT NULL,
	"period_from" date,
	"period_to" date,
	"period_key" text,
	"fiscal_year" integer,
	"group_id" text,
	"superseded_by" text,
	"reference" text,
	"stamped_at" text,
	"identifiers" jsonb NOT NULL,
	"problems" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"explanation" text,
	"ai_requested_at" timestamp with time zone,
	"ai_attempts" integer DEFAULT 0 NOT NULL,
	"made_current_at" timestamp with time zone,
	"private_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"added_at" timestamp with time zone NOT NULL,
	"added_by" text,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_accountant_facts" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"file_id" text NOT NULL,
	"key" text NOT NULL,
	"value_type" text NOT NULL,
	"amount" bigint,
	"currency" text,
	"day" date,
	"text" text,
	"source" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_accountant_finding_marks" (
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"key" text NOT NULL,
	"state" text NOT NULL,
	"ours" bigint,
	"theirs" bigint,
	"digest" text NOT NULL,
	"marked_at" timestamp with time zone NOT NULL,
	"marked_by" text,
	CONSTRAINT "finance_accountant_finding_marks_admin_id_key_pk" PRIMARY KEY("admin_id","key")
);
--> statement-breakpoint
ALTER TABLE "finance_accountant_batches" ADD CONSTRAINT "finance_accountant_batches_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accountant_batches" ADD CONSTRAINT "finance_accountant_batches_admin_hint_finance_administrations_id_fk" FOREIGN KEY ("admin_hint") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accountant_batches" ADD CONSTRAINT "finance_accountant_batches_made_by_principals_id_fk" FOREIGN KEY ("made_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accountant_batches" ADD CONSTRAINT "finance_accountant_batches_decided_by_principals_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accountant_groups" ADD CONSTRAINT "finance_accountant_groups_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accountant_groups" ADD CONSTRAINT "finance_accountant_groups_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accountant_files" ADD CONSTRAINT "finance_accountant_files_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accountant_files" ADD CONSTRAINT "finance_accountant_files_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accountant_files" ADD CONSTRAINT "finance_accountant_files_document_id_finance_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."finance_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accountant_files" ADD CONSTRAINT "finance_accountant_files_group_id_finance_accountant_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."finance_accountant_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accountant_files" ADD CONSTRAINT "finance_accountant_files_added_by_principals_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accountant_facts" ADD CONSTRAINT "finance_accountant_facts_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accountant_facts" ADD CONSTRAINT "finance_accountant_facts_file_id_finance_accountant_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."finance_accountant_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accountant_finding_marks" ADD CONSTRAINT "finance_accountant_finding_marks_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accountant_finding_marks" ADD CONSTRAINT "finance_accountant_finding_marks_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accountant_finding_marks" ADD CONSTRAINT "finance_accountant_finding_marks_marked_by_principals_id_fk" FOREIGN KEY ("marked_by") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_accountant_batches_burrow_idx" ON "finance_accountant_batches" USING btree ("burrow_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_accountant_groups_key_idx" ON "finance_accountant_groups" USING btree ("admin_id","group_key");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_accountant_files_document_idx" ON "finance_accountant_files" USING btree ("burrow_id","document_id") WHERE "finance_accountant_files"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "finance_accountant_files_admin_idx" ON "finance_accountant_files" USING btree ("admin_id","group_id");--> statement-breakpoint
CREATE INDEX "finance_accountant_files_state_idx" ON "finance_accountant_files" USING btree ("burrow_id","read_state");--> statement-breakpoint
CREATE INDEX "finance_accountant_facts_file_idx" ON "finance_accountant_facts" USING btree ("file_id");
