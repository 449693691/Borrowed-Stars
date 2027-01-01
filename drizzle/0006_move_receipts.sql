ALTER TABLE rooms ADD COLUMN receipts_from INTEGER;
--> statement-breakpoint
CREATE TABLE move_receipts (
  room_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  seat_id TEXT NOT NULL,
  round_no INTEGER NOT NULL,
  move TEXT NOT NULL,
  accepted_revision INTEGER NOT NULL,
  PRIMARY KEY(room_id, revision)
);
