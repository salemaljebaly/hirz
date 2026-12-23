ALTER TABLE "rotations" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "rotations" ADD CONSTRAINT "rotations_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rotations_request_id_index" ON "rotations" USING btree ("request_id") WHERE request_id is not null;