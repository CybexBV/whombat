ALTER TABLE "house_devices" ADD COLUMN "ha_identifiers" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "house_devices" ADD COLUMN "ha_connections" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "house_devices" ADD COLUMN "ha_serial_number" text;--> statement-breakpoint
ALTER TABLE "house_devices" ADD COLUMN "origin_ha_source_id" text;--> statement-breakpoint
ALTER TABLE "house_devices" ADD COLUMN "origin_ha_device_id" text;--> statement-breakpoint
ALTER TABLE "house_devices" ADD COLUMN "origin_ha_external_id" text;--> statement-breakpoint
ALTER TABLE "house_devices" ADD COLUMN "origin_ha_entity_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "house_capabilities" ADD COLUMN "origin_ha_entity_id" text;--> statement-breakpoint
CREATE TABLE "house_moves" (
	"id" text PRIMARY KEY NOT NULL,
	"house_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"scope" text NOT NULL,
	"state" text DEFAULT 'prepared' NOT NULL,
	"ha_source_id" text NOT NULL,
	"native_source_id" text NOT NULL,
	"native_integration" text NOT NULL,
	"sharing" text NOT NULL,
	"device_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"plan" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"dependants" jsonb NOT NULL,
	"rollback_snapshot" jsonb,
	"check_result" jsonb,
	"rewritten_automation_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"switched_at" timestamp with time zone,
	"checked_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"rolled_back_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "house_bridge_hidden" (
	"id" text PRIMARY KEY NOT NULL,
	"house_id" text NOT NULL,
	"move_id" text NOT NULL,
	"ha_source_id" text NOT NULL,
	"ha_device_id" text,
	"ha_external_id" text,
	"ha_entity_id" text,
	"permanent" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "house_ha_automation_handoffs" (
	"house_id" text NOT NULL,
	"move_id" text NOT NULL,
	"ha_source_id" text NOT NULL,
	"ha_automation_entity_id" text NOT NULL,
	"ha_automation_name" text NOT NULL,
	"replacement_automation_id" text,
	"replacement_on" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'waiting_replacement' NOT NULL,
	"ha_context_id" text,
	"turned_off_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "house_ha_automation_handoffs_pk" PRIMARY KEY("move_id","ha_automation_entity_id")
);
--> statement-breakpoint
ALTER TABLE "house_moves" ADD CONSTRAINT "house_moves_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_moves" ADD CONSTRAINT "house_moves_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_moves" ADD CONSTRAINT "house_moves_ha_source_id_house_sources_id_fk" FOREIGN KEY ("ha_source_id") REFERENCES "public"."house_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_moves" ADD CONSTRAINT "house_moves_native_source_id_house_sources_id_fk" FOREIGN KEY ("native_source_id") REFERENCES "public"."house_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_moves" ADD CONSTRAINT "house_moves_created_by_id_principals_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_bridge_hidden" ADD CONSTRAINT "house_bridge_hidden_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_bridge_hidden" ADD CONSTRAINT "house_bridge_hidden_move_id_house_moves_id_fk" FOREIGN KEY ("move_id") REFERENCES "public"."house_moves"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_bridge_hidden" ADD CONSTRAINT "house_bridge_hidden_ha_source_id_house_sources_id_fk" FOREIGN KEY ("ha_source_id") REFERENCES "public"."house_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_ha_automation_handoffs" ADD CONSTRAINT "house_ha_automation_handoffs_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_ha_automation_handoffs" ADD CONSTRAINT "house_ha_automation_handoffs_move_id_house_moves_id_fk" FOREIGN KEY ("move_id") REFERENCES "public"."house_moves"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_ha_automation_handoffs" ADD CONSTRAINT "house_ha_automation_handoffs_ha_source_id_house_sources_id_fk" FOREIGN KEY ("ha_source_id") REFERENCES "public"."house_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "house_moves_house_state_idx" ON "house_moves" USING btree ("house_id","state");--> statement-breakpoint
CREATE INDEX "house_moves_native_source_idx" ON "house_moves" USING btree ("house_id","native_source_id");--> statement-breakpoint
CREATE INDEX "house_bridge_hidden_source_idx" ON "house_bridge_hidden" USING btree ("house_id","ha_source_id");--> statement-breakpoint
CREATE INDEX "house_bridge_hidden_move_idx" ON "house_bridge_hidden" USING btree ("move_id");--> statement-breakpoint
CREATE INDEX "house_ha_automation_handoffs_house_ent_idx" ON "house_ha_automation_handoffs" USING btree ("house_id","ha_automation_entity_id");
