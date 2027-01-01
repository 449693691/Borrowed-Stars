import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import {once} from "node:events";
import {setTimeout as sleep} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import {runSeat} from "../seat-bridge.mjs";
import {SCENARIOS} from "../game.mjs";

const base=process.argv[2]||"http://127.0.0.1:41368", bridge=fileURLToPath(new URL("../seat-bridge.mjs",import.meta.url));
async function json(url,options) {const r=await fetch(url,options);assert.ok(r.ok,r.statusText);return r.json();}
async function create(){
  const room=await json(base+"/api/rooms",{method:"POST"});
  await json(room.urls.wait+"?wait_seconds=0",{headers:auth(room,"O")});
  return room;
}
const choose=state=>Object.values(state.legal).flat()[0];
function auth(room,side) {return {Authorization:"Bearer "+new URL(room.seats[side].agent).hash.slice(3),"Content-Type":"application/json"};}
async function testSolver(kind) {
  const room=await create();
  let calls=0;
  let service;
  let args;
  if(kind==="command") {
    const source="let text=''; for await(const p of process.stdin) text+=p; const s=JSON.parse(text); console.log(JSON.stringify({move:Object.values(s.legal).flat()[0]}));";
    args=["--command",process.execPath,"--input-type=module","-e",source];
  } else {
    service=createServer(async(req,res)=>{
      let data="";for await(const p of req)data+=p;
      const input=JSON.parse(data);
      assert.equal(req.url,"/v1/chat/completions");assert.equal(req.headers.authorization,"Bearer synthetic-model-key");
      assert.equal(input.model,"fixture");assert.ok(!data.includes(new URL(room.seats.X.agent).hash.slice(3)));
      calls++;
      res.writeHead(200,{"Content-Type":"application/json"});
      res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({move:choose(JSON.parse(input.messages[1].content))})}}]}));
    });
    service.listen(0,"127.0.0.1");await once(service,"listening");
    args=["--base-url","http://127.0.0.1:"+service.address().port+"/v1","--model","fixture"];
  }
  const env={...process.env,STARS_MODEL_KEY:"synthetic-model-key"};
  delete env.STARS_SEAT_URL;
  const child=spawn(process.execPath,["--use-env-proxy",bridge,...args],{env,windowsHide:true,stdio:["pipe","pipe","pipe"]});
  child.stdout.resume();child.stderr.resume();
  child.stdin.end("机器座位 "+room.seats.X.automatic+"\n");
  try {
    const end=Date.now()+20000;
    while(Date.now()<end) {
      const state=await json(room.urls.state);
      if(state.revision===1 && state.agents.X?.phase==="waiting") {
        if(service) assert.equal(calls,1);
        return;
      }
      if(child.exitCode!==null)throw Error(kind+" adapter exited "+child.exitCode);
      await sleep(250);
    }
    throw Error(kind+" adapter timed out");
  } finally {child.kill();if(service){service.closeAllConnections();service.close();}}
}
async function lostReceipt() {
  const room=await create(), original=globalThis.fetch;
  let dropped=false,decisions=0;
  try {
    globalThis.fetch=async(url,options)=>{
      const response=await original(url,options);
      if(!dropped && String(url)===room.urls.moves && response.ok) {dropped=true;await response.arrayBuffer();throw Error("Synthetic lost receipt");}
      return response;
    };
    const result=await runSeat({invitation:room.seats.X.automatic,once:true,decide:s=>{decisions++;return choose(s);}});
    assert.equal(result.replay,true);assert.equal(result.revision,1);assert.equal(decisions,1);
  } finally {globalThis.fetch=original;}
}
async function terminalWait() {
  const room=await create();
  const play=(side,revision,move)=>json(room.urls.moves,{method:"POST",headers:auth(room,side),body:JSON.stringify({revision,move})});
  for(const [i,move] of SCENARIOS.one.entries())await play(i%2?"O":"X",i,move);
  const sleeping=json(room.urls.wait+"?wait_seconds=12",{headers:auth(room,"X")});
  await play("O",7,"F5>F7");
  const event=await sleeping;
  assert.equal(event.event,"game_over");assert.equal(event.status,"O_win");assert.deepEqual(event.legal,{});
}
await Promise.all([testSolver("command"),testSolver("model"),terminalWait()]);
await lostReceipt();
console.log(JSON.stringify({base,command:true,modelApi:true,terminal:true,lostReceiptOneInference:true}));
