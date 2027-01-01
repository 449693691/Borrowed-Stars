import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import {modelMessages} from "./agent-view.mjs";
import {submitRecorded} from "./move-recovery.mjs";

export function parseSeat(invitation) {
  const address=String(invitation??"").match(/https?:\/\/[^\s#]+#[XO]\.[a-f0-9]{48}(?![a-f0-9])/i)?.[0];
  if(!address) throw Error("A game seat invitation must include #SIDE.KEY.");
  const url=new URL(address);
  const room=url.pathname.match(/^\/(?:r|agent)\/([a-f0-9]{24})\/?$/)?.[1];
  const match=url.hash.match(/^#([XO])\.([a-f0-9]{48})$/);
  if (!room || !match || !["http:","https:"].includes(url.protocol) || url.username || url.password) throw Error("Supply a full game or agent seat URL, including #SIDE.KEY.");
  return {origin:url.origin,room,side:match[1],key:match[2],modelOnly:url.searchParams.get("fair")==="model"};
}
export class ModelConductError extends Error {}
class HttpError extends Error {
  constructor(status) { super("Game server HTTP "+status);this.status=status; }
}
async function exchange(url,options,signal,timeout) {
  const timer=AbortSignal.timeout(timeout);
  const stop=signal?AbortSignal.any([signal,timer]):timer;
  const response=await fetch(url,{...options,signal:stop,cache:"no-store",redirect:"error"});
  if (!response.ok) { await response.body?.cancel(); throw new HttpError(response.status); }
  return response.json();
}
function retryable(error) {
  return !(error instanceof ModelConductError) && (!(error instanceof HttpError) || error.status===408 || error.status===429 || error.status>=500);
}
function requireModel(required,decisionSource) {
  if(required && decisionSource!=="model")throw new ModelConductError("模型本人对局禁止命令、回调和脚本代选。请让当前模型直接使用棋局接口，或连接同一模型的 API。");
}
function legalMove(value, legal) {
  const move=typeof value==="string" ? value.trim().toUpperCase() : "";
  if (!Object.values(legal).some(list=>list.includes(move))) throw Error("Agent selected a move outside the current legal list.");
  return move;
}
function modelPosition(event, rules) {
  return {game:event.game,rules:event.rules||rules,clock:event.clock,fair_play:event.fair_play,decision_policy:event.decision_policy,seat:event.seat,seat_id:event.seat_id,round:event.round??1,ply:event.ply??event.history.length,revision:event.revision,event_id:event.event_id,
    columns:event.columns,row_order:event.row_order,empty:event.empty,rows:event.rows,next:event.next,
    ...(event.series?.best_of_five?{best_of_five:event.series.best_of_five}:{}),
    last_move:event.history.at(-1)??null,history:event.history,legal:event.legal,previous_result:event.previous_result};
}
export async function runSeat({invitation,decide,decisionSource="unverified",signal,once=false,log=()=>{},waitSeconds=18}) {
  const {origin,room,side,key,modelOnly}=parseSeat(invitation);
  requireModel(modelOnly,decisionSource);
  const endpoint=origin+"/api/rooms/"+room;
  const auth={Authorization:"Bearer "+key};
  const send=(suffix,data,timeout=15000)=>exchange(endpoint+suffix,{method:"POST",headers:{...auth,"Content-Type":"application/json"},body:JSON.stringify(data)},signal,timeout);
  const presence=(revision,phase)=>send("/agent-status",{revision,phase},8000);
  let rules, pending=null, failures=0, preflight=decisionSource!=="model",lastResult=0;
  function reportResult(result){
    if(!result||result.round<=lastResult)return;
    lastResult=result.round;
    log("结算 "+JSON.stringify(result));
  }
  const seatId=side==="X"?"A":"B";
  log("已在房间 "+room+" 就座，棋手 "+seatId+"。");
  while(!signal?.aborted) {
    try {
      if(preflight) {
        const state=await exchange(endpoint,{headers:auth},signal,15000);
        requireModel(state.fair_play?.model_seats?.includes(seatId)||state.series?.players?.[seatId]?.kind==="invited",decisionSource);
        preflight=false;
      }
      if (pending) {
        const fixed={...pending};
        const result=await submitRecorded({submit:()=>send("/moves",fixed),
          confirm:()=>exchange(endpoint+"/moves/receipt?revision="+fixed.revision+"&move="+encodeURIComponent(fixed.move),{headers:auth},signal,12000),
          onStatus:status=>{if(status==="pending_confirmation")log("提交连接中断，结果待确认。正在核对原版本和原着法。");}});
        log("已记录 "+fixed.move+"，版本 "+result.accepted_revision+"。");
        reportResult(result.result??result.previous_result);
        pending=null;failures=0;
        if(once || result.status&&result.status!=="playing" && !result.series?.auto_next) return result;
      }
      const event=await exchange(endpoint+"/wait?wait_seconds="+waitSeconds+"&via=bridge"+(modelOnly?"&fair=model":""),{headers:auth},signal,(waitSeconds+15)*1000);
      reportResult(event.result??event.previous_result);
      if (event.event==="game_over") {log("终局 "+event.status);return event;}
      if (event.event==="waiting") {failures=0;continue;}
      if (event.event!=="your_turn" || event.next!==event.seat || (event.seat_id?event.seat_id!==seatId:event.seat!==side)) throw Error("Unexpected turn event.");
      requireModel(event.decision_policy==="model-only"||event.series?.players?.[seatId]?.kind==="invited",decisionSource);
      if(!event.rules&&!rules)rules=(await exchange(origin+"/api/rules",{},signal,15000)).en;
      const timed=event.clock?.deadline_ms!=null;
      const turnTimer=timed?AbortSignal.timeout(Math.max(0,event.clock.deadline_ms-event.clock.server_now_ms)):null;
      const turnSignal=turnTimer&&signal?AbortSignal.any([signal,turnTimer]):turnTimer||signal;
      log("收到回合 "+event.event_id+"，第 "+(event.round??1)+" 局执 "+event.seat+"，开始计算第 "+((event.ply??event.history.length)+1)+" 手。");
      await presence(event.revision,"thinking");
      let heartbeatBusy=false;
      const heartbeat=setInterval(async()=>{
        if (heartbeatBusy) return;
        heartbeatBusy=true;
        try { await presence(event.revision,"thinking"); } catch {} finally { heartbeatBusy=false; }
      },15000);
      try {
        const move=legalMove(await decide(modelPosition(event,rules),turnSignal),event.legal);
        if(turnTimer?.aborted)continue;
        pending={revision:event.revision,move};
      } catch (error) {
        if(turnTimer?.aborted)continue;
        await presence(event.revision,error instanceof ModelConductError?"offline":"retrying").catch(()=>{});
        throw error;
      } finally { clearInterval(heartbeat); }
    } catch(error) {
      if(signal?.aborted) return;
      if(error.submission_status==="not_recorded"||!pending&&error instanceof HttpError&&error.status===409) {pending=null;failures=0;continue;}
      if(!retryable(error)) throw error;
      failures++;
      log((pending?"落子结果待确认，保留原提交重连。":"连接或计算暂时失败，正在重试。")+String(error.message).slice(0,150));
      if(once && failures>=3) throw error;
      await sleep(Math.min(pending?3000:15000,500*2**Math.min(failures,5)),undefined,{signal}).catch(()=>{});
    }
  }
}

function decodeMove(text) {
  const value=text.trim().replace(/^```(?:json)?\s*|\s*```$/gi,"");
  if (/^[A-K](?:[1-9]|10|11)>[A-K](?:[1-9]|10|11)$/i.test(value)) return value;
  return JSON.parse(value).move;
}
function commandSolver(executable,args) {
  return (position,signal)=>new Promise((resolve,reject)=>{
    const timeout=position.clock?null:AbortSignal.timeout(180000);
    const stop=signal&&timeout?AbortSignal.any([signal,timeout]):signal||timeout;
    const env={...process.env};
    delete env.STARS_SEAT_URL;
    const child=spawn(executable,args,{shell:false,windowsHide:true,env,signal:stop,stdio:["pipe","pipe","inherit"]});
    let output="";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data",part=>{output+=part;if(output.length>65536){child.kill();reject(Error("Agent output exceeded 64 KiB."));}});
    child.stdin.on("error",()=>{});
    child.once("error",reject);
    child.once("close",code=>{
      if (code!==0) {reject(Error("Agent command exited with code "+code));return;}
      try {resolve(decodeMove(output));} catch {reject(Error("Agent should write a move or JSON with a move field."));}
    });
    child.stdin.end(JSON.stringify(position)+"\n");
  });
}
function httpSolver(options) {
  const isModel=!!options.model;
  const url=new URL(options.callback || (options.baseUrl.replace(/\/+$/,"")+"/chat/completions"));
  if(!["https:","http:"].includes(url.protocol) || url.username || url.password) throw Error("Supply an HTTP(S) endpoint for your own agent.");
  return async (position,signal)=>{
    const headers={"Content-Type":"application/json"};
    if(process.env.STARS_MODEL_KEY) headers.Authorization="Bearer "+process.env.STARS_MODEL_KEY;
    const data=isModel ? {model:options.model,messages:modelMessages(position,"en")} : position;
    const timeout=position.clock?null:AbortSignal.timeout(180000);
    const response=await fetch(url,{method:"POST",headers,body:JSON.stringify(data),redirect:"error",signal:signal&&timeout?AbortSignal.any([signal,timeout]):signal||timeout});
    if(!response.ok){await response.body?.cancel();throw Error("Agent endpoint HTTP "+response.status);}
    const answer=await response.json();
    if(!isModel)return answer.move;
    const choice=answer.choices?.[0],message=choice?.message;
    if(message?.tool_calls?.length||message?.function_call||["tool_calls","function_call"].includes(choice?.finish_reason))throw new ModelConductError("模型请求了盘外工具，本回合没有提交。");
    return decodeMove(message?.content??"");
  };
}
const usage=[
  "Borrowed Stars automatic seat bridge · Node 22.13+ · no dependencies",
  "Set STARS_SEAT_URL to the complete seat invitation or paste it at startup.",
  "For model invitations, play directly in the invited chat or relay turns only to that same configured model.",
  "Model API: node seat-bridge.mjs --base-url https://your-provider.example/v1 --model MODEL",
  "Generic command/HTTP decision adapters are blocked on model-only invitations and invited-model seats.",
  "Set STARS_MODEL_KEY on your host when your model or callback needs a bearer token.",
  "Keep this process running. It re-arms on timeout, reconnects, and retries a lost move receipt.",
  "The bridge sends only the position to the solver. The game seat key goes only to the game.",
  "Windows with a proxy and Node 24: node --use-env-proxy seat-bridge.mjs [options]"
].join("\n");
export async function readSeatInvitation() {
  if(process.env.STARS_SEAT_URL) return process.env.STARS_SEAT_URL;
  process.stderr.write("Paste the game seat URL and press Enter.\n");
  const input=process.stdin;
  if(input.isTTY) input.setRawMode(true);
  let text="";
  try {
    for await(const part of input) {
      text+=part.toString();
      if(text.includes("\u0003")||text.length>4096)throw Error("Invitation cancelled.");
      if(/[\r\n]/.test(text))break;
    }
  } finally { if(input.isTTY)input.setRawMode(false); }
  return text.trim();
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const args=process.argv.slice(2);
    if(!args.length || args.includes("--help")) console.log(usage);
    else {
      const value=k=>{const i=args.indexOf(k);return i<0?null:args[i+1];};
      const cmd=args.indexOf("--command"), callback=value("--callback"), model=value("--model"), baseUrl=value("--base-url");
      if(Number(cmd>=0)+Number(!!callback)+Number(!!model)!==1 || (model&&!baseUrl) || (cmd>=0&&!args[cmd+1])) throw Error(usage);
      const decide=cmd>=0?commandSolver(args[cmd+1],args.slice(cmd+2)):httpSolver({callback,model,baseUrl});
      const invitation=await readSeatInvitation();
      const controller=new AbortController();
      for(const signame of ["SIGINT","SIGTERM"])process.once(signame,()=>controller.abort());
      await runSeat({invitation,decide,decisionSource:model?"model":cmd>=0?"command":"callback",signal:controller.signal,log:message=>{
        const line=new Date().toISOString()+" "+message;
        console.log(line);
        if(process.env.STARS_LOG_FILE)appendFileSync(process.env.STARS_LOG_FILE,line+"\n","utf8");
      }});
    }
  } catch(error) {console.error(error.message);process.exitCode=1;}
}
