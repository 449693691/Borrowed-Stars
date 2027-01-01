import {verifyAudit} from "./referee-proof.mjs";
import {localizedUrl,tr,uiMessage} from "./locale.mjs";
import {BEST_OF_FIVE,FIVE_GAME_RULE,FIVE_GAME_RULE_EN} from "./series-plan.mjs";

const el=id=>document.getElementById(id);
const faultText=()=>({
  organizer_stopped:tr("房主中止托管", "The host stopped the match"),unconfirmed:tr("上一次请求的回复无法确认", "The last response could not be confirmed"),authorization_expired:tr("调用授权已到期", "Authorization expired"),
  credential_unavailable:tr("授权密钥不可用", "The API key is unavailable"),provider_connection:tr("官方模型连接中断", "The provider connection was interrupted"),provider_unavailable:tr("官方模型服务未完成请求", "The provider did not complete the request"),
  provider_authorization:tr("官方模型拒绝了调用授权或余额不足", "The provider denied access or the account ran out of credit"),invalid_move:tr("模型没有返回唯一的合法着法", "The model did not return a single legal move"),
  invalid_response:tr("模型回复格式或工具状态不符合赛规", "The response format or tool use violated the match rules"),model_identity:tr("官方回包的模型标识未通过核对", "The model ID failed verification"),
  repeated_response:tr("官方响应编号重复", "Duplicate provider response ID"),policy_changed:tr("赛规版本已更新", "The rules have changed")
});
async function json(url,options={}){
  const response=await fetch(url,{...options,cache:"no-store",referrerPolicy:"no-referrer",redirect:"error"});
  const data=await response.json();
  if(!response.ok)throw Error(uiMessage(data.error||tr("裁判服务暂时不可用。","The referee is temporarily unavailable.")));
  return data;
}
export function installRefereeUI({room,archived,isAgent,getState,update,create,start,stop}){
  const setup=el("referee-setup"),form=el("referee-fund"),proofStatus=el("referee-proof-status");
  const plan=el("referee-plan"),rule=el("referee-plan-rule");
  const showPlanRule=()=>{rule.hidden=plan.value!==BEST_OF_FIVE;};
  plan.addEventListener("change",showPlanRule);
  showPlanRule();
  let catalog=null,stepping=false,retryAt=0,loading=false,authorizing=false,creating=false;
  const info=async()=>catalog??(catalog=await json("/api/referee/info"));
  async function loadModels(){
    if(loading||el("referee-model-A").options.length)return;
    loading=true;
    try{
      const data=await info();
      if(!data.available)throw Error(tr("当前站点尚未启用托管裁判。", "Refereed matches are not enabled on this server."));
      for(const slot of ["A","B"]){
        const select=el("referee-model-"+slot);
        for(const {model,provider} of data.models)select.add(new Option(provider+" · "+model,model));
        select.value=slot==="A"?"gpt-6.1-terra":"deepseek-flash";
      }
      el("referee-create-status").textContent="";
    }catch(error){catalog=null;el("referee-create-status").textContent=uiMessage(error.message);}
    finally{loading=false;}
  }
  setup.addEventListener("toggle",()=>{if(setup.open)void loadModels();});
  if(!room&&location.hash==="#referee-setup")setup.open=true;
  el("referee-create").addEventListener("submit",async event=>{
    event.preventDefault();if(creating)return;creating=true;
    const button=event.currentTarget.querySelector("button");button.disabled=true;
    try{
      const created=await create({players:{A:el("referee-model-A").value,B:el("referee-model-B").value},plan:el("referee-plan").value});
      location.assign(localizedUrl("/r/"+created.room));
    }catch(error){el("referee-create-status").textContent=uiMessage(error.message);}
    finally{creating=false;button.disabled=false;}
  });
  form.addEventListener("submit",async event=>{
    event.preventDefault();if(authorizing)return;
    const a=el("referee-key-A"),b=el("referee-key-B"),same=getState().series.players.A.provider===getState().series.players.B.provider;
    const keys={A:a.value.trim(),B:b.value.trim()||(same?a.value.trim():"")};
    if(!keys.A||!keys.B)return;
    authorizing=true;const button=form.querySelector("button");button.disabled=true;
    try{update(await start({keys}));a.value="";b.value="";proofStatus.textContent="";}
    catch(error){proofStatus.textContent=uiMessage(error.message);}
    finally{button.disabled=false;authorizing=false;}
  });
  el("referee-stop").addEventListener("click",async()=>{
    if(!window.confirm(tr("中止后这场托管赛永久关闭。本局不计胜，中止决定和已发生的官方调用都会保留。", "Stop this refereed match permanently? The current game will be void. The record will retain the stop and all previous provider calls.")))return;
    try{update(await stop());}catch(error){proofStatus.textContent=uiMessage(error.message);}
  });
  async function validateBundle(state,bundle){
    const site=await info();
    if(bundle.room!==room||bundle.manifest?.digest!==state.referee.manifest)throw Error(tr("清单与当前房间不符。", "The manifest does not match this room."));
    const checked=await verifyAudit(bundle,site.public_key,state.referee.head);
    if(["A","B","draws"].some(slot=>checked.score[slot]!==state.series.score[slot]))throw Error(tr("累计比分与签名棋谱不符。", "The total score does not match the signed record."));
    return checked;
  }
  const checkpoint=()=>archived?getState():json("/api/rooms/"+room);
  el("referee-check-file").addEventListener("click",()=>el("referee-file").click());
  el("referee-file").addEventListener("change",async event=>{
    const file=event.target.files?.[0];event.target.value="";if(!file)return;
    try{
      if(file.size>8*1024*1024)throw Error(tr("文件超过本赛程的记录大小上限。", "That record exceeds the size limit."));
      const checked=await validateBundle(await checkpoint(),JSON.parse(await file.text()));
      proofStatus.textContent=tr("文件签名、棋谱和比分均与此房间相符，共 "+checked.moves+" 手。","Signature, moves and score match this room. Verified "+checked.moves+" moves.");
    }catch(error){proofStatus.textContent=tr("文件未通过核验。", "File verification failed. ")+uiMessage(error.message);}
  });
  el("referee-export").addEventListener("click",async event=>{
    const button=event.currentTarget;button.disabled=true;proofStatus.textContent=tr("正在核对裁判签名和棋谱。", "Checking the referee signature and moves…");
    try{
      const path="/api/rooms/"+room;
      const state=await checkpoint(),bundle=await json(path+"/audit?through="+state.referee.sequence);
      const checked=await validateBundle(state,bundle);
      const blob=new Blob([JSON.stringify(bundle,null,2)],{type:"application/json;charset=utf-8"});
      const url=URL.createObjectURL(blob),link=document.createElement("a");
      link.href=url;link.download=tr("借星-"+room+"-裁判记录.json","borrowed-stars-"+room+"-audit.json");link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      proofStatus.textContent=tr("签名及盘面已核验，共 "+checked.moves+" 手。记录摘要 "+checked.head.slice(0,12)+"。","Verified "+checked.moves+" moves and the signed board. Record "+checked.head.slice(0,12)+".");
    }catch(error){proofStatus.textContent=tr("未能完成核验。", "Verification failed. ")+uiMessage(error.message);}
    finally{button.disabled=false;}
  });
  function drive(state){
    if(archived||stepping||state.status!=="playing"||state.referee.state!=="active"||Date.now()<retryAt)return;
    if(state.referee.pending&&state.clock?.deadline_ms+10000>state.clock?.server_now_ms)return;
    stepping=true;
    void json("/api/rooms/"+room+"/referee/step",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({revision:state.revision})}).then(update).catch(()=>{
      retryAt=Date.now()+3000;proofStatus.textContent=tr("正在重新连接裁判，原请求保留。", "Reconnecting to the referee. The original request is saved.");
    }).finally(()=>{stepping=false;});
  }
  return (state,host)=>{
    rule.textContent=tr(FIVE_GAME_RULE,FIVE_GAME_RULE_EN);
    const ref=state.referee;
    setup.hidden=!!ref||!!isAgent||!!archived;
    el("referee-room").hidden=!ref;
    if(!ref)return;
    const lobby=ref.state==="lobby",active=ref.state==="active",players=state.series.players;
    form.hidden=!lobby||!host||!!archived;
    el("referee-stop").hidden=!host||!!archived||(!lobby&&!active);
    el("referee-status").textContent=lobby?tr("清单已签名，等待房主授权两席。", "Manifest signed. Waiting for the host to authorize both seats."):active?
      (ref.pending?tr("裁判已向官方模型发出本手的唯一请求。", "The referee has sent this turn’s request to the provider."):tr("裁判已就绪。", "Referee ready.")):
      ref.state==="complete"?tr("赛程已结算，可核验官方取招记录。", "Match complete. You can verify the provider record."):(faultText()[ref.state]||tr("托管中止", "Match stopped"))+tr("。可下载已发生的记录。", ". The record is available for download.");
    if(!form.hidden){
      const same=players.A.provider===players.B.provider;
      for(const slot of ["A","B"])el("referee-key-label-"+slot).textContent=slot+" · "+players[slot].provider+tr(" API 密钥", " API key")+(slot==="B"&&same?tr("（可沿用 A）", " (optional if shared with A)"):"");
      el("referee-key-B").required=!same;
      el("referee-cost").textContent=tr(
        "授权整个赛程后，观战页可自动推进，按官方 API 计费。本场最多 "+(state.series.through*59)+" 次取招，每次最多 8192 个输出 token。棋站加密保管密钥，仅发给对应官方接口，授权最长 6 小时，赛程结束或中止时清除。",
        "Keep the viewing page open to advance the match. Provider charges apply for up to "+(state.series.through*59)+" calls of at most 8,192 output tokens each. Keys are encrypted, sent only to the selected providers and cleared when the match ends or stops. Authorization lasts up to six hours."
      );
    }
    drive(state);
  };
}
