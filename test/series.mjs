import assert from "node:assert/strict";
import {setTimeout as sleep} from "node:timers/promises";
import {runSeat} from "../seat-bridge.mjs";
import {SCENARIOS} from "../game.mjs";
const base=process.argv[2]||"http://127.0.0.1:41372";
const fetcher=(path,opts={})=>fetch(new URL(path,base),{...opts,signal:AbortSignal.timeout(36000)});
async function json(path,opts={},expected=200) {
  const r=await fetcher(path,opts);const d=await r.json();assert.equal(r.status,expected,d.error);return d;
}
const body=(d,h={})=>({method:"POST",headers:{"content-type":"application/json",...h},body:JSON.stringify(d)});
// Scripted fixtures exercise the transport on open seats, outside model competition.
const setup={players:{A:{kind:"human",name:"测试甲"},B:{kind:"human",name:"测试乙"}},plan:"pair"};
const device=await fetcher("/api/host/session",body({},{Origin:base}));
assert.equal(device.status,200);
const cookie=device.headers.get("set-cookie").split(";")[0],admin=(await device.json()).admin;
const host={Origin:base,Cookie:cookie,"X-BS-Organizer":admin};
const room=await json("/api/host/rooms",body({settings:setup},host),201);
const key=s=>new URL(room.seats[s].agent).hash.slice(3);
const control=(action,d)=>json("/api/host/rooms/"+room.room+"/"+action,body(d,host));
const read=()=>json(room.urls.state);
const play=(side,revision,move,code=200)=>json(room.urls.moves,body({revision,move},{Authorization:"Bearer "+key(side)}),code);
const legacy=await json("/api/rooms",body({}),201);
const moving=await json("/api/host/rooms",body({},host),201);
const firstKey=new URL(moving.seats.X.agent).hash.slice(3);
await json(moving.urls.wait+"?wait_seconds=0",{headers:{Authorization:"Bearer "+new URL(moving.seats.O.agent).hash.slice(3)}});
await json(moving.urls.moves,body({revision:0,move:"G4>G8"},{Authorization:"Bearer "+firstKey}));
const racePause="/api/host/rooms/"+moving.room+"/pause";
const stopped=await json(racePause,body({revision:0,epoch:0,control_version:0,paused:true},host));
assert.equal(stopped.ply,1);assert.equal(stopped.series.paused,true);assert.equal(stopped.history[0],"G4>G8");
await json(racePause,body({revision:0,epoch:0,control_version:0,paused:false},host),409);
const unrelated=await json("/api/host/session/new",body({},{Origin:base,Cookie:cookie}));
const foreign={Origin:base,Cookie:cookie,"X-BS-Organizer":unrelated.admin};
assert.equal((await json("/api/host/rooms/"+room.room+"/access",body({},foreign))).host,false);
assert.equal((await json("/api/host/rooms/"+room.room+"/access",body({},host))).host,true);
await json("/api/host/rooms/"+room.room+"/pause",body({revision:0,paused:true},foreign),403);
for(const slot of ["X","O"]){
  const asSeat={Origin:base,Authorization:"Bearer "+key(slot)};
  await json("/api/rooms/"+room.room+"/reset",body({revision:0},asSeat),403);
  await json("/api/host/rooms/"+room.room+"/reset",body({},asSeat),403);
  await json("/api/host/options",body({action:"reset",room:room.room,revision:0},asSeat),403);
  await json("/api/host/rooms/"+room.room+"/configure",body({...setup,revision:0},asSeat),403);
  await json("/api/host/rooms/"+room.room+"/model-ready",body({revision:0,epoch:0,bindings:{A:"a".repeat(32)}},asSeat),403);
  await json("/api/host/rooms/"+room.room+"/next",body({revision:0},asSeat),403);
}
await json("/api/host/rooms/"+room.room+"/reset",body({revision:0},host),403);
await json("/api/host/rooms/"+room.room+"/next",body({revision:0},host),409);
await json("/api/host/rooms/"+legacy.room+"/configure",body({...setup,revision:0},host),403);
const paused=await control("pause",{revision:0,paused:true});
assert.equal(paused.ply,0);
await play("X",0,"G4>G8",409);
await play("X",paused.revision,"G4>G8",409);
const resume=await control("pause",{revision:paused.revision,paused:false});
const script=[...SCENARIOS.one,"F5>F7"],reads={A:[],B:[]};
const decide=slot=>position=>{
  assert.equal(position.seat_id,slot);assert.equal(position.next,position.seat);
  reads[slot].push([position.round,position.seat,position.ply]);
  return script[position.ply];
};
const [a,b]=await Promise.all(["A","B"].map(slot=>runSeat({invitation:room.seats[slot==="A"?"X":"O"].agent,decide:decide(slot),waitSeconds:3})));
const end=await read();
assert.equal(end.series.round,2);assert.equal(end.status,"O_win");assert.equal(end.ply,8);
assert.deepEqual(end.series.score,{A:1,B:1,draws:0});assert.equal(end.series.auto_next,false);
for(const [slot,side] of [["A","X"],["B","O"]]){
  assert.ok(reads[slot].filter(t=>t[0]===1).every(t=>t[1]===side));
  assert.ok(reads[slot].filter(t=>t[0]===2).every(t=>t[1]!==side));
  assert.equal(reads[slot].length,8);
}
const previous=await json(room.urls.state+"/rounds/1");
assert.equal(previous.archived,true);assert.equal(previous.series.first,"A");assert.deepEqual(previous.history,script);
assert.ok(end.revision>previous.revision);assert.ok(a&&b);
const replay=await play("X",resume.revision,"F6>H6");
assert.equal(replay.replay,true);assert.equal(replay.receipt.round,1);
await play("X",resume.revision,"G5>G7",409);
const raced=await Promise.all([1,2].map(()=>fetcher("/api/host/rooms/"+room.room+"/next",body({revision:end.revision},host))));
assert.deepEqual(raced.map(r=>r.status).sort(),[200,409]);
for(const r of raced)await r.arrayBuffer();
const newBoard=await read();
assert.equal(newBoard.series.round,3);assert.equal(newBoard.series.first,"A");assert.equal(newBoard.ply,0);
assert.deepEqual(newBoard.rows.flatMap((r,y)=>Array.from(r).map((c,x)=>[x,y,c]).filter(a=>a[2]!==".")),[[4,5,"X"],[6,5,"O"]]);
await sleep(50);
console.log(JSON.stringify({passed:true,externalSeatsChangedColors:true,score:end.series.score,rounds:2,staleMovesRejected:true,onlyOneNext:true,AIResetDenied:true,archive:previous.status,room:room.room}));
