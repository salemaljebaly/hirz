CREATE TABLE "accounts" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"plan" text DEFAULT 'free' NOT NULL,
	"next_plan" text,
	"cents" integer,
	"size" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"customer" text,
	"method" text,
	"card" jsonb,
	"started_at" timestamp with time zone,
	"period_end" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_period" CHECK (("accounts"."started_at" is null) = ("accounts"."period_end" is null))
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid,
	"org_name" text NOT NULL,
	"number" integer GENERATED ALWAYS AS IDENTITY (sequence name "invoices_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"plan" text NOT NULL,
	"cents" integer NOT NULL,
	"from" timestamp with time zone NOT NULL,
	"until" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"charge" text,
	"asked_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lost" integer DEFAULT 0 NOT NULL,
	"problem" text,
	"receipt" text,
	"next_try_at" timestamp with time zone,
	"busy_until" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoices_state" CHECK ("invoices"."state" in ('open','unknown','failed','paid','void')),
	CONSTRAINT "invoices_paid" CHECK (("invoices"."state" = 'paid') = ("invoices"."paid_at" is not null)),
	CONSTRAINT "invoices_cents" CHECK ("invoices"."cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "usage_days" (
	"org_id" uuid NOT NULL,
	"day" date NOT NULL,
	"requests" bigint NOT NULL,
	CONSTRAINT "usage_days_org_id_day_pk" PRIMARY KEY("org_id","day")
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_days" ADD CONSTRAINT "usage_days_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_period_end_index" ON "accounts" USING btree ("period_end");--> statement-breakpoint
CREATE INDEX "invoices_org_id_id_index" ON "invoices" USING btree ("org_id","id");--> statement-breakpoint
CREATE INDEX "invoices_next_try_at_index" ON "invoices" USING btree ("next_try_at") WHERE state in ('open', 'unknown', 'failed');--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_charge" ON "invoices" USING btree ("charge");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_period_once" ON "invoices" USING btree ("org_id","from") WHERE kind = 'period';--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_one_change" ON "invoices" USING btree ("org_id") WHERE kind <> 'period' and state in ('open', 'unknown', 'failed');