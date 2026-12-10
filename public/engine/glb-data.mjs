// 新增的绑定矩阵和形变数据都按 4 字节对齐，原始顶点、索引和贴图的起始位置不变。
export function appendGlbData(doc, binary, extras) {
  const length = extras.reduce((sum, block) => sum + block.byteLength, binary.byteLength);
  doc.buffers[0].byteLength = length;
  const json = new TextEncoder().encode(JSON.stringify(doc));
  const padded = Math.ceil(json.length / 4) * 4;
  const output = new Uint8Array(28 + padded + length);
  const header = new DataView(output.buffer);
  header.setUint32(0, 0x46546c67, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, output.length, true);
  header.setUint32(12, padded, true);
  header.setUint32(16, 0x4e4f534a, true);
  output.fill(0x20, 20, 20 + padded);
  output.set(json, 20);
  header.setUint32(20 + padded, length, true);
  header.setUint32(24 + padded, 0x004e4942, true);
  let offset = 28 + padded;
  for (const block of [binary, ...extras]) {
    output.set(new Uint8Array(block.buffer, block.byteOffset, block.byteLength), offset);
    offset += block.byteLength;
  }
  return output;
}
