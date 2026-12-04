ALTER TABLE "principals" ADD COLUMN "revoked_at" timestamp with time zone;
--> statement-breakpoint
CREATE TABLE "house_room_screens" (
	"id" text PRIMARY KEY NOT NULL,
	"house_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"room_id" text,
	"endpoint_id" text NOT NULL,
	"principal_id" text NOT NULL,
	"name" text NOT NULL,
	"device" text,
	"camera_device_id" text,
	"size" jsonb,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "house_room_screens" ADD CONSTRAINT "house_room_screens_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "house_room_screens" ADD CONSTRAINT "house_room_screens_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "house_room_screens" ADD CONSTRAINT "house_room_screens_room_id_house_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."house_rooms"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "house_room_screens" ADD CONSTRAINT "house_room_screens_endpoint_id_appliance_endpoints_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "public"."appliance_endpoints"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "house_room_screens" ADD CONSTRAINT "house_room_screens_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "house_room_screens" ADD CONSTRAINT "house_room_screens_camera_device_id_house_devices_id_fk" FOREIGN KEY ("camera_device_id") REFERENCES "public"."house_devices"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "house_room_screens_house_idx" ON "house_room_screens" USING btree ("house_id");
--> statement-breakpoint
CREATE INDEX "house_room_screens_room_idx" ON "house_room_screens" USING btree ("room_id") WHERE "house_room_screens"."room_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "house_room_screens_endpoint_uidx" ON "house_room_screens" USING btree ("endpoint_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "house_room_screens_principal_uidx" ON "house_room_screens" USING btree ("principal_id");
