CREATE TABLE "signing_permits" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"key_id" uuid NOT NULL,
	"request_id" uuid,
	"principal_kind" text NOT NULL,
	"principal_id" text NOT NULL,
	"principal_name" text NOT NULL,
	"reason" text NOT NULL,
	"signatures" integer NOT NULL,
	"used" integer DEFAULT 0 NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "not_too_many" CHECK (used between 0 and signatures)
);
--> statement-breakpoint
ALTER TABLE "certificate_versions" ADD COLUMN "kms_version" integer;--> statement-breakpoint
ALTER TABLE "certificates" ADD COLUMN "kms_key_id" uuid;--> statement-breakpoint
ALTER TABLE "kms_keys" ADD COLUMN "approval" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "signing_permits" ADD CONSTRAINT "signing_permits_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_permits" ADD CONSTRAINT "signing_permits_org_id_key_id_kms_keys_org_id_id_fk" FOREIGN KEY ("org_id","key_id") REFERENCES "public"."kms_keys"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "signing_permits_key_id_principal_id_index" ON "signing_permits" USING btree ("key_id","principal_id");--> statement-breakpoint
CREATE INDEX "signing_permits_request_id_index" ON "signing_permits" USING btree ("request_id");--> statement-breakpoint
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_kms_key_id_kms_keys_id_fk" FOREIGN KEY ("kms_key_id") REFERENCES "public"."kms_keys"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "certificates_kms_key_id_index" ON "certificates" USING btree ("kms_key_id");