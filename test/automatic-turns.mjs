import assert from "node:assert/strict";
import {createServer} from "node:http";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {setTimeout as sleep} from "node:timers/promises";

const base=process.argv[2] || "http://127.0.0.1:41368";
const bridge=fileURLToPath(new URL("../seat-bridge.mjs",import.meta.url));
async function request(url,opts={}) {
  const res=await fetch(new URL(url,base),{...opts,signal:AbortSignal.timeout(32000)});
  assert.ok(res.ok,"Unexpected HTTP "+res.status+" on "+new URL(url,base).pathname);
  return res.json();
}
const create=()=>request("/api/rooms",{method:"POST"});
const sideKey=(room,side)=>new URL(room.seats[side].agent).hash.slice(3);
const read=room=>request(room.urls.state);
const choose=state=>Object.values(state.legal).flat()[0];
function play(room,side,revision,move) {
  return request(room.urls.moves,{method:"POST",headers:{Authorization:"Bearer "+sideKey(room,side),"Content-Type":"application/json"},body:JSON.stringify({revision,move})});
}
async function rpc(name,args) {
  const response=await request("/api/mcp",{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})});
  assert.ok(!response.result.isError,response.result.content[0].text);
  return JSON.parse(response.result.content[0].text);
}
async function until(get,predicate,limit=18000) {
  const end=Date.now()+limit;
  let value;
  do {
    value=await get();if(predicate(value))return value;
    await sleep(180);
  } while(Date.now()<end);
  throw Error("Timed out waiting for a test state.");
}
async function testMcp() {
  const room=await create(), seat_url=room.seats.O.agent;
  const headers={Authorization:"Bearer "+sideKey(room,"O")};
  const wrong=await fetch(room.urls.wait+"?wait_seconds=0",{headers:{Authorization:"Bearer "+"a".repeat(48)}});
  assert.equal(wrong.status,403);
  const delayed=rpc("wait_for_turn",{seat_url,wait_seconds:18});
  await until(()=>read(room),s=>s.agents.O?.phase==="waiting");
  const start=performance.now();
  await play(room,"X",0,"G4>G8");
  const first=await delayed;
  const latency=Math.round(performance.now()-start);
  assert.equal(first.event,"your_turn");assert.equal(first.revision,1);assert.equal(first.history.at(-1),"G4>G8");
  assert.equal(first.seat,"O");assert.ok(first.rows.length===11 && choose(first));
  const same=await request(room.urls.wait+"?wait_seconds=0",{headers});
  assert.equal(same.event_id,first.event_id);
  const next=rpc("play_and_wait",{seat_url,revision:1,move:choose(first),wait_seconds:18});
  const after=await until(()=>read(room),s=>s.revision===2 && s.agents.O.phase==="waiting");
  await play(room,"X",2,choose(after));
  const second=await next;
  assert.equal(second.event,"your_turn");assert.equal(second.revision,3);assert.equal(second.accepted_revision,2);
  await play(room,"O",3,choose(second));
  const timeout=await request(room.urls.wait+"?wait_seconds=1",{headers});
  assert.equal(timeout.event,"waiting");
  const client=await request(room.urls.state+"?after=4&agents=1");
  assert.equal(client.unchanged,true);assert.equal(client.agents.O.phase,"waiting");
  assert.equal((await fetch(room.urls.state+"?after=4")).status,204);
  return {firstWakeMs:latency,observed:[first.revision,second.revision],reconnectRecovered:true};
}
async function testCachedTools() {
  const room=await create(), link=new URL(room.seats.O.automatic);
  link.searchParams.set("wait_seconds","12");
  const waiting=rpc("read_game",{room:link.href});
  await until(()=>read(room),s=>s.agents.O?.phase==="waiting");
  await play(room,"X",0,"G4>G8");
  const turn=await waiting;
  assert.equal(turn.event,"your_turn");
  const answer=rpc("play_turn",{seat_url:link.href,revision:turn.revision,move:choose(turn)});
  const after=await until(()=>read(room),s=>s.revision===2 && s.agents.O.phase==="waiting");
  await play(room,"X",2,choose(after));
  const event=await answer;
  assert.equal(event.revision,3);assert.equal(event.accepted_revision,2);assert.equal(event.event,"your_turn");
  return event.revision;
}
async function testExternalAgent() {
  const room=await create(), decisions=[];
  let firstStarted,release;
  const started=new Promise(resolve=>{firstStarted=resolve;});
  const hold=new Promise(resolve=>{release=resolve;});
  const service=createServer(async (req,res)=>{
    try {
      let text="";for await(const part of req)text+=part;
      const state=JSON.parse(text);
      assert.equal(state.seat,"O");
      assert.equal(text.includes(sideKey(room,"O")),false);
      assert.equal(req.headers.authorization,"Bearer test-agent-key");
      decisions.push(state.revision);
      if(decisions.length===1){firstStarted();await hold;}
      res.writeHead(200,{"Content-Type":"application/json"});
      res.end(JSON.stringify({move:choose(state)}));
    } catch(error) {res.writeHead(500);res.end(error.message);}
  });
  service.listen(0,"127.0.0.1");await once(service,"listening");
  const callback="http://127.0.0.1:"+service.address().port;
  const child=spawn(process.execPath,["--use-env-proxy",bridge,"--callback",callback],{
    windowsHide:true,env:{...process.env,STARS_SEAT_URL:room.seats.O.agent,STARS_MODEL_KEY:"test-agent-key"},
    stdio:["ignore","pipe","pipe"]
  });
  let diagnostic="";child.stdout.on("data",p=>{diagnostic=(diagnostic+p).slice(-1200);});child.stderr.on("data",p=>{diagnostic=(diagnostic+p).slice(-1200);});
  try {
    await until(()=>read(room),s=>s.agents.O?.phase==="waiting");
    assert.deepEqual(decisions,[]);
    await play(room,"X",0,"G4>G8");
    await Promise.race([started,sleep(15000,"timeout",{ref:false})]).then(result=>assert.notEqual(result,"timeout"));
    await until(()=>read(room),s=>s.agents.O?.phase==="thinking");
    release();
    const after=await until(()=>read(room),s=>s.revision===2 && s.agents.O.phase==="waiting");
    await play(room,"X",2,choose(after));
    const end=await until(()=>read(room),s=>s.revision===4);
    assert.deepEqual(decisions,[1,3]);assert.equal(end.next,"X");
    return {solverCalls:decisions,verifiedWaitingAndThinking:true,revision:end.revision};
  } catch(error) {throw Error(error.message+" "+diagnostic.replace(/#[XO]\.[a-f0-9]{48}/g,"[seat]"));}
  finally {
    release(); child.kill();service.closeAllConnections();service.close();
  }
}
async function testCompact(){
  const room=await create(),seat=new URL(room.seats.X.automatic);
  seat.searchParams.set("view","compact");seat.searchParams.set("lang","en");seat.searchParams.set("wait_seconds","0");
  const lobby=await rpc("wait_for_turn",{seat_url:seat.href,wait_seconds:0});
  assert.equal(lobby.event,"waiting");assert.equal(lobby.reason,"players_not_ready");assert.equal(lobby.clock.deadline_ms,null);
  await request(room.urls.wait+"?wait_seconds=0",{headers:{Authorization:"Bearer "+sideKey(room,"O")}});
  const first=await rpc("wait_for_turn",{seat_url:seat.href,wait_seconds:0}),full=await read(room);
  assert.equal(first.rules_zh,undefined);assert.ok(first.rules.includes("either order is legal"));
  assert.equal(first.last,null);assert.equal(first.seat,"X");
  const reverse=move=>move.split(">").reverse().join(">");
  for(const [pivot,all] of Object.entries(full.legal)){
    const transmitted=first.legal[pivot];
    assert.deepEqual(transmitted.flatMap(move=>[move,reverse(move)]).sort(),[...all].sort());
  }
  // Fixed protocol fixture on fresh human seats: the unlisted reverse is equally legal.
  assert.ok(first.legal.G6.includes("G5>G7")&&!first.legal.G6.includes("G7>G5"));
  const after=await rpc("play_and_wait",{seat_url:seat.href,revision:first.revision,move:"G7>G5",wait_seconds:0});
  assert.equal(after.event,"waiting");assert.equal(after.accepted_revision,1);assert.equal(after.receipt.status,"recorded");
  const waiting=await rpc("read_game",{room:seat.href});assert.equal(waiting.event,"waiting");assert.equal(waiting.reason,"opponent_turn");
  assert.ok(waiting.clock.remaining.O.main_ms>0);
  const duplicate=await request(room.urls.moves+"?view=compact",{method:"POST",headers:{Authorization:"Bearer "+sideKey(room,"X"),"Content-Type":"application/json"},body:JSON.stringify({revision:0,move:"G7>G5"})});
  assert.equal(duplicate.event,"accepted");assert.equal(duplicate.accepted_revision,1);assert.equal(duplicate.replay,true);
  assert.equal(duplicate.receipt.status,"recorded");
  const opponent=await request(room.urls.wait+"?view=compact&wait_seconds=0",{headers:{Authorization:"Bearer "+sideKey(room,"O")}});
  assert.equal(opponent.last,"G7>G5");assert.equal(opponent.seat_id,"B");assert.equal(opponent.revision,1);
}
const [mcp,external,cachedTools]=await Promise.all([testMcp(),testExternalAgent(),testCachedTools(),testCompact()]);
console.log(JSON.stringify({base,mcp,external,cachedTools}));
