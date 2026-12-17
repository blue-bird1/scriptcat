import { BYTES, VARINT, encodeBase64, readFields, writeVarint } from "./protobuf-wire.js";

const textEncoder = new TextEncoder();

function writeBytes(field, bytes) {
  return [(field << 3) | BYTES, ...writeVarint(BigInt(bytes.length)), ...bytes];
}

export function encodeStoreBrowseRequest(appIds, { language, countryCode }) {
  const items = appIds.flatMap((appId) => writeBytes(1, [8, ...writeVarint(BigInt(appId))]));
  const context = [
    ...writeBytes(1, textEncoder.encode(language)),
    ...writeBytes(3, textEncoder.encode(countryCode)),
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

export function decodeStoreBrowseResponse(bytes) {
  const items = new Map();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (const { field, wire, value } of readFields(view)) {
    if (field !== 1 || wire !== BYTES) continue;
    const { appId, ...item } = decodeStoreItem(value);
    items.set(appId, item);
  }
  return items;
}
