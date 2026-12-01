CREATE TABLE "helpdesk_cursors" (
	"connection_id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"baseline_at" timestamp with time zone,
	"baseline_box_at" timestamp with time zone,
	"since" timestamp with time zone NOT NULL,
	"seen" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"done" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"newest" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"next_since" timestamp with time zone,
	"list_since" timestamp with time zone,
	"anchors" jsonb,
	"restarts" integer DEFAULT 0 NOT NULL,
	"ties" jsonb,
	"thread" jsonb,
	"retries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"wait_until" timestamp with time zone,
	"checked_at" timestamp with time zone,
	"succeeded_at" timestamp with time zone,
	"problem_code" text,
	"problem" text,
	"notice_code" text,
	"notice" text,
	"notice_until" timestamp with time zone,
	"notice_count" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "helpdesk_items" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"key" text NOT NULL,
	"event" text NOT NULL,
	"product" text NOT NULL,
	"ticket_id" text NOT NULL,
	"subject" text NOT NULL,
	"requester" text NOT NULL,
	"priority" integer,
	"status" integer,
	"ticket_type" text,
	"group_id" text,
	"group_name" text,
	"excerpt" text NOT NULL,
	"url" text NOT NULL,
	"happened_at" timestamp with time zone NOT NULL,
	"mirrored_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "automations" ADD COLUMN "helpdesk_active_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "helpdesk_cursors" ADD CONSTRAINT "helpdesk_cursors_connection_id_catalog_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."catalog_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_cursors" ADD CONSTRAINT "helpdesk_cursors_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_items" ADD CONSTRAINT "helpdesk_items_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_items" ADD CONSTRAINT "helpdesk_items_connection_id_catalog_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."catalog_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "helpdesk_items_connection_key_idx" ON "helpdesk_items" USING btree ("connection_id","key");--> statement-breakpoint
CREATE INDEX "helpdesk_items_burrow_idx" ON "helpdesk_items" USING btree ("burrow_id","mirrored_at");