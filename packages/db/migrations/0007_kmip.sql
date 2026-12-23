CREATE TABLE "kmip_certificates" (
	"fingerprint" text PRIMARY KEY NOT NULL,
	"client_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kmip_clients" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"last_used_at" timestamp with time zone,
	"last_address" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kmip_clients_projectId_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "kmip_clients_orgId_id_unique" UNIQUE("org_id","id")
);
--> statement-breakpoint
CREATE TABLE "server_authorities" (
	"name" text PRIMARY KEY NOT NULL,
	"certificate" text NOT NULL,
	"sealed" "bytea" NOT NULL,
	"wrapped" "bytea" NOT NULL,
	"root_key_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "kms_keys" ADD COLUMN "kmip_client_id" uuid;--> statement-breakpoint
ALTER TABLE "kms_keys" ADD COLUMN "kmip" jsonb;--> statement-breakpoint
ALTER TABLE "kmip_certificates" ADD CONSTRAINT "kmip_certificates_org_id_client_id_kmip_clients_org_id_id_fk" FOREIGN KEY ("org_id","client_id") REFERENCES "public"."kmip_clients"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kmip_clients" ADD CONSTRAINT "kmip_clients_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kmip_certificates_client_id_index" ON "kmip_certificates" USING btree ("client_id");--> statement-breakpoint
ALTER TABLE "kms_keys" ADD CONSTRAINT "kms_keys_kmip_client_id_kmip_clients_id_fk" FOREIGN KEY ("kmip_client_id") REFERENCES "public"."kmip_clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kms_keys_kmip_client_id_index" ON "kms_keys" USING btree ("kmip_client_id");