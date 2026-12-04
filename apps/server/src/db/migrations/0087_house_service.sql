ALTER TABLE "appliance_state" ADD COLUMN "house_service_token_enc" text;
--> statement-breakpoint
ALTER TABLE "house_sources" ADD COLUMN "native_instance_id" text;
--> statement-breakpoint
ALTER TABLE "house_sources" ADD COLUMN "native_integration" text;
--> statement-breakpoint
CREATE UNIQUE INDEX "house_sources_house_native_uidx" ON "house_sources" USING btree ("house_id","native_instance_id") WHERE "house_sources"."native_instance_id" IS NOT NULL;
