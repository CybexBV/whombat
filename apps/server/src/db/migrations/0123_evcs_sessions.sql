CREATE TABLE "evcs_sessions" (
	"connection_id" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"energy_kwh" double precision NOT NULL,
	"charging_s" integer NOT NULL,
	CONSTRAINT "evcs_sessions_pk" PRIMARY KEY("connection_id","started_at")
);
--> statement-breakpoint
ALTER TABLE "evcs_sessions" ADD CONSTRAINT "evcs_sessions_connection_id_catalog_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."catalog_connections"("id") ON DELETE cascade ON UPDATE no action;