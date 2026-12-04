CREATE TABLE "house_inventories" (
	"house_id" text NOT NULL,
	"source_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"snapshot" jsonb,
	"read_at" timestamp with time zone,
	"admin_token_enc" text,
	"admin_token_expires_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "house_inventories_pk" PRIMARY KEY("house_id","source_id")
);
--> statement-breakpoint
CREATE TABLE "house_inventory_decisions" (
	"house_id" text NOT NULL,
	"source_id" text NOT NULL,
	"item_kind" text NOT NULL,
	"item_key" text NOT NULL,
	"decision" text NOT NULL,
	"note" text,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "house_inventory_decisions_pk" PRIMARY KEY("house_id","source_id","item_kind","item_key")
);
--> statement-breakpoint
ALTER TABLE "house_inventories" ADD CONSTRAINT "house_inventories_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_inventories" ADD CONSTRAINT "house_inventories_source_id_house_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."house_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_inventories" ADD CONSTRAINT "house_inventories_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_inventory_decisions" ADD CONSTRAINT "house_inventory_decisions_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_inventory_decisions" ADD CONSTRAINT "house_inventory_decisions_source_id_house_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."house_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "house_inventories_token_exp_idx" ON "house_inventories" USING btree ("admin_token_expires_at") WHERE "house_inventories"."admin_token_expires_at" is not null;--> statement-breakpoint
CREATE INDEX "house_inventory_decisions_source_idx" ON "house_inventory_decisions" USING btree ("house_id","source_id");