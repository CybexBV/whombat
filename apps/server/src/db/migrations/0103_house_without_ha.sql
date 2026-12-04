CREATE TABLE "house_presence_keys" (
	"peer_id" text PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"house_id" text NOT NULL,
	"principal_id" text NOT NULL,
	"parent_endpoint_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "house_room_screens" ADD COLUMN "picks" jsonb DEFAULT '{"doors":[],"scenes":[],"calendar":null}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "house_sources" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "house_sources" ADD COLUMN "retired_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "houses" ADD COLUMN "energy_picks" jsonb;--> statement-breakpoint
ALTER TABLE "house_presence_keys" ADD CONSTRAINT "house_presence_keys_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_presence_keys" ADD CONSTRAINT "house_presence_keys_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_presence_keys" ADD CONSTRAINT "house_presence_keys_parent_endpoint_id_appliance_endpoints_id_fk" FOREIGN KEY ("parent_endpoint_id") REFERENCES "public"."appliance_endpoints"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "house_presence_keys_endpoint_house_uidx" ON "house_presence_keys" USING btree ("parent_endpoint_id","house_id");--> statement-breakpoint
CREATE INDEX "house_presence_keys_house_principal_idx" ON "house_presence_keys" USING btree ("house_id","principal_id");