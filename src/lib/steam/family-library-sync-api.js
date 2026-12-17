import {
  decodeFamilyGroupId,
  decodeSharedLibrary,
  encodeFamilyGroupRequest,
  encodeSharedLibraryRequest,
} from "./family-library-protobuf.js";

export const PLAYED_ELSEWHERE_REASON = 2;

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

async function requestFamily(method, payload, label) {
  const query = new URLSearchParams({ input_protobuf_encoded: payload });
  const response = await request(`/um/FamilyGroups/${method}/?${query}`, { label });
  const result = response.headers.get("x-eresult");
  if (result !== "1") throw new Error(`${label}失败（Steam EResult：${result ?? "缺失"}）`);
  return new Uint8Array(await response.arrayBuffer());
}

export async function readFamilyGames() {
  const steamId = readSteamId();
  const group = await requestFamily("GetFamilyGroupForUser", encodeFamilyGroupRequest(steamId), "读取 Steam 家庭");
  const groupId = decodeFamilyGroupId(group);
  if (groupId === 0n) throw new Error("当前账号未加入 Steam 家庭");
  const library = await requestFamily("GetSharedLibraryApps", encodeSharedLibraryRequest(groupId, steamId), "读取 Steam 家庭库");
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
