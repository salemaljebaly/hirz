ALTER TABLE "secrets" ADD COLUMN "file" jsonb;--> statement-breakpoint
CREATE INDEX "secrets_files" ON "secrets" USING btree ("project_id") WHERE file is not null and deleted_at is null;--> statement-breakpoint
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_file" CHECK ("secrets"."file" is null or ("secrets"."file" ? 'name' and ("secrets"."file"->>'size')::int >= 0));