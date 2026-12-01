CREATE TABLE "channel_notify" (
	"conversation_id" text NOT NULL,
	"principal_id" text NOT NULL,
	"notify" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "channel_notify_conversation_id_principal_id_pk" PRIMARY KEY("conversation_id","principal_id")
);
--> statement-breakpoint
ALTER TABLE "channel_notify" ADD CONSTRAINT "channel_notify_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_notify" ADD CONSTRAINT "channel_notify_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_notify_principal_idx" ON "channel_notify" USING btree ("principal_id");