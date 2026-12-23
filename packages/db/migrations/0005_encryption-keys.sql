CREATE TABLE "kms_keys" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"kind" text NOT NULL,
	"state" text DEFAULT 'on' NOT NULL,
	"exportable" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"rotate_days" integer,
	"next_rotation_at" timestamp with time zone,
	"remove_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kms_keys_projectId_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "kms_keys_orgId_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "rotates" CHECK ((rotate_days is null) = (next_rotation_at is null))
);
--> statement-breakpoint
CREATE TABLE "kms_versions" (
	"key_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"state" text DEFAULT 'on' NOT NULL,
	"origin" text DEFAULT 'made' NOT NULL,
	"sealed" "bytea" NOT NULL,
	"public_key" "bytea",
	"uses" bigint DEFAULT 0 NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kms_versions_key_id_version_pk" PRIMARY KEY("key_id","version")
);
--> statement-breakpoint
ALTER TABLE "kms_keys" ADD CONSTRAINT "kms_keys_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kms_versions" ADD CONSTRAINT "kms_versions_org_id_key_id_kms_keys_org_id_id_fk" FOREIGN KEY ("org_id","key_id") REFERENCES "public"."kms_keys"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kms_keys_next_rotation_at_index" ON "kms_keys" USING btree ("next_rotation_at") WHERE next_rotation_at is not null and remove_at is null;--> statement-breakpoint
CREATE INDEX "kms_keys_remove_at_index" ON "kms_keys" USING btree ("remove_at") WHERE remove_at is not null;--> statement-breakpoint
CREATE INDEX "kms_versions_uses_index" ON "kms_versions" USING btree ("uses") WHERE uses > 1000000000;