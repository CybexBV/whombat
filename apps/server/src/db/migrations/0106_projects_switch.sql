ALTER TABLE "projects" ADD COLUMN "ask" jsonb;--> statement-breakpoint
ALTER TABLE "burrows" ADD COLUMN "projects" boolean DEFAULT false NOT NULL;