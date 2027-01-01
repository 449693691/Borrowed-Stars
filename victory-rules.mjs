// Shared by full rules and compact AI turns so both describe the same adjudication.
export const VICTORY_RULES = {
  zh:"等长十字须以对手星为中心，可取任意一颗。向上、下、左、右各数相同格数（至少 1 格），四端都是己方星，中间可有空格或棋子。两星同落后立即检查双方。仅己方成形，己方胜。仅对手成形（包括你的 GIFT 补齐十字），对手胜。双方都成形则和棋。都未成形就换手，下一方无着也和棋。",
  en:"Any enemy center with four of your marks the same positive distance north, south, east and west forms a cross. Gaps and intervening marks are allowed. Check both sides immediately after OWN and GIFT land together. If only you have a cross, you win. If only your opponent has one, they win even if your GIFT completed it. If both do, draw. Otherwise pass the turn. No legal move for the next player is a draw."
};
