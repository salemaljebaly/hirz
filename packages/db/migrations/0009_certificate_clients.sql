CREATE TABLE "acme_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"thumbprint" text NOT NULL,
	"key" jsonb NOT NULL,
	"contact" text[] DEFAULT '{}' NOT NULL,
	"state" text DEFAULT 'valid' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "acme_accounts_clientId_thumbprint_unique" UNIQUE("client_id","thumbprint"),
	CONSTRAINT "acme_accounts_orgId_id_unique" UNIQUE("org_id","id")
);
--> statement-breakpoint
CREATE TABLE "certificate_clients" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sealed" "bytea" NOT NULL,
	"receiver" jsonb,
	"receiver_sealed" "bytea",
	"problem" text,
	"problem_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certificate_clients_projectId_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "certificate_clients_orgId_id_unique" UNIQUE("org_id","id")
);
--> statement-breakpoint
CREATE TABLE "certificate_orders" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"account_id" uuid,
	"reference" text,
	"replaces" text,
	"names" text[] NOT NULL,
	"proofs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" text NOT NULL,
	"request_id" uuid,
	"certificate_id" uuid,
	"version" integer,
	"problem" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certificate_orders_clientId_reference_unique" UNIQUE("client_id","reference")
);
--> statement-breakpoint
ALTER TABLE "acme_accounts" ADD CONSTRAINT "acme_accounts_org_id_client_id_certificate_clients_org_id_id_fk" FOREIGN KEY ("org_id","client_id") REFERENCES "public"."certificate_clients"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_clients" ADD CONSTRAINT "certificate_clients_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_clients" ADD CONSTRAINT "certificate_clients_org_id_profile_id_certificate_profiles_org_id_id_fk" FOREIGN KEY ("org_id","profile_id") REFERENCES "public"."certificate_profiles"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_orders" ADD CONSTRAINT "certificate_orders_certificate_id_certificates_id_fk" FOREIGN KEY ("certificate_id") REFERENCES "public"."certificates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_orders" ADD CONSTRAINT "certificate_orders_org_id_client_id_certificate_clients_org_id_id_fk" FOREIGN KEY ("org_id","client_id") REFERENCES "public"."certificate_clients"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_orders" ADD CONSTRAINT "certificate_orders_org_id_account_id_acme_accounts_org_id_id_fk" FOREIGN KEY ("org_id","account_id") REFERENCES "public"."acme_accounts"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "certificate_clients_profile_id_index" ON "certificate_clients" USING btree ("profile_id");--> statement-breakpoint
CREATE INDEX "certificate_orders_account_id_index" ON "certificate_orders" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "certificate_orders_request_id_index" ON "certificate_orders" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "certificate_orders_certificate_id_index" ON "certificate_orders" USING btree ("certificate_id");--> statement-breakpoint
CREATE INDEX "certificate_orders_expires_at_index" ON "certificate_orders" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "certificate_profiles" DROP COLUMN "doors";