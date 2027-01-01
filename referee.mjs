import {GameError,hash,randomHex} from "./http.mjs";
import {deadline,finishTurn,freshClock,pauseClock,TIME_CONTROL} from "./clock.mjs";
import {describe,rulesForRound,startingPosition,symbol} from "./game.mjs";
import {fetchRoom,insertRefereeRoom,moveTransition,preserveRefereeResult,progress,roomTime,slotForColor,version,view} from "./series.mjs";
import {canonical,PROOF_FORMAT,verifyRecord} from "./referee-proof.mjs";
import {refereeKeys,sealCredentials,signEvidence,unsealCredentials} from "./referee-keys.mjs";
import {credentialPair,officialDecision,officialModel,RefereeFault} from "./referee-providers.mjs";
import {modelRequest,OUTPUT_LIMIT,promptCharter,REFEREE_MODELS,REFEREE_PROTOCOL} from "./referee-policy.mjs";
import {roundLimit} from "./series-plan.mjs";

const authorizationMs=6*60*60*1000;
const lostRequestGraceMs=10000;
const conflict=()=>new GameError(409,"裁判状态已更新，请读取房间。");
function fields(input,allowed){
  if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)))
    throw new GameError(400,"裁判请求含有多余或无效的字段。");
}
function manifestOf(row){
  if(!row.referee_manifest)throw new GameError(404,"此房间属于开放对局。");
  return JSON.parse(row.referee_manifest);
}
async function verifyContract(row,keys){
  const manifest=manifestOf(row),p=manifest.payload;
  if(p.key_id!==keys.kid||p.room!==row.id||p.format!==PROOF_FORMAT)throw new GameError(503,"房间与裁判签名身份不符。");
  try{await verifyRecord(manifest,keys.verify);}catch{throw new GameError(503,"开赛清单签名未通过核验。");}
  return manifest;
}
export async function refereeInfo(env,db){
  if(!env.REFEREE_KEYS_V1)return {available:false,models:[]};
  const keys=await refereeKeys(env,db);
  return {available:true,format:PROOF_FORMAT,models:REFEREE_MODELS,public_key:keys.publicKey,key_id:keys.kid,
    max_output_tokens:OUTPUT_LIMIT,authorization_hours:authorizationMs/3600000};
}
export async function createReferee(db,origin,host,input,env){
  fields(input,["players","plan"]);fields(input.players,["A","B"]);
  const rounds=roundLimit(input.plan);
  if(rounds<=0)throw new GameError(400,"托管赛请选择一局、两局或5局3胜。");
  const keys=await refereeKeys(env,db),room=randomHex(12);
  const players={A:officialModel(input.players.A),B:officialModel(input.players.B)};
  const payload={format:PROOF_FORMAT,protocol:REFEREE_PROTOCOL,prompt:promptCharter(TIME_CONTROL,input.plan),room,key_id:keys.kid,created_ms:Date.now(),players,
    plan:input.plan,rounds,opening:await hash(startingPosition().packed),
    rules_hash:await hash(rulesForRound(true,TIME_CONTROL).rules),clock:TIME_CONTROL,max_output_tokens:OUTPUT_LIMIT,
    max_calls:59*rounds,tools:[],attempts_per_turn:1};
  return insertRefereeRoom(db,origin,host,await signEvidence(keys,payload));
}

// The event, official move receipt and board/head transition either all commit or none do.
async function append(db,row,keys,kind,details,next){
  const seq=row.referee_seq+1,rev=version(row),stamp=rev+1;
  const payload={kind,room:row.id,seq,prev:row.referee_head,round:row.round_no,ply:row.revision+1,...details};
  const record=await signEvidence(keys,payload);
  const guard="id=? AND COALESCE(stamp,revision)=? AND referee_seq=? AND referee_head=? AND referee_state=? AND api_lease IS ? AND referee_manifest IS ?";
  const args=[row.id,rev,row.referee_seq,row.referee_head,row.referee_state,row.api_lease??null,row.referee_manifest];
  const actions=[db.prepare("INSERT INTO referee_events(room_id,seq,round_no,ply,kind,record,provider,response_id) SELECT id,?,round_no,revision+1,?,?,?,? FROM rooms WHERE "+guard)
    .bind(seq,kind,JSON.stringify(record),details.provider??null,details.provider_response_id??null,...args)];
  if(kind==="move")actions.push(db.prepare("INSERT INTO move_receipts(room_id,revision,seat_id,round_no,move,accepted_revision) SELECT id,?,?,round_no,?,? FROM rooms WHERE "+guard)
    .bind(rev,slotForColor(row,symbol(row.turn)),details.move,stamp,...args));
  actions.push(db.prepare("UPDATE rooms SET board=?,turn=?,revision=?,stamp=?,history=?,move_versions=?,due_ms=?,clock_state=?,api_lease=?,series=?,referee_state=?,referee_box=?,referee_head=?,referee_seq=? WHERE "+guard)
    .bind(next.board,next.turn,next.revision,stamp,next.history,next.move_versions??null,next.due_ms,next.clock_state,
      next.api_lease??null,next.series,next.referee_state,next.referee_box??null,record.digest,seq,...args));
  const results=await db.batch(actions);
  if(results.at(-1).meta.changes!==1)return null;
  return {...next,stamp,referee_head:record.digest,referee_seq:seq};
}
export async function authorizeReferee(db,origin,row,input,env){
  manifestOf(row);fields(input,["keys"]);fields(input.keys,["A","B"]);
  if(row.referee_state!=="lobby")throw conflict();
  const values=credentialPair(input.keys),keys=await refereeKeys(env,db),now=Date.now(),expires=now+authorizationMs;
  const manifest=await verifyContract(row,keys);
  const box=await sealCredentials(keys,manifest,values,expires);
  const next=await append(db,row,keys,"authorize",{at:now,expires},
    {...row,referee_box:box,referee_state:"active",clock_state:JSON.stringify(freshClock(now,null,true,manifest.payload.clock))});
  if(!next)throw conflict();
  return view(next,origin);
}
async function stop(db,row,keys,reason){
  row=await preserveRefereeResult(db,row);
  const lease=row.api_lease?JSON.parse(row.api_lease):null,now=Date.now();
  return append(db,row,keys,"stop",{at:now,reason,request:lease?.id??null},
    {...row,api_lease:null,referee_state:reason,referee_box:null,due_ms:0,
      clock_state:JSON.stringify(pauseClock(JSON.parse(row.clock_state),true,now))});
}
export async function stopReferee(db,origin,row,env){
  manifestOf(row);
  if(!["lobby","active"].includes(row.referee_state))return view(row,origin);
  const next=await stop(db,row,await refereeKeys(env,db),"organizer_stopped");
  if(!next)throw conflict();
  return view(next,origin);
}
export async function recoverReferee(db,row,env){
  if(!row.referee_manifest||row.referee_state!=="active")return row;
  const now=Date.now();
  const lease=row.api_lease?JSON.parse(row.api_lease):null;
  const stale=lease&&now>=lease.deadline+lostRequestGraceMs;
  const expired=!lease&&(!row.referee_box||JSON.parse(row.referee_box).expires<=now);
  if(!stale&&!expired)return row;
  const next=await stop(db,row,await refereeKeys(env,db),stale?"unconfirmed":"authorization_expired");
  return next??fetchRoom(db,row.id);
}
export async function readAudit(db,row,env,through=null){
  row=await recoverReferee(db,row,env);
  const manifest=manifestOf(row);
  const sequence=through===null?row.referee_seq:Number(through);
  if(through!==null&&(!/^\d+$/.test(through)||!Number.isSafeInteger(sequence)||sequence>row.referee_seq))
    throw new GameError(400,"没有该序号的裁判记录。");
  const data=await db.prepare("SELECT record FROM referee_events WHERE room_id=? AND seq<=? ORDER BY seq")
    .bind(row.id,sequence).all();
  const keys=await refereeKeys(env,db);
  const events=data.results.map(r=>JSON.parse(r.record));
  const head=sequence===row.referee_seq?row.referee_head:events.at(-1)?.digest??manifest.digest;
  return {room:row.id,manifest,events,head,sequence,public_key:keys.publicKey};
}
async function finishRequest(db,row,keys,answer,fault,ended){
  const lease=JSON.parse(row.api_lease),clock=JSON.parse(row.clock_state),side=symbol(row.turn);
  if(fault&&fault!=="deadline")return stop(db,row,keys,fault);
  const s=JSON.parse(row.series),slot=slotForColor(row,side),pinned=s.referee_models?.[slot];
  if(answer&&pinned&&answer.model!==pinned)return stop(db,row,keys,"model_identity");
  const manifest=manifestOf(row),provider=manifest.payload.players[slot].provider;
  if(answer&&await db.prepare("SELECT 1 AS found FROM referee_events WHERE room_id=? AND provider=? AND response_id=?")
    .bind(row.id,provider,answer.id).first())return stop(db,row,keys,"repeated_response");
  const timedOut=ended>=lease.deadline;
  if(fault&&!timedOut)return stop(db,row,keys,"provider_connection");
  let next,status;
  if(timedOut){
    status=(side==="X"?"O":"X")+"_win";
    next={...row,api_lease:null,clock_state:JSON.stringify(finishTurn(clock,side,ended,true,true)),due_ms:ended+4000};
  }else{
    try{next=moveTransition(row,answer.move,ended);}
    catch(e){if(e instanceof GameError&&e.status===422)return stop(db,row,keys,"invalid_move");throw e;}
    status=describe(next.board,next.turn).status;
  }
  if(status!=="playing"&&row.round_no===manifest.payload.rounds){
    next.referee_state="complete";next.referee_box=null;
  }
  if(answer&&!pinned)next.series=JSON.stringify({...s,referee_models:{...s.referee_models,[slot]:answer.model}});
  const details={request:lease.id,slot,seat:side,provider,at:ended,status,after:await hash(next.board),
    provider_response_id:answer?.id??null,returned_model:answer?.model??null,final_text:answer?.final_text??null};
  if(!timedOut)details.move=answer.move;
  return append(db,row,keys,timedOut?"timeout":"move",details,next);
}

export async function refereeStep(db,origin,id,input,env){
  fields(input,["revision"]);
  if(!Number.isSafeInteger(input.revision)||input.revision<0)throw new GameError(400,"需要当前棋盘版本。");
  let row=await fetchRoom(db,id);
  manifestOf(row);
  const keys=await refereeKeys(env,db),manifest=await verifyContract(row,keys);
  row=await progress(db,await recoverReferee(db,row,env));
  const latest=async()=>view(await fetchRoom(db,id),origin);
  if(row.referee_state!=="active"||version(row)!==input.revision)return view(row,origin);
  if(row.api_lease)return view(row,origin);
  const state=view(row,origin);
  if(state.status!=="playing")return state;
  if(manifest.payload.protocol!==REFEREE_PROTOCOL||manifest.payload.rules_hash!==await hash(state.rules)||
      state.series.plan!==manifest.payload.plan||row.round_no>manifest.payload.rounds||
      ["A","B"].some(id=>state.series.players[id].kind!=="referee"||state.series.players[id].model!==manifest.payload.players[id].model)){
    await stop(db,row,keys,"policy_changed");return latest();
  }
  let credentials;
  try{credentials=await unsealCredentials(keys,row);}catch{await stop(db,row,keys,"credential_unavailable");return latest();}
  const side=state.next,slot=state.series.colors.A===side?"A":"B",player=manifest.payload.players[slot];
  const started=Date.now(),clock={...JSON.parse(row.clock_state),opening:null,started_at:started};
  const limit=deadline(clock,side),lease={id:randomHex(16),deadline:limit};
  const armed={...row,api_lease:JSON.stringify(lease),clock_state:JSON.stringify(clock)};
  const payload=modelRequest(player,{...state,clock:roomTime(armed,started)},manifest.payload.prompt);
  const claimed=await append(db,row,keys,"request",{id:lease.id,at:started,deadline_ms:limit,slot,seat:side,
    provider:player.provider,model:player.model,before:await hash(row.board),body:payload,request_hash:await hash(canonical(payload))},armed);
  if(!claimed)return latest();
  let answer=null,fault=null;
  try{answer=await officialDecision(player,payload,credentials[slot],AbortSignal.timeout(Math.max(0,limit-Date.now())));}
  catch(e){fault=e instanceof RefereeFault?e.reason:"provider_connection";}
  credentials=null;
  const next=await finishRequest(db,claimed,keys,answer,fault,Date.now());
  return next?view(next,origin):latest();
}
