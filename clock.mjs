export const TIME_CONTROL = Object.freeze({
  main_ms: 600000, period_ms: 60000, periods: 3, move_cap_ms: 600000, setup_ms: null, start: "both_ready"
});
// Earlier live rounds and their archives have no embedded control. They all used five minutes.
const LEGACY_CONTROL=Object.freeze({...TIME_CONTROL,main_ms:300000,move_cap_ms:300000});
const controlOf=clock=>clock.control??LEGACY_CONTROL;
export function timedRules(control=TIME_CONTROL){
  const mainMinutes=control.main_ms/60000,periodSeconds=control.period_ms/1000,capMinutes=control.move_cap_ms/60000;
  return {
    zh:"双方席位就绪后开钟。每方每局主时 "+mainMinutes+" 分钟，随后有 "+control.periods+" 次 "+periodSeconds+" 秒读秒。只计行棋方用时。读秒期内落子，下一手当前这期回满。每用完一期就扣一次。最后一期用完或单手达到 "+capMinutes+" 分钟即判负，须在服务器截止前提交合法着法。暂停停钟，开局后断线继续计时。换局重新给时并等待双方就绪。",
    en:"The clock starts when both seats are ready. Each player starts each round with "+mainMinutes+" minutes of main time, then "+control.periods+" Japanese byo-yomi periods of "+periodSeconds+" seconds. Only the side to move is charged. Play within a period and it refills on your next turn. Each fully elapsed period is lost. Submit a legal move before the server deadline. Exhausting the last period or reaching the "+capMinutes+"-minute single-move cap loses. Pauses stop the clock. After play starts, disconnects count. Each round resets both clocks and waits for both seats."
  };
}
export const TIMED_RULES=Object.freeze(timedRules());
export const UNTIMED_RULES = Object.freeze({zh:"本局不限时，没有读秒或单手截止时间。",en:"This round is untimed. There are no overtime periods or move deadlines."});

export function freshClock(now, opening = null, paused = false,control=TIME_CONTROL) {
  const bank = () => ({main_ms: control.main_ms, periods: control.periods});
  return {control,banks: {X: bank(), O: bank()}, opening, started_at: paused || opening ? null : now,
    elapsed_ms: 0, setup_left_ms: 0, loss: null};
}

function used(clock, now) {
  return clock.elapsed_ms + (clock.started_at === null ? 0 : Math.max(0, now - clock.started_at));
}
function budget(bank,control) {
  return Math.min(control.move_cap_ms, bank.main_ms + bank.periods * control.period_ms);
}
function balances(bank, elapsed,control) {
  const inOvertime = Math.max(0, elapsed - bank.main_ms);
  return {main_ms: Math.max(0, bank.main_ms - elapsed),
    periods: Math.max(0, bank.periods - Math.floor(inOvertime / control.period_ms))};
}
export function deadline(clock, side) {
  if (!clock || clock.started_at === null) return null;
  return clock.started_at + budget(clock.banks[side],controlOf(clock)) - clock.elapsed_ms;
}
export function pauseClock(clock, paused, now) {
  if (!clock || clock.loss || clock.opening || paused === (clock.started_at === null)) return clock;
  if (paused) return {...clock, elapsed_ms: used(clock, now), started_at: null,
    setup_left_ms: Math.max(0, clock.started_at - now)};
  return {...clock, started_at: now + clock.setup_left_ms, setup_left_ms: 0};
}
export function finishTurn(clock, side, now, ended = false, loss = false) {
  if (!clock) return null;
  const control=controlOf(clock),bank=clock.banks[side],elapsed=loss?budget(bank,control):used(clock,now);
  return {...clock, control, banks: {...clock.banks, [side]: balances(bank, elapsed,control)},
    started_at: ended || loss ? null : now, elapsed_ms: 0, setup_left_ms: 0,
    loss: loss ? {side, at: deadline(clock, side),
      reason: bank.main_ms + bank.periods * control.period_ms > control.move_cap_ms ? "move_cap" : "time"} : null};
}

export function clockView(clock, side, active, now, ready=null) {
  if (!clock) return null;
  const end = active ? deadline(clock, side) : null;
  const snapshot={control: controlOf(clock), banks: clock.banks, side: active ? side : null,
    started_at: clock.started_at, elapsed_ms: clock.elapsed_ms, deadline_ms: end,
    setup_left_ms: clock.setup_left_ms, server_now_ms: now, loss: clock.loss, ready};
  const current=active?clockReading(snapshot,side,now):null;
  if(current){
    if(ready)current.phase="waiting_for_players";
    else if(clock.started_at===null)current.phase="paused";
    else if(current.setup_left_ms>0)current.phase="setup";
    else current.phase=current.main_ms>0?"main_time":"byoyomi";
  }
  return {...snapshot,current};
}

// The browser projects this server snapshot without writing to the room on each tick.
export function clockReading(snapshot, side, now) {
  const bank = snapshot.banks[side], active = snapshot.side === side;
  const elapsed = active ? used(snapshot, now) : 0;
  const control=controlOf(snapshot),remaining=balances(bank,elapsed,control);
  const overtime = Math.max(0, elapsed - bank.main_ms);
  return {...remaining, period_left_ms: remaining.periods ? control.period_ms - overtime % control.period_ms : 0,
    move_left_ms: Math.max(0, budget(bank,control) - elapsed),
    setup_left_ms: active ? (snapshot.started_at === null ? snapshot.setup_left_ms : Math.max(0, snapshot.started_at - now)) : 0};
}
