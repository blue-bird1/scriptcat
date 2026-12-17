import { BYTES, FIXED64, VARINT, encodeBase64, readFields, writeVarint } from "./protobuf-wire.js";

const textDecoder = new TextDecoder();

export function encodeFamilyGroupRequest(steamId) {
  return encodeBase64([8, ...writeVarint(BigInt(steamId))]);
}

export function encodeSharedLibraryRequest(groupId, steamId) {
  const bytes = Uint8Array.of(9, 0, 0, 0, 0, 0, 0, 0, 0, 16, 1, 24, 0, 56, 0, 65, 0, 0, 0, 0, 0, 0, 0, 0);
  const view = new DataView(bytes.buffer);
  view.setBigUint64(1, BigInt(groupId), true);
  view.setBigUint64(16, BigInt(steamId), true);
  return encodeBase64(bytes);
}

export function decodeFamilyGroupId(bytes) {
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

export function decodeSharedLibrary(bytes, steamId) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const account = BigInt(steamId);
  const games = new Map();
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
