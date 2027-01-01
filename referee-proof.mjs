import {applyNotation,describe,startingPosition} from "./game.mjs";
import {hash} from "./http.mjs";
import {clockView,deadline,finishTurn,freshClock} from "./clock.mjs";
import {modelRequest,OUTPUT_LIMIT,REFEREE_MODELS,REFEREE_PROTOCOL,returnedModelMatches} from "./referee-policy.mjs";
import {BEST_OF_FIVE,fiveGameStanding,roundLimit} from "./series-plan.mjs";

export const PROOF_FORMAT="borrowed-stars-referee/1";
export const proofAlgorithm={name:"ECDSA",hash:"SHA-256"};
export const proofCurve={name:"ECDSA",namedCurve:"P-256"};
export const utf8=value=>new TextEncoder().encode(value);
export const to64=bytes=>btoa(Array.from(new Uint8Array(bytes),b=>String.fromCharCode(b)).join(""));
export const from64=text=>Uint8Array.from(atob(text),c=>c.charCodeAt(0));

// Only JSON primitives, finite numbers, arrays and plain records enter signed payloads.
export function canonical(value){
  if(Array.isArray(value))return "["+value.map(canonical).join(",")+"]";
  if(value!==null&&typeof value==="object")
    return "{"+Object.keys(value).sort().map(k=>JSON.stringify(k)+":"+canonical(value[k])).join(",")+"}";
  if(value===undefined||typeof value==="number"&&!Number.isFinite(value))throw Error("Invalid proof value");
  return JSON.stringify(value);
}
export const fingerprint=key=>hash(canonical({kty:key.kty,crv:key.crv,x:key.x,y:key.y}));

export async function verifyRecord(record,key){
  const body=canonical(record.payload);
  if(await hash(body)!==record.digest||!await crypto.subtle.verify(proofAlgorithm,key,from64(record.signature),utf8(body)))
    throw Error("签名或内容校验失败。");
}

// trusted is obtained separately from the official site. A key supplied by the export itself is insufficient.
export async function verifyAudit(bundle,trusted,expectedHead=bundle.head){
  const key=await crypto.subtle.importKey("jwk",trusted,proofCurve,false,["verify"]);
  await verifyRecord(bundle.manifest,key);
  const manifest=bundle.manifest.payload;
  if(manifest.format!==PROOF_FORMAT||manifest.room!==bundle.room||manifest.key_id!==await fingerprint(trusted))
    throw Error("清单与房间或裁判公钥不符。");
  let head=bundle.manifest.digest,seq=0,round=1,board=startingPosition(),ply=0,pending=null;
  if(manifest.protocol!==REFEREE_PROTOCOL||manifest.attempts_per_turn!==1||manifest.tools?.length!==0||
      roundLimit(manifest.plan)<=0||manifest.rounds!==roundLimit(manifest.plan)||
      manifest.max_calls!==59*manifest.rounds||manifest.max_output_tokens!==OUTPUT_LIMIT||manifest.opening!==await hash(board.packed))
    throw Error("托管协议与裁判清单不符。");
  for(const player of [manifest.players.A,manifest.players.B]){
    if(!REFEREE_MODELS.some(m=>m.provider===player.provider&&m.model===player.model))throw Error("清单中含有未知裁判模型。");
  }
  if(!Array.isArray(bundle.events)||bundle.events.length>2*manifest.max_calls+2)throw Error("证据数量超过清单限额。");
  let state="lobby",status="playing",moves=0,last=null,clock=freshClock(0,null,true,manifest.clock);
  const score={A:0,B:0,draws:0},resolved={},responses=new Set();
  for(const record of bundle.events){
    await verifyRecord(record,key);
    const p=record.payload;
    if(p.room!==manifest.room||p.prev!==head||p.seq!==++seq)throw Error("证据顺序不完整。");
    if(state==="complete"||state==="stopped")throw Error("终止后出现了额外记录。");
    if(p.kind==="authorize"){
      if(state!=="lobby"||seq!==1)throw Error("重复开赛。");
      state="active";
    }else if(p.kind==="request"){
      if(state!=="active"||pending)throw Error("同一手出现重复请求。");
      if(status!=="playing"){
        if(round>=manifest.rounds)throw Error("超过授权赛程。");
        round++;ply=0;board=startingPosition();status="playing";last=null;clock=freshClock(0,null,true,manifest.clock);
      }
      const side=board.player===1?"X":"O",slot=(side==="X")===(round%2===1)?"A":"B";
      const model=manifest.players[slot];
      if(p.round!==round||p.ply!==ply+1||p.seat!==side||p.slot!==slot||p.model!==model.model||
          p.provider!==model.provider||p.before!==await hash(board.packed))throw Error("请求的棋手或盘面与棋谱不符。");
      clock={...clock,opening:null,started_at:p.at};
      const before={...describe(board.packed,board.player),round,ply,seat:side,last_move:last,clock:clockView(clock,side,true,p.at)};
      if(manifest.plan===BEST_OF_FIVE)before.best_of_five=fiveGameStanding(round,score);
      const expected=modelRequest(model,before,manifest.prompt);
      if(p.deadline_ms!==deadline(clock,side)||p.request_hash!==await hash(canonical(p.body))||canonical(p.body)!==canonical(expected))
        throw Error("官方请求的盘面、工具配置、时限或提示词不符。");
      pending=p;
    }else if(p.kind==="move"||p.kind==="timeout"){
      if(!pending||p.request!==pending.id||p.slot!==pending.slot||p.seat!==pending.seat||p.provider!==pending.provider||p.round!==round||p.ply!==ply+1||state!=="active"||p.at<pending.at)
        throw Error("缺少对应的模型请求。");
      if(p.provider_response_id){
        const receipt=p.provider+"/"+p.provider_response_id;
        if(responses.has(receipt))throw Error("官方响应编号重复。");
        responses.add(receipt);
      }
      if(p.returned_model){
        if(!returnedModelMatches(pending.model,p.returned_model)||resolved[p.slot]&&resolved[p.slot]!==p.returned_model)throw Error("同一席位的官方模型标识发生变化。");
        resolved[p.slot]=p.returned_model;
      }
      if(p.kind==="move"){
        if(!p.provider_response_id||!returnedModelMatches(pending.model,p.returned_model)||p.at>=pending.deadline_ms||
            typeof p.final_text!=="string"||p.final_text.trim().toUpperCase()!==p.move)
          throw Error("回执的模型、响应编号或用时不符。");
        const next=applyNotation(board.packed,board.player,p.move);
        if(!next||p.after!==await hash(next.packed))throw Error("着法与盘面校验失败。");
        board=next;ply++;moves++;last=p.move;status=describe(board.packed,board.player).status;
        clock=finishTurn(clock,pending.seat,p.at,status!=="playing");clock.started_at=null;
      }else{
        if(p.at<pending.deadline_ms||p.after!==await hash(board.packed))throw Error("超时证据不符。");
        status=board.player===1?"O_win":"X_win";
      }
      if(status!==p.status)throw Error("结算与棋谱不符。");
      if(status.endsWith("_win"))score[(status[0]==="X")===(round%2===1)?"A":"B"]++;
      else if(status!=="playing")score.draws++;
      pending=null;if(status!=="playing"&&round===manifest.rounds)state="complete";
    }else if(p.kind==="stop"){
      if((p.request??null)!==(pending?.id??null))throw Error("中止记录与请求不符。");
      if(!pending&&status!=="playing"&&p.round===round+1&&round<manifest.rounds){round++;ply=0;}
      if(p.round!==round||p.ply!==ply+1)throw Error("中止记录的局数或手数不符。");
      state="stopped";pending=null;
    }else throw Error("未知的证据类型。");
    head=record.digest;
  }
  if(head!==bundle.head||head!==expectedHead||seq!==bundle.sequence)throw Error("记录被截断或与线上最新回执不符。");
  return {state,moves,round,head,pending:!!pending,score};
}
