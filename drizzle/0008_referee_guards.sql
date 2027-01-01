CREATE TRIGGER referee_events_no_update BEFORE UPDATE ON referee_events
BEGIN SELECT RAISE(ABORT,'immutable referee evidence'); END;
--> statement-breakpoint
CREATE TRIGGER referee_events_no_delete BEFORE DELETE ON referee_events
BEGIN SELECT RAISE(ABORT,'immutable referee evidence'); END;
--> statement-breakpoint
CREATE TRIGGER referee_room_no_delete BEFORE DELETE ON rooms WHEN OLD.referee_manifest IS NOT NULL
BEGIN SELECT RAISE(ABORT,'immutable referee room'); END;
--> statement-breakpoint
CREATE TRIGGER referee_room_transition BEFORE UPDATE ON rooms
WHEN OLD.referee_manifest IS NOT NULL AND (
  NEW.referee_manifest IS NOT OLD.referee_manifest OR NEW.host_id IS NOT OLD.host_id OR
  NEW.x_key IS NOT OLD.x_key OR NEW.o_key IS NOT OLD.o_key OR
  json_extract(NEW.series,'$.players') IS NOT json_extract(OLD.series,'$.players') OR
  json_extract(NEW.series,'$.plan') IS NOT json_extract(OLD.series,'$.plan') OR
  json_extract(NEW.series,'$.until') IS NOT json_extract(OLD.series,'$.until') OR
  NOT (
    (NEW.round_no=OLD.round_no AND NEW.referee_seq=OLD.referee_seq+1 AND
      EXISTS(SELECT 1 FROM referee_events e WHERE e.room_id=OLD.id AND e.seq=NEW.referee_seq
        AND json_extract(e.record,'$.digest')=NEW.referee_head AND json_extract(e.record,'$.payload.prev')=OLD.referee_head))
    OR
    (OLD.referee_state='active' AND NEW.referee_state='active' AND NEW.round_no=OLD.round_no+1
      AND NEW.round_no<=json_extract(OLD.referee_manifest,'$.payload.rounds') AND NEW.revision=0 AND NEW.turn=1
      AND NEW.referee_seq=OLD.referee_seq AND NEW.referee_head=OLD.referee_head
      AND EXISTS(SELECT 1 FROM round_results r WHERE r.room_id=OLD.id AND r.round_no=OLD.round_no
        AND r.end_version=COALESCE(OLD.stamp,OLD.revision) AND r.referee_head=OLD.referee_head AND r.board=OLD.board))
  )
)
BEGIN SELECT RAISE(ABORT,'unrecorded referee transition'); END;
