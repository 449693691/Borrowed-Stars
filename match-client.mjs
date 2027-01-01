import {language,localizedUrl,tr,uiMessage} from "./locale.mjs";
import {installMatchPanel} from "./panel.mjs";
import {modelMessages} from "./agent-view.mjs";
import {submitRecorded} from "./move-recovery.mjs";
import {installRefereeUI} from "./referee-client.mjs";

const controlKey="borrowed-stars/organizer-tab";
const sessionGet=key=>{try{return JSON.parse(sessionStorage.getItem(key));}catch{return null;}};
const sessionSet=(key,data)=>{try{sessionStorage.setItem(key,JSON.stringify(data));}catch{}};
async function hostRequest(path,body={},seatKey) {
  const headers={"Content-Type":"application/json"};
  const admin=sessionGet(controlKey);
  if(admin)headers["X-BS-Organizer"]=admin;
  if(seatKey)headers.Authorization="Bearer "+seatKey;
  const res=await fetch("/api/host/"+path,{method:"POST",credentials:"same-origin",cache:"no-store",headers,body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  const data=await res.json();
  if(!res.ok){const err=Error(uiMessage(data.error||tr("房主操作失败。","Host action failed.")));err.status=res.status;throw err;}
  if(data.admin)sessionSet(controlKey,data.admin);
  return data;
}
async function ceremony(action,details={},seatKey) {
  if(!window.isSecureContext || !window.PublicKeyCredential)throw Error(tr("请在支持通行密钥的 HTTPS 浏览器中使用设备验证。", "Use an HTTPS browser with passkey support to verify your device."));
  const {options}=await hostRequest("options",{action,...details},seatKey);
  const {startRegistration,startAuthentication}=await import("/webauthn.mjs");
  let response;
  try {response=action==="register"?await startRegistration({optionsJSON:options}):await startAuthentication({optionsJSON:options});}
  catch(error){
    if(error.name==="NotAllowedError" || error.name==="AbortError" || /not allowed|cancel/i.test(error.message))throw Error(tr("设备验证已取消或超时。", "Device verification was canceled or timed out."));
    throw Error(tr("设备验证未完成。请使用 Windows Hello、手机通行密钥或安全密钥。", "Use Windows Hello, a phone passkey or a security key to complete verification."));
  }
  return hostRequest("finish",{action,nonce:options.challenge,response});
}
async function ensureOrganizer(forNew=false) {
  let info=await hostRequest("session");
  if(!info.controlled) {
    // A seat invite cannot recover the organizer tab. A registered passkey can.
    if(info.registered || !forNew) {
      await ceremony("recover");
      info=await hostRequest("session");
    }else info=await hostRequest("session/new");
  }
  return info;
}
async function ensureCredential() {
  const info=await ensureOrganizer();
  if(!info.registered)await ceremony("register");
}
function parseModelMove(text,legal) {
  const trimmed=String(text??"").trim().replace(/^```(?:json)?\s*|\s*```$/gi,"");
  let move=trimmed;
  if(trimmed.startsWith("{")) {try{move=JSON.parse(trimmed).move;}catch{throw Error(tr("模型返回了无法解析的着法。", "The model’s move could not be parsed."));}}
  move=String(move||"").trim().toUpperCase();
  if(!Object.values(legal).some(entries=>entries.includes(move)))throw Error(tr("模型返回的着法不在本回合的合法列表内。", "The model returned an illegal move."));
  return move;
}
async function askModel(profile,position,signal) {
  const url=new URL(profile.endpoint.replace(/\/+$/,"")+"/chat/completions");
  const loopback=["localhost","127.0.0.1","[::1]"].includes(url.hostname);
  if(url.protocol!=="https:" && !(url.protocol==="http:"&&loopback))throw Error(tr("模型接口请使用 HTTPS 或本机回环地址。", "Use HTTPS or a loopback address for the model API."));
  if(url.username||url.password||url.search||url.hash)throw Error(tr("模型接口基础网址无效。", "Invalid API base URL."));
  const headers={"Content-Type":"application/json"};
  if(profile.key)headers.Authorization="Bearer "+profile.key;
  let res;
  try {
    res=await fetch(url,{method:"POST",headers,credentials:"omit",referrerPolicy:"no-referrer",redirect:"error",signal,
      body:JSON.stringify({model:profile.model,messages:modelMessages(position,language)})});
  }catch(error){if(signal.aborted)throw error;throw Error(tr("模型接口连接失败。请检查地址和浏览器跨域访问设置。", "Could not reach the model API. Check its URL and browser cross-origin settings."));}
  if(!res.ok){await res.body?.cancel();throw Error(tr("模型接口返回 HTTP "+res.status+"。","Model API returned HTTP "+res.status+"."));}
  const answer=await res.json();
  const choice=answer.choices?.[0],message=choice?.message;
  if(message?.tool_calls?.length||message?.function_call||["tool_calls","function_call"].includes(choice?.finish_reason))throw Error(tr("模型请求了盘外工具，本回合没有提交。", "The model requested an external tool. No move was submitted."));
  return parseModelMove(message?.content,position.legal);
}
export function connectMatch({room,mySeat,invitations,isAgent,archived,getState,update,refresh,resetPractice,copyInvite,storeInvites,say}) {
  const profileKey=r=>"borrowed-stars/model-tab/"+r;
  let profiles=sessionGet(profileKey(room))||{}, access={host:false,unclaimed:false,managed:false}, leaseJob=null;
  const pendingKey="borrowed-stars/model-pending/"+room;
  let modelSubmission=sessionGet(pendingKey),submissionBusy=false,retryModelAt=0;
  let readyRequest=false,readyTag="",lastReady=0;
  const privateRoute=action=>"rooms/"+room+"/"+action;
  async function readAccess() {
    if(!room||isAgent||archived)return;
    access=await hostRequest(privateRoute("access"));render();
  }
  async function createGame(settings=null,secrets={}) {
    await ensureOrganizer(true);
    const bound=settings?bindModels(settings,secrets,{}):null;
    const result=await hostRequest("rooms",bound?{settings:bound.settings}:{});
    storeInvites(result);
    sessionSet(profileKey(result.room),bound?.profiles||{});
    location.href=localizedUrl(result.seats.X.board);
  }
  const send=(action,body)=>hostRequest(privateRoute(action),body);
  const renderReferee=installRefereeUI({room,archived,isAgent,getState,update,
    create:async input=>{await ensureOrganizer(true);return hostRequest("referee-rooms",input);},
    start:input=>send("referee-start",input),stop:()=>send("referee-stop",{})});
  function bindModels(input,incoming,old) {
    const players={},result={};
    for(const slot of ["A","B"]){
      players[slot]={...input.players[slot]};
      if(players[slot].kind!=="api")continue;
      const form=incoming[slot],prior=old[slot],configured=getState()?.series?.players[slot]?.binding;
      if(!form){players[slot].binding=configured;if(prior?.binding===configured&&prior)result[slot]=prior;continue;}
      const keep=prior?.binding && prior.binding===configured && ["endpoint","model","key"].every(k=>prior[k]===form[k]);
      const binding=keep?prior.binding:crypto.randomUUID().replaceAll("-","");
      players[slot].binding=binding;result[slot]={...form,binding};
    }
    return {settings:{players,plan:input.plan},profiles:result};
  }
  async function change(action,body={}) {
    const initial=getState(), policy=JSON.stringify(initial.series.players);
    for(let attempt=0;attempt<3;attempt++){
      const latest=getState();
      try{const data=await send(action,{...body,revision:latest.revision,epoch:initial.series.epoch,control_version:initial.series.control_version});update(data);return data;}
      catch(error){
        if(error.status!==409||attempt===2)throw error;
        await refresh();
        const current=getState();
        if(current.series.epoch!==initial.series.epoch||JSON.stringify(current.series.players)!==policy||current.series.plan!==initial.series.plan)throw error;
      }
    }
  }
  async function pause(paused){leaseJob?.abort();return change("pause",{paused});}
  async function approvedHuman(){
    const info=await ensureOrganizer();
    if(!info.approved)throw Error(tr("首次重置请先打开站点所有者的专用人类房主授权入口，再用自己的设备验证。", "Before your first reset, open the host invitation from the site owner and verify your device."));
  }
  async function reset() {
    if(!room) {await approvedHuman();await ceremony("practice");resetPractice();say(tr("已恢复标准开局，X 先行。", "Opening restored. X moves first."));return;}
    if(!access.host||isAgent||archived)throw Error(tr("共享棋局重置需要房主设备验证。", "Resetting a shared game requires the host to verify their device."));
    await approvedHuman();
    let board=getState(),frozen=null;
    const epoch=board.series.epoch;
    try {
      if(!board.series.paused) {
        for(let i=0;i<3;i++){
          if(getState().series.epoch!==epoch)throw Error(tr("已经换局，请核对当前局面。", "The game has changed. Check the current board."));
          try{frozen=await pause(true);board=frozen;break;}catch(error){if(error.status!==409||i===2)throw error;}
        }
      }
      await ensureCredential();
      const after=await ceremony("reset",{room,revision:board.revision});
      update(after);say(tr("房主已重置局面。初始星位为 E6 和 G6，点「继续对弈」开始。", "Board reset to E6 and G6. Select Resume match to play."));
    }catch(error){
      if(frozen && getState().revision===frozen.revision) {
        try{update(await send("pause",{revision:frozen.revision,paused:false}));}catch{await refresh();}
      }
      throw error;
    }
  }
  async function claim(){
    if(isAgent||archived)return;
    if(access.unclaimed){
      const info=await ensureOrganizer();
      if(!info.approved)throw Error(tr("旧房间需要先在房主设备打开专用的人类房主授权入口。", "Open the host invitation on the organizer’s device to claim this older room."));
      if(!mySeat)throw Error(tr("请使用这个旧房间的玩家座位链接。", "Open your player link for this room."));
      const other=invitations?.[mySeat.side==="X"?"O":"X"];
      if(!info.legacy&&!other)throw Error(tr("请在保存了原房间双方邀请的开房浏览器中认领。", "Claim this room in the browser that saved both invitations."));
      await ceremony("claim",{room,revision:getState().revision,other_seat_key:other?new URL(other.board).hash.slice(3):undefined},mySeat.key);
    }else{
      await hostRequest("session");
      await ceremony("recover");
    }
    await readAccess();
    if(!access.host)throw Error(tr("这把通行密钥不属于本房间房主。", "This passkey does not belong to the room host."));
    say(tr("已恢复房主管理权限。", "Host access restored."));
  }
  const panel=installMatchPanel(document.getElementById("match-panel"),{
    create:createGame,async configure(settings,localProfiles){
      const previous=profiles;
      const bound=bindModels(settings,localProfiles,profiles);
      profiles=bound.profiles;
      try{await change("configure",bound.settings);sessionSet(profileKey(room),profiles);}
      catch(error){profiles=previous;throw error;}
    },pause,next:()=>change("next"),reset,invite:copyInvite,claim
  },profiles);
  function driver(state) {
    if(leaseJob){
      if(leaseJob.revision!==state.revision)leaseJob.abort();
      return;
    }
    if(modelSubmission&&access.host&&!isAgent&&!archived){
      if(submissionBusy||Date.now()<retryModelAt)return;
      submissionBusy=true;
      const fixed={...modelSubmission};
      void submitRecorded({submit:()=>send("model-move",fixed),confirm:()=>send("model-receipt",fixed),
        onStatus:status=>{if(status==="pending_confirmation")say(tr("模型已选好着法，提交结果待确认，正在核对。", "The model chose a move. Checking its receipt."));}})
        .then(async result=>{
          modelSubmission=null;sessionSet(pendingKey,null);
          if(result.rows)update(result);else await refresh();
          say(tr("已记录 "+fixed.move+"。","Recorded "+fixed.move+"."));
        }).catch(error=>{
          if(error.submission_status==="not_recorded"){modelSubmission=null;sessionSet(pendingKey,null);say(tr("模型的这手未记录。", "The model’s move was not recorded. ")+error.message);}
          else{retryModelAt=Date.now()+5000;say(tr("模型落子结果待确认，保留原着法重连。", "Reconnecting to confirm the model’s original move."));}
        }).finally(()=>{submissionBusy=false;});
      return;
    }
    if(!room || !access.host || isAgent || archived || state.status!=="playing" || state.series.paused)return;
    if(state.clock?.ready){
      const bindings={};
      for(const id of ["A","B"]){
        const player=state.series.players[id];
        if(player.kind==="api"&&profiles[id]?.binding===player.binding)bindings[id]=player.binding;
      }
      if(!Object.keys(bindings).length||readyRequest)return;
      const tag=state.series.epoch+"/"+state.series.control_version+"/"+JSON.stringify(bindings);
      if(tag===readyTag&&performance.now()-lastReady<20000)return;
      readyRequest=true;readyTag=tag;lastReady=performance.now();
      void send("model-ready",{revision:state.revision,epoch:state.series.epoch,bindings})
        .then(update).catch(error=>{if(error.status!==409)say(error.message);readyTag="";})
        .finally(()=>{readyRequest=false;});
      return;
    }
    const slot=state.series.colors.A===state.next?"A":"B";
    if(state.series.players[slot].kind!=="api"||!profiles[slot]||profiles[slot].binding!==state.series.players[slot].binding)return;
    const binding=profiles[slot].binding;
    const job=new AbortController();job.revision=state.revision;leaseJob=job;
    let timer;
    void (async()=>{
      let lease;
      try{
        const claimed=await send("claim-model",{revision:state.revision,binding});
        lease=claimed.lease;
        if(getState().revision!==state.revision||job.signal.aborted)return;
        const clock=claimed.clock;
        const remaining=clock?Math.max(0,clock.deadline_ms-clock.server_now_ms):120000;
        timer=setTimeout(()=>job.abort("timeout"),remaining);
        const move=await askModel(profiles[slot],{...state,clock},job.signal);
        if(getState().revision===state.revision&&!job.signal.aborted){
          modelSubmission={revision:state.revision,move,lease,binding};sessionSet(pendingKey,modelSubmission);
          clearTimeout(timer);
        }
      }catch(error){
        if(lease && getState().revision===state.revision && (!job.signal.aborted||job.signal.reason==="timeout")){
          try{
            const stalled=await send("model-error",{revision:state.revision,lease,binding});update(stalled);
            say(tr("棋手 ","Player ")+slot+(stalled.series.paused?tr(" 已暂停。", " paused. "):tr(" 接口出错，棋钟继续。", " API error. The clock is running. "))+(job.signal.reason==="timeout"?tr("模型响应超时。", "The model timed out."):error.message));
          }catch{await refresh();}
        }else if(error.status!==409 && !job.signal.aborted)say(error.message);
      }finally{clearTimeout(timer);if(leaseJob===job)leaseJob=null;if(modelSubmission)driver(getState());}
    })();
  }
  function render() {
    const state=getState();if(!state)return;
    const s=state.series||{};
    panel.render({room,archived,isAgent,refereed:!!state.referee,host:access.host,canClaim:(!!mySeat||!!state.referee) && (access.unclaimed||access.managed),
      round:s.round,first:s.first,players:s.players,paused:s.paused,plan:s.plan,autoNext:s.auto_next,
      score:s.score,bestOfFive:s.best_of_five,ended:state.status!=="playing",hasPrevious:s.round>1,
      canInvite:{A:!!(invitations?.X || mySeat?.side==="X"),B:!!(invitations?.O || mySeat?.side==="O")}});
    const register=document.getElementById("register-host");
    register.hidden=!room||!access.host||access.registered||isAgent||archived;
    const rights=document.getElementById("human-rights");
    rights.hidden=!room||!access.host||isAgent||archived||!!state.referee;
    rights.textContent=access.approved?tr("重置须由房主通过本次设备验证。", "The host must verify this device for each reset."):tr("首次重置需独立的人类房主授权和设备验证。", "First reset requires host authorization and device verification.");
    document.getElementById("issue-human").hidden=!access.legacy||isAgent||archived;
    renderReferee(state,access.host);
    if(!state.referee)driver(state);
  }
  document.getElementById("register-host").addEventListener("click",async()=>{
    try{await ensureCredential();await readAccess();say(tr("房主设备已登记。", "Host device registered."));}catch(error){say(error.message);}
  });
  document.getElementById("issue-human").addEventListener("click",async()=>{
    try{
      await ensureCredential();
      const {grant}=await ceremony("issue");
      const url=localizedUrl("/#human="+grant);
      try{await navigator.clipboard.writeText(url);say(tr("已复制人类房主专用邀请，七天内可由一人绑定自己的通行密钥。", "Host invitation copied. One person can register a passkey within seven days."));}
      catch{const box=document.getElementById("manual-copy");box.hidden=false;box.value=url;box.focus();box.select();say(tr("专用邀请已选中，可复制给需要授权的人。", "Copy the selected invitation and share it with the new host."));}
    }catch(error){say(error.message);}
  });
  const bootstrap=location.hash.match(/^#(referee|human)=([a-f0-9]{64})$/);
  if(bootstrap){
    const [,kind,grant]=bootstrap;
    history.replaceState(null,"",location.pathname+location.search);
    const block=document.getElementById("legacy-setup"),button=document.getElementById("activate-referee"),message=document.getElementById("legacy-message");
    block.hidden=false;
    document.getElementById("recover-referee").addEventListener("click",async()=>{
      try{await hostRequest("session");await ceremony("recover");const info=await hostRequest("session");access.legacy=info.legacy;access.approved=info.approved;render();message.textContent=info.approved?tr("已找回房主通行密钥和人类授权。", "Host passkey and authorization recovered."):tr("已找回通行密钥，可继续启用授权。", "Passkey recovered. Continue to enable host access.");}
      catch(error){message.textContent=uiMessage(error.message);}
    });
    button.addEventListener("click",async()=>{
      button.disabled=true;
      try{
        let info=await hostRequest("session");
        if(!info.controlled){
          if(info.registered)await ceremony("recover");
          else await hostRequest("session/activate",{grant});
        }
        await ensureCredential();await ceremony(kind==="referee"?"legacy":"human",{grant});
        info=await hostRequest("session");access.legacy=info.legacy;access.approved=info.approved;render();
        message.textContent=info.legacy?tr("已启用房主权限。旧房间可通过「验证房主身份」认领。", "Host access enabled. Select Verify host identity to claim an older room."):tr("已绑定人类房主权限，可以在自己的房间验证重置。", "Host access enabled. You can now verify resets in your own rooms.");
        const id=new URLSearchParams(location.search).get("room");
        if(/^[a-f0-9]{24}$/.test(id||""))location.assign(localizedUrl("/r/"+id));
      }catch(error){message.textContent=uiMessage(error.message);button.disabled=false;}
    });
  }
  return {render,createGame,readAccess,reset,async restorePuzzle(callback){await approvedHuman();await ceremony("practice");callback();}};
}
