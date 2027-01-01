import {GameError,notationPattern,smallJson} from "./http.mjs";
import {REFEREE_MODELS,returnedModelMatches} from "./referee-policy.mjs";
import {canonical} from "./referee-proof.mjs";
const endpoints={
  OpenAI:"https://api.openai.com/v1/responses",
  DeepSeek:"https://api.deepseek.com/chat/completions"
};
export function officialModel(id){
  const entry=REFEREE_MODELS.find(item=>item.model===id);
  if(!entry)throw new GameError(400,"请选择裁判支持的官方模型。");
  return {...entry};
}
export function credentialPair(input){
  const result={};
  for(const slot of ["A","B"]){
    const value=input?.[slot];
    if(typeof value!=="string"||value.length<8||value.length>1024||!/^[\x21-\x7e]+$/.test(value))
      throw new GameError(400,"请填写两个席位各自的官方 API 密钥。");
    result[slot]=value;
  }
  return result;
}
export class RefereeFault extends Error {
  constructor(reason){super(reason);this.reason=reason;}
}
export async function officialDecision(player,payload,key,signal){
  let response;
  try{
    response=await fetch(endpoints[player.provider],{method:"POST",redirect:"error",signal,
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+key},body:canonical(payload)});
  }catch{throw new RefereeFault(signal.aborted?"deadline":"provider_connection");}
  if(!response.ok){
    await response.body?.cancel();
    throw new RefereeFault([401,402,403].includes(response.status)?"provider_authorization":"provider_unavailable");
  }
  let data;
  try{data=await smallJson(response,1024*1024);}catch{throw new RefereeFault(signal.aborted?"deadline":"invalid_response");}
  if(typeof data.id!=="string"||!/^[\w.:/-]{1,200}$/.test(data.id)||!returnedModelMatches(player.model,data.model))
    throw new RefereeFault("model_identity");
  let content;
  if(player.provider==="OpenAI"){
    if(data.status!=="completed"||!Array.isArray(data.output)||data.output.some(i=>!["reasoning","message"].includes(i?.type)))
      throw new RefereeFault("invalid_response");
    const messages=data.output.filter(i=>i.type==="message");
    const msg=messages[0];
    if(messages.length!==1||msg.role!=="assistant"||msg.tool_calls!=null||msg.function_call!=null||
        !Array.isArray(msg.content)||msg.content.length!==1||msg.content[0]?.type!=="output_text"||msg.content[0].annotations?.length)
      throw new RefereeFault("invalid_response");
    content=msg.content[0].text;
  }else{
    const choice=data.choices?.[0],message=choice?.message;
    if(!Array.isArray(data.choices)||data.choices.length!==1||choice.finish_reason!=="stop"||message?.role!=="assistant"||
        (message.tool_calls!=null&&!(Array.isArray(message.tool_calls)&&message.tool_calls.length===0))||
        message.function_call!=null||message.refusal)throw new RefereeFault("invalid_response");
    content=message.content;
  }
  const move=typeof content==="string"&&content.length<=64?content.trim().toUpperCase():"";
  if(!notationPattern.test(move))throw new RefereeFault("invalid_move");
  return {move,final_text:content,id:data.id,model:data.model};
}
