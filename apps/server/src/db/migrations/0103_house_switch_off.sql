ALTER TABLE "house_sources" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "house_sources" ADD COLUMN "retired_at" timestamp with time zone;