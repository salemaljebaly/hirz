ALTER TABLE "environments" ADD COLUMN "stamp" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE FUNCTION stamp_environments() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF tg_op = 'INSERT' THEN
    UPDATE environments SET stamp = stamp + 1 WHERE id IN (SELECT environment_id FROM new_rows);
  ELSIF tg_op = 'DELETE' THEN
    UPDATE environments SET stamp = stamp + 1 WHERE id IN (SELECT environment_id FROM old_rows);
  ELSE
    -- That something was read is no change. Any other column is one, also those that come later.
    UPDATE environments SET stamp = stamp + 1 WHERE id IN (
      SELECT unnest(array[n.environment_id, o.environment_id]) FROM new_rows n JOIN old_rows o USING (id)
      WHERE to_jsonb(n) - 'last_read_at' IS DISTINCT FROM to_jsonb(o) - 'last_read_at');
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER stamp_insert AFTER INSERT ON secrets REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION stamp_environments();--> statement-breakpoint
CREATE TRIGGER stamp_update AFTER UPDATE ON secrets REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION stamp_environments();--> statement-breakpoint
CREATE TRIGGER stamp_delete AFTER DELETE ON secrets REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION stamp_environments();--> statement-breakpoint
CREATE TRIGGER stamp_insert AFTER INSERT ON folders REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION stamp_environments();--> statement-breakpoint
CREATE TRIGGER stamp_update AFTER UPDATE ON folders REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION stamp_environments();--> statement-breakpoint
CREATE TRIGGER stamp_delete AFTER DELETE ON folders REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION stamp_environments();--> statement-breakpoint
CREATE TRIGGER stamp_insert AFTER INSERT ON imports REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION stamp_environments();--> statement-breakpoint
CREATE TRIGGER stamp_update AFTER UPDATE ON imports REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION stamp_environments();--> statement-breakpoint
CREATE TRIGGER stamp_delete AFTER DELETE ON imports REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION stamp_environments();
