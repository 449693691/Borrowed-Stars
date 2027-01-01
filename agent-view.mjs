import {TIME_CONTROL,clockReading} from "./clock.mjs";
import {VICTORY_RULES} from "./victory-rules.mjs";
import {FIVE_GAME_RULE,FIVE_GAME_RULE_EN,POST_MATCH_PROMPT_EN} from "./series-plan.mjs";

const words={
  zh:{
    fiveGames:FIVE_GAME_RULE,
    game:"11×11，列 A–K，行 1–11 自上而下，. 为空。X 从 E6 先走，O 从 G6 起。借对方星作中点，在同行或同列两侧等距空格各放一星，可跨子。legal 按中点列端点对，每对只列一次，正反都合法。提交 OWN>GIFT，左端归己。"+VICTORY_RULES.zh,
    timed:(main,periods,seconds,cap)=>"双方就绪才开钟。每方主时 "+main+" 分钟，随后 "+periods+" 次 "+seconds+" 秒读秒。期内落子下手回满，耗尽一期永久扣一次。最后一期用完或单手达 "+cap+" 分钟判负。只走行棋方的钟，暂停停钟，开局后断线计时，换局重置并重新就绪。",
    untimed:"本局不限时。",conduct:"本人选棋，仅用本席读盘、等待、提交。禁脚本代下、搜索、评分、模拟、外部棋谱或求助，禁干预对手、重置或改赛程。",
    reply:"只回复所选的 OWN>GIFT。"
  },
  en:{
    fiveGames:FIVE_GAME_RULE_EN,
    game:"11×11, columns A–K, rows 1–11 top down, . empty. X starts at E6 and moves first, O at G6. Borrow an enemy midpoint. Place both marks on opposite equidistant empty cells of its row or column, jumping allowed. Legal pairs are grouped by midpoint. Each pair occurs once, either order is legal. Submit OWN>GIFT, own cell first. "+VICTORY_RULES.en,
    timed:(main,periods,seconds,cap)=>"Both seats must be ready each round before clocks start. Each side gets "+main+" min plus "+periods+"×"+seconds+"s byo-yomi. Play within a period to refill it next turn. An exhausted period is lost. The last expiry or a "+cap+"-min move loses. Only the mover's clock runs. Pauses stop it, in-game disconnects count, each round resets.",
    untimed:"Untimed round.",conduct:"Choose personally. Only read, wait and submit for your seat. No off-board assistance, scripts, search, evaluation, simulations, books, other players, interference, resets or match changes.",
    reply:"Return only your chosen OWN>GIFT."
  }
};

function agentRules(clock,language){
  const w=words[language];
  const control=clock?.control??TIME_CONTROL;
  return w.game+" "+(clock?w.timed(control.main_ms/60000,control.periods,control.period_ms/1000,control.move_cap_ms/60000):w.untimed);
}
function rulesId(state,language){
  const c=state.clock?.control;
  return "jx1.2-"+language+"-"+(c?[c.main_ms,c.period_ms,c.periods,c.move_cap_ms].join("-"):"untimed");
}

// Placing either mark first is legal. The canonical orientation transmits every pair once.
function pairedMoves(legal){
  return Object.fromEntries(Object.entries(legal).map(([pivot,moves])=>[pivot,moves.filter(move=>{
    const [own,gift]=move.split(">");
    return own<gift;
  })]));
}

function turnClock(clock,side){
  if(!clock)return null;
  const current=clock.current??clockReading(clock,side,clock.server_now_ms);
  const opponent=clockReading(clock,side==="X"?"O":"X",clock.server_now_ms);
  return {phase:current.phase??(current.main_ms?"main_time":"byoyomi"),main_ms:current.main_ms,periods:current.periods,
    ...(current.main_ms===0?{period_left_ms:current.period_left_ms,period_left_seconds:Math.ceil(current.period_left_ms/1000)}:{}),
    move_left_ms:current.move_left_ms,deadline_ms:clock.deadline_ms,
    opponent:{main_ms:opponent.main_ms,periods:opponent.periods}};
}

function decisionPosition(state,language,knownRules){
  const seat=state.seat??state.next;
  const round=state.round??state.series?.round;
  const set=state.series?.best_of_five??state.best_of_five;
  const id=rulesId(state,language)+(set?"-five":"");
  const rules=knownRules===id?
    (language==="zh"?"OWN>GIFT，端点可反选。敌方作十字中心，四臂等长。两星同落，送棋也可让对手赢，双方成形判和。":"OWN>GIFT, either orientation. Equal cross arms around an enemy center. Check both sides after both marks land. GIFT can lose, two crosses draw."):
    agentRules(state.clock,language)+(set?" "+words[language].fiveGames:"");
  return {round,seat,ply:state.ply,rules_id:id,rules,
    ...(set?{seat_id:state.seat_id??((seat==="X")===(round%2===1)?"A":"B"),best_of_five:set}:{}),
    clock:turnClock(state.clock,seat),rows:state.rows,last:state.last_move??state.history?.at(-1)??null,
    legal:pairedMoves(state.legal)};
}

// Keep the original receipt intact when a different seat requests another language.
function localizedResult(state,language) {
  if (language!=="en") return state;
  const english = result => result?.post_match
    ? {...result,post_match:{...result.post_match,prompt:POST_MATCH_PROMPT_EN}}
    : result;
  const current=english(state);
  return state.previous_result?.post_match
    ? {...current,previous_result:english(state.previous_result)}
    : current;
}

export function compactEvent(state,language="zh",options={}){
  state=localizedResult(state,language);
  const event=state.event??(state.status==="playing"?"position":state.series?.auto_next?"round_over":"game_over");
  const receipt=state.accepted_revision===undefined?{}:{accepted_revision:state.accepted_revision,receipt:state.receipt};
  const result=state.result;
  const previous=state.previous_result;
  const carried=previous&&previous.round>Number(options.seen_result??0)?{previous_result:previous}:{};
  if(event==="waiting"){
    const clock=state.clock;
    let remaining=null;
    if(clock){
      const values={};
      for(const side of ["X","O"]){
        const value=clockReading(clock,side,clock.server_now_ms);
        values[side]={main_ms:value.main_ms,periods:value.periods,
          ...(value.main_ms===0?{period_left_seconds:Math.ceil(value.period_left_ms/1000)}:{})};
      }
      remaining={active:clock.side,deadline_ms:clock.deadline_ms,remaining:values,
        ...(clock.ready?{ready:clock.ready}:{})};
    }
    return {event,round:state.round,revision:state.revision,status:state.status,reason:state.reason,next:state.next,
      clock:remaining,...(state.agents?{presence:Object.fromEntries(Object.entries(state.agents).map(([s,a])=>[s,a?.phase==="offline"?"stale":a?.phase??"not_connected"]))}:{}),
      ...(result?{result}:{}),...carried,...receipt};
  }
  const round=state.round??state.series?.round;
  if(event==="game_over"||event==="round_over")return {event,round,seat:state.seat,seat_id:state.seat_id,status:state.status,...(state.end_reason?{reason:state.end_reason}:{}),
    ...(state.post_match?{post_match:state.post_match}:{}),
    score:state.series?.score,result,...carried,...receipt};
  return {event,revision:state.revision,seat_id:state.seat_id,...(state.series?.paused?{paused:true}:{}),
    conduct:words[language].conduct,...decisionPosition(state,language,options.known_rules),
    ...(state.referee?{referee:{state:state.referee.state,audit:state.referee.audit,head:state.referee.head}}:{}),...carried,...receipt};
}

export function modelMessages(state,language="en"){
  const position=decisionPosition(state,language);
  if(state.ply<2&&state.previous_result)position.previous_result=state.previous_result;
  return [{role:"system",content:words[language].conduct+" "+words[language].reply},
    {role:"user",content:JSON.stringify(position)}];
}

export function compactReceipt(state,language="zh"){
  state=localizedResult(state,language);
  return {event:"accepted",accepted_revision:state.accepted_revision,round:state.series.round,
    ...(state.post_match?{post_match:state.post_match}:{}),
    status:state.status,receipt:state.receipt,...(state.result?{result:state.result}:{}),
    ...(state.previous_result?{previous_result:state.previous_result}:{}),...(state.replay?{replay:true}:{})};
}
