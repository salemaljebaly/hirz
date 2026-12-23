CREATE TABLE "certificate_authority_versions" (
	"authority_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"key_version" integer NOT NULL,
	"issuer_id" uuid,
	"issuer_key_version" integer,
	"request" text,
	"certificate" text,
	"chain" text DEFAULT '' NOT NULL,
	"sealed" "bytea" NOT NULL,
	"serial" text,
	"fingerprint" text,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"reason" text,
	"list_number" bigint DEFAULT 0 NOT NULL,
	"list" "bytea",
	"list_ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certificate_authority_versions_authority_id_version_pk" PRIMARY KEY("authority_id","version"),
	CONSTRAINT "certificate_authority_versions_issuerId_serial_unique" UNIQUE("issuer_id","serial")
);
--> statement-breakpoint
CREATE TABLE "certificate_authorities" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"parent_id" uuid,
	"state" text DEFAULT 'on' NOT NULL,
	"subject" jsonb NOT NULL,
	"key_kind" text NOT NULL,
	"days" integer NOT NULL,
	"path_length" integer,
	"permitted" text[] DEFAULT '{}' NOT NULL,
	"excluded" text[] DEFAULT '{}' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"next_renewal_at" timestamp with time zone,
	"connection_id" uuid,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"told_days" integer,
	"problem" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certificate_authorities_projectId_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "certificate_authorities_orgId_id_unique" UNIQUE("org_id","id")
);
--> statement-breakpoint
CREATE TABLE "certificate_profiles" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"authority_id" uuid NOT NULL,
	"permitted" text[] DEFAULT '{}' NOT NULL,
	"excluded" text[] DEFAULT '{}' NOT NULL,
	"wildcards" boolean DEFAULT false NOT NULL,
	"key_kinds" text[] NOT NULL,
	"usages" text[] NOT NULL,
	"days" integer NOT NULL,
	"max_days" integer NOT NULL,
	"renew_days" integer,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"doors" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certificate_profiles_projectId_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "certificate_profiles_orgId_id_unique" UNIQUE("org_id","id")
);
--> statement-breakpoint
CREATE TABLE "certificate_versions" (
	"certificate_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"authority_id" uuid,
	"key_version" integer,
	"request" text,
	"reference" jsonb,
	"certificate" text,
	"chain" text DEFAULT '' NOT NULL,
	"sealed" "bytea",
	"serial" text,
	"fingerprint" text,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certificate_versions_certificate_id_version_pk" PRIMARY KEY("certificate_id","version"),
	CONSTRAINT "certificate_versions_authorityId_serial_unique" UNIQUE("authority_id","serial")
);
--> statement-breakpoint
CREATE TABLE "certificates" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"names" text[] NOT NULL,
	"subject" jsonb NOT NULL,
	"usages" text[] NOT NULL,
	"profile_id" uuid,
	"authority_id" uuid,
	"via" text NOT NULL,
	"owner_kind" text NOT NULL,
	"owner_id" text NOT NULL,
	"owner_name" text NOT NULL,
	"key_kind" text NOT NULL,
	"has_key" boolean NOT NULL,
	"days" integer NOT NULL,
	"renew_days" integer,
	"version" integer DEFAULT 0 NOT NULL,
	"state" text NOT NULL,
	"problem" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"next_try_at" timestamp with time zone,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"told_days" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certificates_orgId_id_unique" UNIQUE("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "certificate_authority_versions" ADD CONSTRAINT "certificate_authority_versions_org_id_authority_id_certificate_authorities_org_id_id_fk" FOREIGN KEY ("org_id","authority_id") REFERENCES "public"."certificate_authorities"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_authorities" ADD CONSTRAINT "certificate_authorities_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_authorities" ADD CONSTRAINT "certificate_authorities_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_authorities" ADD CONSTRAINT "certificate_authorities_org_id_parent_id_certificate_authorities_org_id_id_fk" FOREIGN KEY ("org_id","parent_id") REFERENCES "public"."certificate_authorities"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_profiles" ADD CONSTRAINT "certificate_profiles_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_profiles" ADD CONSTRAINT "certificate_profiles_org_id_authority_id_certificate_authorities_org_id_id_fk" FOREIGN KEY ("org_id","authority_id") REFERENCES "public"."certificate_authorities"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_versions" ADD CONSTRAINT "certificate_versions_authority_id_certificate_authorities_id_fk" FOREIGN KEY ("authority_id") REFERENCES "public"."certificate_authorities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_versions" ADD CONSTRAINT "certificate_versions_org_id_certificate_id_certificates_org_id_id_fk" FOREIGN KEY ("org_id","certificate_id") REFERENCES "public"."certificates"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_profile_id_certificate_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."certificate_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_authority_id_certificate_authorities_id_fk" FOREIGN KEY ("authority_id") REFERENCES "public"."certificate_authorities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "certificate_authority_versions_list_ends_at_index" ON "certificate_authority_versions" USING btree ("list_ends_at") WHERE list is not null;--> statement-breakpoint
CREATE INDEX "certificate_authorities_parent_id_index" ON "certificate_authorities" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "certificate_authorities_connection_id_index" ON "certificate_authorities" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "certificate_authorities_next_renewal_at_index" ON "certificate_authorities" USING btree ("next_renewal_at") WHERE next_renewal_at is not null;--> statement-breakpoint
CREATE INDEX "certificate_profiles_authority_id_index" ON "certificate_profiles" USING btree ("authority_id");--> statement-breakpoint
CREATE INDEX "certificate_versions_org_id_fingerprint_index" ON "certificate_versions" USING btree ("org_id","fingerprint");--> statement-breakpoint
CREATE INDEX "certificate_versions_authority_id_key_version_index" ON "certificate_versions" USING btree ("authority_id","key_version") WHERE revoked_at is not null;--> statement-breakpoint
CREATE INDEX "certificates_project_id_ends_at_index" ON "certificates" USING btree ("project_id","ends_at");--> statement-breakpoint
CREATE INDEX "certificates_project_id_name_index" ON "certificates" USING btree ("project_id","name");--> statement-breakpoint
CREATE INDEX "certificates_profile_id_index" ON "certificates" USING btree ("profile_id");--> statement-breakpoint
CREATE INDEX "certificates_authority_id_index" ON "certificates" USING btree ("authority_id");--> statement-breakpoint
CREATE INDEX "certificates_next_try_at_index" ON "certificates" USING btree ("next_try_at") WHERE next_try_at is not null;--> statement-breakpoint
CREATE INDEX "certificates_ends_at_index" ON "certificates" USING btree ("ends_at");