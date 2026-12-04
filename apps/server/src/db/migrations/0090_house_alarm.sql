CREATE TABLE "house_alarms" (
	"house_id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"device_id" text NOT NULL,
	"capability_id" text NOT NULL,
	"source_id" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"config" jsonb NOT NULL,
	"state" text DEFAULT 'disarmed' NOT NULL,
	"target_mode" text,
	"previous_armed_mode" text,
	"state_changed_at" timestamp with time zone NOT NULL,
	"deadline_at" timestamp with time zone,
	"bypassed_sensors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active_sensor_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"trigger_info" jsonb,
	"changed_by" jsonb,
	"siren_deadlines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "house_alarms_burrow_id_unique" UNIQUE("burrow_id"),
	CONSTRAINT "house_alarms_device_id_unique" UNIQUE("device_id"),
	CONSTRAINT "house_alarms_capability_id_unique" UNIQUE("capability_id"),
	CONSTRAINT "house_alarms_source_id_unique" UNIQUE("source_id")
);
--> statement-breakpoint
ALTER TABLE "house_alarms" ADD CONSTRAINT "house_alarms_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_alarms" ADD CONSTRAINT "house_alarms_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;