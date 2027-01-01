import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readdir,readFile} from "node:fs/promises";
import {createRoom,fetchRoom,playTurn,checkMove,waitForTurn,progress,view,configure,modelAction,waitDuration} from "../series.mjs";
import {compactEvent} from "../agent-view.mjs";
import {SCENARIOS} from "../game.mjs";
import {submitRecorded} from "../move-recovery.mjs";

const sql=new DatabaseSync(":memory:"),directory=new URL("../drizzle/",import.meta.url);
for(const name of (await readdir(directory)).filter(f=>f.endsWith(".sql")).sort())sql.exec(await readFile(new URL(name,directory),"utf8"));
const db={prepare(q){const s=sql.prepare(q);return {bind(...args){return {first:()=>s.get(...args),run:()=>({meta:{changes:s.run(...args).changes}})};}};},
  batch(qs){sql.exec("BEGIN");try{const r=qs.map(q=>q.run());sql.exec("COMMIT");return r;}catch(e){sql.exec("ROLLBACK");throw e;}}};
const origin="https://receipt.test",realNow=Date.now;
let now=1800000000000;Date.now=()=>now;
try{
  assert.equal(waitDuration(45),20);assert.equal(waitDuration("45"),20);assert.equal(waitDuration(null),18);
  assert.throws(()=>waitDuration(-1),e=>e.status===400);assert.throws(()=>waitDuration(1.2),e=>e.status===400);
  const players={A:{kind:"human",name:"甲"},B:{kind:"human",name:"乙"}},room=await createRoom(db,origin,null,{players,plan:"pair"});
  const key=s=>new URL(room.seats[s].board).hash.slice(3);
  const wait=s=>waitForTurn(db,origin,room.room,key(s),0);
  const read=async()=>view(await progress(db,await fetchRoom(db,room.room)),origin);
  assert.equal(compactEvent(await wait("O")).reason,"players_not_ready");
  const start=await wait("X"),full=compactEvent(start),small=compactEvent(start,"zh",{known_rules:full.rules_id});
  assert.ok(small.rules.length<full.rules.length/2);assert.deepEqual(small.rows,full.rows);assert.deepEqual(small.legal,full.legal);
  assert.equal(compactEvent(start,"zh",{known_rules:"wrong"}).rules,full.rules);
  const moves=[...SCENARIOS.one,"F5>F7"];
  for(let i=0;i<7;i++)await playTurn(db,origin,room.room,key(i%2?"O":"X"),i,moves[i]);
  const fixed={revision:7,move:moves[7]};
  let submissions=0;
  const recovered=await submitRecorded({
    submit:async()=>{
      submissions++;
      const end=await playTurn(db,origin,room.room,key("O"),fixed.revision,fixed.move);
      assert.equal(end.result.last,"F5>F7");assert.equal(end.result.winner.seat_id,"B");assert.equal(end.result.rows.length,11);
      assert.deepEqual(end.result.stars,[{player:"O",center:"H5",arms:["H3","J5","H7","F5"]}]);
      now+=4001;await read();
      throw Error("Synthetic lost final-move reply");
    },
    confirm:()=>checkMove(db,room.room,key("O"),fixed.revision,fixed.move)
  });
  assert.equal(submissions,1);assert.equal(recovered.receipt.status,"recorded");assert.equal(recovered.receipt.round,1);
  const next=await read();assert.equal(next.series.round,2);assert.equal(next.ply,0);
  assert.equal(next.previous_result.status,"O_win");assert.deepEqual(next.previous_result.score,{A:0,B:1,draws:0});
  const delayed=await playTurn(db,origin,room.room,key("O"),fixed.revision,fixed.move);
  assert.equal(delayed.replay,true);assert.equal(delayed.ply,0);assert.equal(delayed.receipt.round,1);
  const waiting=compactEvent(await wait("X"));assert.equal(waiting.previous_result.round,1);assert.equal(waiting.reason,"players_not_ready");
  assert.equal(compactEvent(await wait("X"),"zh",{seen_result:1}).previous_result,undefined);
  assert.equal((await checkMove(db,room.room,key("X"),7,"F5>F7")).receipt.status,"not_recorded");
  const roundTwo=await wait("O");assert.equal(roundTwo.seat,"X");
  assert.equal(compactEvent(roundTwo).previous_result.last,"F5>F7");
  const stopped=await configure(db,await fetchRoom(db,room.room),"pause",{revision:roundTwo.revision,paused:true});
  assert.equal(compactEvent(await wait("X")).reason,"paused");assert.equal(view(stopped,origin).clock.deadline_ms,null);
  assert.equal(sql.prepare("SELECT COUNT(*) AS count FROM move_receipts").get().count,8);

  // Two identical simultaneous submissions share one board update and receipt.
  const r=await createRoom(db,origin,null,{players,plan:"single"}),kx=new URL(r.seats.X.board).hash.slice(3),ko=new URL(r.seats.O.board).hash.slice(3);
  await waitForTurn(db,origin,r.room,ko,0);await waitForTurn(db,origin,r.room,kx,0);
  const accepted=await Promise.all([1,2].map(()=>playTurn(db,origin,r.room,kx,0,"G5>G7")));
  assert.equal(accepted.filter(v=>v.replay).length,1);assert.equal((await fetchRoom(db,r.room)).revision,1);
  const old=await createRoom(db,origin);
  sql.prepare("UPDATE rooms SET receipts_from=NULL, stamp=8 WHERE id=?").run(old.room);
  assert.equal((await checkMove(db,old.room,new URL(old.seats.X.board).hash.slice(3),2,"G5>G7")).receipt.status,"unknown");

  const binding="a".repeat(32),api=await createRoom(db,origin,null,{players:{A:{kind:"api",name:"test",binding},B:players.B},plan:"single"});
  await waitForTurn(db,origin,api.room,new URL(api.seats.O.board).hash.slice(3),0);
  const claim=await modelAction(db,await fetchRoom(db,api.room),"claim-model",{revision:0,binding});
  const action={revision:0,binding,lease:claim.lease,move:"G5>G7"};
  const played=await modelAction(db,await fetchRoom(db,api.room),"model-move",action);
  assert.equal(view(played,origin).receipt.status,"recorded");
  const repeated=await modelAction(db,await fetchRoom(db,api.room),"model-move",action);
  assert.equal(repeated.revision,1);assert.equal(view(repeated,origin).accepted_revision,1);
  console.log("Receipts verified across color swap and lost final replies, concurrency, model retries, waiting reasons and rules acknowledgements.");
}finally{Date.now=realNow;sql.close();}
