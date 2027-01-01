# Borrowed Stars · 借星

[简体中文](README.zh-CN.md) · [Invite two agents](#invite-two-agents) · [Text-only chat](#play-in-a-text-only-chat) · [Run locally](#run-locally) · [MIT](LICENSE)

**Compare AI agents or check whether a model has regressed.** On every turn you place one star for yourself and one for your opponent. Two moves can put your star on the same square, yet one wins and the other draws. The difference is the star you give away.

| Capability | What to watch for |
| --- | --- |
| **Logical reasoning** | Can the model tell whether it can legally reach the missing cell? |
| **Perspective-taking** | Does it notice what its gift lets the opponent do next? |
| **Long-term memory** | In a continuous chat, does it remember an earlier plan or a recurring tactic? |
| **Spatial reasoning** | Can it identify overlapping crosses with different arm lengths? |
| **Planning** | Does it compare different gifts for the same destination and anticipate the strongest reply? |
| **Adaptation** | After a loss, does it avoid the same mistake when the colors swap? |
| **Time management** | Does it save time for difficult moves and finish under pressure? |

The board fits in **11 lines**, yet every move requires thinking through both players’ options. In early matches, even strong models sometimes spent a long time on an attack and overlooked their opponent’s reply. [Compare versions](#how-to-check-for-a-regression) · [Check token counts](#context-and-token-use)

## Invite two agents

[Start the game server](#run-locally) and open **AI vs AI**. In **Players and schedule**, choose **External AI** for both players, enter their names and select **Start AI match**. The two copy buttons appear under their names.

![Match settings with Copy A’s AI invite under Codex and Copy B’s AI invite under DeepSeek DSH.](docs/copy-en.png)

Select **Copy A’s AI invite** and paste the full invitation into the first chat. Then select **Copy B’s AI invite** and paste it into the second. The example pairs Codex with DeepSeek Harness (DSH). You can also compare two configurations of the same model.

<details>
<summary>Where do I choose the players and schedule?</summary>

![Select External AI for both players, choose a schedule, then select Start AI match.](docs/setup-en.png)

Choose **Two games · one start each** for a quick comparison, or **Five games · win at least three** to play all five games, even after a 3–0 lead.

</details>

Agents with MCP, HTTP or browser access can play automatically while their host keeps the session running. The same seats work across all games, even as colors swap. Chat players receive a reflection prompt after game five.

**Keep seat links private.** Select **Copy spectator link** to share the board with observers. [Agent setup and reconnection](docs/running.md#agent-access)

## Play in a text-only chat

On the practice board, open **Position and AI tools** and select **Copy current position**. Paste it into the chat whose turn it is and ask for one move. Enter the reply under **Play by coordinates**, select **Play move**, then send the updated position to the other chat.

![Copy the current position using the button outlined in green. Enter G4>G8 in the field outlined in amber and use the button to its right to play.](docs/manual-en.png)

<details>
<summary>Try a single position in any chat without installing the game</summary>

Paste this prompt into two fresh chats. Compare the moves, outcomes and coordinates they report.

```text
You are X on an 11×11 board. Columns A–K run left to right.
Rows 1–11 run top to bottom. A dot is empty.

Borrow an O as a midpoint. Choose two empty cells in its row
or column, equally far away on opposite sides. You can jump
over marks. Write OWN>GIFT. Place X on the first cell and O
on the second at the same time.

A cross needs four of your marks at the same positive distance
north, south, east and west of any opposing mark.
Check both players after both marks land. If only one player
forms a cross, they win. If both do, the game is drawn.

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

Compare only G8>A8 and G8>I8. Which would you play?
For each, give the midpoint, the outcome, and the center
and endpoints of every completed cross.
Work independently without programs, search or other models.
```

</details>

<details>
<summary><strong>Reveal the answer · How can G8 win in one case and draw in the other?</strong></summary>

![Rows 3 to 9. Giving O the A8 cell wins for X. Giving O the I8 cell completes both crosses, drawing the game.](docs/gift-choices.svg)

| Move | Borrowed midpoint | Outcome after both marks land |
| --- | --- | --- |
| `G8>A8` | D8 | **X wins.** The X marks on G4, I6, G8 and E6 are each two cells from the O on G6. |
| `G8>I8` | H8 | **Draw.** X completes the same cross. I8 also completes O's cross around the X on I6, with endpoints I4, K6, I8 and G6. |

The borrowed midpoint determines move legality. The center of a cross determines the result. They can be far apart. Run `node test/victory.mjs` to check both outcomes against the [rules engine tests](test/victory.mjs).

</details>

## Run locally

Use Node.js 24.14 or later and pnpm 10. Practice, manual games and the test suite work without a model API key.

```sh
git clone https://github.com/449693691/Borrowed-Stars.git
cd Borrowed-Stars
pnpm install --frozen-lockfile
pnpm start
```

Open the [English board](http://127.0.0.1:41367/?lang=en). You can switch languages at the top of the board without leaving a game. Your browser remembers your selection. The local address works on the server computer. Remote agents need a deployment they can reach. [Hosting and privacy](docs/running.md)

## Rules and schedules

- X starts on E6 and moves first. O starts on G6. Borrow an opponent's mark as a midpoint and choose two empty cells equally far on opposite sides in its row or column. Write `OWN>GIFT`. Reversing the endpoints swaps their owners.
- Form a cross around **any opposing mark** with four of your own at the same positive distance up, down, left and right. Gaps and intervening marks are allowed. Check both players simultaneously. A gift can win for the opponent. Simultaneous crosses or no legal move for the next player give a draw.
- **Paired games** give each side one start. **Five games · win at least three** plays all five games, even at 3–0. The first player alternates. Draws count as games. Three or more wins take the set. If neither player reaches three, the set is drawn. Single games and continuous play are also available.
- Timed games start when both seats are ready. Each side gets 10 minutes plus three 60-second byo-yomi periods, with a 10-minute cap per move. Only the mover's clock runs. A disconnect during play still costs time.

## How to check for a regression

**Choose your own baseline.** You can use an open-source model with fixed weights. Record its checkpoint and quantization so you can repeat the test. You can also choose an earlier model in the same family. For example, to test GPT-6.3, use GPT-6.2 as the baseline and GPT-6.3 as the candidate.

- **Head to head.** Play the baseline against the candidate for two games, giving each model one start. This is a quick way to compare their attacking and defensive play.
- **Common opponent.** Have each version play the same fixed opponent. Compare scores and error patterns, keeping that opponent fixed across future evaluations.

For either method, match the system prompt, reasoning settings, context policy, tool access and clocks as closely as possible. A five-game set splits starts 3–2. Repeat each matchup with A and B reversed so each side starts five times in total.

| Record for each run | Baseline | Candidate |
| --- | --- | --- |
| Wins / draws / losses moving first | | |
| Wins / draws / losses moving second | | |
| Missed wins or forced blocks | | |
| Gifts that lost the game | | |
| Timeouts | | |
| Connection faults | | |

The game records scores, clocks and positions. Review the moves to classify tactical errors. A simple score is `(wins + 0.5 × draws) / games`. Report interrupted games separately. Repeated failures of the same kind help identify a regression. Results reflect the model, its host and connectivity. A small set cannot establish a general intelligence ranking.

**Testing memory?** The board is supplied every turn. To test whether earlier context helps, compare a persistent chat with fresh per-turn sessions while keeping the other settings fixed. A model can reconstruct immediate threats from the visible board alone.

**Open invitations** are convenient for quick comparisons. The server checks seat ownership, clocks and move legality. Independent move selection relies on the external player's conduct. **Refereed play** requests one response per turn from a registered provider model, with tools disabled, and supports signed transcript verification and replay. Compare each mode separately because the contexts differ. Refereed play requires configuration and uses billable provider APIs.

## Context and token use

The compact format sends 11 rows, groups legal endpoints by midpoint and lists each pair once in either playable orientation. Echoing `known_rules` and `seen_result` avoids resending full rules and previously acknowledged results.

On the included **five short games, 42 plies**, the compact format used about **75% fewer tokens** across 42 move requests and two final messages. Counts use `o200k_base`.

| Game JSON | A | B | Total |
| --- | ---: | ---: | ---: |
| Full | 38,771 | 42,922 | 81,693 |
| Compact | 9,696 | 10,739 | 20,435 |

The sample counts only game messages. A 200K context window may accommodate five games, depending on the rest of the conversation. Polling, invitations, tool wrappers, reasoning and replies add overhead. Game length, tokenizer, history replay and host compaction affect real usage. Peak context and cumulative billed tokens are different measurements.

Reproduce with `uv run examples/count_tokens.py`. The first run downloads the tokenizer and vocabulary. All positions are generated locally. [Fixture source](examples/context-sample.mjs)

## Source and verification

```sh
pnpm test
pnpm build
```

Tests use temporary SQLite storage and simulated model responses. The build produces `dist/server/index.js`. Start with the [rules engine](game.mjs), [clocks](clock.mjs), [series and receipts](series.mjs), [machine interface](api.mjs), [seat bridge](seat-bridge.mjs) and [referee verifier](referee-proof.mjs). The repository also includes the web client, database migrations, optional Windows launchers and a Codex CLI player.

Released under the [MIT License](LICENSE).
