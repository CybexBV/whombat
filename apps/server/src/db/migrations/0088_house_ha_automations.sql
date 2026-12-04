CREATE TABLE "house_ha_automation_snapshots" (
	"house_id" text NOT NULL,
	"source_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"snapshot" jsonb,
	"read_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "house_ha_automation_snapshots_pk" PRIMARY KEY("house_id","source_id")
);
--> statement-breakpoint
CREATE TABLE "house_ha_automation_imports" (
	"id" text PRIMARY KEY NOT NULL,
	"house_id" text NOT NULL,
	"source_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"item_kind" text NOT NULL,
	"ha_entity_id" text NOT NULL,
	"ha_source_id" text,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"program" jsonb,
	"sequence" jsonb,
	"helper_definition" jsonb,
	"helper_state" jsonb,
	"select_option_map" jsonb,
	"scene" jsonb,
	"changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ha_enabled_last_seen" boolean DEFAULT false NOT NULL,
	"both_on_since" timestamp with time zone,
	"ha_switched_off_at" timestamp with time zone,
	"imported_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "house_ha_automation_snapshots" ADD CONSTRAINT "house_ha_automation_snapshots_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_ha_automation_snapshots" ADD CONSTRAINT "house_ha_automation_snapshots_source_id_house_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."house_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_ha_automation_snapshots" ADD CONSTRAINT "house_ha_automation_snapshots_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_ha_automation_imports" ADD CONSTRAINT "house_ha_automation_imports_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_ha_automation_imports" ADD CONSTRAINT "house_ha_automation_imports_source_id_house_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."house_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_ha_automation_imports" ADD CONSTRAINT "house_ha_automation_imports_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "house_ha_automation_imports_source_entity_uidx" ON "house_ha_automation_imports" USING btree ("house_id","source_id","item_kind","ha_entity_id");--> statement-breakpoint
CREATE INDEX "house_ha_automation_imports_house_kind_idx" ON "house_ha_automation_imports" USING btree ("house_id","item_kind");
