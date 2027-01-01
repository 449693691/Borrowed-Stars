import assert from "node:assert/strict";
import {applyNotation,describe,startingPosition} from "../game.mjs";

function finish(position,move,status){
  assert.equal(describe(position.packed,position.player).status,"playing");
  const after=applyNotation(position.packed,position.player,move);
  assert.ok(after,move);
  const state=describe(after.packed,after.player);
  assert.equal(state.status,status);assert.equal(state.next,null);assert.deepEqual(state.legal,{});
  return state.stars.map(star=>[star.player,star.center]);
}

// In the one-move practice position O can finish its own cross or give X the win.
const practice=startingPosition("one");
assert.equal(practice.player,2);
assert.deepEqual(finish(practice,"F5>F7","O_win"),[["O","H5"]]);
assert.deepEqual(finish(practice,"F7>F5","X_win"),[["X","E5"]]);

// Round five: the own endpoint is the same, but the two gifts have different outcomes.
let fifth=startingPosition();
for(const move of ["C6>K6","A6>I6","F6>H6","D6>B6","H4>H8","I4>G4","D4>D8","E4>K4"]){
  fifth=applyNotation(fifth.packed,fifth.player,move);
  assert.ok(fifth,move);
}
assert.equal(fifth.player,1);
assert.deepEqual(finish(fifth,"G8>A8","X_win"),[["X","G6"]]);
assert.deepEqual(finish(fifth,"G8>I8","double_draw").sort(),[["O","I6"],["X","G6"]]);

function geometry(center,arms){
  const board=Array(121).fill(".");
  function place(coord,mark){board[(Number(coord.slice(1))-1)*11+coord.charCodeAt(0)-65]=mark;}
  place("F6",center);place("F5","O");place("G6","X");
  for(const coord of arms)place(coord,"X");
  return describe(board.join(""),1);
}
const equal=["F3","F9","C6","I6"];
assert.deepEqual(geometry("O",equal).stars,[{player:"X",center:"F6",arms:["F3","I6","F9","C6"]}]);
assert.equal(geometry("X",equal).status,"playing");
assert.equal(geometry(".",equal).status,"playing");
assert.equal(geometry("O",["F3","F9","C6","H6"]).status,"playing");
assert.equal(geometry("O",["D4","D8","H4","H8"]).status,"playing");
console.log("Verified mover win, gift-only opponent win, simultaneous draw, and cross geometry.");
