CREATE TABLE "house_scenes" (
	"id" text PRIMARY KEY NOT NULL,
	"house_id" text NOT NULL,
	"room_id" text,
	"name" text NOT NULL,
	"icon" text,
	"position" integer DEFAULT 0 NOT NULL,
	"actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "house_actions" ADD COLUMN "scene_id" text;--> statement-breakpoint
ALTER TABLE "house_scenes" ADD CONSTRAINT "house_scenes_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_scenes" ADD CONSTRAINT "house_scenes_room_id_house_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."house_rooms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "house_scenes_house_pos_idx" ON "house_scenes" USING btree ("house_id","position");
