CREATE TABLE "project_morning" (
  "burrow_id" text PRIMARY KEY REFERENCES "burrows"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT false,
  "hour" integer NOT NULL DEFAULT 8,
  "revision" integer NOT NULL DEFAULT 0,
  "time_zone" text,
  "next_at" timestamp with time zone,
  "last_day" text,
  "last_checked_at" timestamp with time zone,
  "last_sent_at" timestamp with time zone,
  "updated_at" timestamp with time zone NOT NULL,
  CONSTRAINT "project_morning_hour_check" CHECK ("hour" >= 0 AND "hour" <= 23),
  CONSTRAINT "project_morning_revision_check" CHECK ("revision" >= 0)
);
--> statement-breakpoint
CREATE INDEX "project_morning_due_idx" ON "project_morning" ("next_at") WHERE "enabled" = true AND "next_at" IS NOT NULL;
