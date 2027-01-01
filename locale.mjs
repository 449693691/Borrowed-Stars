const preferenceKey = "borrowed-stars-1/language";

function preferredLanguage() {
  const explicit = new URLSearchParams(location.search).get("lang");
  if (explicit === "en" || explicit === "zh") return explicit;
  try {
    const saved = localStorage.getItem(preferenceKey);
    if (saved === "en" || saved === "zh") return saved;
  } catch {}
  return /^zh\b/i.test(navigator.language) ? "zh" : "en";
}

export let language = preferredLanguage();
export const tr = (zh, en) => language === "en" ? en : zh;

export function localizedUrl(address) {
  const url = new URL(address, location.href);
  url.searchParams.set("lang", language);
  return url.href;
}

export function playerName(slot, name) {
  if (!name || name === "棋手 " + slot || name === "Player " + slot) {
    return tr("棋手 ", "Player ") + slot;
  }
  return name;
}

// Only static labels are registered. Inputs, user names and live board data are rendered separately.
export function installLanguage(onChange) {
  const labels = Array.from(document.querySelectorAll("[data-en]"), element => ({
    element, zh:element.textContent, en:element.dataset.en
  }));
  const accessible = Array.from(document.querySelectorAll("[data-en-aria]"), element => ({
    element, zh:element.getAttribute("aria-label"), en:element.dataset.enAria
  }));
  const buttons = document.querySelectorAll("button[data-lang]");
  function apply() {
    document.documentElement.lang = tr("zh-CN", "en");
    for (const item of labels) item.element.textContent = item[language];
    for (const item of accessible) item.element.setAttribute("aria-label", item[language]);
    for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.lang === language));
  }
  for (const button of buttons) button.addEventListener("click", () => {
    if (language === button.dataset.lang) return;
    language = button.dataset.lang;
    try { localStorage.setItem(preferenceKey, language); } catch {}
    history.replaceState(history.state, "", localizedUrl(location.href));
    apply();
    onChange();
  });
  apply();
}

// API and signed-record errors have stable original messages shared by older clients.
const englishErrors = {
  "本局尚未结束。": "The game is still in progress.",
  "本手超时，本局已经结束。": "Time expired. This game is over.",
  "本手用时已到，请读取赛果。": "Time expired. Check the game result.",
  "裁判服务尚未配置密钥。": "The referee signing key has not been configured.",
  "裁判密钥暂时不可用。": "The referee key is temporarily unavailable.",
  "裁判请求含有多余或无效的字段。": "Invalid referee request.",
  "裁判托管房间已锁定。着法只能由棋站直接向登记的官方模型取得。": "Refereed rooms only accept moves obtained directly from the registered models.",
  "裁判状态已更新，请读取房间。": "Referee state changed. Refresh the room.",
  "此操作需要本房间独立的房主权限。": "Only the host can perform this action.",
  "此房间属于开放对局。": "This is an open match.",
  "等待双方席位就绪，棋钟尚未开始。": "Waiting for both players. The clocks have not started.",
  "房间与裁判签名身份不符。": "The referee signing identity does not match this room.",
  "房主设备已登记。": "The host device is already registered.",
  "局面已更新，请读取最新状态。": "The board changed. Check the latest position.",
  "局面已更新，请重试。": "The position changed. Try again.",
  "开赛清单签名未通过核验。": "The starting manifest signature is invalid.",
  "没有该序号的裁判记录。": "No referee record with that sequence number.",
  "没有这局的记录。": "No record for this game.",
  "棋手设置无效。": "Invalid player settings.",
  "棋手席位没有重置权限。": "A player seat cannot reset a game.",
  "请填写两个席位各自的官方 API 密钥。": "Provide a valid provider API key for each seat.",
  "请先登记房主设备。": "Register your host device first.",
  "请先启用独立的人类房主授权。": "Enable human host authorization first.",
  "请先启用人类房主管理。": "Enable host access first.",
  "请选择本席的模型接口配置。": "Choose an API configuration for this seat.",
  "请选择裁判支持的官方模型。": "Select a model supported by the referee.",
  "请选择当前局面的一步合法棋。": "Choose a legal move for this position.",
  "请选择有效赛程。": "Choose a valid schedule.",
  "人类房主授权无效、已用过或已过期。": "This host invitation is invalid, used or expired.",
  "认领旧房间需要原开房者持有的两个席位。": "Provide the two original seat links to claim this room.",
  "设备验证无效、已用过或已过期，请重新验证。": "Device verification failed or expired. Verify again.",
  "授权类型不匹配。": "Wrong authorization type.",
  "授权已到期。": "Authorization expired.",
  "托管赛请选择一局、两局或5局3胜。": "Select one, two or five games for a refereed match.",
  "需要当前棋盘版本。": "The latest board revision is required.",
  "需要人类房主的专用授权邀请。": "A human host invitation is required.",
  "这份授权已经绑定到一台房主设备。": "This grant is already linked to a host device.",
  "这份所有者授权已绑定其他设备。": "This owner grant is bound to another device.",
  "只有已验证的站点所有者可以签发人类房主邀请。": "Only a verified site owner can issue host invitations.",
  "重置需要本次房主设备签名。": "Reset requires a fresh signature from the host device.",
  "签名或内容校验失败。": "Signature or contents failed verification.",
  "清单与房间或裁判公钥不符。": "Manifest does not match the room or referee public key.",
  "托管协议与裁判清单不符。": "The referee protocol does not match the manifest.",
  "清单中含有未知裁判模型。": "Unknown model in the manifest.",
  "证据数量超过清单限额。": "Too many entries for this manifest.",
  "证据顺序不完整。": "The sequence of records is incomplete.",
  "终止后出现了额外记录。": "Unexpected entries after the end of the match.",
  "重复开赛。": "Duplicate start.",
  "同一手出现重复请求。": "Duplicate request for one turn.",
  "超过授权赛程。": "The authorized schedule was exceeded.",
  "请求的棋手或盘面与棋谱不符。": "The requested player or board differs from the record.",
  "官方请求的盘面、工具配置、时限或提示词不符。": "Board, tools, time limit or prompt do not match the provider request.",
  "缺少对应的模型请求。": "Missing model request.",
  "官方响应编号重复。": "Duplicate provider response ID.",
  "同一席位的官方模型标识发生变化。": "Model ID changed for the same seat.",
  "回执的模型、响应编号或用时不符。": "Receipt model, response ID or time does not match.",
  "着法与盘面校验失败。": "Move or board verification failed.",
  "超时证据不符。": "Timeout record does not match.",
  "结算与棋谱不符。": "Result differs from the record.",
  "中止记录与请求不符。": "Stop record does not match the request.",
  "中止记录的局数或手数不符。": "Game or move number differs in the stop record.",
  "未知的证据类型。": "Unknown record type.",
  "记录被截断或与线上最新回执不符。": "The record is incomplete or differs from the latest receipt."
};

export function uiMessage(message) {
  return language === "en" && Object.hasOwn(englishErrors,message) ? englishErrors[message] : message;
}
