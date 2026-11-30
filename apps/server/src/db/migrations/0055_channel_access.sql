CREATE TABLE "channel_members" (
	"conversation_id" text NOT NULL,
	"principal_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"added_at" timestamp with time zone NOT NULL,
	"added_by_id" text,
	CONSTRAINT "channel_members_conversation_id_principal_id_pk" PRIMARY KEY("conversation_id","principal_id")
);
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "channel_visibility" text;--> statement-breakpoint
ALTER TABLE "member_invites" ADD COLUMN "role" text;--> statement-breakpoint
ALTER TABLE "member_invites" ADD COLUMN "channel_ids" jsonb;--> statement-breakpoint
ALTER TABLE "principals" ADD COLUMN "member_role" text;--> statement-breakpoint
ALTER TABLE "channel_members" ADD CONSTRAINT "channel_members_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_members" ADD CONSTRAINT "channel_members_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_members_principal_idx" ON "channel_members" USING btree ("principal_id");