DROP TABLE "check_server_actions" CASCADE;--> statement-breakpoint
DROP TABLE "check_server_asks" CASCADE;--> statement-breakpoint
DROP TABLE "repo_places" CASCADE;--> statement-breakpoint
DROP TABLE "repo_rules" CASCADE;--> statement-breakpoint
DROP TABLE "repo_night_runs" CASCADE;--> statement-breakpoint
DROP TABLE "repo_setups" CASCADE;--> statement-breakpoint
ALTER TABLE "delegations" DROP COLUMN "delivery";--> statement-breakpoint
ALTER TABLE "appliance_state" DROP COLUMN "licence_token";--> statement-breakpoint
ALTER TABLE "appliance_state" DROP COLUMN "licence_high_water";--> statement-breakpoint
ALTER TABLE "appliance_state" DROP COLUMN "licence_clock_mark";--> statement-breakpoint
ALTER TABLE "t3_watches" DROP COLUMN "branch";--> statement-breakpoint
ALTER TABLE "t3_watches" DROP COLUMN "project_id";