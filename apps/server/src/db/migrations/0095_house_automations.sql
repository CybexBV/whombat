CREATE TABLE "house_automations" (
	"automation_id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"house_id" text NOT NULL,
	"owner" text,
	"target_runner" text NOT NULL,
	"placement_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"house_ack_revision" integer,
	"pending_since" timestamp with time zone,
	"turning_off_notified_at" timestamp with time zone,
	"off_reason" text,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "house_helpers" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"house_id" text NOT NULL,
	"definition" jsonb NOT NULL,
	"state" jsonb NOT NULL,
	"changed_at_ms" bigint NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "house_sequences" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"house_id" text NOT NULL,
	"definition" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "house_automation_deadlines" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"house_id" text NOT NULL,
	"deadline" jsonb NOT NULL,
	"deadline_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "house_automation_state" (
	"house_id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"presence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"alarm_firing_started_at_ms" bigint,
	"schedule_anchors" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_active_at_ms" bigint,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "house_automation_alerts" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"house_id" text NOT NULL,
	"check_id" text NOT NULL,
	"subject" text NOT NULL,
	"automation_id" text,
	"device_id" text,
	"code" text,
	"detail" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "house_automations" ADD CONSTRAINT "house_automations_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_automations" ADD CONSTRAINT "house_automations_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_automations" ADD CONSTRAINT "house_automations_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_helpers" ADD CONSTRAINT "house_helpers_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_helpers" ADD CONSTRAINT "house_helpers_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_sequences" ADD CONSTRAINT "house_sequences_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_sequences" ADD CONSTRAINT "house_sequences_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_automation_deadlines" ADD CONSTRAINT "house_automation_deadlines_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_automation_deadlines" ADD CONSTRAINT "house_automation_deadlines_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_automation_state" ADD CONSTRAINT "house_automation_state_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_automation_state" ADD CONSTRAINT "house_automation_state_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_automation_alerts" ADD CONSTRAINT "house_automation_alerts_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_automation_alerts" ADD CONSTRAINT "house_automation_alerts_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "house_automations_burrow_state_idx" ON "house_automations" USING btree ("burrow_id","state");--> statement-breakpoint
CREATE INDEX "house_automations_house_idx" ON "house_automations" USING btree ("house_id");--> statement-breakpoint
CREATE INDEX "house_helpers_house_idx" ON "house_helpers" USING btree ("house_id");--> statement-breakpoint
CREATE INDEX "house_sequences_house_idx" ON "house_sequences" USING btree ("house_id");--> statement-breakpoint
CREATE INDEX "house_automation_deadlines_house_idx" ON "house_automation_deadlines" USING btree ("house_id","deadline_at");--> statement-breakpoint
CREATE UNIQUE INDEX "house_automation_alerts_house_check_subject_idx" ON "house_automation_alerts" USING btree ("house_id","check_id","subject");--> statement-breakpoint
CREATE INDEX "house_automation_alerts_burrow_open_idx" ON "house_automation_alerts" USING btree ("burrow_id","resolved_at");
