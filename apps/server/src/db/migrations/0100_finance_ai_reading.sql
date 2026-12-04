CREATE TABLE "finance_ai_reads" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"dossier_id" text NOT NULL,
	"document_id" text NOT NULL,
	"dispatch_id" text,
	"state" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"route" jsonb,
	"problem" text,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "finance_administrations" ADD COLUMN "ai_reading" jsonb;--> statement-breakpoint
ALTER TABLE "finance_dossiers" ADD COLUMN "ai_read" jsonb;--> statement-breakpoint
ALTER TABLE "finance_ai_reads" ADD CONSTRAINT "finance_ai_reads_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_ai_reads" ADD CONSTRAINT "finance_ai_reads_admin_id_finance_administrations_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."finance_administrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_ai_reads" ADD CONSTRAINT "finance_ai_reads_dossier_id_finance_dossiers_id_fk" FOREIGN KEY ("dossier_id") REFERENCES "public"."finance_dossiers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_ai_reads" ADD CONSTRAINT "finance_ai_reads_document_id_finance_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."finance_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_ai_reads_dossier_idx" ON "finance_ai_reads" USING btree ("dossier_id","started_at");--> statement-breakpoint
CREATE INDEX "finance_ai_reads_dispatch_idx" ON "finance_ai_reads" USING btree ("burrow_id","dispatch_id") WHERE "finance_ai_reads"."dispatch_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_ai_reads_active_idx" ON "finance_ai_reads" USING btree ("dossier_id") WHERE "finance_ai_reads"."state" = 'reading';