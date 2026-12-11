ALTER TABLE "tracker_cursors" ADD COLUMN "findings_since" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "tracker_cursors" ADD COLUMN "findings_after" text;
--> statement-breakpoint
ALTER TABLE "tracker_items" ADD COLUMN "finding_severity" text;
--> statement-breakpoint
ALTER TABLE "tracker_items" ADD COLUMN "finding_source" text;
--> statement-breakpoint
ALTER TABLE "tracker_items" ADD COLUMN "finding_state" text;
--> statement-breakpoint
ALTER TABLE "tracker_items" ADD COLUMN "finding_first_seen_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "tracker_items" ADD COLUMN "finding_last_seen_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "tracker_items" ADD COLUMN "finding_occurrences" integer;
--> statement-breakpoint
ALTER TABLE "tracker_items" ADD COLUMN "finding_reopened" integer;
--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "yes" text;
