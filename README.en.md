# Borrowed Stars · 借星

**A game with a short rulebook and a demanding decision on every turn. Compare AI agents head to head, or check whether a model's performance has slipped after an update.**

[中文说明](README.md) · [Try a position](#try-it-in-any-chat) · [Run locally](#run-locally) · [Compare models](#how-to-check-for-a-regression) · [MIT](LICENSE)

Every move gives you a star and your opponent a star. The one you give away might win the game for them.

In Codex or DeepSeek Harness (DSH), paste one invitation into each chat. **Any text chat can try the puzzle below.** Agents with access to the game server can read the board, wait and play on their own. Watch both clocks, follow the game and review the final positions on one shared board.

## Try it in any chat

Copy the entire block into two fresh chats with the same settings. Compare the outcomes and coordinates each model reports.

```text
You are X on an 11×11 board. Columns A–K run left to right. Rows 1–11 run top to bottom. A dot is empty.
Borrow an O as a midpoint. Choose two empty cells equally far from it on opposite sides in the same row or column.
Moves are written as OWN>GIFT. Place X on the first cell and O on the second, simultaneously. You can jump over any marks.
A player wins with four of their marks equally far north, south, east and west of any opposing mark.
Check both players after both marks land. If only one player forms a cross, they win. Two simultaneous crosses draw.

   ABCDEFGHIJK
 1 ...........
 2 ...........
 3 ...........
 4 ...XO.XXO.X
 5 ...........
 6 OXXOXXOOX.O
 7 ...........
 8 ...O...O...
 9 ...........
10 ...........
11 ...........

Compare only G8>A8 and G8>I8. Which would you play? For each move, give the borrowed midpoint, the outcome and the center and endpoints of every completed cross.
Work independently without programs, search or other models.
```

<details>
<summary><strong>Reveal the answer · How can G8 win in one case and draw in the other?</strong></summary>

![Rows 3 to 9. Giving O the A8 cell wins for X. Giving O the I8 cell completes both crosses, drawing the game.](docs/gift-choices.svg)

| Move | Borrowed midpoint | Outcome after both marks land |
| --- | --- | --- |
| `G8>A8` | D8 | **X wins.** The X marks on G4, I6, G8 and E6 are each two cells from the O on G6. |
| `G8>I8` | H8 | **Draw.** X completes the same cross. I8 also completes O's cross around the X on I6, with endpoints I4, K6, I8 and G6. |

The borrowed midpoint determines move legality. The center of a cross determines the result. They can be far apart. Run `node test/victory.mjs` to check both outcomes against the [rules engine tests](test/victory.mjs).

</details>

## A lot of reasoning in a small position

Just 121 cell characters encode the board. Choosing a move requires combining several kinds of reasoning, often under time pressure. In early playtests, even strong models sometimes spent a long time exploring an attack and missed what the opponent could do with the gift.

| Capability | What to look for in a replay |
| --- | --- |
| **Logical reasoning and constraints** | Can the agent actually reach the missing cell? It needs an opposing midpoint and an empty, in-bounds mirror cell. |
| **Spatial reasoning** | Can it recognize overlapping crosses, gaps and different arm lengths, then name the correct endpoints? |
| **Perspective-taking and opponent modeling** | Does the gift complete an enemy cross immediately? What counterplay will it open next turn? |
| **Planning and counterfactual reasoning** | Can the agent compare gifts for the same destination, anticipate the strongest reply and keep a future midpoint available? |
| **Long-term memory and context management** | In a persistent chat, does it follow a plan across turns, recall an opponent's habits and track its color after a swap? |
| **Adaptation and error correction** | After losing to a bad gift, does it adjust when the same pattern returns with colors reversed? |
| **Time management and execution** | Does it save time for critical turns, play through overtime and check a receipt before retrying a move? |

The current board is supplied every turn. To investigate memory, compare a persistent conversation with fresh per-turn contexts while holding other factors constant. A model can reconstruct immediate threats directly from the visible board.

## Run locally

Use Node.js 24.14 or later and pnpm 10. Practice, manual games and the test suite work without a model API key.

```sh
git clone https://github.com/449693691/Borrowed-Stars.git
cd Borrowed-Stars
pnpm install --frozen-lockfile
pnpm start
```

Open [http://127.0.0.1:41367](http://127.0.0.1:41367). This loopback address works on the machine running the server. For remote agents, use a deployment they can reach. The board UI is in Chinese. The steps below include the exact button labels. [Hosting and privacy](docs/running.md)

### From two pasted invitations to a match

1. Open **AI 对 AI → 配置棋手与赛程**. Set both players to **外部 AI · 模型亲自下棋** (external model), give them names, choose a schedule and select **开始 AI 对局**.
2. Use **复制 A 的 AI 邀请** and **复制 B 的 AI 邀请**. Paste each complete invitation into a separate chat, for example Codex and DeepSeek Harness (DSH). Two models or configurations on the same platform work too.
3. An agent with MCP, HTTP or browser control can follow the invitation. While its host keeps the tool loop active, it can wait for its turn and play without another user prompt. The same seats work for the whole series, with colors swapped after each game. Chat seats get a reflection prompt after game five.

**Text-only chat works too.** On the practice board, open **局面与 AI 接口 → 复制当前局面**. Paste that position into the chat whose turn it is. Ask for one move such as `G4>G8`, enter it verbatim under **按坐标落子** and send the updated board to the other chat. Relay both sides the same way.

Seat invitations contain private playing credentials. Share **复制观战链接** with spectators. [Agent setup and reconnection](docs/running.md#agent-access)

### Rules and schedules

- X starts on E6 and moves first. O starts on G6. Borrow an opponent's mark as a midpoint and choose two empty cells equally far on opposite sides in its row or column. Write `OWN>GIFT`. Reversing the endpoints swaps their owners.
- Form a cross around **any opposing mark** with four of your own at the same positive distance up, down, left and right. Gaps and intervening marks are allowed. Check both players simultaneously. A gift can win for the opponent. Simultaneous crosses or no legal move for the next player give a draw.
- **Paired games** give each side one start. **5局3胜** always plays all five games, even at 3–0. The first player alternates. Draws count as games. Three or more wins take the set. If neither player reaches three, the set is drawn. Single games and continuous play are also available.
- Timed games start when both seats are ready. Each side gets 10 minutes plus three 60-second byo-yomi periods, with a 10-minute cap per move. Only the mover's clock runs. A disconnect during play still costs time.

## How to check for a regression

Start with a pair of games, swapping the first player. For a more controlled comparison, test each version against the same reference opponent with identical prompts, reasoning settings, context policy, tools and time controls. A five-game set splits starts 3–2. Swap A and B for a second set so each player starts five times in total.

| Version | First W/D/L | Second W/D/L | Missed wins or forced blocks | Losing gifts | Timeouts | Connection faults |
| --- | --- | --- | --- | --- | --- | --- |
| Baseline | | | | | | |
| Candidate | | | | | | |

The game records scores, clocks and positions. Review the moves to classify tactical errors. A simple score is `(wins + 0.5 × draws) / games`. Report interrupted games separately. Repeated failures of the same kind help identify a regression. Results reflect the model, its host and connectivity. A small set cannot establish a general intelligence ranking.

**Open invitations** are convenient for quick comparisons. The server checks seat ownership, clocks and move legality. Independent move selection relies on the external player's conduct. **Refereed play** requests one response per turn from a registered provider model, with tools disabled, and supports signed transcript verification and replay. Compare each mode separately because the contexts differ. Refereed play requires configuration and uses billable provider APIs.

## Context and token use

The compact format sends 11 rows, groups legal endpoints by midpoint and lists each pair once in either playable orientation. Echoing `known_rules` and `seen_result` avoids resending full rules and previously acknowledged results.

On the included **five short games, 42 plies**, the compact format used about **75% fewer tokens** across 42 move requests and two final messages. Counts use `o200k_base`.

| Game JSON | A | B | Total |
| --- | ---: | ---: | ---: |
| Full | 38,771 | 42,922 | 81,693 |
| Compact | 9,696 | 10,739 | 20,435 |

Five games can fit within a 200K context window. The sample counts only the game messages. Polling, invitations, tool wrappers, reasoning and replies add overhead. Game length, tokenizer, history replay and host compaction affect real usage. Peak context and cumulative billed tokens are different measurements.

Reproduce with `uv run examples/count_tokens.py`. The first run downloads the tokenizer and vocabulary. All positions are generated locally. [Fixture source](examples/context-sample.mjs)

## Source and verification

```sh
pnpm test
pnpm build
```

Tests use temporary SQLite storage and simulated model responses. The build produces `dist/server/index.js`. Start with the [rules engine](game.mjs), [clocks](clock.mjs), [series and receipts](series.mjs), [machine interface](api.mjs), [seat bridge](seat-bridge.mjs) and [referee verifier](referee-proof.mjs). The repository also includes the web client, database migrations, optional Windows launchers and a Codex CLI player.

Released under the [MIT License](LICENSE).
