// Replay fixed test positions offline. No live seats, model calls or move selection.
import assert from "node:assert/strict";
import {freshClock} from "../clock.mjs";
import {SCENARIOS, startingPosition} from "../game.mjs";
import {compactEvent} from "../agent-view.mjs";
import {moveTransition, view} from "../series.mjs";
import {BEST_OF_FIVE} from "../series-plan.mjs";

const prefix = ["C6>K6","A6>I6","F6>H6","D6>B6","H4>H8","I4>G4","D4>D8","E4>K4"];
const games = [
  [...SCENARIOS.one,"F5>F7"], [...prefix,"G8>I8"], [...SCENARIOS.one,"F7>F5"],
  [...prefix,"G8>A8"], [...SCENARIOS.one,"F5>F7"]
];
const origin = "https://game.test";
const player = name => ({name,kind:"invited"});
const score = {A:0,B:0,draws:0};
const series = {plan:BEST_OF_FIVE, until:5, players:{A:player("A"),B:player("B")},
  paused:false, score_before_set:{...score}, score};
const context = {A:{}, B:{}};
const samples = [];
const realNow = Date.now;
let now = 1800000000000, stamp = 0;

function sample(position, slot, event) {
  const seat = position.series.colors[slot];
  const round = position.series.round;
  const state = {event,seat,seat_id:slot,round,timed:true,rules_url:position.urls.instructions,
    ...(event==="your_turn"?{event_id:position.room+"/"+position.revision+"/"+seat,decision_policy:"model-only"}:{}),
    ...position};
  const compact = compactEvent(state, "zh", context[slot]);
  if (compact.rules_id) context[slot].known_rules = compact.rules_id;
  if (compact.previous_result) context[slot].seen_result = compact.previous_result.round;
  samples.push({slot, full:JSON.stringify(state), compact:JSON.stringify(compact)});
}

try {
  Date.now = () => now;
  for (const [index,moves] of games.entries()) {
    const start = startingPosition();
    let row = {id:"sample",round_no:index+1,epoch:index,series:JSON.stringify(series),
      board:start.packed,turn:start.player,revision:0,stamp,history:"[]",move_versions:"[]",
      clock_state:JSON.stringify(freshClock(now))};
    for (const move of moves) {
      const position = view(row,origin);
      assert.equal(position.status,"playing");
      sample(position, position.series.colors.A===position.next?"A":"B", "your_turn");
      now += 10000;
      row = moveTransition(row,move,now);
    }
    const final = view(row,origin);
    assert.ok(final.result);
    series.score = final.series.score;
    series.last_result = final.result;
    stamp = final.revision+1;
    if (!final.series.auto_next) {
      assert.equal(index,4);
      for (const slot of ["A","B"]) sample(final,slot,"game_over");
    }
  }
  assert.equal(samples.length,44);
  process.stdout.write(JSON.stringify(samples));
} finally {
  Date.now = realNow;
}
