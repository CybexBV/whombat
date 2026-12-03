CREATE TABLE "house_actions" (
	"id" text PRIMARY KEY NOT NULL,
	"house_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"request_id" text,
	"op" text NOT NULL,
	"actor_id" text NOT NULL,
	"device_id" text NOT NULL,
	"capability_id" text NOT NULL,
	"action" jsonb NOT NULL,
	"source_id" text NOT NULL,
	"call_target" text,
	"state" text DEFAULT 'pending' NOT NULL,
	"ha_context_id" text,
	"error_code" text,
	"error_detail" text,
	"created_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "house_capabilities" (
	"id" text PRIMARY KEY NOT NULL,
	"house_id" text NOT NULL,
	"device_id" text NOT NULL,
	"source_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"external_id" text NOT NULL,
	"device_external_id" text,
	"entity_id" text,
	"unregistered" boolean DEFAULT false NOT NULL,
	"ambiguous" boolean DEFAULT false NOT NULL,
	"read_only" boolean DEFAULT false NOT NULL,
	"meta" jsonb NOT NULL,
	"paired_contact_id" text,
	"position" integer DEFAULT 0 NOT NULL,
	"missing_since" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "house_devices" (
	"id" text PRIMARY KEY NOT NULL,
	"house_id" text NOT NULL,
	"source_id" text NOT NULL,
	"engine" text NOT NULL,
	"placement" text DEFAULT 'unplaced' NOT NULL,
	"room_id" text,
	"position" integer DEFAULT 0 NOT NULL,
	"name" text NOT NULL,
	"name_key" text,
	"name_number" integer,
	"owner_set_name" boolean DEFAULT false NOT NULL,
	"device_class" text DEFAULT 'owner' NOT NULL,
	"owner_set_class" boolean DEFAULT false NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"climate_limits" jsonb,
	"external_id" text NOT NULL,
	"device_external_id" text,
	"entity_id" text,
	"unregistered" boolean DEFAULT false NOT NULL,
	"ambiguous" boolean DEFAULT false NOT NULL,
	"missing_since" timestamp with time zone,
	"gone_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "house_for_you" (
	"house_id" text NOT NULL,
	"principal_id" text NOT NULL,
	"tiles" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "house_for_you_pk" PRIMARY KEY("house_id","principal_id")
);
--> statement-breakpoint
CREATE TABLE "house_groups" (
	"id" text PRIMARY KEY NOT NULL,
	"house_id" text NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'rooms' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"external_floor_id" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "house_people_map" (
	"id" text PRIMARY KEY NOT NULL,
	"house_id" text NOT NULL,
	"source_id" text NOT NULL,
	"ha_user_id" text NOT NULL,
	"ha_person_entity_id" text,
	"ha_name" text NOT NULL,
	"principal_id" text,
	"confirmed" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "house_permissions" (
	"house_id" text NOT NULL,
	"principal_id" text NOT NULL,
	"permissions" jsonb NOT NULL,
	"default_for_you" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "house_permissions_pk" PRIMARY KEY("house_id","principal_id")
);
--> statement-breakpoint
CREATE TABLE "house_rooms" (
	"id" text PRIMARY KEY NOT NULL,
	"house_id" text NOT NULL,
	"group_id" text NOT NULL,
	"name" text NOT NULL,
	"icon" text,
	"position" integer DEFAULT 0 NOT NULL,
	"external_area_id" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "house_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"house_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"engine" text NOT NULL,
	"connection_id" text,
	"name" text NOT NULL,
	"read_only" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"temperature_unit" text DEFAULT 'C' NOT NULL,
	"weather_entity_id" text,
	"discovered_areas" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"excluded_entities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "houses" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"name" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"temperature_unit" text DEFAULT 'C' NOT NULL,
	"inside_sensor_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"climate_limits" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "houses_burrow_id_unique" UNIQUE("burrow_id")
);
--> statement-breakpoint
ALTER TABLE "house_actions" ADD CONSTRAINT "house_actions_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_actions" ADD CONSTRAINT "house_actions_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_actions" ADD CONSTRAINT "house_actions_actor_id_principals_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_capabilities" ADD CONSTRAINT "house_capabilities_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_capabilities" ADD CONSTRAINT "house_capabilities_device_id_house_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."house_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_capabilities" ADD CONSTRAINT "house_capabilities_source_id_house_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."house_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_devices" ADD CONSTRAINT "house_devices_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_devices" ADD CONSTRAINT "house_devices_source_id_house_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."house_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_devices" ADD CONSTRAINT "house_devices_room_id_house_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."house_rooms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_for_you" ADD CONSTRAINT "house_for_you_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_for_you" ADD CONSTRAINT "house_for_you_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_groups" ADD CONSTRAINT "house_groups_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_people_map" ADD CONSTRAINT "house_people_map_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_people_map" ADD CONSTRAINT "house_people_map_source_id_house_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."house_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_people_map" ADD CONSTRAINT "house_people_map_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_permissions" ADD CONSTRAINT "house_permissions_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_permissions" ADD CONSTRAINT "house_permissions_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_rooms" ADD CONSTRAINT "house_rooms_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_rooms" ADD CONSTRAINT "house_rooms_group_id_house_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."house_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_sources" ADD CONSTRAINT "house_sources_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_sources" ADD CONSTRAINT "house_sources_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_sources" ADD CONSTRAINT "house_sources_connection_id_catalog_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."catalog_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "houses" ADD CONSTRAINT "houses_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "house_actions_house_ctx_idx" ON "house_actions" USING btree ("house_id","ha_context_id") WHERE "house_actions"."ha_context_id" is not null;--> statement-breakpoint
CREATE INDEX "house_actions_pending_idx" ON "house_actions" USING btree ("created_at") WHERE "house_actions"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "house_actions_created_idx" ON "house_actions" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "house_actions_request_uidx" ON "house_actions" USING btree ("burrow_id","actor_id","op","request_id") WHERE "house_actions"."request_id" is not null;--> statement-breakpoint
CREATE INDEX "house_capabilities_device_pos_idx" ON "house_capabilities" USING btree ("device_id","position");--> statement-breakpoint
CREATE INDEX "house_capabilities_house_entity_idx" ON "house_capabilities" USING btree ("house_id","entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "house_capabilities_source_ext_uidx" ON "house_capabilities" USING btree ("source_id","external_id");--> statement-breakpoint
CREATE INDEX "house_devices_house_place_idx" ON "house_devices" USING btree ("house_id","placement","room_id");--> statement-breakpoint
CREATE UNIQUE INDEX "house_devices_source_ext_uidx" ON "house_devices" USING btree ("source_id","external_id");--> statement-breakpoint
CREATE INDEX "house_groups_house_pos_idx" ON "house_groups" USING btree ("house_id","position");--> statement-breakpoint
CREATE INDEX "house_people_map_house_idx" ON "house_people_map" USING btree ("house_id");--> statement-breakpoint
CREATE UNIQUE INDEX "house_people_map_source_user_uidx" ON "house_people_map" USING btree ("source_id","ha_user_id");--> statement-breakpoint
CREATE INDEX "house_rooms_house_group_idx" ON "house_rooms" USING btree ("house_id","group_id","position");--> statement-breakpoint
CREATE INDEX "house_sources_house_idx" ON "house_sources" USING btree ("house_id");--> statement-breakpoint
CREATE UNIQUE INDEX "house_sources_house_conn_uidx" ON "house_sources" USING btree ("house_id","connection_id") WHERE "house_sources"."connection_id" is not null;