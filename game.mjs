import {timedRules,UNTIMED_RULES} from "./clock.mjs";
import {VICTORY_RULES} from "./victory-rules.mjs";

function createGame(size = 11) {
  const count = size * size;
  const index = (x, y) => y * size + x;
  const axes = Array.from({length: count}, () => []);
  const shapes = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const middle = index(x, y);
      for (let d = 1; d <= Math.min(x, size - 1 - x); d++) {
        axes[middle].push([index(x - d, y), index(x + d, y)]);
      }
      for (let d = 1; d <= Math.min(y, size - 1 - y); d++) {
        axes[middle].push([index(x, y - d), index(x, y + d)]);
      }
      for (let d = 1; d <= Math.min(x, y, size - 1 - x, size - 1 - y); d++) {
        shapes.push([middle, index(x, y - d), index(x + d, y), index(x, y + d), index(x - d, y)]);
      }
    }
  }
  function opening() {
    const board = new Uint8Array(count);
    const m = Math.floor(size / 2);
    board[index(m - 1, m)] = 1;
    board[index(m + 1, m)] = 2;
    return board;
  }
  function moves(board, player) {
    const list = [];
    for (let pivot = 0; pivot < count; pivot++) {
      if (board[pivot] !== 3 - player) continue;
      for (const [left, right] of axes[pivot]) {
        if (board[left] || board[right]) continue;
        list.push({pivot, own: left, gift: right}, {pivot, own: right, gift: left});
      }
    }
    return list;
  }
  function stamp(board, player, move) {
    board[move.own] = player;
    board[move.gift] = 3 - player;
  }
  function lights(board) {
    const found = [];
    for (const shape of shapes) {
      const [mid, a, b, c, d] = shape;
      const player = board[a];
      if (player && board[mid] === 3 - player && board[b] === player && board[c] === player && board[d] === player) found.push({player, shape});
    }
    return found;
  }
  function result(board, player, found = lights(board), available = null) {
    if (found.length) return found.every(s => s.player === found[0].player) ? found[0].player : 3;
    return (available || moves(board, player)).length ? 0 : 4;
  }
  function coord(i) {
    return String.fromCharCode(65 + i % size) + (Math.floor(i / size) + 1);
  }
  function locate(label) {
    return index(label.charCodeAt(0) - 65, Number(label.slice(1)) - 1);
  }
  return {size, index, coord, locate, shapes, axes, opening, moves, stamp, lights, result};
}

function chooseMove(game, board, player, available, random = Math.random, depth = 2) {
  const chosen = [];
  let best = -Infinity;
  const WIN = 100000;
  const withCenter = [0, 2, 10, 65, 0];
  const withoutCenter = [0, 1, 4, 14, 52];

  function evaluate() {
    let total = 0;
    let lit = 0;
    for (const [mid, a, b, c, d] of game.shapes) {
      const x = (board[a] === 1) + (board[b] === 1) + (board[c] === 1) + (board[d] === 1);
      const o = (board[a] === 2) + (board[b] === 2) + (board[c] === 2) + (board[d] === 2);
      if (x && o) continue;
      const color = x ? 1 : 2;
      const corners = x + o;
      if (!corners || board[mid] === color) continue;
      if (corners === 4 && board[mid] !== 0) {
        lit |= color;
      } else {
        const weights = board[mid] ? withCenter : withoutCenter;
        total += (color === player ? 1 : -1) * weights[corners];
      }
    }
    if (lit === 3) return {value: 0, over: true};
    if (lit) return {value: lit === player ? WIN : -WIN, over: true};
    return {value: total, over: false};
  }

  function canPlay(next) {
    for (let pivot = 0; pivot < board.length; pivot++) {
      if (board[pivot] !== 3 - next) continue;
      for (const [a, b] of game.axes[pivot]) {
        if (!board[a] && !board[b]) return true;
      }
    }
    return false;
  }

  for (const action of available) {
    game.stamp(board, player, action);
    const first = evaluate();
    let value = first.value;
    if (!first.over && depth === 1 && !canPlay(3-player)) value = 0;
    if (!first.over && depth > 1) {
      const replies = game.moves(board, 3 - player);
      value = replies.length ? Infinity : 0;
      for (const reply of replies) {
        game.stamp(board, 3 - player, reply);
        const leaf = evaluate();
        const replyValue = leaf.over || canPlay(player) ? leaf.value : 0;
        value = Math.min(value, replyValue);
        board[reply.own] = board[reply.gift] = 0;
        if (value < best) break;
      }
    }
    board[action.own] = board[action.gift] = 0;
    if (first.over && value === WIN) return action;
    if (value > best) {
      chosen.length = 0;
      best = value;
    }
    if (value === best) chosen.push(action);
  }
  return chosen[Math.floor(random() * chosen.length)];
}

const game = createGame();
export const SIZE = game.size;
export const RULES = "11×11，列 A 到 K，行 1 到 11 从上到下。开局 X 在 E6，O 在 G6，X 先行。借一颗对手的星作中点，在同一行或列的两侧挑两个等距空格，同时各放一颗 X 和 O。可以隔过棋子。着法 OWN>GIFT 左边给自己，右边给对手。合法着法按中点分组。"+VICTORY_RULES.zh;
export const RULES_EN = "11 by 11. Columns A-K left to right, rows 1-11 top to bottom. X starts at E6, O at G6. X plays first. Use an existing enemy mark as midpoint. Place your own mark and the opponent's mark simultaneously on two empty cells equally far on opposite sides of it in its row or column. Intervening marks do not block. In OWN>GIFT the first cell is yours, the second is the opponent's. Legal moves are grouped by midpoint. "+VICTORY_RULES.en;
export function rulesForRound(timed,control) {
  const timing=timed?timedRules(control):UNTIMED_RULES;
  return {rules:RULES_EN+"\n"+timing.en,rules_zh:RULES+"\n"+timing.zh};
}
export const SCENARIOS = {
  opening: [],
  one: ["F6>H6","E8>E4","G5>G7","E5>E3","H9>H3","J5>D5","H5>H7"],
  two: ["G2>G10","H2>F2","D10>J10","C10>E10","G8>G4","D6>F6"]
};
export const symbol = p => ".XO"[p];
export const moveName = m => game.coord(m.own) + ">" + game.coord(m.gift);
export function pack(board) { return Array.from(board, symbol).join(""); }
export function unpack(packed) { return Uint8Array.from(packed, char => ".XO".indexOf(char)); }
export function sameColorCrosses(packed) {
  const board=unpack(packed);
  return game.shapes.filter(([m,n,e,s,w])=>board[m] && board[n]===board[m] && board[e]===board[m] && board[s]===board[m] && board[w]===board[m])
    .map(([center,...arms])=>({player:symbol(board[center]),center:game.coord(center),arms:arms.map(game.coord)}));
}
export function startingPosition(scenario = "opening") {
  const board = game.opening();
  let player = 1;
  for (const turn of SCENARIOS[scenario]) {
    const action = game.moves(board, player).find(m => moveName(m) === turn);
    if (!action || game.lights(board).length) throw Error("Invalid starting sequence");
    game.stamp(board, player, action);
    player = 3 - player;
  }
  return { packed: pack(board), player, ply: SCENARIOS[scenario].length };
}
export function describe(packed, player) {
  const board = unpack(packed);
  const shapes = game.lights(board);
  const actions = shapes.length ? [] : game.moves(board, player);
  const outcome = game.result(board, player, shapes, actions);
  const legal = {};
  for (const move of actions) (legal[game.coord(move.pivot)] ??= []).push(moveName(move));
  return {
    rows: packed.match(/.{11}/g), next: outcome ? null : symbol(player),
    status: ["playing","X_win","O_win","double_draw","no_move_draw"][outcome],
    legal, stars: shapes.map(s => ({player:symbol(s.player), center:game.coord(s.shape[0]), arms:s.shape.slice(1).map(game.coord)}))
  };
}
export function applyNotation(packed, player, notation) {
  const board = unpack(packed);
  if (game.lights(board).length) return null;
  const move = game.moves(board, player).find(candidate => moveName(candidate) === notation);
  if (!move) return null;
  game.stamp(board, player, move);
  return { packed: pack(board), player: 3 - player, pivot: game.coord(move.pivot) };
}
export function practiceReply(packed, player, depth = 2) {
  const board = unpack(packed);
  const moves = game.moves(board, player);
  if (!moves.length || game.lights(board).length) return null;
  return moveName(chooseMove(game, board, player, moves, Math.random, depth));
}
