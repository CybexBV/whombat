CREATE TABLE "t3_launches" (
	"burrow_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"request_id" text NOT NULL,
	"dispatch_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"thread_root_id" text,
	"person_id" text,
	"title" text NOT NULL,
	"credential_version" integer NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"thread_id" text,
	"answered_at" timestamp with time zone,
	"told_at" timestamp with time zone,
	CONSTRAINT "t3_launches_pk" PRIMARY KEY("connection_id","request_id")
);
--> statement-breakpoint
ALTER TABLE "t3_watches" ADD COLUMN "finish_line" text;--> statement-breakpoint
ALTER TABLE "t3_watches" ADD COLUMN "finish" jsonb;--> statement-breakpoint
ALTER TABLE "t3_watches" ADD COLUMN "go_ahead_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "t3_launches" ADD CONSTRAINT "t3_launches_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "t3_launches" ADD CONSTRAINT "t3_launches_connection_id_catalog_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."catalog_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "t3_launches" ADD CONSTRAINT "t3_launches_agent_id_principals_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "t3_launches" ADD CONSTRAINT "t3_launches_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "t3_launches" ADD CONSTRAINT "t3_launches_person_id_principals_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "t3_launches_unanswered_idx" ON "t3_launches" USING btree ("sent_at") WHERE "t3_launches"."answered_at" is null and "t3_launches"."told_at" is null;