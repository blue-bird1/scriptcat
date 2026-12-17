import {
  decodeFamilyGroupId,
  decodeSharedLibrary,
  encodeFamilyGroupRequest,
  encodeSharedLibraryRequest,
} from "./family-library-protobuf.js";
import { decodeStoreBrowseResponse, encodeStoreBrowseRequest } from "./store-browse-protobuf.js";

export const PLAYED_ELSEWHERE_REASON = 2;
const STORE_BROWSE_BATCH_SIZE = 60;
const STORE_BROWSE_CONCURRENCY = 4;
const STORE_ITEM_OK = 1;
const STORE_ITEM_ACCESS_DENIED = 15;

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
  const response = await fetch(path, { cache: "no-store", signal: AbortSignal.timeout(20000), ...options });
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

export async function readFamilyGames() {
  const steamId = readSteamId();
  const group = await requestProtobuf("/um/FamilyGroups/GetFamilyGroupForUser/", encodeFamilyGroupRequest(steamId), "读取 Steam 家庭");
  const groupId = decodeFamilyGroupId(group);
  if (groupId === 0n) throw new Error("当前账号未加入 Steam 家庭");
  const library = await requestProtobuf("/um/FamilyGroups/GetSharedLibraryApps/", encodeSharedLibraryRequest(groupId, steamId), "读取 Steam 家庭库");
  return decodeSharedLibrary(library, steamId);
}

export async function readStoreState() {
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
    ignored: new Map(Object.entries(rgIgnoredApps).map(([appId, reason]) => [Number(appId), reason])),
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

export async function readStoreVisibility(appIds) {
  const language = readPageConfig("config")?.LANGUAGE;
  const countryCode = readPageConfig("userinfo")?.country_code;
  if (!language || !countryCode) throw new Error("无法读取 Steam 商店语言或地区，请刷新页面后重新预览");

  const statuses = new Map();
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
          timestamp: new Date().toISOString(), appIds: batch,
        }, error);
        for (const appId of batch) statuses.set(appId, { group: "unknown", message: error.message });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(STORE_BROWSE_CONCURRENCY, Math.ceil(appIds.length / STORE_BROWSE_BATCH_SIZE)) }, consume));
  return statuses;
}

export function createIgnoreWriter() {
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
