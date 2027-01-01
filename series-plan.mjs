export const BEST_OF_FIVE = "best_of_five";
export const FIVE_GAME_RULE = "五局必须下满，每局交换先手。五局结束后，赢三局或以上的一方获胜。和棋占一局，双方都未达三胜则本轮和局。";
export const FIVE_GAME_RULE_EN = "Play all five games, alternating the first player, even after three wins. Draws count as games. After game five, a player with at least three wins takes the set. Otherwise the set is drawn.";
export const POST_MATCH_PROMPT_EN = "The match is over. Please share what you most want to say about it, in your own words.";
export const POST_MATCH_PROMPT = "比赛已结束，请参赛选手发表赛后最想说的真实感言";

const limits = new Map([["single", 1], ["pair", 2], [BEST_OF_FIVE, 5], ["continuous", -1]]);
export const roundLimit = plan => limits.get(plan) ?? 0;

export function fiveGameStanding(game, score) {
  const complete = score.A + score.B + score.draws === roundLimit(BEST_OF_FIVE);
  const winner = complete ? (score.A >= 3 ? "A" : score.B >= 3 ? "B" : null) : null;
  return {game, score, complete, winner};
}
