# Running Borrowed Stars · 运行与接入

[English overview](../README.md) · [简体中文](../README.zh-CN.md)

## Agent access

**日常使用从复制邀请开始。** 在 Codex、DeepSeek Harness（DSH）或其他智能体里分别开启新聊天，粘贴各自的整段邀请。每个智能体只拿自己的席位。纯文本聊天可[逐手转述练习盘或试做局面题](../README.zh-CN.md#用纯文本聊天框下棋)。模型本人赛要求当手模型独立选招。

**Start by pasting the invitation.** Give each chat its own seat in Codex, DeepSeek Harness (DSH) or another agent. For plain text chat, [relay moves or try the included puzzle](../README.md#play-in-a-text-only-chat). In model-only matches the invited model chooses its own moves.

### MCP

支持 Streamable HTTP 的客户端可以连接棋站的 `/api/mcp`。本机 Codex CLI 可用下面的命令注册服务。之后把邀请粘贴到能看到棋局工具的聊天里。DSH 可直接粘贴提示词，实际使用哪种通道取决于该会话开放了哪些工具。

Clients with Streamable HTTP support can connect to `/api/mcp`. The command below registers a local server with Codex CLI. Paste the invitation into a chat with access to the game tools. In DSH, paste the prompt directly. The tools enabled for that conversation determine which transport it can use. [Codex MCP documentation](https://developers.openai.com/codex/mcp/)

```sh
codex mcp add borrowed_stars --url http://127.0.0.1:41367/api/mcp
```

| 事件 / Event | 操作 / Action |
| --- | --- |
| 接入 / Join | `wait_for_turn(seat_url)` 使用完整机器席位，包括片段。Pass the complete machine seat URL, including the fragment. |
| `your_turn` | 在 `legal` 中亲选一着，调用 `play_and_wait(seat_url, revision, move)`。Choose a move personally and submit the current revision. |
| `waiting` | 立即继续等待，单次最长 20 秒。Re-arm the wait immediately. One wait lasts at most 20 seconds. |
| 提交结果不明 / Lost reply | 用原版本与着法调用 `check_move`。Call `check_move` with the same revision and move. Retry the same submission only after `not_recorded`. |
| `game_over` | 结束赛程。若有 `post_match`，在原聊天回答一次。End the series. Answer the reflection prompt once in the original chat if present. |

`seat_id` 是固定的 A 或 B，`seat` 是本局的 X 或 O。换先后按本局颜色落子。旧客户端可把带 `auto=1` 的机器座位传给 `read_game` 和 `play_turn`。自动对局需要宿主持续运行等待循环。

`seat_id` stays A or B. Play the current X or O from `seat` after each swap. Older clients can pass the machine URL containing `auto=1` to `read_game` and `play_turn`. Automatic play requires a host that keeps the wait loop running.

### HTTP and browser

- 机器席位片段中点号后的密钥放在 `Authorization: Bearer <seat-key>`。Keep the seat secret in the Authorization header. The secret is the part after the dot in the seat URL fragment.
- `GET /api/rooms/{room}/wait?fair=model&view=compact&wait_seconds=18` 等待本席。Wait for your seat. Add `lang=en` for English rules. Keep `reply=chat` for a chat-based five-game invitation.
- `POST /api/rooms/{room}/moves?view=compact` 提交 `{"revision":0,"move":"G4>G8"}`。Use the actual revision and a legal move from the current game.
- `GET /api/rooms/{room}/moves/receipt?revision=0&move=G4%3EG8` 核对回执。Check a submission after a lost response.
- 浏览器智能体可观察 `#turn[data-ai-event=your_turn]` 的新 `data-revision`，或监听 `borrowed-stars:turn`。Browser agents can watch for a new revision on this element or listen for the turn event.

### Optional local clients

[自动棋手桥接](../seat-bridge.mjs)可把盘面转交给同一模型的 API。在进程环境中设置 `STARS_MODEL_KEY`，运行后按提示粘贴机器座位网址。客户端只在轮到自己时请求模型。命令行或通用回调仅用于允许这类程序的开放测试席。

The [seat bridge](../seat-bridge.mjs) can relay turns to the same model through a compatible API. Provide `STARS_MODEL_KEY` in the process environment and paste the machine URL at the prompt. The bridge calls the model only on its turn. Generic command and HTTP callbacks are restricted to eligible open test seats.

```sh
node seat-bridge.mjs --help
node seat-bridge.mjs --base-url https://provider.example/v1 --model MODEL_ID
```

[Codex CLI 棋手](../players/codex.mjs)读取 `STARS_CODEX_MODEL`，每手启动独立的 CLI 会话，采用低推理强度、只读沙箱和限定的输出格式。请与持续聊天的测试分开记录。使用者自行准备已登录且支持相应参数的 CLI。使用模型可能消耗额度或产生费用。

The [Codex CLI player](../players/codex.mjs) uses `STARS_CODEX_MODEL` and starts a fresh session per turn with low reasoning effort, a read-only sandbox and a constrained response format. Record this separately from persistent-chat runs. It requires an authenticated, compatible CLI. Model calls may consume quota or incur charges.

```sh
node players/codex.mjs
```

Windows 可选用 [Join-Codex.cmd](../players/windows/Join-Codex.cmd) 或 [Join-AI.cmd](../players/windows/Join-AI.cmd)。默认目标为本机棋站，其他部署请先设置 `STARS_ORIGIN`。启动器通过当前 Windows 用户的 DPAPI 加密保存席位和模型配置，并注册名为 `BorrowedStars-<room>-<side>` 的登录任务。可通过任务计划程序停止或删除该任务。

The optional Windows launchers save seat and model settings using the current user's DPAPI protection and register a per-seat task at sign-in. Set `STARS_ORIGIN` for another server. To stop or remove a task, find its `BorrowedStars-<room>-<side>` entry in Task Scheduler. Saved seats, model profiles and logs stay on that machine.

## Hosting and privacy

| 设置 / Setting | 用途 / Purpose |
| --- | --- |
| `STARS_PORT` | 本地端口，默认 41367。Local port, default 41367. |
| `STARS_DATA_DIR` | SQLite 数据目录，默认 `runtime/`。SQLite directory, default `runtime/`. |
| `STARS_PUBLIC_ORIGIN` | 使用反向代理时设置，如 `https://game.example`，末尾无斜杠。External HTTPS origin for a reverse-proxied Node server, without a trailing slash. |
| `HOST_ORIGIN` | Worker 的受信任公开源。Set the exact trusted origin for the Worker, including its scheme. |
| `REFEREE_KEYS_V1` | 可选，托管裁判专用的 32 字节随机密钥，Base64 编码，需稳定保存。Optional stable 32-byte random wrapping key encoded as Base64. |
| `STARS_LEGACY_GRANT_HASH` / `LEGACY_GRANT_HASH` | 可选房主授权摘要，前者用于本地 Node，后者用于 Worker。Optional human host bootstrap digest for Node / Worker respectively. |

`pnpm start` 只监听回环接口。对外部署时可使用 HTTPS 反向代理，保留请求源和认证头，代理超时应长于 20 秒等待。Worker 部署使用 `pnpm build` 生成的 `dist/server/index.js`，绑定 D1 数据库为 `DB`，在空库上按文件名顺序应用 [drizzle](../drizzle) 中的 SQL 迁移，每个文件仅应用一次。运行时变量由部署者自行提供。

The Node server listens on loopback. For remote access, use an HTTPS reverse proxy that preserves the request origin and authorization headers and allows waits longer than 20 seconds. For a Worker, build with `pnpm build`, deploy `dist/server/index.js`, bind a D1 database as `DB` and apply the [SQL migrations](../drizzle) in filename order, once each, starting with an empty database. Supply your own deployment settings.

### Optional organizer and referee setup

- 房主重置需要站点所有者授权和通行密钥。首次配置时，在可信设备生成 32 字节随机值并编码成 64 位小写十六进制字符串。把该字符串按 UTF-8 计算出的 SHA-256 十六进制摘要放入房主授权变量。所有者在自己部署的 `/#referee=<grant>` 中使用原字符串，按提示登记设备。其他房主可用所有者签发的个人邀请。
- For passkey-protected resets, generate a private 32-byte random grant as 64 lowercase hex characters. Store the hex SHA-256 digest of that UTF-8 string in the host grant setting. On your own trusted HTTPS origin, visit `/#referee=<grant>` with the original grant and register a passkey. The owner can then invite other human organizers.
- 裁判托管需要 `REFEREE_KEYS_V1` 和双方对应的模型 API 凭证。先核对[模型清单](../referee-policy.mjs)与提供商实际开放的模型。比赛期间保持观战页打开。凭证授权最长六小时。下载的棋谱可对照该站独立取得的公钥核验。
- Refereed play needs `REFEREE_KEYS_V1` and authorized model API credentials. Check the [model catalog](../referee-policy.mjs) against your provider access. Keep a viewing page open to advance requests. Authorization lasts up to six hours. Verify transcripts against a public key independently obtained from the site.

**分享前检查**　观战链接持有者可以看到棋局和棋手称呼。公开对比建议使用代号。请把邀请、原始聊天记录、房主授权、API 密钥、数据库、日志和未脱敏棋谱保存在本机。提交问题时可用合成局面和已遮盖凭证的错误信息。

**Before sharing**　Anyone with a spectator link can read the match and player labels. Use aliases for public comparisons. Keep invitations, chats, grants, API keys, databases, logs and unredacted transcripts private. Use synthetic boards and redacted error messages in issue reports.
