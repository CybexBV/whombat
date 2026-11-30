CREATE TABLE "member_invites" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"name" text NOT NULL,
	"access" text NOT NULL,
	"secret_hash" text NOT NULL,
	"created_by_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"used_by_principal_id" text,
	"withdrawn_at" timestamp with time zone,
	CONSTRAINT "member_invites_secret_hash_unique" UNIQUE("secret_hash")
);
--> statement-breakpoint
ALTER TABLE "dispatches" ADD COLUMN "asked_by_id" text;--> statement-breakpoint
ALTER TABLE "dispatches" ADD COLUMN "capped" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "t3_watches" ADD COLUMN "origin_dispatch_id" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "assistant_listens" text;--> statement-breakpoint
ALTER TABLE "principals" ADD COLUMN "member_access" text;--> statement-breakpoint
ALTER TABLE "principals" ADD COLUMN "member_removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "principals" ADD COLUMN "invited_by_id" text;--> statement-breakpoint
ALTER TABLE "member_invites" ADD CONSTRAINT "member_invites_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "member_invites_burrow_idx" ON "member_invites" USING btree ("burrow_id");