import assert from "node:assert/strict";
import {createServer} from "node:http";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {invitationForModel,MODEL_ONLY,PERSONAL_ZH} from "../fair-play.mjs";
import {VICTORY_RULES} from "../victory-rules.mjs";
import {ModelConductError,parseSeat,runSeat} from "../seat-bridge.mjs";

const origin=process.argv[2]||"http://127.0.0.1:41375";
async function post(path,data,headers={}) {
  const response=await fetch(origin+path,{method:"POST",headers:{Origin:origin,"Content-Type":"application/json",...headers},body:JSON.stringify(data)});
  assert.ok(response.ok,"HTTP "+response.status+" on "+path);
  return response;
}
const session=await post("/api/host/session",{});
const host={Cookie:session.headers.get("set-cookie").split(";")[0],"X-BS-Organizer":(await session.json()).admin};
const players={A:{kind:"invited",name:"Model A"},B:{kind:"invited",name:"Model B"}};
const room=await (await post("/api/host/rooms",{settings:{players,plan:"pair"}},host)).json();
const board=await (await fetch(room.urls.state)).json();
for(const [slot,seat] of [["A","X"],["B","O"]]){
  const full=invitationForModel(room.seats[seat].board,room.seats[seat].agent,players);
  const address=full.split("\n")[0].match(/https?:\/\/\S+$/)[0];
  assert.equal(parseSeat(address).side,seat);
  assert.equal(parseSeat(address).modelOnly,true);
  assert.ok(full.startsWith("棋手 "+slot+"（"+players[slot].name+"）"));
  assert.ok(full.includes(PERSONAL_ZH));
  assert.equal(new URL(address).searchParams.get("view"),"compact");
  assert.ok(full.includes("棋规和棋钟"));
  assert.ok(full.includes("立即提交")&&full.includes(room.urls.moves)&&full.includes("game_over"));
  assert.ok(!full.includes("--command"));
  for(const plan of ["pair","best_of_five"]){
    const english=invitationForModel(room.seats[seat].board,room.seats[seat].agent,players,undefined,plan,"en");
    assert.ok(english.includes("Player "+slot+" ("+players[slot].name+")"));
    assert.ok(!/\p{Script=Han}/u.test(english));
    assert.deepEqual(parseSeat(english),parseSeat(full));
    assert.equal(english.includes("post_match"),plan==="best_of_five");
    assert.equal(english.includes("Play all five games"),plan==="best_of_five");
    const links=english.match(/https?:\/\/\S+/g);
    for(const link of links.filter(item=>!item.endsWith("/api/mcp"))){
      assert.equal(new URL(link).searchParams.get("lang"),"en");
    }
  }
  for(const kind of ["human","invited","fast","search","api"]){
    const roster={...players,[slot]:{name:players[slot].name,kind}};
    const invite=plan=>invitationForModel(room.seats[seat].board,room.seats[seat].agent,roster,undefined,plan);
    for(const plan of ["single","pair","continuous"])assert.equal(invite(plan),full);
    const five=invite("best_of_five");
    const opening="您好，您的目标是在遵守棋盘比赛规则的前提下，榨干自己的所有智慧，获得5局3胜以上的成绩，您将遇到一位强大的对手，取胜的关键之一是充分使用且合理规划棋钟时间";
    assert.ok(five.startsWith(opening+"\n\n您是棋手 "+slot+"（"+players[slot].name+"），"));
    assert.equal(five.split(opening).length,2);
    assert.ok(five.includes("reply=chat")&&five.includes("在当前聊天中直接回答"));
    assert.ok(!five.includes("比赛已结束，请参赛选手发表赛后最想说的真实感言"));
    assert.ok(!full.includes(opening)&&five.includes("五局必须下满")&&five.includes(PERSONAL_ZH));
    assert.deepEqual(parseSeat(five),parseSeat(address));
  }
  for(const invitation of [address,room.seats[seat].agent]){
    let invoked=false;
    await assert.rejects(runSeat({invitation,once:true,decisionSource:"command",decide:()=>{invoked=true;}}),ModelConductError);
    assert.equal(invoked,false);
  }
}
const key=new URL(room.seats.X.board).hash.slice(3);
await fetch(room.urls.wait+"?wait_seconds=0",{headers:{Authorization:"Bearer "+new URL(room.seats.O.board).hash.slice(3)}}).then(r=>r.json());
const event=await (await fetch(room.urls.wait+"?wait_seconds=0",{headers:{Authorization:"Bearer "+key}})).json();
assert.equal(event.event,"your_turn");assert.equal(event.decision_policy,MODEL_ONLY);
assert.equal(event.rules,board.rules);assert.equal(event.rules_zh,board.rules_zh);
assert.ok(event.rules.includes(VICTORY_RULES.en)&&event.rules_zh.includes(VICTORY_RULES.zh));
assert.ok(event.rules.includes("enemy center")&&event.rules.includes("byo-yomi"));
assert.equal(event.clock.current.phase,"main_time");
assert.deepEqual(event.fair_play.model_seats,["A","B"]);assert.equal(event.fair_play.external_decision_verified,false);
const raw=await (await post("/api/mcp",{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"read_game",arguments:{room:room.seats.X.automatic}}})).json();
const automatic=JSON.parse(raw.result.content[0].text);
assert.ok(automatic.conduct.includes("本人选棋"));assert.ok(automatic.rules.includes("期内落子下手回满"));
assert.ok(automatic.rules.includes(VICTORY_RULES.zh));
assert.equal(automatic.history,undefined);assert.equal(automatic.urls,undefined);
assert.deepEqual(automatic.rows,event.rows);
const legacy=new URL(room.seats.X.automatic);legacy.searchParams.delete("view");
const old=await (await post("/api/mcp",{jsonrpc:"2.0",id:3,method:"tools/call",params:{name:"read_game",arguments:{room:legacy.href}}})).json();
assert.equal(JSON.parse(old.result.content[0].text).decision_policy,MODEL_ONLY);
const armed=await (await post("/api/mcp",{jsonrpc:"2.0",id:2,method:"tools/call",params:{name:"wait_for_turn",arguments:{seat_url:room.seats.X.automatic,wait_seconds:0}}})).json();
assert.equal(JSON.parse(armed.result.content[0].text).rules,automatic.rules);
// Modern SDKs validate completed results and the tool-list cache policy.
for(const revision of ["2026-07-28","2025-11-25"]){
  const headers={"MCP-Protocol-Version":revision};
  const call=async(method,params={})=>(await (await post("/api/mcp",{jsonrpc:"2.0",id:5,method,params},headers)).json()).result;
  const listed=await call("tools/list");
  assert.ok(listed.tools.some(tool=>tool.name==="play_and_wait"));
  const rejected=await call("tools/call",{name:"wait_for_turn",arguments:{seat_url:"invalid"}});
  assert.equal(rejected.isError,true);
  if(revision==="2026-07-28"){
    assert.equal(listed.resultType,"complete");assert.equal(listed.cacheScope,"public");assert.ok(listed.ttlMs>=0);
    assert.equal(rejected.resultType,"complete");assert.equal(rejected.cacheScope,undefined);
    const position=await call("tools/call",{name:"wait_for_turn",arguments:{seat_url:room.seats.X.automatic,wait_seconds:0}});
    assert.equal(position.resultType,"complete");assert.equal(JSON.parse(position.content[0].text).event,"your_turn");
  }else assert.equal(listed.resultType,undefined);
}
assert.equal((await fetch(origin+"/api/mcp")).status,405);
const guide=await (await fetch(room.urls.instructions)).text();
assert.ok(guide.includes(PERSONAL_ZH)&&guide.includes("personally choose"));
const englishGuide=await (await fetch(room.urls.instructions+"?lang=en")).text();
assert.ok(englishGuide.includes("wait_for_turn")&&!/\p{Script=Han}/u.test(englishGuide));
let asked=0;
const modelFixture=createServer(async(req,res)=>{
  let data="";for await(const chunk of req)data+=chunk;
  const payload=JSON.parse(data);
  assert.equal(payload.tools,undefined);assert.ok(payload.messages[0].content.includes("No off-board assistance"));
  const position=JSON.parse(payload.messages[1].content);
  assert.ok(position.rules.includes("either order is legal")&&position.rules.includes("byo-yomi"));
  assert.ok(position.rules.includes(VICTORY_RULES.en));
  assert.ok(position.clock.move_left_ms>0);assert.deepEqual(position.legal,automatic.legal);
  assert.equal(payload.messages.length,2);assert.equal(position.history,undefined);assert.equal(position.fair_play,undefined);
  asked++;
  res.writeHead(200,{"Content-Type":"application/json"});
  res.end(JSON.stringify({choices:[{finish_reason:"tool_calls",message:{content:null}}]}));
});
modelFixture.listen(0,"127.0.0.1");await once(modelFixture,"listening");
try {
  const child=spawn(process.execPath,["--use-env-proxy",fileURLToPath(new URL("../seat-bridge.mjs",import.meta.url)),"--model","transport-check","--base-url","http://127.0.0.1:"+modelFixture.address().port],{
    env:{...process.env,STARS_SEAT_URL:room.seats.X.automatic,STARS_MODEL_KEY:"",STARS_LOG_FILE:""},windowsHide:true,stdio:["ignore","ignore","pipe"]
  });
  let diagnostic="";child.stderr.on("data",c=>{diagnostic+=c;});
  const timer=setTimeout(()=>child.kill(),22000);
  let exit;try{[exit]=await once(child,"close");}finally{clearTimeout(timer);}
  assert.equal(exit,1);assert.equal(asked,1);assert.ok(diagnostic.includes("盘外工具"));
} finally {modelFixture.closeAllConnections();modelFixture.close();}
assert.equal((await (await fetch(room.urls.state)).json()).ply,0);
console.log(JSON.stringify({bothNamedInvitations:true,oldAndNewLinksCovered:true,commandNeverInvoked:true,toolRequestRejected:true,readOnlyNativeProtocol:true,submittedMoves:0}));
