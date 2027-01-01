import { SIZE, rulesForRound, SCENARIOS, startingPosition, describe, applyNotation, practiceReply, sameColorCrosses } from "./game.mjs";
import {installLanguage, language, localizedUrl, playerName, tr, uiMessage} from "./locale.mjs";
import {POST_MATCH_PROMPT, POST_MATCH_PROMPT_EN} from "./series-plan.mjs";
import {connectMatch} from "./match-client.mjs";
import {invitationForModel} from "./fair-play.mjs";
import {clockReading,timedRules,UNTIMED_RULES,TIME_CONTROL} from "./clock.mjs";
import {compactEvent} from "./agent-view.mjs";
import {submitRecorded} from "./move-recovery.mjs";

const el = id => document.getElementById(id);
const columns = "ABCDEFGHIJK";
const params = location.pathname.match(/^\/r\/([a-f0-9]{24})\/?$/);
const room = params?.[1] || "";
const requestedRound=new URLSearchParams(location.search).get("round")||"";
const archived=!!room && /^[1-9]\d{0,7}$/.test(requestedRound);
const vault = "borrowed-stars-1/";
function remember(key,value) { try { localStorage.setItem(vault+key,JSON.stringify(value)); } catch {} }
function recover(key) { try { return JSON.parse(localStorage.getItem(vault+key)); } catch { return null; } }
const seatFragment=/^#([XO])\.([a-f0-9]{48})$/;
const invitation = location.hash.match(seatFragment);
const mySeat = room&&invitation?{side:invitation[1],key:invitation[2]}:null;
const participant=mySeat?(mySeat.side==="X"?"A":"B"):null;
const browserSeat = !!mySeat && new URLSearchParams(location.search).get("agent")==="1";
const reviewCenter=new URLSearchParams(location.search).get("center")?.toUpperCase();
const invitations = room ? recover(room+"/invites") : null;
const cells = new Map();
const historyByScenario = {opening:[],one:[],two:[]};
let scenario = "opening", state, selected = "", preview = "", pending = false, focusAt = "F6";
let requestedOwn = "";
let sameColor=[], inspected=null;
let matchUI;
let clockReceivedAt=0;
const submissionKey=room&&participant?"borrowed-stars/pending/"+room+"/"+participant:null;
let submission=null,retrySubmissionAt=0;
try{
  const saved=submissionKey&&JSON.parse(sessionStorage.getItem(submissionKey));
  if(saved&&Number.isSafeInteger(saved.revision)&&/^[A-K](?:[1-9]|10|11)>[A-K](?:[1-9]|10|11)$/.test(saved.move))submission=saved;
}catch{}
function saveSubmission(value){
  submission=value;
  try{if(value)sessionStorage.setItem(submissionKey,JSON.stringify(value));else sessionStorage.removeItem(submissionKey);}catch{}
}

function say(message) { el("notice").textContent = uiMessage(message); }
function coord(x,y) { return columns[x]+(y+1); }
function xy(tag) { return [columns.indexOf(tag[0]),Number(tag.slice(1))-1]; }
function myColor(){return state?.series?.colors[participant]||mySeat?.side;}
function myTurn() {
  if(!state?.next || pending || submission || archived || state.clock?.ready)return false;
  if(!room)return true;
  const kind=state.series?.players[participant]?.kind||"human";
  return myColor()===state.next && !state.series?.paused && (kind==="human" || (kind==="invited"&&browserSeat));
}
function localState() {
  let pos = startingPosition(scenario);
  const turns = historyByScenario[scenario];
  for (const move of turns) {
    const after = applyNotation(pos.packed,pos.player,move);
    if (!after) throw Error(tr("练习走法无法重放", "Unable to replay this practice move."));
    pos = {...after,ply:pos.ply+1};
  }
  return {...describe(pos.packed,pos.player),revision:pos.ply,history:[...SCENARIOS[scenario],...turns]};
}
function coordState() {
  return "JX1 " + (state.next || state.status) + "\n" + state.rows.join("\n");
}
const svgNS = "http://www.w3.org/2000/svg";
function line(a,b,style) {
  const [ax,ay]=xy(a), [bx,by]=xy(b);
  const node=document.createElementNS(svgNS,"line");
  const attrs={x1:ax*100+50,y1:ay*100+50,x2:bx*100+50,y2:by*100+50,"stroke-linecap":"round",...style};
  for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
  el("traces").append(node);
}
function createBoard() {
  for (const col of columns) { const n=document.createElement("span"); n.textContent=col; el("cols").append(n); }
  for (let y=0;y<SIZE;y++) {
    const label=document.createElement("span"); label.textContent=y+1; el("rows").append(label);
    for (let x=0;x<SIZE;x++) {
      const tag=coord(x,y), btn=document.createElement("button"), mark=document.createElement("span");
      btn.type="button"; btn.className="cell"; btn.dataset.coordinate=tag; btn.tabIndex=tag===focusAt?0:-1;
      mark.className="mark"; mark.setAttribute("aria-hidden","true"); btn.append(mark);
      btn.addEventListener("click",()=>pick(tag));
      btn.addEventListener("keydown",event=>{
        const delta={ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]}[event.key];
        if (!delta) return;
        event.preventDefault();
        const next=coord(Math.max(0,Math.min(10,x+delta[0])),Math.max(0,Math.min(10,y+delta[1])));
        cells.get(next).focus();
      });
      btn.addEventListener("focus",()=>{cells.get(focusAt).tabIndex=-1;focusAt=tag;btn.tabIndex=0;});
      el("sky").append(btn); cells.set(tag,btn);
    }
  }
}
function boardFeedback(message) {
  const line=el("board-feedback");
  line.hidden=!message;
  line.textContent=message;
}
function compatiblePivots(own) {
  return Object.keys(state.legal).filter(pivot=>state.legal[pivot].some(move=>move.startsWith(own+">")));
}
function explainCross(star) {
  const [x,y]=xy(star.center), middle=state.rows[y][x];
  const radius=Math.abs(y-xy(star.arms[0])[1]);
  if(language==="en"){
    const distance=radius===1?"one cell":radius+" cells";
    const result=middle===star.player?"The center must belong to the opponent.":"The opposing center makes this a valid cross.";
    return star.player+" at "+star.arms.join(", ")+" · "+distance+" from "+star.center+" ("+middle+"). "+result;
  }
  const shape=star.arms.join("、")+" 四端都是 "+star.player+"，离 "+star.center+" 各 "+radius+" 格。";
  return shape+(middle===star.player?"中心也是 "+middle+"，"+star.player+" 方的胜形需要对方作中心。":"中心是对方的 "+middle+"，符合胜形。");
}
function pick(tag) {
  if (!state) {boardFeedback(tr("棋盘正在连接房间。", "Connecting to the room…"));return;}
  if (state.status!=="playing") {
    const atPoint=[...state.stars,...sameColor].filter(star=>star.center===tag);
    inspected=atPoint.find(star=>sameColor.includes(star))||null;
    paint();
    boardFeedback(atPoint.length?atPoint.map(explainCross).join(" "):tag+tr(" 没有完整的等臂十字。点中心星可查看四端。"," is not a complete cross. Select the center of a cross to see its endpoints."));
    return;
  }
  if (!myTurn()) {
    const message=pending?tr("正在提交这一手。", "Submitting move…"):mySeat?tr("现在轮到 "+state.next+" 方。","It’s "+state.next+"’s turn."):tr("你正在观战，使用自己的座位链接即可落子。", "You’re watching. Open your seat link to play.");
    boardFeedback(message);return;
  }
  const [x,y]=xy(tag), piece=state.rows[y][x];
  say("");
  if (state.legal[tag]) {
    selected=tag;
    preview=requestedOwn ? (state.legal[tag].find(move=>move.startsWith(requestedOwn+">")) || "") : "";
    requestedOwn="";
  } else if (piece===".") {
    const choices=compatiblePivots(tag);
    const pivot=choices.includes(selected)?selected:choices.length===1?choices[0]:"";
    if(pivot) {
      selected=pivot;requestedOwn="";
      preview=state.legal[pivot].find(move=>move.startsWith(tag+">"));
    } else if(choices.length>1) {
      requestedOwn=tag;selected="";preview="";
    } else {
      requestedOwn="";preview="";render();
      boardFeedback(tag+tr(" 目前没有可借的对称落点。请点亮点，或在「自己的落点」里选一格。"," has no available mirror cell. Select a highlighted cell or use Your star."));return;
    }
  } else {
    requestedOwn="";preview="";render();
    boardFeedback(tag+(piece===state.next?tr(" 是你自己的星，借星要选对手的星。", " is your own star. Borrow an opposing star."):tr(" 的两端没有成对的空格。", " has no free pair of endpoints."))+tr(" 可点亮圈，或使用「借用中点」。", " Select a highlighted ring or use Midpoint."));return;
  }
  render();
  if(preview) {
    const [own,gift]=preview.split(">");
    boardFeedback(tr("借 "+selected+" · 自留 "+own+" · 送出 "+gift+"。确认后点「落下两颗星」。","Midpoint "+selected+" · Keep "+own+" · Give "+gift+". Select Place both stars to confirm."));
  } else if(requestedOwn) {
    boardFeedback(tr("已选 "+requestedOwn+"。它可借多个中点，请点一个亮圈决定另一端。",requestedOwn+" has several possible midpoints. Select a ring to choose the other end."));
  } else {
    boardFeedback(tr("已借 "+selected+"。请选择带亮圈的空格留给自己。","Using "+selected+". Choose a marked cell for your star."));
  }
}
function optionsIn(select, prompt, entries, value) {
  const options=[new Option(prompt,""),...entries.map(([tag,text])=>new Option(text,tag))];
  options[0].disabled=true;
  select.replaceChildren(...options);
  select.value=value;
}
function renderChoices() {
  el("move-choices").hidden=!myTurn();
  if(!myTurn())return;
  const pivots=requestedOwn?compatiblePivots(requestedOwn):Object.keys(state.legal);
  optionsIn(el("pivot-choice"),tr("选择中点（"+pivots.length+" 颗）","Midpoint ("+pivots.length+")"),pivots.map(tag=>[tag,tag]),selected);
  const choices=new Map();
  const moves=selected?state.legal[selected]:Object.values(state.legal).flat();
  for(const move of moves) {
    const [own,gift]=move.split(">");
    choices.set(own,selected?own+tr(" · 送 "," · give ")+gift:own);
  }
  optionsIn(el("own-choice"),tr("选择空格", "Choose a cell"),Array.from(choices),preview.split(">")[0]||requestedOwn);
}
function resetSelection() {
  preview=""; selected="";requestedOwn="";boardFeedback("");
  inspected=null;
  sameColor=state.status==="playing"?[]:sameColorCrosses(state.rows.join(""));
  if (reviewCenter && state.status!=="playing") {
    inspected=sameColor.find(star=>star.center===reviewCenter)||null;
    const star=inspected || state.stars.find(item=>item.center===reviewCenter);
    if(star)boardFeedback(explainCross(star));
  }
  if (!myTurn()) return;
  const pivots=Object.keys(state.legal);
  if (pivots.length===1) selected=pivots[0];
  if (!room && scenario==="one" && !historyByScenario.one.length) selected="F6";
}
function paint() {
  const moves=selected?state.legal[selected]:Object.values(state.legal).flat();
  const options=new Set(moves.map(s=>s.split(">")[0]));
  const pivots=new Set(requestedOwn?compatiblePivots(requestedOwn):Object.keys(state.legal));
  const [own,gift]=preview.split(">");
  const last=state.history.at(-1)?.split(">") || [];
  const winning=new Set(state.stars.flatMap(s=>[s.center,...s.arms]));
  el("traces").replaceChildren();
  for (const star of state.stars) {
    const stroke=star.player==="X"?"#8de0c8":"#ffcc83";
    line(star.arms[0],star.arms[2],{stroke,"stroke-width":10,opacity:.8});
    line(star.arms[1],star.arms[3],{stroke,"stroke-width":10,opacity:.8});
  }
  if(inspected) {
    const style={stroke:inspected.player==="X"?"#8de0c8":"#ffcc83","stroke-width":5,"stroke-dasharray":"12 8",opacity:.9};
    line(inspected.arms[0],inspected.arms[2],style);line(inspected.arms[1],inspected.arms[3],style);
  }
  if (gift) line(own,gift,{stroke:"#f5e9b9","stroke-width":4,"stroke-dasharray":"10 10",opacity:.85});
  for (const [tag,btn] of cells) {
    const [x,y]=xy(tag), actual=state.rows[y][x];
    const piece=tag===own?state.next:tag===gift?(state.next==="X"?"O":"X"):actual;
    const classes=["cell"];
    if (last.includes(tag)) classes.push("last");
    if (myTurn() && pivots.has(tag)) classes.push("pivot");
    if (selected===tag) classes.push("borrowed");
    if (myTurn() && options.has(tag)) classes.push(selected?"target":"available");
    if (tag===requestedOwn) classes.push("requested");
    if (tag===own || tag===gift) classes.push("preview");
    if (winning.has(tag)) classes.push("winning");
    btn.className=classes.join(" ");
    btn.firstElementChild.className="mark "+(piece==="."?"":piece.toLowerCase());
    const info=[tag,actual==="."?tr("空格", "empty"):actual];
    if (myTurn() && pivots.has(tag)) info.push(tr("可借中点", "available midpoint"));
    if (myTurn() && options.has(tag)) info.push(tr("可留给自己", "available for your star"));
    if (tag===own) info.push(tr("预选自己的星", "your star preview"));
    if (tag===gift) info.push(tr("预选送出的星", "gift preview"));
    btn.setAttribute("aria-label",info.join(tr("，",", ")));
  }
}
function renderAgents() {
  const line=el("agent-status");
  line.hidden=!room||archived||!!state.referee||state.series?.paused||state.status!=="playing";
  if(line.hidden)return;
  if(state.clock?.ready){
    line.textContent=["A","B"].map(slot=>playerName(slot,state.series.players[slot].name)+tr("（"," (")+state.series.colors[slot]+tr("）",") ")+
      (state.clock.ready[slot]?tr("已就绪", "ready"):tr("待接入", "waiting to join"))).join(" · ");
    return;
  }
  const sides=mySeat&&(browserSeat||state.series?.players[participant]?.kind==="human")?[myColor()==="X"?"O":"X"]:["X","O"];
  const words=sides.map(side=>{
    const slot=state.series.colors.A===side?"A":"B";
    const entry=state.series.players[slot];
    const identity=side+tr(" 方 · "," · ")+playerName(slot,entry?.name);
    if(entry && ["fast","search"].includes(entry.kind))return identity+tr("（内置 AI）"," (built-in AI)");
    if(entry?.kind==="api")return identity+tr("（浏览器模型接口）"," (model API)");
    const agent=state.agents?.[side], label=side+tr(" 方自动棋手"," AI · ");
    if(entry?.kind==="human"&&!agent)return identity+tr("（手动行棋）"," (human)");
    if(!agent)return label+tr("尚未连接", "not connected");
    if(agent.phase==="offline")return label+tr("暂未更新连接状态", "connection status is stale");
    if(agent.phase.startsWith("browser_"))return side+tr(" 方的 AI 网页", " browser agent · ")+(agent.phase==="browser_received"&&agent.revision===state.revision?tr("已收到回合，等待棋手判断", "turn received, deciding"):tr("已接入，正在等棋", "connected, waiting"));
    if(state.next!==side)return label+(agent.phase==="waiting"?tr("已连接，正在等棋", "connected, waiting"):tr("已连接", "connected"));
    if(agent.revision!==state.revision)return tr("第 "+(state.history.length+1)+" 手已轮到 "+side+"，等棋手接收","Waiting for "+side+" to receive move "+(state.history.length+1));
    if(agent.phase==="thinking")return label+tr("已接收，正在思考", "thinking");
    if(agent.phase==="retrying")return label+tr("遇到错误，正在重试", "retrying");
    return label+(agent.phase==="received"?tr("已收到这一回合", "turn received"):tr("正在等棋", "waiting"));
  }).join(" · ");
  if(line.textContent!==words)line.textContent=words;
}
function displayTime(ms) {
  const seconds=Math.ceil(Math.max(0,ms)/1000);
  return Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
}
function renderClock() {
  const clock=state?.clock,box=el("chess-clock");
  box.hidden=!clock;
  if(!clock)return;
  const now=clock.server_now_ms+(archived?0:performance.now()-clockReceivedAt);
  let note=state.status==="playing"?(state.referee?tr("等待裁判发出官方请求", "Waiting for the referee to request a move"):""):tr("本局用时已记录", "Time recorded");
  for(const side of ["X","O"]){
    const value=clockReading(clock,side,now),cell=el("clock-"+side),active=clock.side===side;
    cell.dataset.active=String(active&&!state.series.paused&&!clock.ready);
    cell.querySelector("strong").textContent=displayTime(value.main_ms||value.period_left_ms);
    cell.querySelector("small").textContent=clock.loss?.side===side?tr("超时", "Time expired"):value.main_ms?tr("主时", "Main time"):tr("读秒 · 余 "+value.periods+" 次","Byo-yomi · "+value.periods+" left");
    if(active)note=state.series.paused?tr("棋钟已暂停", "Clocks paused"):clock.ready?(state.referee?tr("授权两席后开始托管", "Authorize both seats to begin"):tr("双方就绪后开始计时", "Clocks start when both players are ready")):
      side+tr(" 方本手剩余 "," · time left this move ")+displayTime(value.move_left_ms);
  }
  el("clock-turn").textContent=note;
}
function render() {
  if (!state) return;
  const ended=state.status!=="playing";
  const titles={X_win:tr("X 方点亮十字", "X wins with a cross"),O_win:tr("O 方点亮十字", "O wins with a cross"),double_draw:tr("双方同亮，和局", "Draw · Both cross"),no_move_draw:tr("无着可走，和局", "Draw · No legal moves"),interrupted:tr("托管赛已中止", "Refereed match stopped")};
  el("map-title").textContent=room?(archived?tr("对局回看", "Game replay"):tr("共享星图", "Shared board")):el("scenario").selectedOptions[0].text;
  el("map-meta").textContent=room?tr("房间 ", "Room ")+room.slice(0,6):"11 × 11";
  const controlsSeat=mySeat&&(browserSeat||state.series?.players[participant]?.kind==="human");
  el("seat").textContent=room?(controlsSeat&&!archived?tr("你的座位 · ", "Your seat · ")+myColor():invitations&&!archived?tr("房主观战", "Host view"):tr("观战席", "Spectator")):tr("本地练习", "Local practice");
  if(room&&!state.clock)el("seat").textContent+=tr(" · 不限时", " · Untimed");
  el("round-time-rules").textContent=(state.clock?timedRules(state.clock.control):UNTIMED_RULES)[language];
  const ply=state.ply??state.history.length;
  el("hand").textContent=ended?tr("共 "+ply+" 手",ply+(ply===1?" move":" moves")):state.clock?.ready?tr("尚未开局", "Not started"):tr("第 "+(ply+1)+" 手","Move "+(ply+1));
  const last=state.history.at(-1);
  el("previous").hidden=!last;
  if (last) {
    const [own,gift]=last.split(">"), [ax,ay]=xy(own), [bx,by]=xy(gift);
    const pivot=coord((ax+bx)/2,(ay+by)/2);
    el("previous").textContent=tr("上一手 · ","Last move · ")+(ply%2?"X":"O")+tr(" 借 "+pivot+"，自留 "+own+"，送出 "+gift," used "+pivot+", kept "+own+", gave "+gift);
  }
  const loss=state.clock?.loss;
  el("turn").textContent=loss?tr(loss.side+" 方超时，"+state.status[0]+" 方胜",state.status[0]+" wins on time"):ended?titles[state.status]:state.clock?.ready?tr("等待棋手就绪", "Waiting for players"):state.next+tr(" 方行棋"," to move");
  el("turn").dataset.revision=String(state.revision);
  const awaitingClosing=browserSeat&&!archived&&state.result?.best_of_five?.complete&&!state.post_match&&
    ["human","invited"].includes(state.series.players[participant]?.kind);
  el("turn").dataset.aiEvent=ended?((state.series?.auto_next&&!archived||awaitingClosing)?"waiting":"game_over"):(room&&myTurn()?"your_turn":"waiting");
  let tip;
  if(state.status==="interrupted")tip=tr("本局不计胜负。裁判记录保留了最后一次请求或中止原因。", "This game does not count. The record includes the last request or the reason for stopping.");
  else if(loss)tip=loss.side+tr(" 方"," ")+(loss.reason==="move_cap"
    ?tr("本手达到 "+state.clock.control.move_cap_ms/60000+" 分钟上限。","reached the "+state.clock.control.move_cap_ms/60000+"-minute move limit.")
    :tr("已用完最后一次读秒。","ran out of byo-yomi periods."));
  else if (ended) tip=state.stars.length?state.stars.map(explainCross).join(" "):tr("当前一方没有可用的对称空格。", "The next player has no free pair of endpoints.");
  else if (state.series?.paused)tip=tr("对局已暂停，房主可点「继续对弈」。", "Match paused. The host can select Resume match.");
  else if (state.clock?.ready)tip=state.referee?tr("房主授权后，裁判将自动向两名登记模型取招。", "The referee will request moves from both models once the host authorizes them."):tr("请各自接入棋手席位。双方就绪后，X 方先行。", "Join both seats to start. X plays first.");
  else if (!myTurn()) tip=mySeat && !archived?tr("已交给当前棋手，星图会自动更新。", "Waiting for the other player. The board updates automatically."):tr("正在观看这盘对局。", "You’re watching this game.");
  else if (!room && scenario==="two" && !historyByScenario.two.length && !selected) tip=tr("X 有一步能留下两条胜路。试着为下一手造一个新的中点。", "X can create two winning threats. Try setting up a new midpoint for the next turn.");
  else if (!room && scenario==="one" && !historyByScenario.one.length && !preview) tip=tr("借 F6，在 F5 和 F7 之间选一端。换一端，赢家也会换。", "Borrow F6 and keep either F5 or F7. Swapping the ends changes who wins.");
  else if (preview) tip=tr("两端已预览。确认后提交，或点另一端调换归属。", "Check both stars. Select the other end to swap them or confirm your move.");
  else if (requestedOwn) tip=requestedOwn+tr(" 可借 "," can use ")+compatiblePivots(requestedOwn).join(tr("、",", "))+tr("。选中点后可预览两端。",". Choose a midpoint to preview both ends.");
  else if (selected) tip=tr("已借 "+selected+"。点一处带小圈的空格留给自己。","Using "+selected+" as the midpoint. Pick a marked cell for your star.");
  else tip=tr("点带亮圈的对手星借用中点，也可以直接点亮点选自己的落点。", "Choose a ringed opponent’s star as your midpoint, or select a highlighted cell for your own star.");
  el("instruction").textContent=tip;
  const closing=browserSeat&&!archived?state.post_match:null;
  el("post-match-prompt").hidden=!closing;
  el("post-match-prompt").textContent=closing?tr(POST_MATCH_PROMPT,POST_MATCH_PROMPT_EN):"";
  el("cross-rule").hidden=!!loss||state.status==="interrupted";
  const same=sameColor.find(star=>!state.stars.some(win=>win.player===star.player))||sameColor[0];
  el("cross-rule").textContent=ended
    ? same?tr("点 "+same.center+" 可查看 "+same.player+" 的同色十字。它的中心也是 "+same.player+"。","Select "+same.center+" to inspect the all-"+same.player+" cross. The center must be an opposing star."):tr("点十字的中心星可查看四端和距离。", "Select the center to inspect the four endpoints and their distance.")
    : tr("十字四端都是自己的星，离对手的中心星一样远。双方同时成形则和棋。", "Make an equal-armed cross around an opposing star. If both players form a cross, the game is drawn.");
  el("move-preview").hidden=!preview;
  if(preview){const [own,gift]=preview.split(">");el("move-preview").textContent=state.next+" "+own+tr("  ·  送 ","  ·  Give ")+(state.next==="X"?"O":"X")+" "+gift;}
  el("commit").disabled=!preview||!myTurn();
  el("coordinate").disabled=!myTurn(); el("move-form").querySelector("button").disabled=!myTurn();
  el("practice").hidden=!!room; el("bot").disabled=ended||pending;
  el("undo").disabled=!historyByScenario[scenario].length;
  el("restart").hidden=scenario==="opening"||!historyByScenario[scenario].length;
  el("invite-box").hidden=!room;
  el("invite-ai").hidden=el("invite-human").hidden=!(invitations&&mySeat);
  el("agent-guide").hidden=!room||!!state.referee;
  el("my-agent").hidden=!(room&&mySeat)||!!state.referee;
  if (room) el("agent-guide").href=localizedUrl("/agent/"+room);
  el("state-text").textContent=coordState();
  const result=state.previous_result,review=el("round-receipt");
  review.hidden=!result;
  if(result){
    el("round-result-title").textContent=tr("第 "+result.round+" 局 · ","Game "+result.round+" · ")+(result.winner
      ?tr("棋手 "+result.winner.seat_id+"（"+result.winner.seat+"）胜","Player "+result.winner.seat_id+" ("+result.winner.seat+") wins")
      :tr("和棋","Draw"));
    const details=[tr("比分 A ","Score A ")+result.score.A+" · B "+result.score.B+tr(" · 和 "," · Draws ")+result.score.draws];
    if(result.last)details.push(tr("最后一手 ", "Last move ")+result.last_seat+" "+result.last);
    for(const star of result.stars)details.push(star.player+tr(" 的中心 "," centered on ")+star.center+tr("，四端 ",", endpoints ")+star.arms.join(tr("、",", ")));
    if(result.reason==="timeout")details.push(tr("超时判负", "Lost on time"));
    if(result.reason==="simultaneous_crosses")details.push(tr("双方同手成十字", "Both players completed a cross"));
    if(result.reason==="no_legal_move")details.push(tr("无合法着法", "No legal move"));
    el("round-result-details").textContent=details.join(tr("。",". "));
    el("round-result-link").href=localizedUrl("/r/"+room+"?round="+result.round);
  }
  renderChoices();
  renderAgents();
  renderClock();
  matchUI?.render();
  paint();
}
async function request(path,options={}) {
  const response=await fetch(path,{cache:"no-store",...options});
  if (response.status===204) return null;
  const result=await response.json();
  if (!response.ok) {const error=Error(result.error||("HTTP "+response.status));error.status=response.status;throw error;}
  return result;
}
function update(next) {
  if (next.unchanged||state&&next.revision===state.revision) {
    if (state && next.revision===state.revision) {
      if(browserSeat&&next.post_match&&!state.post_match){state.post_match=next.post_match;render();}
      if(next.clock && (!state.clock || next.clock.server_now_ms>=state.clock.server_now_ms)){
        const changed=!!state.clock?.ready!==!!next.clock.ready;
        state.clock=next.clock;clockReceivedAt=performance.now();
        if(changed){resetSelection();render();armBrowserSeat();}
        else renderClock();
      }
      state.agents=next.agents;renderAgents();matchUI?.render();
    }
    return;
  }
  if (!state||next.revision>state.revision) { state=next;clockReceivedAt=performance.now();resetSelection();render();armBrowserSeat(); }
}
let browserWaiting=false, announcedRevision=-1, browserRetry=null;
function browserEventPending(){
  return state&&announcedRevision!==state.revision&&
    (state.status==="playing"||state.series?.auto_next||state.result?.best_of_five?.complete);
}
function armBrowserSeat() {
  if (!browserSeat || archived || browserWaiting || !browserEventPending()) return;
  clearTimeout(browserRetry);
  browserWaiting=true;
  let retryDelay=0;
  request("/api/rooms/"+room+"/wait?via=browser&wait_seconds=18&fair=model",{
    headers:{Authorization:"Bearer "+mySeat.key},signal:AbortSignal.timeout(33000)
  }).then(event=>{
    if(event.event==="waiting")return;
    if(event.revision<state.revision)return;
    update(event);
    if((event.event==="your_turn"||event.event==="game_over") && event.revision!==announcedRevision) {
      announcedRevision=event.revision;
      const options=new URLSearchParams(location.search);
      const detail=options.get("view")==="compact"?compactEvent(event,language):event;
      window.dispatchEvent(new CustomEvent("borrowed-stars:turn",{detail}));
    }
  }).catch(()=>{retryDelay=2500;}).finally(()=>{
    browserWaiting=false;
    if(browserEventPending())
      browserRetry=setTimeout(armBrowserSeat,retryDelay);
  });
}
let syncing=false,humanReadyTag="",humanReadyAt=0;
async function sync() {
  if (!room||syncing) return;
  syncing=true;
  try {
    const next=await request("/api/rooms/"+room+(archived?"/rounds/"+requestedRound:state?"?after="+state.revision+"&agents=1":""));
    if (next) update(next);
    const tag=state?.series?.epoch+"/"+state?.series?.control_version;
    if(!archived&&!browserSeat&&mySeat&&!state?.series.paused&&state?.series.players[participant]?.kind==="human"&&state.clock?.ready&&
      (tag!==humanReadyTag||performance.now()-humanReadyAt>=20000)){
      humanReadyTag=tag;humanReadyAt=performance.now();
      const ready=await request("/api/rooms/"+room+"/wait?via=human&wait_seconds=0",{
        headers:{Authorization:"Bearer "+mySeat.key},signal:AbortSignal.timeout(6000)});
      if(ready.event==="your_turn")update(ready);
    }
    el("sync").textContent=tr("已同步", "Synced");
    if(submission&&!pending&&Date.now()>=retrySubmissionAt)void finishSubmission();
  } catch (error) { el("sync").textContent=tr("正在重连", "Reconnecting…"); if(!state)say(error.message); }
  finally { syncing=false; }
}
async function play(move) {
  if (!myTurn()) return;
  if (!Object.values(state.legal).some(list=>list.includes(move))) {say(tr("这一步不在当前合法着法中。", "Choose a legal move for this position.")); return;}
  if (!room) {
    historyByScenario[scenario].push(move); state=localState();
    remember("practice",{scenario,history:historyByScenario});resetSelection();say("");render();return;
  }
  saveSubmission({revision:state.revision,move});await finishSubmission();
}
async function finishSubmission(){
  if(!submission||pending||!mySeat||archived)return;
  const fixed={...submission};
  const via=browserSeat?"browser":"human";
  pending=true;render();
  try {
    const next=await submitRecorded({
      submit:()=>request("/api/rooms/"+room+"/moves?via="+via,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+mySeat.key},
        body:JSON.stringify(fixed),signal:AbortSignal.timeout(12000)}),
      confirm:()=>request("/api/rooms/"+room+"/moves/receipt?via="+via+"&revision="+fixed.revision+"&move="+encodeURIComponent(fixed.move),
        {headers:{Authorization:"Bearer "+mySeat.key},signal:AbortSignal.timeout(6000)}),
      onStatus:status=>{if(status==="pending_confirmation")say(tr("连接中断，落子结果待确认。正在核对原版本。", "Connection lost. Checking whether the move was recorded."));}
    });
    saveSubmission(null);
    if(next.rows)update(next);else await sync();
    resetSelection();say(tr("已记录 "+fixed.move+"。","Recorded "+fixed.move+"."));el("sync").textContent=tr("已同步", "Synced");
  }catch(error){
    if(error.submission_status==="not_recorded"){saveSubmission(null);say(tr("这手未记录。","Move not recorded. ")+uiMessage(error.message));}
    else{retrySubmissionAt=Date.now()+5000;say(tr("落子结果待确认，正在自动重连。", "Reconnecting to confirm your move."));}
  }finally{pending=false;render();}
}
async function copy(text,message) {
  el("manual-copy").hidden=true;
  try { await navigator.clipboard.writeText(text); say(message); }
  catch { const box=el("manual-copy");box.hidden=false;box.value=text;box.focus();box.select();say(tr("内容已选中，可手动复制。", "The text is selected. Copy it manually.")); }
}
el("create").addEventListener("click",async()=>{
  el("create").disabled=true;
  try {
    await matchUI.createGame();
  } catch(error) {say(error.message);el("create").disabled=false;}
});
el("commit").addEventListener("click",()=>void play(preview));
el("pivot-choice").addEventListener("change",event=>pick(event.target.value));
el("own-choice").addEventListener("change",event=>pick(event.target.value));
el("move-form").addEventListener("submit",event=>{
  event.preventDefault();
  const raw=el("coordinate").value.trim().toUpperCase().replaceAll("＞",">").replaceAll("→",">");
  void play(raw);
});
el("scenario").addEventListener("change",()=>{
  scenario=el("scenario").value;state=localState();resetSelection();say("");render();remember("practice",{scenario,history:historyByScenario});
});
el("undo").addEventListener("click",()=>{
  historyByScenario[scenario].pop();state=localState();resetSelection();say("");render();remember("practice",{scenario,history:historyByScenario});
});
el("restart").addEventListener("click",()=>{
  void matchUI.restorePuzzle(()=>{historyByScenario[scenario].length=0;state=localState();resetSelection();say("");render();remember("practice",{scenario,history:historyByScenario});}).catch(error=>say(error.message));
});
el("bot").addEventListener("click",()=>{
  if(room||!myTurn())return;
  const move=practiceReply(state.rows.join(""),state.next==="X"?1:2);
  if(move)void play(move);
});
const otherInvite=()=>invitations[mySeat.side==="X"?"O":"X"];
function aiInvitation(board,agent) {
  return invitationForModel(board,agent,state?.series?.players,undefined,state?.series?.plan,language);
}
el("invite-human").addEventListener("click",()=>void copy(localizedUrl(otherInvite().board),tr("已复制对手座位链接。", "Opponent’s seat link copied.")));
el("invite-ai").addEventListener("click",()=>{
  const link=otherInvite();
  void copy(aiInvitation(link.board,link.agent),tr("已复制自动对弈邀请。", "AI invitation copied."));
});
el("spectate").addEventListener("click",()=>void copy(localizedUrl("/r/"+room),tr("已复制观战链接。", "Spectator link copied.")));
el("copy-state").addEventListener("click",()=>{
  renderClock();
  const rules=rulesForRound(!!state.clock,state.clock?.control);
  const parts=[tr(state.rules_zh??rules.rules_zh,state.rules??rules.rules),coordState()];
  if(state.clock){
    parts.push(el("clock-turn").textContent);
    if(state.clock.deadline_ms!=null)parts.push(tr("服务器截止时间 ", "Server deadline ")+new Date(state.clock.deadline_ms).toISOString());
  }
  if(room)parts.push(state.urls.state);
  void copy(parts.join("\n"),tr("已复制完整局面。", "Position copied."));
});
el("my-agent").addEventListener("click",()=>{
  const suffix="#"+mySeat.side+"."+mySeat.key;
  void copy(aiInvitation(state.urls.board+suffix,state.urls.instructions+suffix),tr("已复制本座位的自动对弈邀请。", "AI invitation for your seat copied."));
});
function resetPractice() {
  historyByScenario[scenario].length=0;historyByScenario.opening.length=0;scenario="opening";el("scenario").value=scenario;
  state=localState();resetSelection();render();remember("practice",{scenario,history:historyByScenario});
}
matchUI=connectMatch({room,mySeat,invitations,isAgent:browserSeat,archived,getState:()=>state,update,refresh:sync,resetPractice,say,
  storeInvites:data=>remember(data.room+"/invites",data.seats),
  copyInvite:async slot=>{
    const letter=slot==="A"?"X":"O",invite=invitations?.[letter];
    if(invite)return copy(aiInvitation(invite.board,invite.agent),tr("已复制棋手 "+slot+" 的邀请。","Copied the invitation for player "+slot+"."));
    if(mySeat?.side!==letter)throw Error(tr("本浏览器没有这个棋手的邀请。", "This player’s invitation is unavailable in this browser."));
    const fragment="#"+letter+"."+mySeat.key;
    return copy(aiInvitation(state.urls.board+fragment,state.urls.instructions+fragment),tr("已复制棋手 "+slot+" 的邀请。","Copied the invitation for player "+slot+"."));
  }
});
el("ai-entry").addEventListener("click",event=>{
  if(room){event.preventDefault();el("match-panel").scrollIntoView();}
  const editor=document.querySelector("#match-panel details");if(editor&&!editor.hidden)editor.open=true;
});
function renderLanguage() {
  const {main_ms,periods,period_ms,move_cap_ms}=TIME_CONTROL;
  el("match-clock-policy").textContent=tr(
    "新局双方就绪后开钟。每方主时 "+main_ms/60000+" 分钟，随后 "+periods+" 次 "+period_ms/1000+" 秒读秒。每手最多 "+move_cap_ms/60000+" 分钟，超时判负。",
    "Clocks start when both players are ready. Each gets "+main_ms/60000+" minutes plus "+periods+" × "+period_ms/1000+" seconds of byo-yomi. The limit per move is "+move_cap_ms/60000+" minutes."
  );
  el("sync").textContent=room?(state?tr("已同步","Synced"):tr("连接房间中","Connecting…")):tr("本地练习","Local practice");
  say("");
  boardFeedback("");
  el("manual-copy").hidden=true;
  for(const id of ["legacy-message","referee-create-status","referee-proof-status"])el(id).textContent="";
  document.querySelector('[data-series="status"]').textContent="";
  render();
}
installLanguage(renderLanguage);
renderLanguage();
createBoard();
if (room) {
  // A seat URL and its spectator URL can differ only in their fragment.
  window.addEventListener("hashchange",()=>{
    if((location.hash.match(seatFragment)?.[0]??null)!==(invitation?.[0]??null))location.reload();
  });
  el("sync").textContent=tr("连接房间中", "Connecting…");el("practice").hidden=true;
  await sync();await matchUI.readAccess().catch(error=>say(error.message));
  if(!archived){
    setInterval(renderClock,500);
    setInterval(()=>{
      const series=state?.series;
      const active=series && !series.paused && (series.auto_next || (state.status==="playing" && Object.values(series.players).some(p=>p.kind!=="human")));
      if(!document.hidden || browserSeat || active || mySeat&&state?.clock?.ready)void sync();
    },1000);
    document.addEventListener("visibilitychange",()=>{if(!document.hidden)void sync();});
  }
} else {
  const saved=recover("practice");
  if (saved && Object.hasOwn(SCENARIOS,saved.scenario)) {
    for (const key of Object.keys(SCENARIOS)) {
      const list=saved.history?.[key];
      if (!Array.isArray(list)||list.length>60) continue;
      let pos=startingPosition(key);
      for(const move of list){const next=applyNotation(pos.packed,pos.player,move);if(!next)break;historyByScenario[key].push(move);pos=next;}
    }
    scenario=saved.scenario;
  }
  el("scenario").value=scenario;state=localState();resetSelection();render();
}
