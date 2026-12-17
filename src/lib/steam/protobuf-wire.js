export const VARINT = 0;
export const FIXED64 = 1;
export const BYTES = 2;
const FIXED32 = 5;

export function writeVarint(value) {
  const bytes = [];
  while (value > 127n) {
    bytes.push(Number(value & 127n) | 128);
    value >>= 7n;
  }
  bytes.push(Number(value));
  return bytes;
}

export function encodeBase64(bytes) {
  return btoa(String.fromCharCode(...bytes));
}

export function* readFields(view) {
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
