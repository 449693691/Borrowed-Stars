import assert from "node:assert/strict";
import {readFile,readdir} from "node:fs/promises";
import {DatabaseSync} from "node:sqlite";
import {compactEvent} from "../agent-view.mjs";
import {freshClock,deadline,finishTurn,clockView,clockReading,pauseClock,TIME_CONTROL as T} from "../clock.mjs";
import {createRoom,fetchRoom,waitForTurn,playTurn,progress,view,readRound,configure,modelAction,markAgent} from "../series.mjs";

const sql=new DatabaseSync(":memory:");
const directory=new URL("../drizzle/",import.meta.url);
for(const file of (await readdir(directory)).filter(f=>f.endsWith(".sql")).sort()){
  sql.exec(await readFile(new URL(file,directory),"utf8"));
}
const db={
  prepare(query){const statement=sql.prepare(query);return {bind(...args){return {
    first:()=>statement.get(...args),run:()=>({meta:{changes:statement.run(...args).changes}})
  };}};},
  batch(queries){sql.exec("BEGIN");try{const out=queries.map(q=>q.run());sql.exec("COMMIT");return out;}
    catch(err){sql.exec("ROLLBACK");throw err;}}
};
const realNow=Date.now;
let now=1700000000000;
Date.now=()=>now;
try{
  const clock=freshClock(now);
  clock.banks.X={main_ms:1000,periods:3};
  assert.equal(deadline(clock,"X"),now+181000);
  const first=finishTurn(clock,"X",now+60999);
  assert.deepEqual(first.banks.X,{main_ms:0,periods:3});
  const second=finishTurn(clock,"X",now+61000);
  assert.deepEqual(second.banks.X,{main_ms:0,periods:2});
  const resumed=pauseClock(pauseClock(clock,true,now+61000),false,now+90000);
  assert.equal(deadline(resumed,"X"),now+210000);
  const reading=clockReading(clockView(resumed,"X",true,now+90000),"X",now+90000);
  assert.equal(reading.period_left_ms,60000);assert.equal(reading.periods,2);

  const origin="https://clock.test",players={A:{kind:"invited",name:"甲"},B:{kind:"invited",name:"乙"}};
  const created=await createRoom(db,origin,null,{plan:"pair",players}),id=created.room;
  const key=side=>new URL(created.seats[side].agent).hash.slice(3);
  const state=async()=>view(await progress(db,await fetchRoom(db,id)),origin);
  const wait=side=>waitForTurn(db,origin,id,key(side),0);
  const play=(side,revision,move)=>playTurn(db,origin,id,key(side),revision,move);
  const pause=async(on,revision)=>
    configure(db,await fetchRoom(db,id),"pause",{revision,paused:on,epoch:0,control_version:on?0:1});
  const initial=await state();
  assert.equal(initial.clock.started_at,null);assert.equal(initial.clock.deadline_ms,null);
  assert.equal(initial.clock.current.phase,"waiting_for_players");
  assert.deepEqual(initial.clock.ready,{A:false,B:false});
  now+=86400000;
  assert.deepEqual((await state()).series.score,{A:0,B:0,draws:0});
  const preview=await waitForTurn(db,origin,id,key("X"),0,undefined,false,false,true);
  assert.equal(preview.event,"waiting");assert.deepEqual((await state()).clock.ready,{A:false,B:false});
  assert.equal((await wait("O")).event,"waiting");
  assert.deepEqual((await state()).clock.ready,{A:false,B:true});
  now+=80000;
  assert.equal((await wait("X")).event,"waiting");
  assert.deepEqual((await state()).clock.ready,{A:true,B:false});assert.equal((await state()).clock.deadline_ms,null);
  assert.equal((await wait("O")).event,"waiting");
  const received=await wait("X");
  assert.equal(received.clock.current.move_left_ms,T.move_cap_ms);
  assert.equal(received.clock.current.phase,"main_time");
  assert.equal(received.clock.deadline_ms,now+T.move_cap_ms);
  now+=15000;
  assert.equal((await wait("X")).clock.deadline_ms,received.clock.deadline_ms);
  // Losing the submission response and retrying charges just once.
  const opened=await play("X",0,"G5>G7");
  assert.equal(opened.clock.banks.X.main_ms,T.main_ms-15000);
  const replay=await play("X",0,"G5>G7");
  assert.ok(replay.replay);assert.deepEqual(replay.clock.banks,opened.clock.banks);
  now+=90000;
  const stopped=await pause(true,0);
  const paused=view(stopped,origin);assert.equal(paused.clock.deadline_ms,null);
  assert.equal(compactEvent(paused).paused,true);
  assert.equal(paused.clock.current.phase,"paused");assert.equal(paused.clock.current.move_left_ms,T.move_cap_ms-90000);
  assert.equal(paused.clock.elapsed_ms,90000);
  now+=400000;
  assert.equal((await state()).status,"playing");
  const resumedRoom=view(await pause(false,paused.revision),origin);
  assert.equal(resumedRoom.clock.deadline_ms,now+T.move_cap_ms-90000);
  now=resumedRoom.clock.deadline_ms;
  await assert.rejects(play("O",resumedRoom.revision,"E5>E7"),e=>e.status===409);
  const flagged=await state();
  assert.equal(compactEvent(flagged).event,"round_over");
  assert.equal(flagged.end_reason,"timeout");assert.equal(flagged.status,"X_win");
  assert.equal(flagged.clock.loss.reason,"move_cap");assert.equal(flagged.ply,1);
  assert.deepEqual(flagged.legal,{});assert.equal(flagged.series.score.A,1);
  assert.equal((await state()).revision,flagged.revision);
  now+=4000;
  const next=await state();
  assert.equal(next.series.round,2);assert.equal(next.series.colors.B,"X");
  assert.equal(next.clock.banks.X.main_ms,T.main_ms);assert.equal(next.clock.banks.O.periods,3);
  assert.equal((await readRound(db,origin,id,1)).clock.loss.side,"O");
  // A closed or disconnected timed seat can flag without any move being posted.
  assert.equal(next.clock.deadline_ms,null);now+=900000;
  assert.equal((await wait("O")).event,"waiting");
  assert.equal((await wait("X")).event,"waiting");
  const swapped=await wait("O");assert.equal(swapped.event,"your_turn");assert.equal(swapped.seat,"X");
  now=swapped.clock.deadline_ms;
  const results=await Promise.all([state(),wait("O"),wait("X")]);
  for(const result of results)assert.deepEqual(result.series.score,{A:2,B:0,draws:0});
  const ending=compactEvent(results[1]);
  assert.equal(ending.event,"game_over");assert.equal(ending.reason,"timeout");assert.deepEqual(ending.score,results[1].series.score);
  assert.equal(results[1].event,"game_over");assert.equal(results[0].ply,0);

  const abandoned=await createRoom(db,origin,null,{plan:"pair",players});
  now+=3*86400000;
  const withoutPolling=view(await progress(db,await fetchRoom(db,abandoned.room)),origin);
  assert.equal(withoutPolling.series.round,1);assert.equal(withoutPolling.clock.loss,null);
  assert.equal(withoutPolling.clock.deadline_ms,null);assert.deepEqual(withoutPolling.series.score,{A:0,B:0,draws:0});

  const guest=side=>new URL(abandoned.seats[side].board).hash.slice(3);
  const arrive=side=>waitForTurn(db,origin,abandoned.room,guest(side),0);
  await assert.rejects(playTurn(db,origin,abandoned.room,guest("X"),0,"A1>A2"),e=>e.status===422);
  assert.deepEqual(view(await fetchRoom(db,abandoned.room),origin).clock.ready,{A:false,B:false});
  await assert.rejects(playTurn(db,origin,abandoned.room,guest("X"),0,"G5>G7"),e=>e.status===409);
  assert.equal((await fetchRoom(db,abandoned.room)).revision,0);
  await markAgent(db,await fetchRoom(db,abandoned.room),"A","offline");
  assert.equal((await arrive("O")).event,"waiting");
  assert.deepEqual(view(await fetchRoom(db,abandoned.room),origin).clock.ready,{A:false,B:true});
  await configure(db,await fetchRoom(db,abandoned.room),"pause",{revision:0,paused:true});
  await arrive("X");now+=120000;
  const held=await fetchRoom(db,abandoned.room);
  const unpaused=await configure(db,held,"pause",{revision:held.stamp,paused:false});
  assert.equal(view(unpaused,origin).clock.deadline_ms,null);
  await Promise.all([arrive("O"),arrive("X"),arrive("X")]);
  const started=view(await fetchRoom(db,abandoned.room),origin);
  assert.equal(started.clock.started_at,now);assert.equal(started.clock.ready,null);
  now+=5000;await arrive("X");await markAgent(db,await fetchRoom(db,abandoned.room),"B","offline");
  assert.equal(view(await fetchRoom(db,abandoned.room),origin).clock.deadline_ms,started.clock.deadline_ms);

  const mixed=await createRoom(db,origin,null,{plan:"pair",players:{...players,A:{kind:"fast",name:"内置棋手"}}});
  now+=3600000;
  const beforeBot=view(await progress(db,await fetchRoom(db,mixed.room)),origin);
  assert.equal(beforeBot.ply,0);assert.deepEqual(beforeBot.clock.ready,{A:true,B:false});
  await waitForTurn(db,origin,mixed.room,new URL(mixed.seats.O.board).hash.slice(3),0);
  now+=3600000;
  const afterBot=view(await progress(db,await fetchRoom(db,mixed.room)),origin);
  assert.equal(afterBot.ply,1);assert.equal(afterBot.next,"O");
  assert.equal(afterBot.clock.deadline_ms,now+T.move_cap_ms);

  // A pre-upgrade empty external room must enter the lobby before its obsolete deadline is settled.
  const orphan=await createRoom(db,origin,null,{plan:"pair",players});
  const scheduled=freshClock(now-600000);delete scheduled.opening;
  sql.prepare("UPDATE rooms SET clock_state=? WHERE id=?").run(JSON.stringify(scheduled),orphan.room);
  const rescued=view(await progress(db,await fetchRoom(db,orphan.room)),origin);
  assert.equal(rescued.series.round,1);assert.equal(rescued.status,"playing");assert.deepEqual(rescued.clock.ready,{A:false,B:false});

  // A v13 lobby gets the new limit and keeps its arrivals. A round that had
  // already started retains its original limit, even on archival readback.
  const oldClock=freshClock(now);delete oldClock.control;
  oldClock.banks.X.main_ms=oldClock.banks.O.main_ms=300000;
  sql.prepare("UPDATE rooms SET clock_state=? WHERE id=?").run(JSON.stringify(oldClock),orphan.room);
  const five=view(await progress(db,await fetchRoom(db,orphan.room)),origin);
  assert.equal(five.clock.deadline_ms,now+300000);assert.match(five.rules_zh,/主时 5 分钟/);
  assert.match(compactEvent(five,"en").rules,/5-min move/);
  now+=300000;
  assert.equal(view(await progress(db,await fetchRoom(db,orphan.room)),origin).status,"O_win");
  now+=4000;await progress(db,await fetchRoom(db,orphan.room));
  assert.match((await readRound(db,origin,orphan.room,1)).rules_zh,/单手达到 5 分钟/);
  oldClock.opening={A:now,B:null};oldClock.started_at=null;
  sql.prepare("UPDATE rooms SET clock_state=? WHERE id=?").run(JSON.stringify(oldClock),orphan.room);
  const ten=view(await progress(db,await fetchRoom(db,orphan.room)),origin);
  assert.equal(ten.clock.started_at,null);assert.equal(ten.clock.banks.X.main_ms,600000);
  assert.equal(ten.clock.banks.O.main_ms,600000);assert.deepEqual(ten.clock.ready,{A:true,B:false});
  assert.match(ten.rules_zh,/主时 10 分钟/);assert.match(compactEvent(ten,"en").rules,/10-min move/);
  await waitForTurn(db,origin,orphan.room,new URL(orphan.seats.O.board).hash.slice(3),0);
  now+=300000;assert.equal(view(await progress(db,await fetchRoom(db,orphan.room)),origin).status,"playing");
  now+=300000;assert.equal(view(await progress(db,await fetchRoom(db,orphan.room)),origin).status,"O_win");

  const overtime=await createRoom(db,origin,null,{plan:"single",players});
  const overtimeClock=freshClock(now);overtimeClock.banks.X={main_ms:0,periods:1};
  sql.prepare("UPDATE rooms SET clock_state=? WHERE id=?").run(JSON.stringify(overtimeClock),overtime.room);
  now+=59999;
  const lastMoment=view(await progress(db,await fetchRoom(db,overtime.room)),origin);
  assert.equal(compactEvent(lastMoment).clock.period_left_ms,1);
  assert.equal(lastMoment.status,"playing");assert.equal(lastMoment.clock.current.phase,"byoyomi");
  assert.equal(lastMoment.clock.current.periods,1);assert.equal(lastMoment.clock.current.period_left_ms,1);
  assert.equal(lastMoment.clock.current.move_left_ms,1);
  now+=1;
  const endOfPeriod=view(await progress(db,await fetchRoom(db,overtime.room)),origin);
  assert.equal(endOfPeriod.clock.loss.reason,"time");assert.equal(endOfPeriod.clock.banks.X.periods,0);

  const legacy=await createRoom(db,origin,null,{plan:"pair",players});
  sql.prepare("UPDATE rooms SET clock_state=NULL WHERE id=?").run(legacy.room);
  now+=5000000;
  const old=view(await progress(db,await fetchRoom(db,legacy.room)),origin);
  assert.equal(old.status,"playing");assert.equal(old.clock,null);assert.equal(old.revision,0);
  assert.equal(compactEvent(old).clock,null);assert.ok(compactEvent(old).rules.includes("不限时"));
  assert.ok(old.rules_zh.includes("等长十字")&&old.rules_zh.includes("本局不限时"));
  assert.ok(old.rules.includes("untimed")&&!old.rules.includes("byo-yomi"));

  const binding="a".repeat(32);
  const api=await createRoom(db,origin,null,{plan:"single",players:{...players,A:{kind:"api",name:"API",binding}}});
  await assert.rejects(modelAction(db,await fetchRoom(db,api.room),"claim-model",{revision:0,binding}),e=>e.status===409);
  const pending=await modelAction(db,await fetchRoom(db,api.room),"model-ready",{revision:0,epoch:0,bindings:{A:binding}});
  assert.deepEqual(view(pending,origin).clock.ready,{A:true,B:false});
  await assert.rejects(modelAction(db,pending,"model-ready",{revision:0,epoch:0,bindings:{B:binding}}),e=>e.status===409);
  await assert.rejects(modelAction(db,pending,"model-ready",{revision:0,epoch:1,bindings:{A:binding}}),e=>e.status===409);
  await waitForTurn(db,origin,api.room,new URL(api.seats.O.board).hash.slice(3),0);
  const claim=await modelAction(db,await fetchRoom(db,api.room),"claim-model",{revision:0,binding});
  assert.equal(claim.clock.started_at,now);
  const failed=await modelAction(db,await fetchRoom(db,api.room),"model-error",{revision:0,binding,lease:claim.lease});
  assert.equal(view(failed,origin).series.paused,false);
  now=claim.clock.deadline_ms;
  await assert.rejects(modelAction(db,await fetchRoom(db,api.room),"model-move",{revision:0,binding,lease:claim.lease,move:"G5>G7"}),e=>e.status===409);
  assert.equal(view(await fetchRoom(db,api.room),origin).status,"O_win");
  const reconfigured=await createRoom(db,origin,null,{plan:"single",players});
  await waitForTurn(db,origin,reconfigured.room,new URL(reconfigured.seats.X.board).hash.slice(3),0);
  const rebound=await configure(db,await fetchRoom(db,reconfigured.room),"configure",{revision:0,plan:"single",players:{...players,A:{kind:"api",name:"新接口",binding}}});
  assert.deepEqual(view(rebound,origin).clock.ready,{A:false,B:false});
  console.log("Clock checks passed: opening, main time, byoyomi, hard cap, pause, retries, disconnected seats, archives, color swap, legacy and model API.");
}finally{Date.now=realNow;sql.close();}
