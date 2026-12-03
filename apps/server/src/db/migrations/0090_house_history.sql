CREATE TABLE "house_history_hourly" (
	"house_id" text NOT NULL,
	"capability_id" text NOT NULL,
	"bucket_start" timestamp with time zone NOT NULL,
	"stat_kind" text NOT NULL,
	"unit" text NOT NULL,
	"mean" double precision,
	"min" double precision,
	"max" double precision,
	"sum" double precision,
	"state" double precision,
	"change" double precision,
	"samples" integer DEFAULT 1 NOT NULL,
	"covered_ms" integer DEFAULT 0 NOT NULL,
	"origin" text DEFAULT 'whombat' NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "house_history_hourly_pk" PRIMARY KEY("capability_id","bucket_start")
);
--> statement-breakpoint
CREATE TABLE "house_history_short" (
	"house_id" text NOT NULL,
	"capability_id" text NOT NULL,
	"bucket_start" timestamp with time zone NOT NULL,
	"stat_kind" text NOT NULL,
	"unit" text NOT NULL,
	"mean" double precision,
	"min" double precision,
	"max" double precision,
	"sum" double precision,
	"state" double precision,
	"change" double precision,
	"samples" integer DEFAULT 1 NOT NULL,
	"covered_ms" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "house_history_short_pk" PRIMARY KEY("capability_id","bucket_start")
);
--> statement-breakpoint
CREATE TABLE "house_history_imports" (
	"id" text PRIMARY KEY NOT NULL,
	"house_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"source_id" text NOT NULL,
	"device_id" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"mappings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"imported_hours" integer DEFAULT 0 NOT NULL,
	"skipped_overlap_hours" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"error_detail" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "house_history_hourly" ADD CONSTRAINT "house_history_hourly_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_history_hourly" ADD CONSTRAINT "house_history_hourly_capability_id_house_capabilities_id_fk" FOREIGN KEY ("capability_id") REFERENCES "public"."house_capabilities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_history_short" ADD CONSTRAINT "house_history_short_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_history_short" ADD CONSTRAINT "house_history_short_capability_id_house_capabilities_id_fk" FOREIGN KEY ("capability_id") REFERENCES "public"."house_capabilities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_history_imports" ADD CONSTRAINT "house_history_imports_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_history_imports" ADD CONSTRAINT "house_history_imports_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_history_imports" ADD CONSTRAINT "house_history_imports_source_id_house_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."house_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_history_imports" ADD CONSTRAINT "house_history_imports_device_id_house_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."house_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "house_history_hourly_house_bucket_idx" ON "house_history_hourly" USING btree ("house_id","stat_kind","bucket_start");--> statement-breakpoint
CREATE INDEX "house_history_short_bucket_idx" ON "house_history_short" USING btree ("bucket_start");--> statement-breakpoint
CREATE INDEX "house_history_short_house_bucket_idx" ON "house_history_short" USING btree ("house_id","stat_kind","bucket_start");--> statement-breakpoint
CREATE INDEX "house_history_imports_source_state_idx" ON "house_history_imports" USING btree ("source_id","state","created_at");--> statement-breakpoint
CREATE INDEX "house_history_imports_house_device_idx" ON "house_history_imports" USING btree ("house_id","device_id","created_at");