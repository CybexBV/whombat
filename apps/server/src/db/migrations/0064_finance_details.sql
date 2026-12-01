ALTER TABLE "finance_administrations" ADD COLUMN "chart_template" text;--> statement-breakpoint
ALTER TABLE "finance_bank_statements" ADD COLUMN "lines_in_file" integer;--> statement-breakpoint
ALTER TABLE "finance_bank_statements" ADD COLUMN "lines_total" bigint;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "finance_proposals" ADD COLUMN "reject_reason" text;--> statement-breakpoint
ALTER TABLE "finance_questions" ADD COLUMN "bank_line_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_questions_one_open_line_idx" ON "finance_questions" USING btree ("bank_line_id","reason") WHERE "finance_questions"."status" = 'open' and "finance_questions"."dossier_id" is null and "finance_questions"."bank_line_id" is not null;