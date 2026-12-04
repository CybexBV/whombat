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
	"move_at" timestamp with time zone,
	"not_before" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "house_history_forget" (
	"capability_id" text PRIMARY KEY NOT NULL,
	"marked_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "house_sources" ADD COLUMN "energy_prefs" jsonb;
--> statement-breakpoint
ALTER TABLE "house_history_imports" ADD CONSTRAINT "house_history_imports_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_history_imports" ADD CONSTRAINT "house_history_imports_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_history_imports" ADD CONSTRAINT "house_history_imports_source_id_house_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."house_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_history_imports" ADD CONSTRAINT "house_history_imports_device_id_house_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."house_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "house_history_short_bucket_idx" ON "house_history_short" USING btree ("bucket_start");--> statement-breakpoint
CREATE INDEX "house_history_imports_source_state_idx" ON "house_history_imports" USING btree ("source_id","state","created_at");--> statement-breakpoint
CREATE INDEX "house_history_imports_house_device_idx" ON "house_history_imports" USING btree ("house_id","device_id","created_at");--> statement-breakpoint
CREATE FUNCTION public.house_history_forget_capability() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  INSERT INTO public.house_history_forget (capability_id, marked_at) VALUES (OLD.id, now())
  ON CONFLICT (capability_id) DO UPDATE SET marked_at = excluded.marked_at;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER house_capabilities_forget_history AFTER DELETE ON public.house_capabilities FOR EACH ROW EXECUTE FUNCTION public.house_history_forget_capability();
