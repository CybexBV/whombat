CREATE TABLE "chat_thread_engines" (
	"root_id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"engine" text DEFAULT 'hermes' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_thread_engines_engine" CHECK ("chat_thread_engines"."engine" IN ('hermes', 'digger'))
);
--> statement-breakpoint
ALTER TABLE "dispatches" ADD COLUMN "engine" text DEFAULT 'hermes' NOT NULL;--> statement-breakpoint
ALTER TABLE "hermes_session_drops" ADD COLUMN "dispatch_ids" text[];--> statement-breakpoint
ALTER TABLE "burrows" ADD COLUMN "digger_new_chats" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_thread_engines" ADD CONSTRAINT "chat_thread_engines_root_id_messages_id_fk" FOREIGN KEY ("root_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_thread_engines" ADD CONSTRAINT "chat_thread_engines_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_thread_engines_conv_idx" ON "chat_thread_engines" USING btree ("conversation_id");--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_engine" CHECK ("dispatches"."engine" IN ('hermes', 'digger'));