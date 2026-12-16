ALTER TABLE "code_projects" ADD COLUMN "management" jsonb;
--> statement-breakpoint
CREATE TABLE "project_visits" (
  "burrow_id" text PRIMARY KEY REFERENCES "burrows"("id") ON DELETE CASCADE,
  "visited_at" timestamp with time zone NOT NULL
);
