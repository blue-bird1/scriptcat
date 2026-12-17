const VARINT = 0;
const FIXED64 = 1;
const BYTES = 2;
const FIXED32 = 5;
const textDecoder = new TextDecoder();

function writeVarint(value) {
  const bytes = [];
  while (value > 127n) {
    bytes.push(Number(value & 127n) | 128);
    value >>= 7n;
  }
  bytes.push(Number(value));
  return bytes;
}

export function encodeFamilyGroupRequest(steamId) {
  return btoa(String.fromCharCode(8, ...writeVarint(BigInt(steamId))));
}

export function encodeSharedLibraryRequest(groupId, steamId) {
  const bytes = Uint8Array.of(9, 0, 0, 0, 0, 0, 0, 0, 0, 16, 1, 24, 0, 56, 0, 65, 0, 0, 0, 0, 0, 0, 0, 0);
  const view = new DataView(bytes.buffer);
  view.setBigUint64(1, BigInt(groupId), true);
  view.setBigUint64(16, BigInt(steamId), true);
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
    throw new Error("Steam 家庭库响应含有无效的 protobuf 整数");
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
        if (offset + length > view.byteLength) throw new Error("Steam 家庭库响应的 protobuf 字段不完整");
        value = new DataView(view.buffer, view.byteOffset + offset, length);
        offset += length;
        break;
      }
      case FIXED32:
        offset += 4;
        break;
      default:
        throw new Error(`Steam 家庭库响应含有无法识别的 protobuf 线型：${wire}`);
    }
    yield { field: tag >>> 3, wire, value };
  }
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
