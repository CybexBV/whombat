ALTER TABLE "houses" ADD COLUMN "spot" jsonb;--> statement-breakpoint
ALTER TABLE "house_capabilities" ADD COLUMN "cold_watch" jsonb;--> statement-breakpoint
CREATE TABLE "house_presence" (
	"house_id" text NOT NULL,
	"principal_id" text NOT NULL,
	"sharing" boolean DEFAULT false NOT NULL,
	"reported_state" text,
	"reported_at" timestamp with time zone,
	"state_changed_at" timestamp with time zone,
	"background_allowed" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "house_presence_pk" PRIMARY KEY("house_id","principal_id")
);
--> statement-breakpoint
CREATE TABLE "house_alert_events" (
	"id" text PRIMARY KEY NOT NULL,
	"house_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"alert_key" text NOT NULL,
	"check_id" text NOT NULL,
	"subject_id" text NOT NULL,
	"subject_name" text NOT NULL,
	"room_id" text,
	"device_id" text,
	"capability_id" text,
	"source_id" text,
	"urgent" boolean DEFAULT false NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"last_pushed_at" timestamp with time zone,
	"pushed_principal_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"push_group" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "house_presence" ADD CONSTRAINT "house_presence_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_presence" ADD CONSTRAINT "house_presence_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_alert_events" ADD CONSTRAINT "house_alert_events_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_alert_events" ADD CONSTRAINT "house_alert_events_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_alert_events" ADD CONSTRAINT "house_alert_events_room_id_house_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."house_rooms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_alert_events" ADD CONSTRAINT "house_alert_events_device_id_house_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."house_devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_alert_events" ADD CONSTRAINT "house_alert_events_capability_id_house_capabilities_id_fk" FOREIGN KEY ("capability_id") REFERENCES "public"."house_capabilities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_alert_events" ADD CONSTRAINT "house_alert_events_source_id_house_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."house_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "house_alert_events_house_open_uidx" ON "house_alert_events" USING btree ("house_id","alert_key") WHERE "house_alert_events"."resolved_at" is null;--> statement-breakpoint
CREATE INDEX "house_alert_events_burrow_opened_idx" ON "house_alert_events" USING btree ("burrow_id","opened_at");
