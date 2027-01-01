import {BEST_OF_FIVE,FIVE_GAME_RULE,roundLimit} from "./series-plan.mjs";

const slots = ["A", "B"];
const kinds = new Set(["human", "invited", "fast", "search", "api"]);

function settingsOf(view) {
  const players = {};
  for (const slot of slots) {
    const entry = view.players?.[slot];
    const fallback = view.room ? "human" : slot === "A" ? "search" : "fast";
    players[slot] = {
      kind: kinds.has(entry?.kind) ? entry.kind : fallback,
      name: entry?.name || "棋手 " + slot
    };
  }
  const plan = roundLimit(view.plan) ? view.plan : view.room ? "single" : "pair";
  return {players, plan};
}

function roundLink(room, round) {
  if (typeof room !== "string" || !/^[a-f0-9]{24}$/.test(room)) return "";
  return "/r/" + room + (round ? "?round=" + round : "");
}

export function installMatchPanel(root, actions, initialProfiles = {}) {
  const element = role => root.querySelector('[data-series="' + role + '"]');
  const action = key => root.querySelector('[data-action="' + key + '"]');
  const fields = {};
  const scores = {};
  let view = null;
  let context = null;
  let syncedSettings = "";
  let dirty = false;
  let invoking = false;

  for (const slot of slots) {
    const player = element("player-template").content.firstElementChild.cloneNode(true);
    player.dataset.player = slot;
    player.querySelector("legend").textContent = "棋手 " + slot;
    const controls = {};
    for (const control of player.querySelectorAll("[data-field]")) {
      controls[control.dataset.field] = control;
      if (control.matches("input, select")) control.id = "series-" + slot + "-" + control.dataset.field;
    }
    controls.name.placeholder = "棋手 " + slot;
    const profile = initialProfiles?.[slot] || {};
    controls.endpoint.value = profile.endpoint || "";
    controls.model.value = profile.model || "";
    controls.key.value = profile.key || "";
    fields[slot] = controls;
    element("slots").append(player);
    const standing = root.querySelector('[data-score-for="' + slot + '"]');
    scores[slot] = Object.fromEntries(Array.from(standing.querySelectorAll("[data-field]"),
      control => [control.dataset.field, control]));
    scores[slot].invite = standing.querySelector("button");
    scores[slot].invite.addEventListener("click", () => dispatch("invite", slot));
  }

  function activeEditor() {
    return !!view && !view.refereed && !view.archived && !view.isAgent && (!view.room || !!view.host);
  }

  function refreshControls() {
    if (!view) return;
    const canEdit = activeEditor();
    const shared = !!view.room;
    const busy = invoking || !!view.busy;
    const canClaim = shared && !view.archived && !view.isAgent && !view.host && !!view.canClaim;
    const willContinue = view.autoNext ?? (roundLimit(view.plan) !== 1);
    element("editor").hidden = !canEdit;
    action("configure").disabled = !canEdit || busy;
    for (const field of element("form").querySelectorAll("input, select")) {
      field.disabled = !canEdit || busy || !!field.closest('[data-field="api"][hidden]');
    }
    action("pause").hidden = !shared || !canEdit || (view.ended && !willContinue);
    action("pause").textContent = view.paused ? "继续对弈" : "暂停对弈";
    action("next").hidden = !shared || !canEdit || !view.ended;
    action("next").textContent = view.bestOfFive?.complete ? "开始新一轮5局3胜" : "下一局 · 交换先手";
    action("claim").hidden = !canClaim;
    action("reset").hidden = !canEdit;
    action("reset").textContent = shared ? "验证并重置局面" : "重置到标准开局";
    for (const control of element("actions").querySelectorAll("button")) {
      control.disabled = busy || control.hidden;
    }
    element("actions").hidden = !Array.from(element("actions").querySelectorAll("button")).some(b => !b.hidden);
    for (const slot of slots) {
      const invite = scores[slot].invite;
      invite.hidden = !shared || !!view.archived || !!view.isAgent || !view.canInvite?.[slot];
      invite.disabled = busy || invite.hidden;
    }
  }

  function syncApiFields() {
    for (const slot of slots) fields[slot].api.hidden = fields[slot].kind.value !== "api";
    element("plan-rule").hidden = element("plan").value !== BEST_OF_FIVE;
    refreshControls();
  }
  element("plan-rule").textContent = FIVE_GAME_RULE;

  function render(next) {
    view = next;
    const shared = !!next.room;
    const nextContext = shared ? String(next.room) : "practice";
    const settings = settingsOf(next);
    const serialized = JSON.stringify(settings);
    if (context !== nextContext) {
      context = nextContext;
      dirty = false;
      syncedSettings = "";
      element("status").textContent = "";
      element("editor").open = !shared;
    }
    if (!dirty && serialized !== syncedSettings) {
      for (const slot of slots) {
        fields[slot].kind.value = settings.players[slot].kind;
        fields[slot].name.value = settings.players[slot].name;
      }
      element("plan").value = settings.plan;
      syncedSettings = serialized;
    }
    const round = Math.max(1, Math.trunc(next.round) || 1);
    const first = next.first === "B" ? "B" : "A";
    const set = next.bestOfFive;
    const title = set ? "5局3胜 · 本轮第 " + set.game + " 局" : "第 " + round + " 局";
    element("round").textContent = shared ? title + " · " + first + " 先手" : "";
    element("standings").hidden = !shared;
    element("conduct").hidden = !shared || !!next.refereed;
    element("result-links").hidden = !shared;
    if (shared) {
      for (const slot of slots) {
        const entry = scores[slot];
        entry.seat.textContent = "棋手 " + slot + " · " + (first === slot ? "X" : "O");
        entry.name.textContent = settings.players[slot].name;
        const total = (next.score?.[slot] || 0) + " 胜";
        entry.wins.textContent = set ? "本轮 " + set.score[slot] + " 胜 · 累计 " + total : total;
      }
      const conclusion = set?.complete ? (set.winner ? "棋手 " + set.winner + " 赢得本轮" : "本轮和局") + " · " : "";
      element("draws").textContent = set ? conclusion + "本轮 " + set.score.draws + " 局和棋" : (next.score?.draws || 0) + " 局和棋";
      const previous = element("previous");
      const previousUrl = next.previousUrl || (round > 1 ? roundLink(next.room, round - 1) : "");
      previous.hidden = !next.hasPrevious || !previousUrl;
      if (!previous.hidden) previous.href = previousUrl;
      else previous.removeAttribute("href");
      const live = element("live");
      const liveUrl = next.liveUrl || roundLink(next.room);
      live.hidden = !next.archived || !liveUrl;
      if (!live.hidden) live.href = liveUrl;
      else live.removeAttribute("href");
    }
    root.hidden = !shared && !!next.isAgent;
    action("configure").textContent = shared ? "应用并开始" : "开始 AI 对局";
    syncApiFields();
  }

  function draftSettings() {
    return {
      players: Object.fromEntries(slots.map(slot => [slot, {
        kind: fields[slot].kind.value,
        name: fields[slot].name.value.trim() || "棋手 " + slot
      }])),
      plan: element("plan").value
    };
  }

  function profilesFromForm(validate) {
    const profiles = {};
    for (const slot of slots) {
      const f = fields[slot];
      if (f.kind.value !== "api") continue;
      const endpoint = f.endpoint.value.trim();
      const model = f.model.value.trim();
      const key = f.key.value;
      // An already configured API seat can run in another browser.
      if (!endpoint && !model && !key && view?.room && view.players?.[slot]?.kind === "api") continue;
      let validEndpoint = false;
      try {
        const url = new URL(endpoint);
        validEndpoint = ["https:", "http:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
      } catch {}
      if (!validEndpoint || !model) {
        if (!validate) continue;
        const invalid = !validEndpoint ? f.endpoint : f.model;
        const message = !validEndpoint ? "请输入 HTTP 或 HTTPS 接口基础网址。" : "请输入该接口支持的模型 ID。";
        invalid.setCustomValidity(message);
        invalid.reportValidity();
        invalid.setCustomValidity("");
        return null;
      }
      profiles[slot] = {endpoint, model, key};
    }
    return profiles;
  }

  async function dispatch(kind, slot) {
    if (!view || invoking || view.busy || view.isAgent || view.archived) return;
    let callback = actions[kind];
    let args = [];
    if (kind === "invite") {
      if (!view.room || !view.canInvite?.[slot]) return;
      args = [slot];
    } else if (kind === "claim") {
      if (!view.room || view.host || !view.canClaim) return;
    } else {
      if (!activeEditor()) return;
      if (kind === "configure") {
        if (!element("form").reportValidity()) return;
        const profiles = profilesFromForm(true);
        if (!profiles) return;
        callback = view.room ? actions.configure : actions.create;
        args = [draftSettings(), profiles];
      } else if (kind === "pause") {
        if (!view.room || action("pause").hidden) return;
        args = [!view.paused];
      } else if (kind === "next" && (!view.room || !view.ended)) return;
    }
    if (typeof callback !== "function") return;
    invoking = true;
    refreshControls();
    element("status").textContent = "";
    try {
      const result = await callback(...args);
      if (kind === "configure" && result !== false) {
        dirty = false;
        syncedSettings = "";
      }
      if (kind === "invite" && result !== false) element("status").textContent = "已复制棋手 " + slot + " 的邀请。";
    } catch (error) {
      let message = typeof error?.message === "string" ? error.message : "操作未完成，请重试。";
      for (const player of slots) {
        const key = fields[player].key.value;
        if (key) message = message.split(key).join("…");
      }
      element("status").textContent = message;
    } finally {
      invoking = false;
      refreshControls();
    }
  }

  element("form").addEventListener("input", () => { dirty = true; });
  element("form").addEventListener("change", () => { dirty = true; syncApiFields(); });
  element("form").addEventListener("submit", event => {
    event.preventDefault();
    void dispatch("configure");
  });
  for (const name of ["pause", "next", "reset", "claim"]) {
    action(name).addEventListener("click", () => { void dispatch(name); });
  }
  return {render, modelProfiles: () => profilesFromForm(false)};
}
