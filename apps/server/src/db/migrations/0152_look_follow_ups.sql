ALTER TABLE "look_researches" ADD COLUMN "follow_up" jsonb;--> statement-breakpoint
CREATE INDEX "look_researches_follow_idx" ON "look_researches" USING btree ("burrow_id","reported_at") WHERE "follow_up" is not null;
