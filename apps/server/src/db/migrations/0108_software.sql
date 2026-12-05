ALTER TABLE "burrows" ADD COLUMN "software" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "burrows" ADD COLUMN "software_setup" jsonb;--> statement-breakpoint
UPDATE "burrows" SET "software" = true WHERE "projects" = true;