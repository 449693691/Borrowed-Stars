ALTER TABLE rooms ADD COLUMN referee_manifest TEXT;
--> statement-breakpoint
ALTER TABLE rooms ADD COLUMN referee_state TEXT;
--> statement-breakpoint
ALTER TABLE rooms ADD COLUMN referee_box TEXT;
--> statement-breakpoint
ALTER TABLE rooms ADD COLUMN referee_head TEXT;
--> statement-breakpoint
ALTER TABLE rooms ADD COLUMN referee_seq INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE round_results ADD COLUMN referee_head TEXT;
--> statement-breakpoint
ALTER TABLE round_results ADD COLUMN referee_seq INTEGER;
--> statement-breakpoint
CREATE TABLE referee_events (
  room_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  round_no INTEGER NOT NULL,
  ply INTEGER NOT NULL,
  kind TEXT NOT NULL,
  record TEXT NOT NULL,
  provider TEXT,
  response_id TEXT,
  PRIMARY KEY(room_id,seq),
  UNIQUE(room_id,round_no,ply,kind),
  UNIQUE(room_id,provider,response_id)
);
--> statement-breakpoint
CREATE TABLE referee_keyring (id INTEGER PRIMARY KEY CHECK(id=1), wrapped_signer TEXT NOT NULL);
