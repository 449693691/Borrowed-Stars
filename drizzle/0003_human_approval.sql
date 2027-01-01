ALTER TABLE host_devices ADD COLUMN human_approved INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE human_grants (
  id TEXT PRIMARY KEY NOT NULL, issued_by TEXT NOT NULL, expires INTEGER NOT NULL, used_by TEXT
);
