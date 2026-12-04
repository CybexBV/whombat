CREATE TABLE "finance_bank_link_accounts" (
	"link_id" text NOT NULL,
	"burrow_id" text NOT NULL,
	"provider_account_id" text NOT NULL,
	"iban" text,
	"name" text DEFAULT '' NOT NULL,
	"subtype" text,
	"currency" text,
	"consent_ends_at" timestamp with time zone,
	"consent_invalid" boolean DEFAULT false NOT NULL,
	"status" text NOT NULL,
	"behind" text,
	"behind_since" timestamp with time zone,
	"through" date,
	"fetched_at" timestamp with time zone,
	"start_day" date,
	"start_closing" bigint,
	"last_wait" jsonb,
	"last_read_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "finance_bank_link_accounts_pk" PRIMARY KEY("link_id","provider_account_id")
);
--> statement-breakpoint
CREATE TABLE "finance_bank_links" (
	"id" text PRIMARY KEY NOT NULL,
	"burrow_id" text NOT NULL,
	"provider" text NOT NULL,
	"client_id_enc" text NOT NULL,
	"client_secret_enc" text NOT NULL,
	"client_id_end" text NOT NULL,
	"problem" text,
	"problem_since" timestamp with time zone,
	"last_read_at" timestamp with time zone,
	"next_read_at" timestamp with time zone,
	"last_stored" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "finance_bank_lines" ADD COLUMN "provider_tx_id" text;--> statement-breakpoint
ALTER TABLE "finance_bank_lines" ADD COLUMN "provider_ref" text;--> statement-breakpoint
ALTER TABLE "finance_bank_statements" ADD COLUMN "to_at_local" boolean;--> statement-breakpoint
ALTER TABLE "finance_module" ADD COLUMN "bank_link_pilot" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_bank_link_accounts" ADD CONSTRAINT "finance_bank_link_accounts_link_id_finance_bank_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."finance_bank_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_link_accounts" ADD CONSTRAINT "finance_bank_link_accounts_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_bank_links" ADD CONSTRAINT "finance_bank_links_burrow_id_burrows_id_fk" FOREIGN KEY ("burrow_id") REFERENCES "public"."burrows"("id") ON DELETE cascade ON UPDATE no action;