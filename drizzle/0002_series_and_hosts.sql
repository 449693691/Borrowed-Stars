ALTER TABLE rooms ADD COLUMN stamp INTEGER;
--> statement-breakpoint
ALTER TABLE rooms ADD COLUMN round_no INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE rooms ADD COLUMN epoch INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE rooms ADD COLUMN host_id TEXT;
--> statement-breakpoint
ALTER TABLE rooms ADD COLUMN series TEXT;
--> statement-breakpoint
ALTER TABLE rooms ADD COLUMN move_versions TEXT;
--> statement-breakpoint
ALTER TABLE rooms ADD COLUMN due_ms INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE rooms ADD COLUMN api_lease TEXT;
--> statement-breakpoint
CREATE TABLE round_results (
  room_id TEXT NOT NULL, round_no INTEGER NOT NULL, board TEXT NOT NULL, turn INTEGER NOT NULL,
  ply INTEGER NOT NULL, end_version INTEGER NOT NULL, history TEXT NOT NULL, status TEXT NOT NULL,
  settings TEXT NOT NULL, PRIMARY KEY(room_id,round_no)
);
--> statement-breakpoint
CREATE TABLE host_devices (
  id TEXT PRIMARY KEY NOT NULL, credential_id TEXT UNIQUE, public_key TEXT, counter INTEGER NOT NULL DEFAULT 0,
  legacy_grant TEXT UNIQUE
);
--> statement-breakpoint
CREATE TABLE host_sessions (id TEXT PRIMARY KEY NOT NULL,host_id TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE host_controls (id TEXT PRIMARY KEY NOT NULL,host_id TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE host_challenges (
  nonce TEXT PRIMARY KEY NOT NULL, host_id TEXT NOT NULL, action TEXT NOT NULL, room_id TEXT,
  epoch INTEGER, binding_version INTEGER, expires INTEGER NOT NULL, grant_hash TEXT
);
--> statement-breakpoint
CREATE INDEX host_challenge_expiry ON host_challenges(expires);
