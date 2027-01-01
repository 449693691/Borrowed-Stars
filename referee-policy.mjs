import {modelMessages} from "./agent-view.mjs";
import {clockView,freshClock} from "./clock.mjs";
import {describe,startingPosition} from "./game.mjs";
import {BEST_OF_FIVE,fiveGameStanding} from "./series-plan.mjs";

export const OUTPUT_LIMIT=8192;
export const REFEREE_PROTOCOL="official-single-response/v1";
export const REFEREE_MODELS=Object.freeze([
  {provider:"OpenAI",model:"gpt-6.1-terra"}, {provider:"OpenAI",model:"gpt-6.2-sol"},
  {provider:"OpenAI",model:"gpt-6.2-astra"}, {provider:"OpenAI",model:"gpt-6-luna"},
  {provider:"DeepSeek",model:"deepseek-flash"}, {provider:"DeepSeek",model:"deepseek-v4-pro"}
]);
export function promptCharter(control,plan){
  const pos=startingPosition(),clock=clockView(freshClock(0,null,false,control),"X",true,0);
  const opening={...describe(pos.packed,pos.player),round:1,ply:0,clock};
  if(plan===BEST_OF_FIVE)opening.best_of_five=fiveGameStanding(1,{A:0,B:0,draws:0});
  const [system,user]=modelMessages(opening,"en");
  const turn=JSON.parse(user.content);
  return {instructions:system.content,rules:turn.rules+" The referee times the official request. An unconfirmed reply stops the match without awarding this round.",rules_id:turn.rules_id};
}
export function modelRequest(player,state,charter){
  const [system,user]=modelMessages({...state,previous_result:null},"en");
  const turn=JSON.parse(user.content);
  // Only the chess time budget belongs in the player input. The audit separately retains the wall clock.
  if(turn.clock)delete turn.clock.deadline_ms;
  turn.rules=charter.rules;turn.rules_id=charter.rules_id;
  system.content=charter.instructions;user.content=JSON.stringify(turn);
  if(player.provider==="OpenAI")return {model:player.model,instructions:system.content,input:user.content,
    tools:[],tool_choice:"none",store:false,max_output_tokens:OUTPUT_LIMIT};
  return {model:player.model,messages:[system,user],stream:false,max_tokens:OUTPUT_LIMIT};
}
export function returnedModelMatches(requested,returned){
  if(requested==="deepseek-flash")return returned===requested||returned==="DeepSeek-V4.1-Flash-1017";
  if(requested==="deepseek-v4-pro")return returned===requested||returned==="DeepSeek-V4-Pro-0813";
  return returned===requested||(typeof returned==="string"&&returned.startsWith(requested+"-")&&
    /^\d{4}-\d\d-\d\d$/.test(returned.slice(requested.length+1)));
}
