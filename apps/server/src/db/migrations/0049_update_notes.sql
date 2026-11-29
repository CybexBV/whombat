CREATE TABLE "update_notes" (
	"burrow_id" text NOT NULL,
	"release_id" text NOT NULL,
	"from_release" text NOT NULL,
	"installed_at" timestamp with time zone NOT NULL,
	"facts" jsonb NOT NULL,
	"state" text NOT NULL,
	"note" text,
	"dispatch_id" text,
	"started_at" timestamp with time zone NOT NULL,
	"written_at" timestamp with time zone,
	CONSTRAINT "update_notes_pk" PRIMARY KEY("burrow_id","release_id"),
	CONSTRAINT "update_notes_state" CHECK ("update_notes"."state" IN ('writing', 'written', 'plain'))
);
--> statement-breakpoint
ALTER TABLE "runtime_releases" ADD COLUMN "runs" jsonb;--> statement-breakpoint
ALTER TABLE "update_notes" ADD CONSTRAINT "update_notes_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;