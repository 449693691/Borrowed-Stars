import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readdir,readFile} from "node:fs/promises";
import {serve} from "../api.mjs";
import {SCENARIOS} from "../game.mjs";
import {verifyAudit,to64} from "../referee-proof.mjs";
import {fetchRoom,verifiedReset} from "../series.mjs";

const sql=new DatabaseSync(":memory:"),dir=new URL("../drizzle/",import.meta.url);
for(const name of (await readdir(dir)).filter(f=>f.endsWith(".sql")).sort())sql.exec(await readFile(new URL(name,dir),"utf8"));
const db={prepare(query){const s=sql.prepare(query);return {bind(...a){return {first:()=>s.get(...a),all:()=>({results:s.all(...a)}),run:()=>({meta:{changes:s.run(...a).changes}})};}};},
  batch(actions){sql.exec("BEGIN");try{const result=actions.map(action=>action.run());sql.exec("COMMIT");return result;}catch(e){sql.exec("ROLLBACK");throw e;}}};
const origin="https://referee.test";
const env={HOST_ORIGIN:origin,REFEREE_KEYS_V1:to64(crypto.getRandomValues(new Uint8Array(32)))};
const realFetch=globalThis.fetch,realNow=Date.now;
const keys={A:"test-key-slot-A",B:"test-key-slot-B"};
const fixture=[...SCENARIOS.one,"F5>F7"]; // Fixed protocol fixtures. No move selection program.
let now=1800000000000;Date.now=()=>now;
async function api(path,body,headers={},expected=200){
  const options=body===undefined?{}:{method:"POST",body:JSON.stringify(body)};
  const res=await serve(new Request(origin+path,{...options,headers:{Origin:origin,"Content-Type":"application/json",...headers}}),db,{},env);
  const data=await res.json();assert.equal(res.status,expected,JSON.stringify(data));return data;
}
let host;
const roster={A:"gpt-6.1-terra",B:"deepseek-flash"};
const create=async(plan="pair")=>(await api("/api/host/referee-rooms",{players:roster,plan},host,201)).room;
const action=(id,name,body={},expected=200)=>api("/api/host/rooms/"+id+"/"+name,body,host,expected);
const activate=id=>action(id,"referee-start",{keys});
const board=id=>api("/api/rooms/"+id);
const audit=id=>api("/api/rooms/"+id+"/audit");
const step=(id,revision)=>api("/api/rooms/"+id+"/referee/step",{revision});
function fakeAnswer(url,options,alter,movesForRound=()=>fixture){
  const payload=JSON.parse(options.body),openai=payload.model===roster.A;
  assert.equal(url,openai?"https://api.openai.com/v1/responses":"https://api.deepseek.com/chat/completions");
  assert.equal(options.redirect,"error");assert.equal(options.headers.Authorization,"Bearer "+(openai?keys.A:keys.B));
  if(openai){assert.deepEqual(payload.tools,[]);assert.equal(payload.tool_choice,"none");assert.equal(payload.store,false);}
  else{assert.equal(payload.tools,undefined);assert.equal(payload.messages.length,2);}
  const position=JSON.parse(openai?payload.input:payload.messages[1].content);
  assert.equal(position.history,undefined);assert.equal(position.previous_result,undefined);
  assert.equal(position.clock.deadline_ms,undefined);assert.ok(position.clock.move_left_ms>0);
  const move=movesForRound(position.round)[position.ply],id="official-test-"+position.round+"-"+position.ply;
  const response=openai?{id,model:payload.model+"-2026-11-01",status:"completed",output:[
    {type:"reasoning",summary:[]},{type:"message",role:"assistant",content:[{type:"output_text",text:move}]}]}:
    {id,model:payload.model,choices:[{finish_reason:"stop",message:{role:"assistant",content:move}}]};
  if(alter)alter(response);
  return Response.json(response);
}
try{
  const login=await serve(new Request(origin+"/api/host/session",{method:"POST",headers:{Origin:origin},body:"{}"}),db,{},env);
  host={Cookie:login.headers.get("set-cookie").split(";")[0],"X-BS-Organizer":(await login.json()).admin};
  const info=await api("/api/referee/info"),room=await create(),spectator={Authorization:"Bearer "+"a".repeat(48)};
  const initial=await board(room);assert.equal(initial.fair_play.mode,"referee");assert.equal(initial.referee.state,"lobby");
  assert.deepEqual(Object.keys(info.public_key).sort(),["crv","kty","x","y"]);
  const standard=await api("/api/rooms",{}, {},201);assert.equal((await board(standard.room)).fair_play.mode,"open");
  await api("/api/rooms/"+standard.room+"/audit",undefined,{},404);
  await api("/api/host/referee-rooms",{players:{...roster,A:"unlisted"},plan:"single"},host,400);
  await api("/api/host/referee-rooms",{players:roster,plan:"continuous"},host,400);
  await api("/api/rooms/"+room+"/moves",{revision:0,move:"G5>G7"},spectator,403);
  for(const name of ["configure","pause","next","reset","claim-model","model-ready","model-move","model-error","model-receipt"])
    await action(room,name,{revision:0,move:"G5>G7"},403);
  await assert.rejects(verifiedReset(db,await fetchRoom(db,room),{},{}),e=>e.status===403);
  await api("/api/rooms/"+room+"/referee/step",{revision:0,move:"G5>G7"}, {},400);
  await api("/api/host/rooms/"+room+"/referee-start",{keys},spectator,403);
  now+=3600001;assert.equal((await step(room,0)).referee.state,"lobby");
  await api("/api/rooms/"+room+"/moves",{revision:0,move:"G5>G7"},spectator,403);
  assert.equal((await board(room)).clock.deadline_ms,null);
  const active=await activate(room);
  assert.equal(active.referee.state,"active");await action(room,"referee-start",{keys},409);
  const raw=await fetchRoom(db,room);
  assert.ok(raw.referee_box&&!JSON.stringify(raw).includes(keys.A));
  assert.ok(!JSON.stringify(active).includes("ciphertext")&&!JSON.stringify(active).includes(keys.B));
  let calls=0,release,entered;
  const gate=new Promise(r=>release=r),entry=new Promise(r=>entered=r);
  globalThis.fetch=async(url,opts)=>{calls++;if(calls===1){entered();await gate;}now+=137;return fakeAnswer(url,opts);};
  const first=step(room,active.revision);await entry;
  const live=await board(room);
  assert.equal(live.referee.pending,true);
  const repeats=await Promise.all([step(room,live.revision),step(room,active.revision),step(room,live.revision)]);
  assert.ok(repeats.every(r=>r.ply===0));assert.equal(calls,1);release();
  let cur=await first;assert.equal(cur.ply,1);assert.equal(cur.clock.started_at,null);
  assert.equal((await step(room,active.revision)).ply,1);assert.equal(calls,1);
  while(cur.referee.state==="active"){
    if(cur.status!=="playing")now+=4001;
    cur=await step(room,(await board(room)).revision);
  }
  assert.equal(cur.referee.state,"complete");assert.equal(calls,16);
  assert.deepEqual(cur.series.score,{A:1,B:1,draws:0});assert.equal((await fetchRoom(db,room)).referee_box,null);
  const bundle=await audit(room),verified=await verifyAudit(bundle,info.public_key,cur.referee.head);
  assert.equal(verified.state,"complete");assert.equal(verified.moves,16);assert.deepEqual(verified.score,cur.series.score);
  assert.ok(!JSON.stringify(bundle).includes(keys.A)&&!JSON.stringify(bundle).includes(keys.B));
  const edited=structuredClone(bundle);edited.events.find(e=>e.payload.kind==="move").payload.move="G5>G7";
  await assert.rejects(verifyAudit(edited,info.public_key,cur.referee.head));
  const cut=structuredClone(bundle);cut.events.pop();cut.sequence--;cut.head=cut.events.at(-1).digest;
  await assert.rejects(verifyAudit(cut,info.public_key,cur.referee.head));
  const another=await create("single"),anotherBundle=await audit(another);
  await assert.rejects(verifyAudit({...bundle,manifest:anotherBundle.manifest},info.public_key,cur.referee.head));
  const archived=await api("/api/rooms/"+room+"/rounds/1");
  const partial=await api("/api/rooms/"+room+"/audit?through="+archived.referee.sequence);
  assert.deepEqual((await verifyAudit(partial,info.public_key,archived.referee.head)).score,archived.series.score);

  const five=await create("best_of_five");
  const fiveManifest=(await audit(five)).manifest.payload;
  assert.equal(fiveManifest.rounds,5);assert.equal(fiveManifest.max_calls,295);
  assert.match(fiveManifest.prompt.rules,/Play all five games/);
  let fiveState=await activate(five),fiveCalls=0;
  const finishForA=round=>[...SCENARIOS.one,round%2?"F7>F5":"F5>F7"];
  globalThis.fetch=async(u,o)=>{fiveCalls++;return fakeAnswer(u,o,null,finishForA);};
  for(let round=1;round<=5;round++){
    for(let ply=0;ply<8;ply++)fiveState=await step(five,fiveState.revision);
    const standing=fiveState.series.best_of_five;
    assert.deepEqual(standing,{game:round,score:{A:round,B:0,draws:0},complete:round===5,winner:round===5?"A":null});
    assert.equal(fiveState.referee.state,round===5?"complete":"active");
    assert.equal(fiveState.series.auto_next,round<5);
    if(round<5){now+=4001;fiveState=await board(five);assert.equal(fiveState.series.round,round+1);}
  }
  await step(five,fiveState.revision);assert.equal(fiveCalls,40);
  assert.equal(fiveState.post_match,undefined);
  assert.ok(!JSON.stringify(fiveState).includes("比赛已结束，请参赛选手发表赛后最想说的真实感言"));
  assert.equal((await fetchRoom(db,five)).referee_box,null);
  const fiveProof=await verifyAudit(await audit(five),info.public_key,fiveState.referee.head);
  assert.equal(fiveProof.state,"complete");assert.equal(fiveProof.round,5);assert.deepEqual(fiveProof.score,{A:5,B:0,draws:0});

  for(const [reason,alter] of [
    ["model_identity",r=>{r.model="different";}],
    ["invalid_response",r=>{r.output.push({type:"function_call"});}],
    ["invalid_move",r=>{r.output[1].content[0].text="A1>A2";}]
  ]){
    const id=await create("single"),s=await activate(id);let count=0;
    globalThis.fetch=async(u,o)=>{count++;return fakeAnswer(u,o,alter);};
    const stopped=await step(id,s.revision);assert.equal(stopped.referee.state,reason);assert.equal(stopped.ply,0);
    assert.deepEqual(stopped.series.score,{A:0,B:0,draws:0});
    await step(id,stopped.revision);assert.equal(count,1);assert.equal((await fetchRoom(db,id)).referee_box,null);
    assert.equal((await verifyAudit(await audit(id),info.public_key,stopped.referee.head)).state,"stopped");
  }
  const stale=await create("single"),s=await activate(stale);
  let reply,notify;const started=new Promise(r=>notify=r),held=new Promise(r=>reply=r);let dispatches=0;
  globalThis.fetch=async(u,o)=>{dispatches++;notify();await held;return fakeAnswer(u,o);};
  const original=step(stale,s.revision);await started;now+=3600001;
  const expired=await step(stale,(await board(stale)).revision);assert.equal(expired.referee.state,"unconfirmed");
  reply();await original;assert.equal((await board(stale)).ply,0);assert.equal(dispatches,1);
  assert.deepEqual(expired.series.score,{A:0,B:0,draws:0});
  assert.equal((await verifyAudit(await audit(stale),info.public_key,expired.referee.head)).state,"stopped");
  const stopped=await action(another,"referee-stop");assert.equal(stopped.status,"interrupted");
  assert.equal((await verifyAudit(await audit(another),info.public_key,stopped.referee.head)).state,"stopped");
  for(const reason of ["model_identity","repeated_response"]){
    const id=await create("single");let state=await activate(id);let count=0;
    globalThis.fetch=async(u,o)=>fakeAnswer(u,o,r=>{if(++count===3){if(reason==="model_identity")r.model=roster.A+"-2026-11-02";else r.id="official-test-1-0";}});
    for(let i=0;i<3;i++)state=await step(id,state.revision);
    assert.equal(state.referee.state,reason);assert.equal(state.ply,2);
    assert.equal((await verifyAudit(await audit(id),info.public_key,state.referee.head)).moves,2);
  }
  const timed=await create("single"),on=await activate(timed);
  globalThis.fetch=async(u,o)=>{now+=600001;return fakeAnswer(u,o);};
  const flag=await step(timed,on.revision);
  assert.equal(flag.status,"O_win");assert.equal(flag.end_reason,"timeout");
  assert.equal(flag.ply,0);assert.deepEqual((await verifyAudit(await audit(timed),info.public_key,flag.referee.head)).score,{A:0,B:1,draws:0});
  const between=await create();let terminal=await activate(between);globalThis.fetch=async(u,o)=>fakeAnswer(u,o);
  for(let i=0;i<8;i++)terminal=await step(between,terminal.revision);
  assert.equal(terminal.status,"O_win");
  const abandoned=await action(between,"referee-stop");
  assert.equal(abandoned.series.round,2);assert.equal(abandoned.status,"interrupted");
  assert.deepEqual(abandoned.series.score,{A:0,B:1,draws:0});
  assert.deepEqual((await verifyAudit(await audit(between),info.public_key,abandoned.referee.head)).score,abandoned.series.score);
  const damaged=await create("single");const stored=await fetchRoom(db,damaged);
  const changed=JSON.parse(stored.referee_manifest);changed.payload.plan="pair";
  assert.throws(()=>sql.prepare("UPDATE rooms SET referee_manifest=? WHERE id=?").run(JSON.stringify(changed),damaged),/unrecorded referee transition/);
  assert.throws(()=>sql.prepare("DELETE FROM rooms WHERE id=?").run(damaged),/immutable referee room/);
  assert.throws(()=>sql.prepare("DELETE FROM referee_events WHERE room_id=? AND seq=1").run(room),/immutable referee evidence/);
  assert.throws(()=>sql.prepare("UPDATE referee_events SET record='{}' WHERE room_id=? AND seq=1").run(room),/immutable referee evidence/);
  assert.equal((await fetchRoom(db,damaged)).referee_box,null);
  console.log("Strict referee: locked routes, no tools, two official-provider fixtures, 16 signed moves, color swap, concurrent/replayed requests, lost replies beyond one hour, interruption and independent audit verified.");
}finally{globalThis.fetch=realFetch;Date.now=realNow;sql.close();}
