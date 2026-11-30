ALTER TABLE "appliance_passkeys" ADD COLUMN "owner_record" jsonb;--> statement-breakpoint
ALTER TABLE "appliance_passkeys" ADD COLUMN "owner_record_acked" bigint;