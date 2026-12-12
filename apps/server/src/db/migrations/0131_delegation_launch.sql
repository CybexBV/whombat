ALTER TABLE "delegation_tasks" ADD COLUMN "launch" jsonb;
--> statement-breakpoint
ALTER TABLE "delegation_tasks" ADD COLUMN "required_reviews" jsonb;
--> statement-breakpoint
ALTER TABLE "t3_watches" ADD COLUMN "reviews" jsonb;
