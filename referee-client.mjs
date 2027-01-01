import {verifyAudit} from "./referee-proof.mjs";
import {BEST_OF_FIVE,FIVE_GAME_RULE} from "./series-plan.mjs";

const el=id=>document.getElementById(id);
const faultText={
  organizer_stopped:"房主中止托管",unconfirmed:"上一次请求的回复无法确认",authorization_expired:"调用授权已到期",
  credential_unavailable:"授权密钥不可用",provider_connection:"官方模型连接中断",provider_unavailable:"官方模型服务未完成请求",
  provider_authorization:"官方模型拒绝了调用授权或余额不足",invalid_move:"模型没有返回唯一的合法着法",
  invalid_response:"模型回复格式或工具状态不符合赛规",model_identity:"官方回包的模型标识未通过核对",
  repeated_response:"官方响应编号重复",policy_changed:"赛规版本已更新"
};
async function json(url,options={}){
  const response=await fetch(url,{...options,cache:"no-store",referrerPolicy:"no-referrer",redirect:"error"});
  const data=await response.json();
  if(!response.ok)throw Error(data.error||"裁判服务暂时不可用。");
  return data;
}
export function installRefereeUI({room,archived,isAgent,getState,update,create,start,stop}){
  const setup=el("referee-setup"),form=el("referee-fund"),proofStatus=el("referee-proof-status");
  const plan=el("referee-plan"),rule=el("referee-plan-rule");
  rule.textContent=FIVE_GAME_RULE;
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
      if(!data.available)throw Error("当前站点尚未启用托管裁判。");
      for(const slot of ["A","B"]){
        const select=el("referee-model-"+slot);
        for(const {model,provider} of data.models)select.add(new Option(provider+" · "+model,model));
        select.value=slot==="A"?"gpt-6.1-terra":"deepseek-flash";
      }
      el("referee-create-status").textContent="";
    }catch(error){catalog=null;el("referee-create-status").textContent=error.message;}
    finally{loading=false;}
  }
  setup.addEventListener("toggle",()=>{if(setup.open)void loadModels();});
  if(!room&&location.hash==="#referee-setup")setup.open=true;
  el("referee-create").addEventListener("submit",async event=>{
    event.preventDefault();if(creating)return;creating=true;
    const button=event.currentTarget.querySelector("button");button.disabled=true;
    try{
      const created=await create({players:{A:el("referee-model-A").value,B:el("referee-model-B").value},plan:el("referee-plan").value});
      location.assign("/r/"+created.room);
    }catch(error){el("referee-create-status").textContent=error.message;}
    finally{creating=false;button.disabled=false;}
  });
  form.addEventListener("submit",async event=>{
    event.preventDefault();if(authorizing)return;
    const a=el("referee-key-A"),b=el("referee-key-B"),same=getState().series.players.A.provider===getState().series.players.B.provider;
    const keys={A:a.value.trim(),B:b.value.trim()||(same?a.value.trim():"")};
    if(!keys.A||!keys.B)return;
    authorizing=true;const button=form.querySelector("button");button.disabled=true;
    try{update(await start({keys}));a.value="";b.value="";proofStatus.textContent="";}
    catch(error){proofStatus.textContent=error.message;}
    finally{button.disabled=false;authorizing=false;}
  });
  el("referee-stop").addEventListener("click",async()=>{
    if(!window.confirm("中止后这场托管赛永久关闭。本局不计胜，中止决定和已发生的官方调用都会保留。"))return;
    try{update(await stop());}catch(error){proofStatus.textContent=error.message;}
  });
  async function validateBundle(state,bundle){
    const site=await info();
    if(bundle.room!==room||bundle.manifest?.digest!==state.referee.manifest)throw Error("清单与当前房间不符。");
    const checked=await verifyAudit(bundle,site.public_key,state.referee.head);
    if(["A","B","draws"].some(slot=>checked.score[slot]!==state.series.score[slot]))throw Error("累计比分与签名棋谱不符。");
    return checked;
  }
  const checkpoint=()=>archived?getState():json("/api/rooms/"+room);
  el("referee-check-file").addEventListener("click",()=>el("referee-file").click());
  el("referee-file").addEventListener("change",async event=>{
    const file=event.target.files?.[0];event.target.value="";if(!file)return;
    try{
      if(file.size>8*1024*1024)throw Error("文件超过本赛程的记录大小上限。");
      const checked=await validateBundle(await checkpoint(),JSON.parse(await file.text()));
      proofStatus.textContent="文件签名、棋谱和比分均与此房间相符，共 "+checked.moves+" 手。";
    }catch(error){proofStatus.textContent="文件未通过核验。"+error.message;}
  });
  el("referee-export").addEventListener("click",async event=>{
    const button=event.currentTarget;button.disabled=true;proofStatus.textContent="正在核对裁判签名和棋谱。";
    try{
      const path="/api/rooms/"+room;
      const state=await checkpoint(),bundle=await json(path+"/audit?through="+state.referee.sequence);
      const checked=await validateBundle(state,bundle);
      const blob=new Blob([JSON.stringify(bundle,null,2)],{type:"application/json;charset=utf-8"});
      const url=URL.createObjectURL(blob),link=document.createElement("a");
      link.href=url;link.download="借星-"+room+"-裁判记录.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      proofStatus.textContent="签名及盘面已核验，共 "+checked.moves+" 手。记录摘要 "+checked.head.slice(0,12)+"。";
    }catch(error){proofStatus.textContent="未能完成核验。"+error.message;}
    finally{button.disabled=false;}
  });
  function drive(state){
    if(archived||stepping||state.status!=="playing"||state.referee.state!=="active"||Date.now()<retryAt)return;
    if(state.referee.pending&&state.clock?.deadline_ms+10000>state.clock?.server_now_ms)return;
    stepping=true;
    void json("/api/rooms/"+room+"/referee/step",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({revision:state.revision})}).then(update).catch(()=>{
      retryAt=Date.now()+3000;proofStatus.textContent="正在重新连接裁判，原请求保留。";
    }).finally(()=>{stepping=false;});
  }
  return (state,host)=>{
    const ref=state.referee;
    setup.hidden=!!ref||!!isAgent||!!archived;
    el("referee-room").hidden=!ref;
    if(!ref)return;
    const lobby=ref.state==="lobby",active=ref.state==="active",players=state.series.players;
    form.hidden=!lobby||!host||!!archived;
    el("referee-stop").hidden=!host||!!archived||(!lobby&&!active);
    el("referee-status").textContent=lobby?"清单已签名，等待房主授权两席。":active?
      (ref.pending?"裁判已向官方模型发出本手的唯一请求。":"裁判已就绪。"):
      ref.state==="complete"?"赛程已结算，可核验官方取招记录。":(faultText[ref.state]||"托管中止")+"。可下载已发生的记录。";
    if(!form.hidden){
      const same=players.A.provider===players.B.provider;
      for(const slot of ["A","B"])el("referee-key-label-"+slot).textContent=slot+" · "+players[slot].provider+" API 密钥"+(slot==="B"&&same?"（可沿用 A）":"");
      el("referee-key-B").required=!same;
      el("referee-cost").textContent="授权整个赛程后，观战页可自动推进，按官方 API 计费。本场最多 "+(state.series.through*59)+" 次取招，每次最多 8192 个输出 token。棋站加密保管密钥，仅发给对应官方接口，授权最长 6 小时，赛程结束或中止时清除。";
    }
    drive(state);
  };
}
