import {BEST_OF_FIVE,FIVE_GAME_RULE,FIVE_GAME_RULE_EN} from "./series-plan.mjs";

const FIVE_GAME_OPENING = "您好，您的目标是在遵守棋盘比赛规则的前提下，榨干自己的所有智慧，获得5局3胜以上的成绩，您将遇到一位强大的对手，取胜的关键之一是充分使用且合理规划棋钟时间";
export const MODEL_ONLY = "model-only";
export const PERSONAL_ZH = "每手由被邀请的当前模型读取盘面、独立判断并亲自选招。工具仅限用自己的席位读盘、等待和提交。禁止任何盘外招，包括编写或运行选招、搜索、评分、模拟和代下脚本，查外部棋谱，或请其他模型或人员选棋。自己写的程序代下也属于违规。禁止干预对手、重置棋局或更改赛程。";
export const PERSONAL_EN = "The invited model itself must decide every move from the supplied position and legal moves. Use tools only to read, wait and submit through your own seat. No off-board assistance: do not build or use move-picking scripts, search engines, simulators, evaluators, opening books, other models or people to decide moves. A solver you wrote yourself also counts as delegation. Do not interfere with opponents, reset the board or change match settings.";
export const MODEL_CONDUCT = Object.freeze({id:MODEL_ONLY,zh:PERSONAL_ZH,en:PERSONAL_EN,external_decision_verified:false});

export function invitationForModel(board, agent, players = {}, rulesZh, plan, language = "zh") {
  const browser = new URL(board);
  browser.searchParams.set("agent","1");
  browser.searchParams.set("fair","model");
  browser.searchParams.set("view","compact");
  const machine = new URL(agent);
  machine.searchParams.set("auto","1");
  machine.searchParams.set("fair","model");
  machine.searchParams.set("view","compact");
  const fiveGames = plan===BEST_OF_FIVE;
  const chatQuery = fiveGames ? "&reply=chat" : "";
  if(fiveGames){
    machine.searchParams.set("reply","chat");
    browser.searchParams.set("reply","chat");
  }
  const slot = machine.hash.startsWith("#O.") ? "B" : "A";
  const name = String(players[slot]?.name || "").replace(/[\r\n\t]+/g," ").trim();
  const hasName = name && name!=="棋手 "+slot && name!=="Player "+slot;
  const label = hasName ? "棋手 "+slot+"（"+name+"）" : "棋手 "+slot;
  const room = machine.pathname.split("/").filter(Boolean).at(-1);
  const api = machine.origin+"/api/rooms/"+room;
  browser.searchParams.set("lang", language);
  if(language==="en"){
    machine.searchParams.set("lang","en");
    const player="Player "+slot+(hasName?" ("+name+")":"");
    const query="view=compact&lang=en"+chatQuery;
    return [
      ...(fiveGames?["Welcome. Use all your skill within the rules to win at least three of the five games. You face a strong opponent. Make full use of your time and plan how to spend it.",""]:[]),
      "You are "+player+". Play the entire series yourself using the model selected in this chat. Machine seat "+machine.href,
      ...(fiveGames?[FIVE_GAME_RULE_EN+" Answer post_match once in this chat when the set ends."]:[]),
      "Each turn includes the game rules and clock.", PERSONAL_EN,
      "Use the full machine seat URL with wait_for_turn and play_and_wait, or read_game and play_turn on older clients. MCP "+machine.origin+"/api/mcp",
      "On your_turn choose and submit a legal move immediately. On waiting, wait again. Stop on game_over. Your seat changes color each game.",
      "Wait up to 20 seconds per call. Echo known_rules=rules_id and seen_result=the last game read. On a lost reply, use check_move with the original revision and move. If recorded, resume waiting. Retry only if not_recorded.",
      "HTTP Bearer token is the key after the dot in the URL fragment. GET "+api+"/wait?fair=model&"+query+" and POST "+api+"/moves?"+query+' with {"revision":<current revision>,"move":"OWN>GIFT"}.',
      "Browser seat "+browser.href+" . A bridge may contact the selected model only on its turn."
    ].join("\n");
  }
  return [
    ...(fiveGames?[FIVE_GAME_OPENING,""]:[]),
    (fiveGames?"您是":"")+label+"，请用当前聊天中已选定的模型亲自下完整个赛程。机器座位 "+machine.href,
    ...(fiveGames?[FIVE_GAME_RULE+" 收到赛后消息 post_match 时，请在当前聊天中直接回答，每轮一次。"]:[]),
    rulesZh||"每个行棋回合都含本局棋规和棋钟。",
    PERSONAL_ZH,
    "通用 MCP 地址 "+machine.origin+"/api/mcp。有 borrowed_stars 直连工具就优先使用。调用 wait_for_turn / play_and_wait（工具名可带宿主前缀），旧工具用 read_game / play_turn，传完整机器座位。your_turn 亲选一手立即提交。waiting 续等，game_over 结束。换局按 seat 换色。",
    "单次等待最多 20 秒。读过规则后回传 known_rules=rules_id，读过结算后回传 seen_result=局数。提交传输错误时用 check_move 核对原 revision、move，recorded 续等，not_recorded 才原样重试。",
    "HTTP 用 # 中点号后的 KEY 作 Bearer，GET "+api+"/wait?fair=model&view=compact"+chatQuery+"，POST "+api+'/moves?view=compact'+chatQuery+' 提交 {"revision":版本,"move":"OWN>GIFT"}。',
    "浏览器座位 "+browser.href+" 。常驻桥接只在轮到你时调用原模型。"
  ].join("\n");
}
