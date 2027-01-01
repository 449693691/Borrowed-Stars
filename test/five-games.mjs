import assert from "node:assert/strict";
import {setTimeout as sleep} from "node:timers/promises";
import {SCENARIOS} from "../game.mjs";
import {runSeat} from "../seat-bridge.mjs";

// Two disposable human seats replay fixed fixtures through the ordinary room API.
const origin=process.argv[2]??"http://127.0.0.1:41985";
const plan="best_of_five",players={A:{kind:"human",name:"甲"},B:{kind:"human",name:"乙"}};
const post=(body,headers={})=>({method:"POST",headers:{Origin:origin,"Content-Type":"application/json",...headers},body:JSON.stringify(body)});
async function request(url,options){
  const response=await fetch(new URL(url,origin),options);
  assert.ok(response.ok,"Unexpected HTTP "+response.status);
  return response.json();
}
const session=await fetch(origin+"/api/host/session",post({}));
const host={Cookie:session.headers.get("set-cookie").split(";")[0],"X-BS-Organizer":(await session.json()).admin};
const room=await request("/api/host/rooms",post({settings:{players,plan}},host));
const auth=Object.fromEntries(["A","B"].map((slot,i)=>[slot,{Authorization:"Bearer "+new URL(room.seats[i?"O":"X"].agent).hash.slice(3)}]));
const read=()=>request(room.urls.state);
const wait=(slot,compact=false)=>request(room.urls.wait+"?wait_seconds=0"+(compact?"&view=compact":""),{headers:auth[slot]});
let state=await read();
const control=async(action,body={})=>state=await request("/api/host/rooms/"+room.room+"/"+action,post({revision:state.revision,...body},host));
const zero={A:0,B:0,draws:0};
const closing="比赛已结束，请参赛选手发表赛后最想说的真实感言";
const notice=(slot,round)=>({round,seat_id:slot,prompt:closing});
const aiWait=(slot,compact=true)=>request(room.urls.wait+"?reply=chat&fair=model&wait_seconds=0"+(compact?"&view=compact":""),{headers:auth[slot]});
async function tool(name,args){
  const data=await request("/api/mcp",post({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}}));
  assert.ok(!data.result.isError);
  return JSON.parse(data.result.content[0].text);
}
const draw=["C6>K6","A6>I6","F6>H6","D6>B6","H4>H8","I4>G4","D4>D8","E4>K4","G8>I8"];
async function finish(winner){
  const first=state.series.first;
  await wait(first==="A"?"B":"A");
  const prompt=await wait(first,true);assert.equal(prompt.event,"your_turn");
  if(state.series.plan===plan){
    assert.equal(prompt.seat_id,first);
    assert.deepEqual(prompt.best_of_five,state.series.best_of_five);
    assert.ok(prompt.rules.includes("五局必须下满"));
  }
  const moves=winner?[...SCENARIOS.one,winner===first?"F7>F5":"F5>F7"]:draw;
  for(const move of moves){
    const slot=state.next===state.series.colors.A?"A":"B";
    state=await request(room.urls.moves,post({revision:state.revision,move},auth[slot]));
    assert.equal(state.post_match,undefined);
  }
  assert.equal(state.result.winner?.seat_id??null,winner);
}
async function autoAdvance(){
  const last=state.series.round,deadline=Date.now()+12000;
  while(state.series.round===last&&Date.now()<deadline){await sleep(250);state=await read();}
  assert.equal(state.series.round,last+1);assert.equal(state.ply,0);
}

for(let game=1;game<=5;game++){
  assert.equal(state.series.first,game%2?"A":"B");await finish("A");
  const set={game,score:{A:game,B:0,draws:0},complete:game===5,winner:game===5?"A":null};
  assert.deepEqual(state.series.best_of_five,set);
  assert.deepEqual(state.result.best_of_five,set);
  const event=await wait("A",true);
  assert.equal(event.event,game===5?"game_over":"waiting");assert.deepEqual(event.result.best_of_five,set);
  assert.equal(event.post_match,undefined);
  if(game<5)assert.equal((await aiWait("A")).post_match,undefined);
  if(game===3||game===4)await autoAdvance();
  else if(game<5)await control("next");
}
assert.equal((await wait("B",true)).event,"game_over");
for(const slot of ["A","B"]){
  assert.deepEqual((await aiWait(slot)).post_match,notice(slot,5));
  const english=await request(room.urls.wait+"?reply=chat&fair=model&wait_seconds=0&view=compact&lang=en",{headers:auth[slot]});
  assert.equal(english.event,"game_over");
  assert.ok(english.post_match.prompt.startsWith("The match is over."));
  assert.equal(english.post_match.seat_id,slot);
  assert.deepEqual((await aiWait(slot,false)).post_match,notice(slot,5));
  const link=new URL(room.seats[slot==="A"?"X":"O"].automatic);
  link.searchParams.set("fair","model");link.searchParams.set("wait_seconds","0");
  for(const [method,args] of [["read_game",{room:link.href}],["wait_for_turn",{seat_url:link.href,wait_seconds:0}]]){
    const answer=await tool(method,args);assert.equal(answer.event,"game_over");assert.deepEqual(answer.post_match,notice(slot,5));
  }
  if(slot==="B"){ // Last move in round five was played by B, as O.
    const submission={revision:state.receipt.revision,move:state.receipt.move};
    assert.deepEqual((await tool("play_and_wait",{seat_url:link.href,...submission,wait_seconds:0})).post_match,notice(slot,5));
    link.searchParams.delete("auto");
    assert.deepEqual((await tool("play_turn",{seat_url:link.href,...submission})).post_match,notice(slot,5));
    assert.deepEqual((await tool("check_move",{seat_url:link.href,...submission})).post_match,notice(slot,5));
  }
  for(const source of ["via=human&reply=chat","via=bridge&reply=chat","fair=model"]){
    assert.equal((await request(room.urls.wait+"?"+source+"&wait_seconds=0",{headers:auth[slot]})).post_match,undefined);
  }
}
assert.ok(!JSON.stringify(await read()).includes(closing));
assert.ok(!JSON.stringify(await request(room.urls.state+"?view=compact")).includes(closing));
const relayLink=new URL(room.seats.X.automatic);
relayLink.searchParams.set("fair","model");relayLink.searchParams.set("reply","chat");
const relayed=await runSeat({invitation:relayLink.href,decisionSource:"model",waitSeconds:0,
  decide:()=>assert.fail("A headless model was called after the match")});
assert.equal(relayed.event,"game_over");assert.ok(!JSON.stringify(relayed).includes(closing));
assert.deepEqual((await request(room.urls.state+"/rounds/3")).series.best_of_five,
  {game:3,score:{A:3,B:0,draws:0},complete:false,winner:null});
await control("next");
assert.deepEqual((await aiWait("A")).previous_result.post_match,notice("A",5));
assert.ok(!JSON.stringify(await read()).includes(closing));
assert.deepEqual(state.series.best_of_five,{game:1,score:zero,complete:false,winner:null});
assert.deepEqual(state.series.score,{A:5,B:0,draws:0});
assert.equal(state.previous_result.best_of_five.winner,"A");
for(const [i,winner] of ["B",null,"B","A",null].entries()){
  assert.equal(state.series.first,i%2?"A":"B");
  assert.equal(state.series.through,10);
  if(i===1)await control("configure",{players,plan});
  await finish(winner);
  if(i===2)await control("configure",{players,plan});
  else if(i<4)await control("next");
}
assert.deepEqual(state.series.best_of_five,{game:5,score:{A:1,B:2,draws:2},complete:true,winner:null});
assert.deepEqual(state.series.score,{A:6,B:2,draws:2});
assert.equal((await wait("A")).event,"game_over");
assert.deepEqual((await aiWait("B")).post_match,notice("B",10));
await control("configure",{plan:"single",players});assert.equal(state.series.best_of_five,undefined);
await finish("B");
await control("configure",{plan,players});
assert.equal(state.series.round,12);assert.equal(state.series.through,16);
assert.deepEqual(state.series.best_of_five,{game:1,score:zero,complete:false,winner:null});
assert.deepEqual(state.series.score,{A:6,B:3,draws:2});
for(const [i,winner] of ["B","A","B","A","B"].entries()){
  await finish(winner);
  if(i<4)await control("next");
}
assert.deepEqual(state.series.best_of_five,{game:5,score:{A:2,B:3,draws:0},complete:true,winner:"B"});
assert.equal((await wait("B",true)).result.best_of_five.winner,"B");
console.log("Fixed five-game room verified: 5-0 after a 3-0 lead, automatic rounds four and five, two draws, color swaps, archive, configuration and fresh set totals.");
