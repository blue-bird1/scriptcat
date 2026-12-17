// ==UserScript==
// @name               Steam Family Library Sync
// @name:zh-CN         Steam 家庭库同步
// @namespace          https://github.com/blue-bird1/scriptcat
// @version            1.0.3
// @description        Preview shared Steam Family games and ignore selected titles as played on another platform
// @description:zh-CN  预览 Steam 家庭库共享游戏，将勾选的游戏忽略为「已在其他平台游玩」
// @author             blue-bird1
// @match              https://store.steampowered.com/*
// @noframes
// @grant              none
// @run-at             document-idle
// @license            MIT
// @downloadURL        https://raw.githubusercontent.com/blue-bird1/scriptcat/main/steam-family-library-sync.user.js
// @updateURL          https://raw.githubusercontent.com/blue-bird1/scriptcat/main/steam-family-library-sync.user.js
// ==/UserScript==

/* global BigInt */

(() => {
  // src/lib/steam/protobuf-wire.js
  var VARINT = 0;
  var FIXED64 = 1;
  var BYTES = 2;
  var FIXED32 = 5;
  function writeVarint(value) {
    const bytes = [];
    while (value > 127n) {
      bytes.push(Number(value & 127n) | 128);
      value >>= 7n;
    }
    bytes.push(Number(value));
    return bytes;
  }
  function encodeBase64(bytes) {
    return btoa(String.fromCharCode(...bytes));
  }
  function* readFields(view) {
    let offset = 0;
    function readVarint() {
      let value = 0n;
      for (let shift = 0n; shift < 64n; shift += 7n) {
        const byte = view.getUint8(offset++);
        value |= BigInt(byte & 127) << shift;
        if (byte < 128) return value;
      }
      throw new Error("Steam 响应含有无效的 protobuf 整数");
    }
    while (offset < view.byteLength) {
      const tag = Number(readVarint());
      const wire = tag & 7;
      let value;
      switch (wire) {
        case VARINT:
          value = readVarint();
          break;
        case FIXED64:
          value = view.getBigUint64(offset, true);
          offset += 8;
          break;
        case BYTES: {
          const length = Number(readVarint());
          if (offset + length > view.byteLength) throw new Error("Steam 响应的 protobuf 字段不完整");
          value = new DataView(view.buffer, view.byteOffset + offset, length);
          offset += length;
          break;
        }
        case FIXED32:
          value = view.getUint32(offset, true);
          offset += 4;
          break;
        default:
          throw new Error(`Steam 响应含有无法识别的 protobuf 线型：${wire}`);
      }
      yield { field: tag >>> 3, wire, value };
    }
  }

  // src/lib/steam/family-library-protobuf.js
  var textDecoder = new TextDecoder();
  function encodeFamilyGroupRequest(steamId) {
    return encodeBase64([8, ...writeVarint(BigInt(steamId))]);
  }
  function encodeSharedLibraryRequest(groupId, steamId) {
    const bytes = Uint8Array.of(9, 0, 0, 0, 0, 0, 0, 0, 0, 16, 1, 24, 0, 56, 0, 65, 0, 0, 0, 0, 0, 0, 0, 0);
    const view = new DataView(bytes.buffer);
    view.setBigUint64(1, BigInt(groupId), true);
    view.setBigUint64(16, BigInt(steamId), true);
    return encodeBase64(bytes);
  }
  function decodeFamilyGroupId(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (const { field, wire, value } of readFields(view)) {
      if (field === 1 && wire === VARINT) return value;
    }
    return 0n;
  }
  function decodeSharedApp(view) {
    let appId = 0;
    let name = "";
    let excludeReason = 0n;
    const owners = [];
    for (const { field, wire, value } of readFields(view)) {
      if (field === 1 && wire === VARINT) appId = Number(value);
      else if (field === 2 && wire === FIXED64) owners.push(value);
      else if (field === 2 && wire === BYTES) {
        for (let offset = 0; offset < value.byteLength; offset += 8) {
          owners.push(value.getBigUint64(offset, true));
        }
      } else if (field === 6 && wire === BYTES) name = textDecoder.decode(value);
      else if (field === 10 && wire === VARINT) excludeReason = value;
    }
    return { appId, name, excludeReason, owners };
  }
  function decodeSharedLibrary(bytes, steamId) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const account = BigInt(steamId);
    const games = /* @__PURE__ */ new Map();
    let ownerSteamId;
    for (const { field, wire, value } of readFields(view)) {
      if (field === 1 && wire === BYTES) {
        const { appId, name, excludeReason, owners } = decodeSharedApp(value);
        if (!appId) throw new Error("Steam 家庭库响应缺少 AppID");
        if (excludeReason === 0n && owners.length > 0 && !owners.includes(account)) {
          games.set(appId, { appId, name: name || "未命名游戏" });
        }
      } else if (field === 2 && wire === FIXED64) {
        ownerSteamId = value;
      }
    }
    if (ownerSteamId !== account) throw new Error("Steam 家庭库响应的账号与当前账号不一致");
    return [...games.values()];
  }

  // src/lib/steam/store-browse-protobuf.js
  var textEncoder = new TextEncoder();
  function writeBytes(field, bytes) {
    return [field << 3 | BYTES, ...writeVarint(BigInt(bytes.length)), ...bytes];
  }
  function encodeStoreBrowseRequest(appIds, { language, countryCode }) {
    const items = appIds.flatMap((appId) => writeBytes(1, [8, ...writeVarint(BigInt(appId))]));
    const context = [
      ...writeBytes(1, textEncoder.encode(language)),
      ...writeBytes(3, textEncoder.encode(countryCode))
    ];
    return encodeBase64([...items, ...writeBytes(2, context)]);
  }
  function decodeStoreItem(view) {
    let appId;
    let success;
    let visible = false;
    let countryRestricted = false;
    for (const { field, wire, value } of readFields(view)) {
      if (wire !== VARINT) continue;
      if (field === 2) appId = Number(value);
      else if (field === 3) success = Number(value);
      else if (field === 4) visible = value !== 0n;
      else if (field === 5) countryRestricted = value !== 0n;
    }
    return { appId, success, visible, countryRestricted };
  }
  function decodeStoreBrowseResponse(bytes) {
    const items = /* @__PURE__ */ new Map();
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (const { field, wire, value } of readFields(view)) {
      if (field !== 1 || wire !== BYTES) continue;
      const { appId, ...item } = decodeStoreItem(value);
      items.set(appId, item);
    }
    return items;
  }

  // src/lib/steam/family-library-sync-api.js
  var PLAYED_ELSEWHERE_REASON = 2;
  var STORE_BROWSE_BATCH_SIZE = 60;
  var STORE_BROWSE_CONCURRENCY = 4;
  var STORE_ITEM_OK = 1;
  var STORE_ITEM_ACCESS_DENIED = 15;
  function readPageConfig(key) {
    const value = document.querySelector("#application_config")?.dataset[key];
    return value ? JSON.parse(value) : null;
  }
  function readSteamId() {
    const userInfo = readPageConfig("userinfo");
    if (!userInfo?.logged_in || typeof userInfo.steamid !== "string" || !/^\d+$/.test(userInfo.steamid)) {
      throw new Error("无法读取登录账号，请登录 Steam 商店后重试");
    }
    return userInfo.steamid;
  }
  async function request(path, { label, ...options }) {
    const response = await fetch(path, { cache: "no-store", signal: AbortSignal.timeout(2e4), ...options });
    if (!response.ok) throw new Error(`${label}失败（HTTP ${response.status}）`);
    return response;
  }
  async function requestProtobuf(path, payload, label) {
    const query = new URLSearchParams({ input_protobuf_encoded: payload });
    const response = await request(`${path}?${query}`, { label });
    const result = response.headers.get("x-eresult");
    if (result !== "1") throw new Error(`${label}失败（Steam EResult：${result ?? "缺失"}）`);
    return new Uint8Array(await response.arrayBuffer());
  }
  async function readFamilyGames() {
    const steamId = readSteamId();
    const group = await requestProtobuf("/um/FamilyGroups/GetFamilyGroupForUser/", encodeFamilyGroupRequest(steamId), "读取 Steam 家庭");
    const groupId = decodeFamilyGroupId(group);
    if (groupId === 0n) throw new Error("当前账号未加入 Steam 家庭");
    const library = await requestProtobuf("/um/FamilyGroups/GetSharedLibraryApps/", encodeSharedLibraryRequest(groupId, steamId), "读取 Steam 家庭库");
    return decodeSharedLibrary(library, steamId);
  }
  async function readStoreState() {
    const response = await request("/dynamicstore/userdata/", { label: "读取 Steam 商店状态" });
    const { rgOwnedApps, rgWishlist, rgIgnoredApps } = await response.json();
    if (!Array.isArray(rgOwnedApps) || !Array.isArray(rgWishlist) || !rgIgnoredApps || typeof rgIgnoredApps !== "object") {
      throw new Error("Steam 商店状态响应缺少自有库、愿望单或忽略列表");
    }
    if (Array.isArray(rgIgnoredApps) && rgIgnoredApps.length !== 0) {
      throw new Error("Steam 商店状态返回了无法识别的忽略列表");
    }
    return {
      own: rgOwnedApps,
      wish: rgWishlist,
      ignored: new Map(Object.entries(rgIgnoredApps).map(([appId, reason]) => [Number(appId), reason]))
    };
  }
  function classifyStoreItem(item) {
    if (!item) return { group: "unknown", message: "Steam 未返回该游戏的商店状态" };
    const { success, visible, countryRestricted } = item;
    if (success === STORE_ITEM_OK && visible && !countryRestricted) return { group: "visible" };
    if (success === STORE_ITEM_ACCESS_DENIED && !visible) {
      return { group: countryRestricted ? "countryRestricted" : "hidden" };
    }
    return { group: "unknown", message: `Steam 返回的商店状态未识别（success=${success ?? "缺失"}，visible=${visible}，countryRestricted=${countryRestricted}）` };
  }
  async function readStoreVisibility(appIds) {
    const language = readPageConfig("config")?.LANGUAGE;
    const countryCode = readPageConfig("userinfo")?.country_code;
    if (!language || !countryCode) throw new Error("无法读取 Steam 商店语言或地区，请刷新页面后重新预览");
    const statuses = /* @__PURE__ */ new Map();
    let next = 0;
    async function consume() {
      while (next < appIds.length) {
        const batch = appIds.slice(next, next + STORE_BROWSE_BATCH_SIZE);
        next += STORE_BROWSE_BATCH_SIZE;
        try {
          const payload = encodeStoreBrowseRequest(batch, { language, countryCode });
          const bytes = await requestProtobuf("/um/StoreBrowse/GetItems/", payload, "查询 Steam 商店可见性");
          const items = decodeStoreBrowseResponse(bytes);
          for (const appId of batch) statuses.set(appId, classifyStoreItem(items.get(appId)));
        } catch (error) {
          console.error("[Steam Family Library Sync] Store visibility batch failed", {
            timestamp: (/* @__PURE__ */ new Date()).toISOString(),
            appIds: batch
          }, error);
          for (const appId of batch) statuses.set(appId, { group: "unknown", message: error.message });
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(STORE_BROWSE_CONCURRENCY, Math.ceil(appIds.length / STORE_BROWSE_BATCH_SIZE)) }, consume));
    return statuses;
  }
  function createIgnoreWriter() {
    const sessionId = window.g_sessionID;
    const snr = readPageConfig("config")?.SNR;
    if (!sessionId || !snr) throw new Error("无法读取 Steam 商店会话或页面标识，请刷新页面后重试");
    return async (appId) => {
      const body = new FormData();
      body.set("sessionid", sessionId);
      body.set("appid", String(appId));
      body.set("remove", "0");
      body.set("snr", snr);
      body.set("ignore_reason", String(PLAYED_ELSEWHERE_REASON));
      const response = await request("/recommended/ignorerecommendation", { label: "写入忽略状态", method: "POST", body });
      const { success } = await response.json();
      if (success !== 1 && success !== true) throw new Error(`Steam 拒绝忽略请求（success=${success}）`);
    };
  }

  // src/lib/steam/family-library-sync-dialog.js
  function createElement(tag, text, attributes = {}) {
    const element = document.createElement(tag);
    Object.entries(attributes).forEach(([name, value]) => element.setAttribute(name, value));
    if (text) element.textContent = text;
    return element;
  }
  function createButton(text) {
    return createElement("button", text, { type: "button" });
  }
  function labeledCheckbox(text) {
    const label = createElement("label");
    const checkbox = createElement("input", "", { type: "checkbox" });
    label.append(checkbox, ` ${text}`);
    return { label, checkbox };
  }
  function gameLabel({ name, appId }) {
    return `${name}（AppID ${appId}）`;
  }
  function visibilityGroup(title, description, games) {
    const details = createElement("details");
    const list = createElement("ul");
    list.style.cssText = "max-height:30vh;overflow:auto";
    for (const game of games) {
      const label = gameLabel(game);
      list.append(createElement("li", game.message ? `${label}：${game.message}` : label));
    }
    details.append(createElement("summary", `${title}：${games.length} 款`), createElement("p", description), list);
    return details;
  }
  function createFamilyLibrarySyncDialog({ preview, sync }) {
    const dialog = createElement("dialog", "", { "aria-label": "同步家庭库" });
    dialog.style.cssText = "box-sizing:border-box;width:min(42rem,94vw);max-height:90vh;overflow:auto;background:#171d25;color:#f5f6f7;border:1px solid #53626e;padding:1.25rem;color-scheme:dark;font:1rem/1.5 system-ui";
    const status = createElement("p", "", { role: "status" });
    const feedback = createElement("ul");
    const visibility = createElement("div");
    const options = createElement("fieldset");
    const selectAll = labeledCheckbox("全选");
    const list = createElement("ul");
    list.style.cssText = "max-height:42vh;overflow:auto;list-style:none;padding-inline-start:0";
    options.append(createElement("legend", "选择要忽略的游戏"), selectAll.label, list);
    const selection = createElement("p");
    const refresh = createButton("重新预览");
    const confirm = createButton("确认忽略");
    const close = createButton("关闭");
    const actions = createElement("div");
    actions.style.cssText = "display:flex;flex-wrap:wrap;gap:.75rem";
    actions.append(confirm, refresh, close);
    dialog.append(
      createElement("h2", "同步家庭库"),
      createElement("p", "将选中的共享游戏标记为「已在其他平台游玩」。跳过已拥有、愿望单内和已忽略的游戏；退出家庭库后不会撤销忽略。"),
      status,
      options,
      selection,
      visibility,
      feedback,
      actions
    );
    document.body.append(dialog);
    let rows = [];
    let busy = false;
    let hasPreview = false;
    function updateSelection() {
      const selected = rows.filter(({ checkbox }) => checkbox.checked).length;
      selectAll.checkbox.checked = rows.length > 0 && selected === rows.length;
      selectAll.checkbox.indeterminate = selected > 0 && selected < rows.length;
      options.disabled = busy || !hasPreview;
      options.hidden = rows.length === 0;
      selection.textContent = hasPreview && rows.length ? `已选 ${selected} / ${rows.length} 款游戏` : "";
      confirm.disabled = busy || !hasPreview || selected === 0;
      refresh.disabled = busy;
      close.disabled = busy;
    }
    function setBusy(value) {
      busy = value;
      updateSelection();
    }
    function showVisibility({ countryRestricted, hidden, unknown }) {
      visibility.replaceChildren();
      if (countryRestricted.length) {
        visibility.append(visibilityGroup("当前商店地区受限", "Steam 确认这些游戏在当前地区不可见，已跳过。在地区限制未变时无需重复尝试。", countryRestricted));
      }
      if (hidden.length) {
        visibility.append(visibilityGroup("其他商店不可见", "Steam 确认这些游戏在当前商店不可见，已跳过。在可见性未变时无需重复尝试。", hidden));
      }
      if (unknown.length) {
        visibility.append(visibilityGroup("商店可见性未确认", "本轮未提交这些游戏。点击「重新预览」可以重查。", unknown));
      }
    }
    async function loadPreview() {
      hasPreview = false;
      rows = [];
      list.replaceChildren();
      visibility.replaceChildren();
      feedback.replaceChildren();
      setBusy(true);
      status.textContent = "正在读取 Steam 家庭库并查询商店可见性…";
      try {
        const groups = await preview();
        showVisibility(groups);
        rows = groups.visible.map((game) => {
          const { label, checkbox } = labeledCheckbox(gameLabel(game));
          const item = createElement("li");
          item.append(label);
          list.append(item);
          return { game, checkbox };
        });
        hasPreview = true;
        status.textContent = rows.length ? `找到 ${rows.length} 款可同步的共享游戏。` : "没有可同步的共享游戏。";
      } catch (error) {
        console.error("[Steam Family Library Sync] Preview failed", error);
        status.textContent = `预览失败：${error.message}。可点击「重新预览」重查。`;
      } finally {
        setBusy(false);
      }
    }
    refresh.addEventListener("click", loadPreview);
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("cancel", (event) => {
      if (busy) event.preventDefault();
    });
    list.addEventListener("change", updateSelection);
    selectAll.checkbox.addEventListener("change", () => {
      rows.forEach(({ checkbox }) => {
        checkbox.checked = selectAll.checkbox.checked;
      });
      updateSelection();
    });
    confirm.addEventListener("click", async () => {
      const selected = rows.filter(({ checkbox }) => checkbox.checked).map(({ game }) => game);
      setBusy(true);
      status.textContent = "正在刷新 Steam 家庭库并复查所选游戏的商店可见性…";
      try {
        const result = await sync(selected, ({ processed, verifying }) => {
          status.textContent = verifying ? "正在从 Steam 重新读取忽略状态…" : `正在同步：已处理 ${processed} / ${selected.length} 款游戏。`;
        });
        rows = [];
        list.replaceChildren();
        hasPreview = false;
        showVisibility(result.withheld);
        const summary = `已确认忽略 ${result.confirmed} 款，跳过 ${result.skipped} 款。`;
        status.textContent = result.verificationError ? `${summary}读回失败：${result.verificationError}。${result.unverified} 款待核实，请重新预览后再操作。` : `${summary}失败 ${result.failures.length} 款。`;
        for (const { game, message } of result.failures) {
          feedback.append(createElement("li", `${gameLabel(game)}：${message}`));
        }
      } catch (error) {
        console.error("[Steam Family Library Sync] Sync preparation failed", error);
        status.textContent = `无法开始同步，尚未写入：${error.message}。可点击「重新预览」重查。`;
      } finally {
        setBusy(false);
      }
    });
    return () => {
      if (dialog.open) return;
      dialog.showModal();
      void loadPreview();
    };
  }

  // src/lib/steam/family-library-sync.js
  function createFamilyLibrarySync({ readFamilyGames: readFamilyGames2, readStoreState: readStoreState2, readStoreVisibility: readStoreVisibility2, createIgnoreWriter: createIgnoreWriter2 }) {
    async function readEligibleGames() {
      const [games, store] = await Promise.all([readFamilyGames2(), readStoreState2()]);
      const excluded = /* @__PURE__ */ new Set([...store.own, ...store.wish, ...store.ignored.keys()]);
      return games.filter(({ appId }) => !excluded.has(appId));
    }
    async function classifyGames(games) {
      const groups = { visible: [], countryRestricted: [], hidden: [], unknown: [] };
      if (!games.length) return groups;
      const statuses = await readStoreVisibility2(games.map(({ appId }) => appId));
      for (const game of games) {
        const { group, message } = statuses.get(game.appId);
        groups[group].push(message ? { ...game, message } : game);
      }
      return groups;
    }
    async function preview() {
      return classifyGames(await readEligibleGames());
    }
    async function sync(selectedGames, onProgress) {
      const eligible = new Set((await readEligibleGames()).map(({ appId }) => appId));
      const selectedEligible = selectedGames.filter(({ appId }) => eligible.has(appId));
      const { visible: pending, ...withheld } = await classifyGames(selectedEligible);
      const notAttempted = selectedGames.length - pending.length;
      const result = { skipped: notAttempted, withheld, confirmed: 0, failures: [], unverified: 0, verificationError: "" };
      const confirmedAppIds = [];
      const unexpectedReadbacks = [];
      const unconfirmedAppIds = [];
      function complete(error) {
        const event = "[Steam Family Library Sync] Batch completed";
        const details = {
          timestamp: (/* @__PURE__ */ new Date()).toISOString(),
          confirmedAppIds,
          unexpectedReadbacks,
          unconfirmedAppIds,
          skipped: notAttempted,
          countryRestrictedAppIds: withheld.countryRestricted.map(({ appId }) => appId),
          hiddenAppIds: withheld.hidden.map(({ appId }) => appId),
          unknownVisibility: withheld.unknown.map(({ appId, message }) => ({ appId, message }))
        };
        if (error) console.error(event, details, error);
        else if (unexpectedReadbacks.length || withheld.unknown.length) console.warn(event, details);
        else console.info(event, details);
        return result;
      }
      if (!pending.length) return complete();
      const ignore = createIgnoreWriter2();
      const attempts = [];
      onProgress({ processed: notAttempted });
      for (const game of pending) {
        let writeError;
        try {
          await ignore(game.appId);
        } catch (error) {
          console.error(`[Steam Family Library Sync] Ignore request failed for AppID ${game.appId}`, error);
          writeError = error.message;
        }
        attempts.push({ game, writeError });
        onProgress({ processed: notAttempted + attempts.length });
      }
      onProgress({ verifying: true });
      let ignored;
      try {
        ({ ignored } = await readStoreState2());
      } catch (error) {
        result.verificationError = error.message;
        result.unverified = attempts.length;
        result.failures = attempts.filter(({ writeError }) => writeError).map(({ game, writeError }) => ({ game, message: writeError }));
        for (const { game } of attempts) unconfirmedAppIds.push(game.appId);
        return complete(error);
      }
      for (const { game, writeError } of attempts) {
        const actualReason = ignored.get(game.appId) ?? null;
        if (actualReason === PLAYED_ELSEWHERE_REASON) {
          confirmedAppIds.push(game.appId);
        } else {
          unexpectedReadbacks.push({ appId: game.appId, actualReason });
          result.failures.push({ game, message: writeError ?? "Steam 未读回「已在其他平台游玩」" });
        }
      }
      result.confirmed = confirmedAppIds.length;
      return complete();
    }
    return { preview, sync };
  }

  // src/lib/steam/family-library-sync-store.js
  function startFamilyLibrarySync() {
    const id = "scriptcat-steam-family-library-sync";
    if (document.getElementById(id)) return;
    const button = document.createElement("button");
    button.id = id;
    button.type = "button";
    button.textContent = "同步家庭库";
    button.style.cssText = "position:fixed;right:1rem;bottom:1rem;z-index:1000;background:#1a4467;color:#fff;border:1px solid #65a7d6;border-radius:4px;padding:.5rem .75rem;cursor:pointer;font:1rem/1.5 system-ui";
    const workflow = createFamilyLibrarySync({ readFamilyGames, readStoreState, readStoreVisibility, createIgnoreWriter });
    let open;
    button.addEventListener("click", () => {
      open ??= createFamilyLibrarySyncDialog(workflow);
      open();
    });
    document.body.append(button);
  }

  // src/userscripts/steam-family-library-sync.user.js
  startFamilyLibrarySync();
})();
