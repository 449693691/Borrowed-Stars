import {startingPosition,describe,applyNotation,practiceReply,symbol,rulesForRound} from "./game.mjs";
import {roomIdPattern,keyPattern,notationPattern,randomHex,hash,GameError} from "./http.mjs";
import {MODEL_CONDUCT,MODEL_ONLY} from "./fair-play.mjs";
import {freshClock,deadline,pauseClock,finishTurn,clockView} from "./clock.mjs";
import {BEST_OF_FIVE,POST_MATCH_PROMPT,fiveGameStanding,roundLimit} from "./series-plan.mjs";

const V="COALESCE(stamp,revision)";
const STEP_MS=900, REVIEW_MS=4000, LEASE_MS=75000;
const KINDS=["human","invited","fast","search","api"];
export const version=row=>row.stamp??row.revision;
const settings=row=>row.series?JSON.parse(row.series):{
  players:{A:{kind:"human",name:"棋手 A"},B:{kind:"human",name:"棋手 B"}},
  paused:false,plan:"single",until:1,score:{A:0,B:0,draws:0}
};
export function colorForSlot(row,slot) {return (slot==="A")===(row.round_no%2===1)?"X":"O";}
export function slotForColor(row,color) {return colorForSlot(row,"A")===color?"A":"B";}
const automaticNext=(row,s)=>s.until===-1 || row.round_no<s.until;
const builtin=kind=>kind==="fast"||kind==="search";
const slots=["A","B"];
const sameController=(a,b)=>a.kind===b.kind&&a.binding===b.binding;
function openingClock(s,now,arrivals={A:null,B:null}){
  return freshClock(now,slots.every(slot=>builtin(s.players[slot].kind))?null:arrivals,s.paused);
}
function readySeats(s,arrivals,now){
  return Object.fromEntries(slots.map(slot=>[slot,builtin(s.players[slot].kind)||
    (arrivals[slot]!=null && now-arrivals[slot]<LEASE_MS)]));
}
const roomClock=row=>row.clock_state?JSON.parse(row.clock_state):null;
const encodeClock=clock=>clock?JSON.stringify(clock):null;
const timeoutStatus=loss=>(loss.side==="X"?"O":"X")+"_win";
const refereeStopped=row=>row.referee_manifest&&!(["lobby","active","complete"].includes(row.referee_state));
export function requireOpenRoom(row){
  if(row.referee_manifest)throw new GameError(403,"裁判托管房间已锁定。着法只能由棋站直接向登记的官方模型取得。");
}
function statusOf(row) {
  if(refereeStopped(row))return "interrupted";
  const loss=roomClock(row)?.loss;
  return loss?timeoutStatus(loss):describe(row.board,row.turn).status;
}
export function roomTime(row,now=Date.now()) {
  const clock=roomClock(row);
  if(!clock)return null;
  if(refereeStopped(row))return clockView(clock,symbol(row.turn),false,now);
  const s=settings(row),ready=clock.opening?readySeats(s,clock.opening,now):null;
  return clockView(clock,symbol(row.turn),!clock.loss&&(!!ready||clock.started_at!==null||s.paused&&statusOf(row)==="playing"),now,ready);
}
function resultScore(row,s,status) {
  const score={...s.score};
  if(status==="X_win" || status==="O_win") score[slotForColor(row,status[0])]++;
  else if(status==="double_draw"||status==="no_move_draw")score.draws++;
  return score;
}
function inputs(body) {
  if(!body || !roundLimit(body.plan))throw new GameError(400,"请选择有效赛程。");
  const players={};
  for(const slot of ["A","B"]){
    const p=body.players?.[slot];
    if(!p || !KINDS.includes(p.kind) || typeof p.name!=="string" || p.name.length>40)throw new GameError(400,"棋手设置无效。");
    players[slot]={kind:p.kind,name:p.name.trim()||"棋手 "+slot};
    if(p.kind==="api"){
      if(typeof p.binding!=="string"||!/^[a-f0-9]{32}$/.test(p.binding))throw new GameError(400,"请选择本席的模型接口配置。");
      players[slot].binding=p.binding;
    }
  }
  return {players,plan:body.plan};
}
function startSchedule(settings,round,baseline=settings.score) {
  const {score_before_set,...s}=settings;
  const limit=roundLimit(s.plan);
  s.until=limit<0?-1:round+limit-1;
  if(s.plan===BEST_OF_FIVE)s.score_before_set={...baseline};
  return s;
}
export function endpoints(origin,id) {
  const state=origin+"/api/rooms/"+id;
  return {board:origin+"/r/"+id,state,moves:state+"/moves",wait:state+"/wait",heartbeat:state+"/agent-status",instructions:origin+"/agent/"+id,bridge:origin+"/seat-bridge.mjs"};
}
export function agents(row,now=Date.now()) {
  const result={};
  for(const [slot,raw] of [["A",row.agent_x],["B",row.agent_o]]){
    const side=colorForSlot(row,slot);
    if(!raw){result[side]=null;continue;}
    const entry=JSON.parse(raw);
    result[side]={...entry,phase:now-entry.seen_at<LEASE_MS?entry.phase:"offline"};
  }
  return result;
}
function roundResult(position){
  const winner=position.status.endsWith("_win")?position.status[0]:null;
  return {round:position.series.round,revision:position.revision,status:position.status,
    reason:position.end_reason??({double_draw:"simultaneous_crosses",no_move_draw:"no_legal_move"}[position.status]||"cross"),
    winner:winner?{seat:winner,seat_id:position.series.colors.A===winner?"A":"B"}:null,
    last:position.history.at(-1)??null,last_seat:position.ply?(position.ply%2?"X":"O"):null,
    rows:position.rows,stars:position.stars,score:position.series.score,
    ...(position.series.best_of_five?{best_of_five:position.series.best_of_five}:{}),
    integrity:position.referee?{mode:"referee",head:position.referee.head}:{mode:"open"},
    ...(position.clock?.loss?{timeout:position.clock.loss}:{})};
}
export function view(row,origin) {
  const s=settings(row),board=describe(row.board,row.turn);
  const manifest=row.referee_manifest?JSON.parse(row.referee_manifest):null;
  const clock=roomTime(row),loss=clock?.loss;
  if(loss)Object.assign(board,{status:timeoutStatus(loss),next:null,legal:{},stars:[]});
  if(refereeStopped(row))Object.assign(board,{status:"interrupted",next:null,legal:{},stars:[]});
  const score=resultScore(row,s,board.status);
  const position={game:"Borrowed Stars / 借星",rules_version:1,room:row.id,revision:version(row),ply:row.revision,
    ...rulesForRound(!!clock,clock?.control),clock,end_reason:refereeStopped(row)?"referee_interrupted":loss?"timeout":null,
    columns:"ABCDEFGHIJK",row_order:"1..11 top to bottom",empty:".",...board,history:JSON.parse(row.history),
    fair_play:{...MODEL_CONDUCT,mode:manifest?"referee":"open",server_controlled:!!manifest,model_seats:["A","B"].filter(slot=>["invited","api","referee"].includes(s.players[slot].kind))},
    agents:agents(row),urls:endpoints(origin,row.id),series:{round:row.round_no,epoch:row.epoch,first:slotForColor(row,"X"),
      colors:{A:colorForSlot(row,"A"),B:colorForSlot(row,"B")},players:s.players,paused:s.paused,plan:s.plan,control_version:s.control_version||0,
      auto_next:!refereeStopped(row)&&automaticNext(row,s),through:s.until,score}};
  if(s.plan===BEST_OF_FIVE){
    const baseline=s.score_before_set;
    const setScore={A:score.A-baseline.A,B:score.B-baseline.B,draws:score.draws-baseline.draws};
    position.series.best_of_five=fiveGameStanding(row.round_no-s.until+roundLimit(s.plan),setScore);
  }
  if(manifest)position.referee={format:manifest.payload.format,key_id:manifest.payload.key_id,manifest:manifest.digest,
    state:row.referee_state,pending:!!row.api_lease,resolved_models:s.referee_models??{},sequence:row.referee_seq,head:row.referee_head,audit:position.urls.state+"/audit"};
  if(s.last_result)position.previous_result=s.last_result;
  if(board.status!=="playing")position.result=roundResult(position);
  if(row.move_receipt){position.receipt=row.move_receipt;position.accepted_revision=row.move_receipt.accepted_revision;}
  return position;
}
export async function fetchRoom(db,id) {
  if(!roomIdPattern.test(id))throw new GameError(404,"Room not found.");
  const row=await db.prepare("SELECT * FROM rooms WHERE id=?").bind(id).first();
  if(!row)throw new GameError(404,"Room not found.");
  return row;
}
export function bearer(request){return request.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{48})$/i)?.[1];}
export async function seatFor(row,key) {
  requireOpenRoom(row);
  if(!keyPattern.test(key||""))throw new GameError(403,"Use the key from your own seat invitation.");
  const digest=await hash(key);
  if(digest===row.x_key)return "A";
  if(digest===row.o_key)return "B";
  throw new GameError(403,"This invitation does not own a seat in this room.");
}
async function insertRoom(db,id,host,s,x,o,manifest=null){
  const pos=startingPosition();
  const now=Date.now();
  await db.prepare("INSERT INTO rooms(id,board,turn,revision,history,x_key,o_key,host_id,series,due_ms,clock_state,receipts_from,referee_manifest,referee_state,referee_head) VALUES(?,?,1,0,'[]',?,?,?,?,?,?,0,?,?,?)")
    .bind(id,pos.packed,x,o,host,JSON.stringify(s),now+STEP_MS,encodeClock(openingClock(s,now)),
      manifest?JSON.stringify(manifest):null,manifest?"lobby":null,manifest?.digest??null).run();
}
export async function insertRefereeRoom(db,origin,host,manifest){
  const {room,plan,players}=manifest.payload,s=settings({});
  s.players=Object.fromEntries(slots.map(id=>[id,{kind:"referee",name:players[id].model,...players[id]}]));
  s.plan=plan;
  // Sealed rooms issue spectator links only. Neither column contains a seat-key digest.
  await insertRoom(db,room,host,startSchedule(s,1),"referee","referee",manifest);
  return {room,urls:endpoints(origin,room)};
}
export async function createRoom(db,origin,host=null,setup=null) {
  const id=randomHex(12),keys=[randomHex(24),randomHex(24)];
  const [x,o]=await Promise.all(keys.map(hash));
  const s=startSchedule({...settings({}),...(setup?inputs(setup):{})},1);
  await insertRoom(db,id,host,s,x,o);
  const urls=endpoints(origin,id),seats={};
  for(const [i,side] of ["X","O"].entries()){
    const fragment="#"+side+"."+keys[i];
    const strict=["invited","api"].includes(s.players[i===0?"A":"B"].kind);
    seats[side]={board:urls.board+fragment,agent:urls.instructions+fragment,automatic:urls.instructions+"?auto=1&view=compact"+(strict?"&fair=model":"")+fragment};
  }
  return {room:id,urls,seats};
}
const conflict=()=>new GameError(409,"局面已更新，请读取最新状态。");
const waitingForSeats=()=>new GameError(409,"等待双方席位就绪，棋钟尚未开始。");

// Versions through 12 scheduled an empty opening at room creation. Upgrade it
// before settling a deadline, including reads, claims and incoming moves.
async function adoptOpening(db,row,now){
  const prior=roomClock(row);
  if(!prior||row.revision!==0)return row;
  const upgradeLobby=!!prior.opening&&!prior.control;
  if(Object.hasOwn(prior,"opening")&&!upgradeLobby)return row;
  const s=settings(row);
  const arrivals={A:null,B:null};
  const everReady=slots.map(slot=>{
    const player=s.players[slot],entry=JSON.parse((slot==="A"?row.agent_x:row.agent_o)||"null");
    if(entry&&["received","waiting","thinking","browser_received","browser_waiting"].includes(entry.phase))arrivals[slot]=entry.seen_at;
    return builtin(player.kind)||entry!=null||(player.kind==="api"&&slot===slotForColor(row,symbol(row.turn))&&!!row.api_lease);
  });
  // Legacy human browsers did not persist a signed presence receipt. Preserve
  // finished results unless an external invitation demonstrably went unused.
  const missingInvite=slots.some((slot,i)=>s.players[slot].kind==="invited"&&!everReady[i]);
  const replace=upgradeLobby||!everReady.every(Boolean)&&(!prior.loss||missingInvite);
  const clock=replace?openingClock(s,now,upgradeLobby?prior.opening:arrivals):{...prior,opening:null};
  const next=encodeClock(clock),v=version(row),due=replace?now+STEP_MS:row.due_ms;
  const r=await db.prepare("UPDATE rooms SET clock_state=?,stamp=?,due_ms=?,api_lease=CASE WHEN ? THEN NULL ELSE api_lease END WHERE id=? AND "+V+"=? AND clock_state IS ? AND agent_x IS ? AND agent_o IS ? AND api_lease IS ?")
    .bind(next,v+1,due,replace?1:0,row.id,v,row.clock_state,row.agent_x??null,row.agent_o??null,row.api_lease??null).run();
  if(r.meta.changes===1)return {...row,clock_state:next,stamp:v+1,due_ms:due,api_lease:replace?null:row.api_lease};
  const latest=await fetchRoom(db,row.id);
  const current=roomClock(latest);
  if(latest.revision===0&&current&&(!Object.hasOwn(current,"opening")||current.opening&&!current.control))throw conflict();
  return latest;
}

async function confirmSeats(db,row,arrived,now=Date.now()){
  const expectedSettings=row.series,epoch=row.epoch;
  for(let attempt=0;attempt<4;attempt++){
    const clock=roomClock(row),s=settings(row);
    if(!clock?.opening||s.paused||row.epoch!==epoch||row.series!==expectedSettings)return row;
    const arrivals={...clock.opening};
    for(const slot of arrived){
      if(arrivals[slot]==null||now-arrivals[slot]>=25000)arrivals[slot]=now;
    }
    const ready=readySeats(s,arrivals,now),start=ready.A&&ready.B;
    if(!start&&arrived.every(slot=>arrivals[slot]===clock.opening[slot]))return row;
    const next=encodeClock({...clock,opening:start?null:arrivals,started_at:start?now:null});
    const due=start?now+STEP_MS:row.due_ms;
    const r=await db.prepare("UPDATE rooms SET clock_state=?,due_ms=? WHERE id=? AND "+V+"=? AND clock_state IS ?")
      .bind(next,due,row.id,version(row),row.clock_state).run();
    if(r.meta.changes===1)return {...row,clock_state:next,due_ms:due};
    row=await fetchRoom(db,row.id);
  }
  return row;
}
// Finish a flag exactly once, even when both seats and a spectator poll together.
async function settleClock(db,row,now=Date.now()) {
  if(row.referee_manifest)return row;
  row=await adoptOpening(db,row,now);
  const clock=roomClock(row),side=symbol(row.turn),end=deadline(clock,side);
  if(end===null || now<end)return row;
  if(row.due_ms>0&&row.due_ms<end&&builtin(settings(row).players[slotForColor(row,side)].kind))return row;
  const finished=encodeClock(finishTurn(clock,side,now,true,true)),v=version(row);
  const r=await db.prepare("UPDATE rooms SET clock_state=?,stamp=?,due_ms=?,api_lease=NULL WHERE id=? AND "+V+"=? AND clock_state IS ?")
    .bind(finished,v+1,end+REVIEW_MS,row.id,v,row.clock_state).run();
  if(r.meta.changes!==1)return fetchRoom(db,row.id);
  return {...row,clock_state:finished,stamp:v+1,due_ms:end+REVIEW_MS,api_lease:null};
}
export async function markAgent(db,row,slot,phase) {
  const col=slot==="A"?"agent_x":"agent_o", raw=row[col]??null,prev=raw&&JSON.parse(raw),now=Date.now(),v=version(row);
  const clock=roomClock(row);
  if(phase==="offline"&&clock?.opening?.[slot]!=null&&["human","invited"].includes(settings(row).players[slot].kind)){
    const left=encodeClock({...clock,opening:{...clock.opening,[slot]:null}});
    const r=await db.prepare("UPDATE rooms SET clock_state=? WHERE id=? AND "+V+"=? AND clock_state IS ?")
      .bind(left,row.id,v,row.clock_state).run();
    if(r.meta.changes===1)row.clock_state=left;
  }
  if(phase.startsWith("browser_")&&prev&&!prev.phase.startsWith("browser_")&&prev.phase!=="offline"&&now-prev.seen_at<LEASE_MS)return;
  if(prev && prev.revision===v && now-prev.seen_at<25000 && (prev.phase===phase||(phase==="received"&&prev.phase==="thinking")))return;
  const next=JSON.stringify({phase,revision:v,seen_at:now});
  const result=await db.prepare("UPDATE rooms SET "+col+"=? WHERE id=? AND "+V+"=? AND "+col+" IS ?").bind(next,row.id,v,raw).run();
  if(result.meta.changes===1)row[col]=next;
}
function moveVersions(row){return row.move_versions?JSON.parse(row.move_versions):Array.from({length:row.revision},(_,i)=>i);}
function submittedMove(revision,rawMove){
  const move=typeof rawMove==="string"?rawMove.trim().toUpperCase():"";
  if(!Number.isSafeInteger(revision)||revision<0||!notationPattern.test(move))throw new GameError(400,"Expected revision and OWN>GIFT.");
  return move;
}
async function receiptFor(db,row,slot,revision,move){
  const record=await db.prepare("SELECT seat_id,round_no,move,accepted_revision FROM move_receipts WHERE room_id=? AND revision=?")
    .bind(row.id,revision).first();
  if(record){
    if(record.seat_id===slot&&record.move===move)return {status:"recorded",revision,accepted_revision:record.accepted_revision,round:record.round_no,move};
    return {status:"not_recorded",revision,move};
  }
  // A current pre-upgrade move still has its original revision map.
  const index=moveVersions(row).indexOf(revision);
  if(index>=0&&slotForColor(row,index%2?"O":"X")===slot&&JSON.parse(row.history)[index]===move)
    return {status:"recorded",revision,accepted_revision:revision+1,round:row.round_no,move};
  const known=revision>=version(row)||row.receipts_from!=null&&revision>=row.receipts_from||index>=0;
  return {status:known?"not_recorded":"unknown",revision,move};
}
// Personalize a seat response only after authenticating it. Public boards and stored results stay neutral.
export function chatSeatResult(position,slot,replyInChat){
  const kind=position.series.players[slot].kind;
  if(!replyInChat||!["invited","human"].includes(kind))return position;
  const notice=result=>({round:result.round,seat_id:slot,prompt:POST_MATCH_PROMPT});
  if(position.result?.best_of_five?.complete)return {...position,post_match:notice(position.result)};
  const previous=position.previous_result;
  if(previous?.best_of_five?.complete)return {...position,previous_result:{...previous,post_match:notice(previous)}};
  return position;
}
export async function checkMove(db,id,key,revision,rawMove,replyInChat=false){
  const move=submittedMove(revision,rawMove),row=await fetchRoom(db,id),slot=await seatFor(row,key);
  const receipt=await receiptFor(db,row,slot,revision,move);
  const response={room:id,revision:version(row),round:row.round_no,receipt};
  if(replyInChat&&receipt.status==="recorded"){
    const position=chatSeatResult(view(row,""),slot,replyInChat);
    const result=position.result?.round===receipt.round?position:position.previous_result;
    if(result?.post_match?.round===receipt.round)response.post_match=result.post_match;
  }
  return response;
}
export function moveTransition(row,move,now,chargedAt=now){
  const clock=roomClock(row),side=symbol(row.turn);
  const after=applyNotation(row.board,row.turn,move);
  if(!after)throw new GameError(422,"请选择当前局面的一步合法棋。");
  const v=version(row),history=JSON.parse(row.history),versions=moveVersions(row);
  history.push(move);versions.push(v);
  const done=describe(after.packed,after.player).status!=="playing";
  const nextClock=finishTurn(clock,side,chargedAt,done);
  if(nextClock&&!done)nextClock.started_at=row.referee_manifest?null:now;
  return {...row,board:after.packed,turn:after.player,revision:row.revision+1,stamp:v+1,history:JSON.stringify(history),
    move_versions:JSON.stringify(versions),due_ms:now+(done?REVIEW_MS:STEP_MS),
    clock_state:encodeClock(nextClock),api_lease:null};
}
async function commitMove(db,row,move,now=Date.now(),lease=null,chargedAt=now) {
  requireOpenRoom(row);
  const clock=roomClock(row),side=symbol(row.turn),limit=deadline(clock,side);
  if(clock?.opening)throw waitingForSeats();
  if(clock?.loss || (limit!==null && chargedAt>=limit)){
    await settleClock(db,row,now);
    throw new GameError(409,"本手用时已到，请读取赛果。");
  }
  const v=version(row),next=moveTransition(row,move,now,chargedAt);
  const guard="id=? AND "+V+"=? AND clock_state IS ?"+(lease?" AND api_lease=?":"");
  const args=[row.id,v,row.clock_state??null,...(lease?[lease]:[])];
  const result=await db.batch([
    db.prepare("INSERT INTO move_receipts(room_id,revision,seat_id,round_no,move,accepted_revision) SELECT id,?,?,round_no,?,? FROM rooms WHERE "+guard)
      .bind(v,slotForColor(row,side),move,v+1,...args),
    db.prepare("UPDATE rooms SET board=?,turn=?,revision=?,stamp=?,history=?,move_versions=?,due_ms=?,clock_state=?,api_lease=NULL,receipts_from=COALESCE(receipts_from,?) WHERE "+guard)
      .bind(next.board,next.turn,next.revision,next.stamp,next.history,next.move_versions,next.due_ms,next.clock_state,v,...args)
  ]);
  if(result[1].meta.changes!==1)throw conflict();
  return {...next,receipts_from:row.receipts_from??v,
    move_receipt:{status:"recorded",revision:v,accepted_revision:v+1,round:row.round_no,move}};
}
export async function playTurn(db,origin,id,key,revision,rawMove,replyInChat=false) {
  const move=submittedMove(revision,rawMove);
  for(let attempt=0;attempt<2;attempt++){
    let row=await fetchRoom(db,id);
    const slot=await seatFor(row,key);
    const receipt=await receiptFor(db,row,slot,revision,move);
    if(receipt.status==="recorded")return {...chatSeatResult(view(row,origin),slot,replyInChat),accepted_revision:receipt.accepted_revision,receipt,replay:true};
    row=await settleClock(db,row);
    const side=colorForSlot(row,slot),s=settings(row);
    if(roomClock(row)?.loss)throw new GameError(409,"本手超时，本局已经结束。");
    if(revision!==version(row)||symbol(row.turn)!==side||s.paused||!["human","invited"].includes(s.players[slot].kind))throw conflict();
    if(roomClock(row)?.opening){
      if(!applyNotation(row.board,row.turn,move))throw new GameError(422,"请选择当前局面的一步合法棋。");
      row=await confirmSeats(db,row,[slot]);
      if(version(row)!==revision)throw conflict();
      if(roomClock(row)?.opening)throw waitingForSeats();
    }
    try {return {...chatSeatResult(view(await commitMove(db,row,move),origin),slot,replyInChat),accepted_revision:revision+1,
      receipt:{status:"recorded",revision,accepted_revision:revision+1,round:row.round_no,move}};}
    catch(error){if(!(error instanceof GameError)||error.status!==409||attempt)throw error;}
  }
}
async function writeSettings(db,row,s,lease=null,followMoves=false) {
  const initial=row;
  const next={...s,control_version:(settings(row).control_version||0)+1};
  for(let attempt=0;attempt<3;attempt++){
    const now=Date.now();
    row=await settleClock(db,row,now);
    if(row.epoch!==initial.epoch || row.series!==initial.series || (!followMoves && version(row)!==version(initial)))throw conflict();
    const playing=statusOf(row)==="playing";
    if(!playing && version(row)!==version(initial))throw conflict();
    const clock=roomClock(row);
    const changed=slots.filter(slot=>!sameController(settings(row).players[slot],next.players[slot]));
    let adjusted=playing?pauseClock(clock,next.paused,now):clock;
    if(clock&&playing&&row.revision===0&&changed.length){
      const arrivals={A:null,B:null,...clock.opening};
      for(const slot of changed)arrivals[slot]=null;
      adjusted=openingClock(next,now,arrivals);
    }
    const r=await db.prepare("UPDATE rooms SET series=?,stamp="+V+"+1,due_ms=?,clock_state=?,api_lease=NULL WHERE id=? AND "+V+"=? AND clock_state IS ?"+(lease?" AND api_lease=?":""))
      .bind(JSON.stringify(next),playing?now+STEP_MS:row.due_ms,encodeClock(adjusted),row.id,version(row),row.clock_state??null,...(lease?[lease]:[])).run();
    if(r.meta.changes===1)return fetchRoom(db,row.id);
    if(!followMoves)break;
    row=await fetchRoom(db,row.id);
  }
  throw conflict();
}
async function initializeBoard(db,row,s,advance,status,proof=null,clock=Date.now()) {
  const v=version(row),nextRound=row.round_no+(advance?1:0),actions=[];
  if(row.referee_manifest&&(!advance||proof||row.referee_state!=="active"||!automaticNext(row,s)))throw conflict();
  const guard=proof?(" AND host_id=? AND epoch=? AND "+proof.condition):"";
  const extra=proof?[proof.host,row.epoch,...proof.values]:[];
  if(advance){
    if(status==="playing")throw new GameError(409,"本局尚未结束。");
    const previous=view(row,"").result;
    if(s.until!==-1 && s.until<=row.round_no)s=startSchedule(s,nextRound,previous.score);
    actions.push(db.prepare("INSERT OR IGNORE INTO round_results(room_id,round_no,board,turn,ply,end_version,history,status,settings,clock_state,referee_head,referee_seq) SELECT id,round_no,board,turn,revision,?,history,?,?,clock_state,referee_head,referee_seq FROM rooms WHERE id=? AND "+V+"=?"+guard)
      .bind(v,status,JSON.stringify(settings(row)),row.id,v,...extra));
    s={...s,score:previous.score,last_result:previous};
  }
  const initial=startingPosition();
  // An existing untimed series keeps its original rules until a new series or an explicit reset.
  const timed=!!row.clock_state||!!proof||!automaticNext(row,settings(row));
  const nextClock=row.referee_manifest?freshClock(clock,null,true,JSON.parse(row.referee_manifest).payload.clock):timed?openingClock(s,clock):null;
  const updateIndex=actions.length;
  actions.push(db.prepare("UPDATE rooms SET board=?,turn=1,revision=0,stamp=?,round_no=?,epoch=epoch+1,history='[]',move_versions='[]',series=?,due_ms=?,clock_state=?,api_lease=NULL,agent_x=NULL,agent_o=NULL WHERE id=? AND "+V+"=?"+guard)
    .bind(initial.packed,v+1,nextRound,JSON.stringify(s),clock+STEP_MS,encodeClock(nextClock),row.id,v,...extra));
  if(proof)actions.push(...proof.consume);
  const result=await db.batch(actions);
  if(result[updateIndex].meta.changes!==1)throw conflict();
  return fetchRoom(db,row.id);
}
export async function configure(db,row,action,input) {
  requireOpenRoom(row);
  const receivedVersion=version(row);
  row=await settleClock(db,row);
  if(receivedVersion!==version(row)&&roomClock(row)?.loss)throw conflict();
  const s=settings(row);
  const followMoves=(action==="pause"||action==="configure")&&Number.isSafeInteger(input.revision)&&input.revision>=0&&input.revision<=version(row)
    &&input.epoch===row.epoch&&input.control_version===(s.control_version||0);
  if(input.revision!==version(row)&&!followMoves)throw conflict();
  if(action==="pause"){
    if(typeof input.paused!=="boolean")throw new GameError(400,"Expected paused.");
    return writeSettings(db,row,{...s,paused:input.paused},null,followMoves);
  }
  const status=statusOf(row);
  if(action==="next")return initializeBoard(db,row,{...s,paused:false},true,status);
  if(action!=="configure")throw new GameError(404,"Unknown match action.");
  const config=inputs(input),round=row.round_no+(status==="playing"?0:1);
  let next={...s,...config,paused:false};
  // Reapplying player settings during a five-game set keeps the same score and finish line.
  if(config.plan!==BEST_OF_FIVE||s.plan!==BEST_OF_FIVE)next=startSchedule(next,round,resultScore(row,s,status));
  return status==="playing"?writeSettings(db,row,next,null,followMoves):initializeBoard(db,row,next,true,status);
}
// A stop between rounds must bank the already signed result before voiding the next round.
export async function preserveRefereeResult(db,row){
  if(!row.referee_manifest||row.referee_state!=="active")return row;
  const s=settings(row),status=statusOf(row);
  return status!=="playing"&&automaticNext(row,s)?initializeBoard(db,row,s,true,status):row;
}
// Caller has verified a one-use human assertion bound to this room and epoch.
export async function verifiedReset(db,row,challenge,proof) {
  requireOpenRoom(row);
  if(!proof || row.host_id!==proof.host || row.epoch!==challenge.epoch || version(row)!==challenge.binding_version)throw conflict();
  const status=statusOf(row),s=settings(row);
  return initializeBoard(db,row,{...s,paused:true},status!=="playing",status,proof);
}
export async function readRound(db,origin,id,round) {
  const live=await progress(db,await fetchRoom(db,id));
  if(live.round_no===round)return {...view(live,origin),archived:true};
  const record=await db.prepare("SELECT * FROM round_results WHERE room_id=? AND round_no=?").bind(id,round).first();
  if(!record)throw new GameError(404,"没有这局的记录。");
  const row={...live,round_no:round,board:record.board,turn:record.turn,revision:record.ply,stamp:record.end_version,
    history:record.history,series:record.settings,clock_state:record.clock_state,agent_x:null,agent_o:null,
    referee_state:live.referee_manifest?"complete":null,referee_head:record.referee_head,referee_seq:record.referee_seq,api_lease:null};
  return {...view(row,origin),archived:true};
}
export async function progress(db,row) {
  // The board and each connected agent drive the same due moves. CAS prevents
  // two viewers from making two decisions for a single revision.
  for(let i=0;i<3;i++){
    const now=Date.now();
    row=await settleClock(db,row,now);
    const s=settings(row);
    if(row.referee_manifest&&row.referee_state!=="active")break;
    if(s.paused||roomClock(row)?.opening||!row.due_ms||now<row.due_ms)break;
    const status=statusOf(row);
    try {
      if(status!=="playing"){
        if(!automaticNext(row,s))break;
        row=await initializeBoard(db,row,s,true,status,null,now);
      }else{
        const kind=s.players[slotForColor(row,symbol(row.turn))].kind;
        if(!builtin(kind))break;
        const move=practiceReply(row.board,row.turn,kind==="fast"?1:2);
        // A delayed spectator poll must not flag a server-controlled move that
        // was already due, nor backdate the human's or external model's reply.
        row=await commitMove(db,row,move,row.clock_state?Date.now():row.due_ms,null,row.due_ms);
      }
    }catch(error){if(!(error instanceof GameError)||error.status!==409)throw error;return fetchRoom(db,row.id);}
  }
  return row;
}
export async function modelAction(db,row,action,input) {
  requireOpenRoom(row);
  if(action==="model-move"||action==="model-receipt"){
    const players=settings(row).players,id=slots.find(slot=>players[slot].kind==="api"&&players[slot].binding===input.binding);
    if(!id)throw conflict();
    const move=submittedMove(input.revision,input.move),receipt=await receiptFor(db,row,id,input.revision,move);
    if(action==="model-receipt")return {revision:version(row),receipt};
    if(receipt.status==="recorded")return {...row,move_receipt:receipt};
  }
  row=await settleClock(db,row);
  const v=version(row),s=settings(row),slot=slotForColor(row,symbol(row.turn)),now=Date.now();
  if(action==="model-ready"){
    const known=Object.entries(input.bindings??{});
    if(input.revision!==v||input.epoch!==row.epoch||!known.length||known.some(([id,binding])=>
      !slots.includes(id)||s.players[id].kind!=="api"||s.players[id].binding!==binding))throw conflict();
    return confirmSeats(db,row,known.map(([id])=>id),now);
  }
  if(input.revision!==v || s.paused || s.players[slot].kind!=="api" || input.binding!==s.players[slot].binding || statusOf(row)!=="playing")throw conflict();
  if(action==="claim-model"){
    row=await confirmSeats(db,row,[slot],now);
    if(version(row)!==v)throw conflict();
  }
  if(roomClock(row)?.opening)throw waitingForSeats();
  const limit=deadline(roomClock(row),symbol(row.turn));
  const old=row.api_lease?JSON.parse(row.api_lease):null;
  if(action==="claim-model"){
    if(old&&old.until>now)throw conflict();
    const lease={id:randomHex(18),until:limit??now+145000};
    const res=await db.prepare("UPDATE rooms SET api_lease=? WHERE id=? AND "+V+"=? AND api_lease IS ?")
      .bind(JSON.stringify(lease),row.id,v,row.api_lease??null).run();
    if(res.meta.changes!==1)throw conflict();
    return {lease:lease.id,revision:v,seat:symbol(row.turn),participant:slot,clock:roomTime(row,now)};
  }
  if(!old||old.id!==input.lease||now>old.until)throw conflict();
  if(action==="model-error"){
    if(limit===null)return writeSettings(db,row,{...s,paused:true},row.api_lease);
    // A model error cannot stop a competition clock. Release its lease for a bounded retry.
    const retry={id:randomHex(18),until:Math.min(limit,now+10000)};
    const r=await db.prepare("UPDATE rooms SET api_lease=? WHERE id=? AND "+V+"=? AND api_lease=?")
      .bind(JSON.stringify(retry),row.id,v,row.api_lease).run();
    if(r.meta.changes!==1)throw conflict();
    return {...row,api_lease:JSON.stringify(retry)};
  }
  if(!notationPattern.test(input.move||""))throw new GameError(400,"Expected a legal move.");
  return commitMove(db,row,input.move,now,row.api_lease);
}
export function waitDuration(seconds) {
  if(seconds===null||seconds===undefined)return 18;
  if(typeof seconds!=="number"&&(typeof seconds!=="string"||!/^\d+$/.test(seconds)))throw new GameError(400,"wait_seconds must be a non-negative integer; values above 20 are capped at 20.");
  const n=Number(seconds);if(!Number.isSafeInteger(n)||n<0)throw new GameError(400,"wait_seconds must be a non-negative integer; values above 20 are capped at 20.");return Math.min(n,20);
}
function delay(ms,signal){
  return new Promise(resolve=>{if(signal?.aborted){resolve();return;}
    const end=()=>{clearTimeout(timer);signal?.removeEventListener("abort",end);resolve();};
    const timer=setTimeout(end,ms);signal?.addEventListener("abort",end,{once:true});});
}
export async function waitForTurn(db,origin,id,key,seconds,signal,fromBrowser=false,modelOnly=false,humanSeat=false,replyInChat=false) {
  const deadline=Date.now()+waitDuration(seconds)*1000;
  let row=await fetchRoom(db,id);
  const slot=await seatFor(row,key);
  for(;;){
    row=await progress(db,row);
    const kind=settings(row).players[slot].kind;
    const canJoin=!signal?.aborted&&(humanSeat?kind==="human":["human","invited"].includes(kind));
    if(canJoin)row=await confirmSeats(db,row,[slot]);
    const position=chatSeatResult(view(row,origin),slot,!humanSeat&&(replyInChat||fromBrowser)),side=colorForSlot(row,slot),v=version(row);
    const seat={seat:side,seat_id:slot,round:row.round_no,timed:!!position.clock,rules_url:position.urls.instructions};
    if(position.status!=="playing"&&!position.series.auto_next)return {event:"game_over",...seat,...position};
    const controller=position.series.players[slot].kind;
    if(!signal?.aborted&&!position.clock?.ready&&!position.series.paused&&position.next===side&&
        (humanSeat?controller==="human":["human","invited"].includes(controller))) {
      if(!humanSeat)await markAgent(db,row,slot,fromBrowser?"browser_received":"received");
      return {event:"your_turn",...seat,event_id:id+"/"+v+"/"+side,
        decision_policy:modelOnly||position.fair_play.model_seats.includes(slot)?MODEL_ONLY:null,...position,agents:agents(row)};
    }
    if(!humanSeat&&canJoin)await markAgent(db,row,slot,fromBrowser?"browser_waiting":"waiting");
    const left=deadline-Date.now();
    const reason=position.series.paused?"paused":position.clock?.ready?"players_not_ready":position.status!=="playing"?"round_review":
      !["human","invited"].includes(controller)?"seat_inactive":"opponent_turn";
    const waiting={event:"waiting",room:id,revision:v,status:position.status,next:position.next,...seat,reason,
      clock:roomTime(row),agents:agents(row),result:position.result,previous_result:position.previous_result,
      time_control:position.clock?.control,continue_with:"wait_for_turn"};
    if(left<=0||signal?.aborted)return waiting;
    await delay(Math.min(1400,left),signal);
    if(signal?.aborted)return waiting;
    row=await fetchRoom(db,id);
  }
}
