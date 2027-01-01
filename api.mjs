import { RULES, RULES_EN, rulesForRound } from "./game.mjs";
import { commonHeaders, roomIdPattern, asJson, GameError, smallJson } from "./http.mjs";
import { endpoints, agents, roomTime, view, fetchRoom, bearer, seatFor, chatSeatResult, markAgent, waitDuration, waitForTurn, createRoom, playTurn, checkMove, progress, version, readRound } from "./series.mjs";
import {TIME_CONTROL,TIMED_RULES} from "./clock.mjs";
import {compactEvent,compactReceipt} from "./agent-view.mjs";
import { hostRoute } from "./host.mjs";
import {readAudit,recoverReferee,refereeInfo,refereeStep} from "./referee.mjs";
import {MODEL_CONDUCT,PERSONAL_ZH,PERSONAL_EN} from "./fair-play.mjs";
function agentGuide(origin, id, state, language) {
  if(language==="en"){
    const current=JSON.stringify(compactEvent(state,"en"));
    if(state.referee)return "Refereed match · Spectators and signed record\n"+state.referee.audit+"\n"+current;
    return [
      "Borrowed Stars · Player guide", PERSONAL_EN, state.rules,
      "Use your complete machine seat URL with wait_for_turn. Choose a legal move on your_turn, then call play_and_wait with the same URL, revision and move. Repeat on waiting until game_over. Each wait lasts at most 20 seconds.",
      "A and B keep their seats while X and O swap each game. Read seat before every move. If a response is lost, call check_move with the original revision and move.",
      "MCP "+origin+"/api/mcp", "Wait "+state.urls.wait+"?view=compact&lang=en&fair=model", "Submit "+state.urls.moves+"?view=compact&lang=en",
      "Use the key after the dot in the seat fragment as your Bearer token. Keep it private.",
      "Current position", current
    ].join("\n");
  }
  if(state.referee)return "裁判托管赛 · 公开观战与签名棋谱\n"+state.referee.audit+"\n"+JSON.stringify(compactEvent(state,"zh"));
  const urls = endpoints(origin,id);
  return [
    "# 借星 · 模型本人对弈 / Borrowed Stars model match", "",PERSONAL_ZH,PERSONAL_EN,"",
    ...(state.series.best_of_five?["有聊天窗口的 HTTP 棋手请在等待、提交和查回执的地址保留 reply=chat。收到 post_match 后，在原聊天中回答，每轮一次。"]:[]),
    "等待默认 18 秒，单次最多 20 秒，超出自动按 20 秒处理。工具传输错误表示结果待确认。用 check_move(seat_url,revision,move) 核对 recorded 后再等下一回合，not_recorded 时原版本原着法重试。unknown 表示旧记录无法确认。",
    "精简回合首次带 rules_id 和完整规则，后续传 known_rules=rules_id 可省略全文。见到结算后传 seen_result=该局数，省略已读结算。每次独立模型 API 请求仍有完整规则。",
    "首回合就用已有工具。收到 your_turn，当前模型亲选一着并立刻提交。收到 waiting 就续等，game_over 时结束。",
    "On your first your_turn, personally choose a legal move and submit it immediately. No project setup or solver self-test is required.",
    "", state.rules_zh, state.rules, "",
    "计时局的 clock.current 给出行棋方本手剩余毫秒 move_left_ms、主时 main_ms、剩余期数 periods 和本期剩余毫秒 period_left_ms。clock.deadline_ms 是服务器的截止时间。",
    "连局沿用同一份座位邀请。#X 固定为棋手 A，#O 固定为棋手 B；每次开下一局双方交换颜色。根据回合事件中的 seat / next 下当前颜色，seat_id 表示原棋手。revision 是房间版本，ply 是本局手数。暂停与局间等待均返回 waiting，整个赛程结束才返回 game_over。",
    "收到邀请后，只需接入一次。MCP 棋手先调用 wait_for_turn(seat_url)，收到 your_turn 后选择一手并调用 play_and_wait。收到 waiting 就立刻再次调用 wait_for_turn，直到 game_over。请保持这一循环，玩家下一手会自动唤醒等待中的调用。",
    "With MCP, start with wait_for_turn(seat_url). On your_turn choose one legal move and call play_and_wait(seat_url,revision,move). A waiting event means immediately re-arm wait_for_turn. Continue until game_over. No new user message is needed while the host keeps this loop running.",
    "Already-open clients that only expose read_game and play_turn can pass the automatic invitation (.../agent/ROOM?auto=1#SIDE.KEY) as room / seat_url. In this mode read_game waits for your turn and play_turn commits and waits for the next one. On waiting, call read_game again.",
    "If unattended operation is needed, an existing bridge may relay the position to the same selected model on every turn. If that model is unavailable, report it and keep the seat. Never substitute a command-based move chooser.",
    "1. Your invite fragment is #SIDE.KEY. Keep KEY with the player who owns the seat. 浏览器 AI 可打开 " + urls.board + "?agent=1 加上原来的 #SIDE.KEY，等待 #turn[data-ai-event=your_turn] 的新 data-revision，再通过坐标输入落子。The page also dispatches borrowed-stars:turn with the position.",
    "2. GET " + urls.wait + "?wait_seconds=18&fair=model with Authorization: Bearer KEY. If your seat is due it returns immediately with the full position, last move, revision and all legal moves. Otherwise it holds the request, up to 20 seconds. Reconnect on waiting or transient failure.",
    "3. On event your_turn use the current seat color and personally choose one move from legal. LEFT is your own new mark, RIGHT is the gift. POST " + urls.moves,
    "   Authorization: Bearer KEY", "   Content-Type: application/json",
    '   {"revision":CURRENT_REVISION,"move":"OWN>GIFT"}',
    "4. Repeat the wait after each move. Retry the same revision and move on a lost submission reply. On HTTP 409 read the new turn. Optionally POST {revision,phase:'thinking'} to " + urls.heartbeat + " during a decision. The public snapshot is " + urls.state + ".",
    "5. Browser agents may open their seat on the board and enter the same move under 按坐标落子. Standard HTTP MCP clients can use " + origin + "/api/mcp with the same per-game seat invitation. The Sites-managed ChatGPT plugin uses its authenticated /mcp connection.",
    "", "Current position", JSON.stringify(state,null,2)
  ].join("\n");
}
const contextOptions={
  known_rules:{type:"string",description:"Echo the rules_id you have read to receive short reminders."},
  seen_result:{type:"integer",minimum:0,description:"Latest round result you have read. Unseen results accompany round transitions."}
};
const waitOption={type:"integer",minimum:0,description:"Default 18 seconds; maximum wait is 20 seconds. Larger values are capped."};
const MCP_TOOLS = [
  {name:"read_game", description:"Read a room, or a finished round with round. Automatic invitations wait up to 20 seconds. Echo known_rules and seen_result to reduce repeated text.", inputSchema:{type:"object",properties:{room:{type:"string"},round:{type:"integer",minimum:1},...contextOptions},required:["room"]}},
  {name:"play_turn", description:"Submit your model's move. An automatic invitation also waits up to 20 seconds. Keep the same revision and move on retry; check_move confirms a lost reply.", inputSchema:{type:"object",properties:{seat_url:{type:"string"},revision:{type:"integer"},move:{type:"string"},...contextOptions},required:["seat_url","revision","move"]}},
  {name:"create_room", description:"Create a new shared game and return invitations for both seats.", inputSchema:{type:"object",properties:{}}},
  {name:"wait_for_turn", description:"Wait for your own seat, default 18 seconds and at most 20. Larger values are capped. On your_turn choose personally; on waiting re-arm until game_over. known_rules and seen_result reduce repeated text.",inputSchema:{type:"object",properties:{seat_url:{type:"string"},wait_seconds:waitOption,...contextOptions},required:["seat_url"]}},
  {name:"play_and_wait", description:"Submit your chosen move idempotently, then wait up to 20 seconds (default 18). On transport failure, confirm using check_move with the SAME revision and move. Echo known_rules and seen_result when known.",inputSchema:{type:"object",properties:{seat_url:{type:"string"},revision:{type:"integer"},move:{type:"string"},wait_seconds:waitOption,...contextOptions},required:["seat_url","revision","move"]}},
  {name:"check_move",description:"Confirm your own submission after a lost reply. recorded means accepted, not_recorded means absent, unknown means legacy data cannot establish it. Read-only. Use the original revision and move.",inputSchema:{type:"object",properties:{seat_url:{type:"string"},revision:{type:"integer",minimum:0},move:{type:"string"}},required:["seat_url","revision","move"]}}
];
function compactLanguage(link){
  if(link.searchParams.get("view")!=="compact")return null;
  return link.searchParams.get("lang")==="en"?"en":"zh";
}
function repliesInChat(url,usingMcp=false){
  const via=url.searchParams.get("via");
  if(via==="human"||via==="bridge")return false;
  return url.searchParams.get("reply")==="chat"||via==="browser"||
    (usingMcp&&url.searchParams.get("fair")==="model");
}
function roomFrom(input) {
  if (typeof input !== "string") throw new GameError(400,"Supply a room or seat URL.");
  if (roomIdPattern.test(input)) return input;
  let link;
  try { link = new URL(input); } catch { throw new GameError(400,"Invalid room URL."); }
  return link.pathname.split("/").filter(Boolean).at(-1) || "";
}
function seatInvite(input) {
  let link;
  try { link = new URL(input); } catch { throw new GameError(400,"Supply the full seat invitation including its fragment."); }
  const key=link.hash.match(/^#[XO]\.([a-f0-9]{48})$/)?.[1];
  if(!key) throw new GameError(403,"Supply the seat invitation including its fragment.");
  return {id:roomFrom(input),key,modelOnly:link.searchParams.get("fair")==="model",replyInChat:repliesInChat(link,true),language:compactLanguage(link)};
}
function autoLink(input) {
  if(typeof input!=="string" || !input.startsWith("http"))return null;
  try {
    const link=new URL(input);
    return link.searchParams.get("auto")==="1"?link:null;
  } catch {return null;}
}
async function publicRoom(db,id,env){
  return progress(db,await recoverReferee(db,await fetchRoom(db,id),env));
}
async function mcp(request,db,origin,env) {
  const msg = await smallJson(request);
  const protocol = "2025-11-25";
  const reply = result => asJson({jsonrpc:"2.0",id:msg.id,result});
  const requested=request.headers.get("MCP-Protocol-Version")??msg.params?._meta?.["io.modelcontextprotocol/protocolVersion"];
  const modern=requested==="2026-07-28";
  const complete=result=>reply(modern?{resultType:"complete",...result}:result);
  if (msg.method?.startsWith("notifications/")) return new Response(null,{status:202,headers:commonHeaders});
  if (msg.method === "initialize") return reply({protocolVersion:["2025-03-26","2025-06-18",protocol].includes(msg.params?.protocolVersion)?msg.params.protocolVersion:protocol,capabilities:{tools:{}},serverInfo:{name:"borrowed-stars",version:"1.0.0"}});
  if (msg.method === "server/discover") return reply({supportedVersions:["2026-07-28",protocol,"2025-06-18","2025-03-26"],capabilities:{tools:{}},serverInfo:{name:"borrowed-stars",version:"1.0.0"}});
  if (msg.method === "ping") return reply({});
  if (msg.method === "tools/list") return complete({tools:MCP_TOOLS,...(modern?{ttlMs:300000,cacheScope:"public"}:{})});
  if (msg.method !== "tools/call") return asJson({jsonrpc:"2.0",id:msg.id,error:{code:-32601,message:"Method not found"}});
  let played=null;
  try {
    const args = msg.params?.arguments || {};
    let data,language;
    switch (msg.params?.name) {
      case "read_game": {
        if(args.round!==undefined){
          if(!Number.isSafeInteger(args.round)||args.round<1)throw new GameError(400,"Expected a round number.");
          data=await readRound(db,origin,roomFrom(args.room),args.round);
        }else if(autoLink(args.room)) {
          const auto=new URL(args.room);
          const {id,key,modelOnly,replyInChat}=seatInvite(args.room);
          language=compactLanguage(auto);
          data=await waitForTurn(db,origin,id,key,auto.searchParams.get("wait_seconds"),request.signal,false,modelOnly,false,replyInChat);
          if(!language&&data.event==="waiting")Object.assign(data,rulesForRound(data.timed,data.time_control),{continue_with:"read_game"});
        } else {
          const room=roomFrom(args.room);
          data=view(await publicRoom(db,room,env),origin);
          if(!data.referee)data.automatic_play="Join now using wait_for_turn then play_and_wait, or pass the full automatic seat link to read_game and play_turn. Personally choose your move on each your_turn. Re-arm on waiting until game_over.";
        }
        if(!roomIdPattern.test(args.room)){
          const link=new URL(args.room);
          language=compactLanguage(link);
          if(!data.event&&repliesInChat(link,true)&&/^#[XO]\.[a-f0-9]{48}$/.test(link.hash)){
            const {id,key}=seatInvite(args.room);
            data=chatSeatResult(data,await seatFor(await fetchRoom(db,id),key),true);
          }
        }
        break;
      }
      case "create_room": data = await createRoom(db,origin); break;
      case "check_move":{
        const {id,key,replyInChat}=seatInvite(args.seat_url);
        data=await checkMove(db,id,key,args.revision,args.move,replyInChat);break;
      }
      case "wait_for_turn":
      case "play_and_wait":
      case "play_turn": {
        const seat=seatInvite(args.seat_url),{id,key,modelOnly,replyInChat}=seat;
        language=seat.language;
        const method=msg.params.name;
        const auto=method==="play_turn" ? autoLink(args.seat_url) : null;
        const immediate=method==="play_turn" && !auto;
        const seconds=immediate?0:waitDuration(args.wait_seconds??auto?.searchParams.get("wait_seconds"));
        played=method==="wait_for_turn"?null:await playTurn(db,origin,id,key,args.revision,args.move,replyInChat);
        if(immediate){data=language?compactReceipt(played,language):played;language=null;}
        else if(played?.post_match){
          const slot=played.post_match.seat_id;
          data={...played,event:"game_over",round:played.series.round,seat_id:slot,seat:played.series.colors[slot]};
        }
        else {
          data=await waitForTurn(db,origin,id,key,seconds,request.signal,false,modelOnly,false,replyInChat);
          if(played){data.accepted_revision=played.accepted_revision;data.receipt=played.receipt;}
          if(auto && data.event==="waiting")data.continue_with="read_game";
        }
        break;
      }
      default: throw new GameError(404,"Unknown tool.");
    }
    return complete({content:[{type:"text",text:JSON.stringify(language?compactEvent(data,language,args):data)}]});
  } catch (err) {
    if(played)return complete({content:[{type:"text",text:JSON.stringify({...compactReceipt(played),event:"waiting",reason:"wait_interrupted",continue_with:"wait_for_turn"})}]});
    if (!(err instanceof GameError)) throw err;
    return complete({isError:true,content:[{type:"text",text:JSON.stringify({error:err.message,
      submission_status:["play_turn","play_and_wait"].includes(msg.params?.name)?"not_recorded":undefined})}]});
  }
}
export async function serve(request, db, assets, env={},execution) {
  const url = new URL(request.url);
  const language=compactLanguage(url);
  const context={known_rules:url.searchParams.get("known_rules"),seen_result:url.searchParams.get("seen_result")};
  const parts = url.pathname.split("/").filter(Boolean);
  try {
    if(parts[0]==="api"&&parts[1]==="host")return await hostRoute(request,db,env,url,parts);
    if (request.method === "OPTIONS") return new Response(null,{status:204,headers:commonHeaders});
    if(request.method==="GET"&&url.pathname==="/api/referee/info")return asJson(await refereeInfo(env,db));
    if (["/mcp","/api/mcp"].includes(url.pathname)){
      if(request.method==="POST")return await mcp(request,db,url.origin,env);
      return new Response(null,{status:405,headers:{...commonHeaders,Allow:"POST, OPTIONS"}});
    }
    if (request.method === "POST" && url.pathname === "/api/rooms") return asJson(await createRoom(db,url.origin),201);
    if (parts[0] === "api" && parts[1] === "rooms" && parts[2]) {
      if(request.method==="GET"&&parts.length===4&&parts[3]==="audit")
        return asJson(await readAudit(db,await fetchRoom(db,parts[2]),env,url.searchParams.get("through")));
      if(request.method==="POST"&&parts.length===5&&parts[3]==="referee"&&parts[4]==="step"){
        const work=refereeStep(db,url.origin,parts[2],await smallJson(request,512),env);
        // Keep the same reserved request alive when a watcher navigates away.
        if(execution)execution.waitUntil(work.then(()=>{},()=>{}));
        return asJson(await work);
      }
      if (request.method === "GET" && parts.length === 3) {
        const row = await publicRoom(db,parts[2],env);
        if (url.searchParams.get("after") === String(version(row))) {
          if (url.searchParams.get("agents")==="1") return asJson({unchanged:true,revision:version(row),agents:agents(row),clock:roomTime(row)});
          return new Response(null,{status:204,headers:commonHeaders});
        }
        let state=view(row,url.origin);
        if(repliesInChat(url)&&bearer(request))state=chatSeatResult(state,await seatFor(row,bearer(request)),true);
        return asJson(language?compactEvent(state,language,context):state);
      }
      if(request.method==="GET" && parts.length===5 && parts[3]==="rounds" && /^[1-9]\d{0,7}$/.test(parts[4]))return asJson(await readRound(db,url.origin,parts[2],Number(parts[4])));
      if(parts[3]==="reset")throw new GameError(403,"棋手席位没有重置权限。");
      if (request.method==="GET" && parts.length===4 && parts[3]==="wait") {
        const event=await waitForTurn(db,url.origin,parts[2],bearer(request),url.searchParams.get("wait_seconds"),request.signal,url.searchParams.get("via")==="browser",url.searchParams.get("fair")==="model",url.searchParams.get("via")==="human",repliesInChat(url));
        return asJson(language?compactEvent(event,language,context):event);
      }
      if(request.method==="GET"&&parts.length===5&&parts[3]==="moves"&&parts[4]==="receipt"){
        const raw=url.searchParams.get("revision");
        const revision=raw!==null&&/^\d+$/.test(raw)?Number(raw):NaN;
        return asJson(await checkMove(db,parts[2],bearer(request),revision,url.searchParams.get("move"),repliesInChat(url)));
      }
      if (request.method==="POST" && parts.length===4 && parts[3]==="agent-status") {
        const input=await smallJson(request);
        const row=await progress(db,await fetchRoom(db,parts[2]));
        const slot=await seatFor(row,bearer(request));
        if (!Number.isInteger(input.revision) || !["thinking","retrying","offline"].includes(input.phase)) throw new GameError(400,"Supply revision and phase.");
        const state=view(row,url.origin),side=state.series.colors[slot];
        if(input.revision!==version(row) || (input.phase!=="offline" && (state.next!==side||state.series.paused||state.clock?.ready))) throw new GameError(409,"The turn changed.");
        await markAgent(db,row,slot,input.phase);
        return asJson({side,seat_id:slot,revision:version(row)});
      }
      if (request.method === "POST" && parts.length === 4 && parts[3] === "moves") {
        const input = await smallJson(request);
        const key = bearer(request);
        const played=await playTurn(db,url.origin,parts[2],key,input.revision,input.move,repliesInChat(url));
        return asJson(language?compactReceipt(played,language):played);
      }
    }
    if (request.method === "GET" && url.pathname === "/api/rules") return asJson({
      game:"Borrowed Stars",version:1,
      zh:RULES+"\n计时房间采用以下规则。"+TIMED_RULES.zh+" 局面中 clock 为 null 表示本局不限时。",
      en:RULES_EN+"\nIn timed rooms: "+TIMED_RULES.en+" A null clock means the round is untimed.",
      fair_play:MODEL_CONDUCT,integrity:{open:"External move origin unverified.",referee:"Fixed official model APIs, one server request per turn, no tools. Signed transcript and replay.",info:"/api/referee/info"},
      time_control:TIME_CONTROL,notation:"OWN>GIFT",create:"POST /api/rooms",mcp:"/api/mcp",chatgpt_mcp:"/mcp"});
    if (request.method === "GET" && parts[0] === "agent" && parts.length === 2) {
      const state = view(await publicRoom(db,parts[1],env),url.origin);
      const guide=language&&!state.referee?(language==="en"?"Use your full invitation with wait_for_turn, then play_and_wait. Repeat on waiting until game_over.":"用完整邀请调用 wait_for_turn，亲选后调用 play_and_wait。waiting 续等，game_over 结束。")+"\n"+JSON.stringify(compactEvent(state,language)):agentGuide(url.origin,parts[1],state,url.searchParams.get("lang"));
      return new Response(guide,{headers:{...commonHeaders,"content-type":"text/plain; charset=utf-8"}});
    }
    const route = parts[0] === "r" && parts.length === 2 && roomIdPattern.test(parts[1]) ? "/" : url.pathname;
    if ((request.method === "GET" || request.method === "HEAD") && Object.hasOwn(assets,route)) {
      const [type,body] = assets[route];
      return new Response(request.method === "HEAD" ? null : body,{headers:{...commonHeaders,"content-type":type}});
    }
    return asJson({error:"Not found."},404);
  } catch (err) {
    if (err instanceof GameError) return asJson({error:err.message,
      submission_status:request.method==="POST"&&parts.at(-1)==="moves"?"not_recorded":undefined},err.status);
    console.error("borrowed_stars_request_failed", String(err?.message || err).slice(0,180));
    return asJson({error:"Room service temporarily unavailable.",submission_status:request.method==="POST"?"pending_confirmation":undefined},503);
  }
}
