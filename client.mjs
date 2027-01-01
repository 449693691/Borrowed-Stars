import { SIZE, rulesForRound, SCENARIOS, startingPosition, describe, applyNotation, practiceReply, sameColorCrosses } from "./game.mjs";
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

function say(message) { el("notice").textContent = message; }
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
    if (!after) throw Error("练习走法无法重放");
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
  const shape=star.arms.join("、")+" 四端都是 "+star.player+"，离 "+star.center+" 各 "+radius+" 格。";
  return shape+(middle===star.player?"中心也是 "+middle+"，"+star.player+" 方的胜形需要对方作中心。":"中心是对方的 "+middle+"，符合胜形。");
}
function pick(tag) {
  if (!state) {boardFeedback("棋盘正在连接房间。");return;}
  if (state.status!=="playing") {
    const atPoint=[...state.stars,...sameColor].filter(star=>star.center===tag);
    inspected=atPoint.find(star=>sameColor.includes(star))||null;
    paint();
    boardFeedback(atPoint.length?atPoint.map(explainCross).join(" "):tag+" 没有完整的等臂十字。点中心星可查看四端。");
    return;
  }
  if (!myTurn()) {
    const message=pending?"正在提交这一手。":mySeat?"现在轮到 "+state.next+" 方。":"你正在观战，使用自己的座位链接即可落子。";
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
      boardFeedback(tag+" 目前没有可借的对称落点。请点亮点，或在「自己的落点」里选一格。");return;
    }
  } else {
    requestedOwn="";preview="";render();
    boardFeedback(tag+(piece===state.next?" 是你自己的星，借星要选对手的星。":" 的两端没有成对的空格。")+" 可点亮圈，或使用「借用中点」。");return;
  }
  render();
  if(preview) {
    const [own,gift]=preview.split(">");
    boardFeedback("借 "+selected+" · 自留 "+own+" · 送出 "+gift+"。确认后点「落下两颗星」。");
  } else if(requestedOwn) {
    boardFeedback("已选 "+requestedOwn+"。它可借多个中点，请点一个亮圈决定另一端。");
  } else {
    boardFeedback("已借 "+selected+"。请选择带亮圈的空格留给自己。");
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
  optionsIn(el("pivot-choice"),"选择中点（"+pivots.length+" 颗）",pivots.map(tag=>[tag,tag]),selected);
  const choices=new Map();
  const moves=selected?state.legal[selected]:Object.values(state.legal).flat();
  for(const move of moves) {
    const [own,gift]=move.split(">");
    choices.set(own,selected?own+" · 送 "+gift:own);
  }
  optionsIn(el("own-choice"),"选择空格",Array.from(choices),preview.split(">")[0]||requestedOwn);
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
    const info=[tag,actual==="."?"空格":actual];
    if (myTurn() && pivots.has(tag)) info.push("可借中点");
    if (myTurn() && options.has(tag)) info.push("可留给自己");
    if (tag===own) info.push("预选自己的星");
    if (tag===gift) info.push("预选送出的星");
    btn.setAttribute("aria-label",info.join("，"));
  }
}
function renderAgents() {
  const line=el("agent-status");
  line.hidden=!room||archived||!!state.referee||state.series?.paused||state.status!=="playing";
  if(line.hidden)return;
  if(state.clock?.ready){
    line.textContent=["A","B"].map(slot=>state.series.players[slot].name+"（"+state.series.colors[slot]+"）"+
      (state.clock.ready[slot]?"已就绪":"待接入")).join(" · ");
    return;
  }
  const sides=mySeat&&(browserSeat||state.series?.players[participant]?.kind==="human")?[myColor()==="X"?"O":"X"]:["X","O"];
  const words=sides.map(side=>{
    const entry=state.series?.players[state.series.colors.A===side?"A":"B"];
    if(entry && ["fast","search"].includes(entry.kind))return side+" 方 · "+entry.name+"（内置 AI）";
    if(entry?.kind==="api")return side+" 方 · "+entry.name+"（浏览器模型接口）";
    const agent=state.agents?.[side], label=side+" 方自动棋手";
    if(entry?.kind==="human"&&!agent)return side+" 方 · "+entry.name+"（手动行棋）";
    if(!agent)return label+"尚未连接";
    if(agent.phase==="offline")return label+"暂未更新连接状态";
    if(agent.phase.startsWith("browser_"))return side+" 方的 AI 网页"+(agent.phase==="browser_received"&&agent.revision===state.revision?"已收到回合，等待棋手判断":"已接入，正在等棋");
    if(state.next!==side)return label+(agent.phase==="waiting"?"已连接，正在等棋":"已连接");
    if(agent.revision!==state.revision)return "第 "+(state.history.length+1)+" 手已轮到 "+side+"，等棋手接收";
    if(agent.phase==="thinking")return label+"已接收，正在思考";
    if(agent.phase==="retrying")return label+"遇到错误，正在重试";
    return label+(agent.phase==="received"?"已收到这一回合":"正在等棋");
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
  let note=state.status==="playing"?(state.referee?"等待裁判发出官方请求":""):"本局用时已记录";
  for(const side of ["X","O"]){
    const value=clockReading(clock,side,now),cell=el("clock-"+side),active=clock.side===side;
    cell.dataset.active=String(active&&!state.series.paused&&!clock.ready);
    cell.querySelector("strong").textContent=displayTime(value.main_ms||value.period_left_ms);
    cell.querySelector("small").textContent=clock.loss?.side===side?"超时":value.main_ms?"主时":"读秒 · 余 "+value.periods+" 次";
    if(active)note=state.series.paused?"棋钟已暂停":clock.ready?(state.referee?"授权两席后开始托管":"双方就绪后开始计时"):
      side+" 方本手剩余 "+displayTime(value.move_left_ms);
  }
  el("clock-turn").textContent=note;
}
function render() {
  if (!state) return;
  const ended=state.status!=="playing";
  const titles={X_win:"X 方点亮十字",O_win:"O 方点亮十字",double_draw:"双方同亮，和局",no_move_draw:"无着可走，和局",interrupted:"托管赛已中止"};
  el("map-title").textContent=room?(archived?"对局回看":"共享星图"):el("scenario").selectedOptions[0].text;
  el("map-meta").textContent=room?"房间 "+room.slice(0,6):"11 × 11";
  const controlsSeat=mySeat&&(browserSeat||state.series?.players[participant]?.kind==="human");
  el("seat").textContent=room?(controlsSeat&&!archived?"你的座位 · "+myColor():invitations&&!archived?"房主观战":"观战席"):"本地练习";
  if(room&&!state.clock)el("seat").textContent+=" · 不限时";
  el("round-time-rules").textContent=state.clock?timedRules(state.clock.control).zh:UNTIMED_RULES.zh;
  const ply=state.ply??state.history.length;
  el("hand").textContent=ended?"共 "+ply+" 手":state.clock?.ready?"尚未开局":"第 "+(ply+1)+" 手";
  const last=state.history.at(-1);
  el("previous").hidden=!last;
  if (last) {
    const [own,gift]=last.split(">"), [ax,ay]=xy(own), [bx,by]=xy(gift);
    const pivot=coord((ax+bx)/2,(ay+by)/2);
    el("previous").textContent="上一手 · "+(ply%2?"X":"O")+" 借 "+pivot+"，自留 "+own+"，送出 "+gift;
  }
  const loss=state.clock?.loss;
  el("turn").textContent=loss?loss.side+" 方超时，"+state.status[0]+" 方胜":ended?titles[state.status]:state.clock?.ready?"等待棋手就绪":state.next+" 方行棋";
  el("turn").dataset.revision=String(state.revision);
  const awaitingClosing=browserSeat&&!archived&&state.result?.best_of_five?.complete&&!state.post_match&&
    ["human","invited"].includes(state.series.players[participant]?.kind);
  el("turn").dataset.aiEvent=ended?((state.series?.auto_next&&!archived||awaitingClosing)?"waiting":"game_over"):(room&&myTurn()?"your_turn":"waiting");
  let tip;
  if(state.status==="interrupted")tip="本局不计胜负。裁判记录保留了最后一次请求或中止原因。";
  else if(loss)tip=loss.side+" 方"+(loss.reason==="move_cap"?"本手达到 "+state.clock.control.move_cap_ms/60000+" 分钟上限。":"已用完最后一次读秒。");
  else if (ended) tip=state.stars.length?state.stars.map(explainCross).join(" "):"当前一方没有可用的对称空格。";
  else if (state.series?.paused)tip="对局已暂停，房主可点「继续对弈」。";
  else if (state.clock?.ready)tip=state.referee?"房主授权后，裁判将自动向两名登记模型取招。":"请各自接入棋手席位。双方就绪后，X 方先行。";
  else if (!myTurn()) tip=mySeat && !archived?"已交给当前棋手，星图会自动更新。":"正在观看这盘对局。";
  else if (!room && scenario==="two" && !historyByScenario.two.length && !selected) tip="X 有一步能留下两条胜路。试着为下一手造一个新的中点。";
  else if (!room && scenario==="one" && !historyByScenario.one.length && !preview) tip="借 F6，在 F5 和 F7 之间选一端。换一端，赢家也会换。";
  else if (preview) tip="两端已预览。确认后提交，或点另一端调换归属。";
  else if (requestedOwn) tip=requestedOwn+" 可借 "+compatiblePivots(requestedOwn).join("、")+"。选中点后可预览两端。";
  else if (selected) tip="已借 "+selected+"。点一处带小圈的空格留给自己。";
  else tip="点带亮圈的对手星借用中点，也可以直接点亮点选自己的落点。";
  el("instruction").textContent=tip;
  const closing=browserSeat&&!archived?state.post_match:null;
  el("post-match-prompt").hidden=!closing;
  el("post-match-prompt").textContent=closing?.prompt??"";
  el("cross-rule").hidden=!!loss||state.status==="interrupted";
  const same=sameColor.find(star=>!state.stars.some(win=>win.player===star.player))||sameColor[0];
  el("cross-rule").textContent=ended
    ? same?"点 "+same.center+" 可查看 "+same.player+" 的同色十字。它的中心也是 "+same.player+"。":"点十字的中心星可查看四端和距离。"
    : "十字四端都是自己的星，离对手的中心星一样远。双方同时成形则和棋。";
  el("move-preview").hidden=!preview;
  if(preview){const [own,gift]=preview.split(">");el("move-preview").textContent=state.next+" "+own+"  ·  送 "+(state.next==="X"?"O":"X")+" "+gift;}
  el("commit").disabled=!preview||!myTurn();
  el("coordinate").disabled=!myTurn(); el("move-form").querySelector("button").disabled=!myTurn();
  el("practice").hidden=!!room; el("bot").disabled=ended||pending;
  el("undo").disabled=!historyByScenario[scenario].length;
  el("restart").hidden=scenario==="opening"||!historyByScenario[scenario].length;
  el("invite-box").hidden=!room;
  el("invite-ai").hidden=el("invite-human").hidden=!(invitations&&mySeat);
  el("agent-guide").hidden=!room||!!state.referee;
  el("my-agent").hidden=!(room&&mySeat)||!!state.referee;
  if (room) el("agent-guide").href=location.origin+"/agent/"+room;
  el("state-text").textContent=coordState();
  const result=state.previous_result,review=el("round-receipt");
  review.hidden=!result;
  if(result){
    el("round-result-title").textContent="第 "+result.round+" 局 · "+(result.winner?"棋手 "+result.winner.seat_id+"（"+result.winner.seat+"）胜":"和棋");
    const details=["比分 A "+result.score.A+" · B "+result.score.B+" · 和 "+result.score.draws];
    if(result.last)details.push("最后一手 "+result.last_seat+" "+result.last);
    for(const star of result.stars)details.push(star.player+" 的中心 "+star.center+"，四端 "+star.arms.join("、"));
    if(result.reason==="timeout")details.push("超时判负");
    if(result.reason==="simultaneous_crosses")details.push("双方同手成十字");
    if(result.reason==="no_legal_move")details.push("无合法着法");
    el("round-result-details").textContent=details.join("。");
    el("round-result-link").href="/r/"+room+"?round="+result.round;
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
      const detail=options.get("view")==="compact"?compactEvent(event,options.get("lang")==="en"?"en":"zh"):event;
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
    el("sync").textContent="已同步";
    if(submission&&!pending&&Date.now()>=retrySubmissionAt)void finishSubmission();
  } catch (error) { el("sync").textContent="正在重连"; if(!state)say(error.message); }
  finally { syncing=false; }
}
async function play(move) {
  if (!myTurn()) return;
  if (!Object.values(state.legal).some(list=>list.includes(move))) {say("这一步不在当前合法着法中。"); return;}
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
      onStatus:status=>{if(status==="pending_confirmation")say("连接中断，落子结果待确认。正在核对原版本。");}
    });
    saveSubmission(null);
    if(next.rows)update(next);else await sync();
    resetSelection();say("已记录 "+fixed.move+"。");el("sync").textContent="已同步";
  }catch(error){
    if(error.submission_status==="not_recorded"){saveSubmission(null);say("这手未记录。"+error.message);}
    else{retrySubmissionAt=Date.now()+5000;say("落子结果待确认，正在自动重连。");}
  }finally{pending=false;render();}
}
async function copy(text,message) {
  el("manual-copy").hidden=true;
  try { await navigator.clipboard.writeText(text); say(message); }
  catch { const box=el("manual-copy");box.hidden=false;box.value=text;box.focus();box.select();say("内容已选中，可手动复制。"); }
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
  return invitationForModel(board,agent,state?.series?.players,undefined,state?.series?.plan);
}
el("invite-human").addEventListener("click",()=>void copy(otherInvite().board,"已复制对手座位链接。"));
el("invite-ai").addEventListener("click",()=>{
  const link=otherInvite();
  void copy(aiInvitation(link.board,link.agent),"已复制自动对弈邀请。");
});
el("spectate").addEventListener("click",()=>void copy(location.origin+"/r/"+room,"已复制观战链接。"));
el("copy-state").addEventListener("click",()=>{
  renderClock();
  const parts=[state.rules_zh??rulesForRound(!!state.clock,state.clock?.control).rules_zh,coordState()];
  if(state.clock){
    parts.push(el("clock-turn").textContent);
    if(state.clock.deadline_ms!=null)parts.push("服务器截止时间 "+new Date(state.clock.deadline_ms).toISOString());
  }
  if(room)parts.push(state.urls.state);
  void copy(parts.join("\n"),"已复制完整局面。");
});
el("my-agent").addEventListener("click",()=>{
  const suffix="#"+mySeat.side+"."+mySeat.key;
  void copy(aiInvitation(state.urls.board+suffix,state.urls.instructions+suffix),"已复制本座位的自动对弈邀请。");
});
function resetPractice() {
  historyByScenario[scenario].length=0;historyByScenario.opening.length=0;scenario="opening";el("scenario").value=scenario;
  state=localState();resetSelection();render();remember("practice",{scenario,history:historyByScenario});
}
matchUI=connectMatch({room,mySeat,invitations,isAgent:browserSeat,archived,getState:()=>state,update,refresh:sync,resetPractice,say,
  storeInvites:data=>remember(data.room+"/invites",data.seats),
  copyInvite:async slot=>{
    const letter=slot==="A"?"X":"O",invite=invitations?.[letter];
    if(invite)return copy(aiInvitation(invite.board,invite.agent),"已复制棋手 "+slot+" 的邀请。");
    if(mySeat?.side!==letter)throw Error("本浏览器没有这个棋手的邀请。");
    const fragment="#"+letter+"."+mySeat.key;
    return copy(aiInvitation(state.urls.board+fragment,state.urls.instructions+fragment),"已复制棋手 "+slot+" 的邀请。");
  }
});
el("ai-entry").addEventListener("click",event=>{
  if(room){event.preventDefault();el("match-panel").scrollIntoView();}
  const editor=document.querySelector("#match-panel details");if(editor&&!editor.hidden)editor.open=true;
});
el("match-clock-policy").textContent="新局双方就绪后开钟。每方主时 "+TIME_CONTROL.main_ms/60000+" 分钟，随后 "+TIME_CONTROL.periods+" 次 "+TIME_CONTROL.period_ms/1000+" 秒读秒。每手最多 "+TIME_CONTROL.move_cap_ms/60000+" 分钟，超时判负。";
createBoard();
if (room) {
  // A seat URL and its spectator URL can differ only in their fragment.
  window.addEventListener("hashchange",()=>{
    if((location.hash.match(seatFragment)?.[0]??null)!==(invitation?.[0]??null))location.reload();
  });
  el("sync").textContent="连接房间中";el("practice").hidden=true;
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
