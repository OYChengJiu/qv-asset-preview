import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readAudioMetadata } from '../src/features/audio/audio-metadata.js';

const read = (...parts) => readAudioMetadata(new Blob(parts));

test('WAV 越过奇数字节附加块，按文件头读取原始采样率和码率', async () => {
  const header = Buffer.alloc(46);
  header.write('RIFF');
  header.write('WAVEJUNK', 8);
  header.writeUInt32LE(1, 16);
  header.write('fmt ', 22);
  header.writeUInt32LE(16, 26);
  header.writeUInt16LE(1, 30);
  header.writeUInt16LE(2, 32);
  header.writeUInt32LE(44100, 34);
  header.writeUInt32LE(176400, 38);
  header.writeUInt16LE(4, 42);
  header.writeUInt16LE(16, 44);
  assert.deepEqual(await read(header), {
    sampleRate: 44100, channels: 2, codec: 'PCM 16-bit LE', bitrate: 1411200,
  });
});

test('FLAC 从 STREAMINFO 的连续位字段读取高采样率、多声道和位深', async () => {
  const header = Buffer.alloc(42);
  header.write('fLaC');
  header.writeUInt32BE(0x80000022, 4);
  header.writeUInt32BE(0x2ee00b71, 18);
  assert.deepEqual(await read(header), { sampleRate: 192000, channels: 6, codec: 'FLAC 24-bit' });
});

test('MP3 略过大型 ID3v2 标签，区分 MPEG 版本，不以首帧猜测平均码率', async () => {
  const frame = Buffer.from([0xff, 0xfb, 0x90, 0x64]);
  const source = new Blob([Buffer.from([73, 68, 51, 4, 0, 16, 0, 8, 0, 0]), Buffer.alloc(131072 + 10), frame]);
  let bytesRead = 0;
  const file = { slice(start, end) {
    const part = source.slice(start, end);
    bytesRead += part.size;
    return part;
  } };
  assert.deepEqual(await readAudioMetadata(file), { sampleRate: 44100, channels: 2, codec: 'MPEG-1 Layer III' });
  assert.ok(bytesRead < 66000);
  assert.deepEqual(await read(Buffer.from([0xff, 0xf3, 0x84, 0xc0])), {
    sampleRate: 24000, channels: 1, codec: 'MPEG-2 Layer III',
  });
  assert.equal((await read(Buffer.from([0xff, 0xe3, 0x88, 0xc0]))).sampleRate, 8000);
});

test('Ogg 读取 Vorbis 和 Opus 标识包，Opus 原始采样率未知时留空', async () => {
  const page = Buffer.alloc(28);
  page.write('OggS');
  page[26] = 1;
  page[27] = 30;
  const vorbis = Buffer.alloc(30);
  vorbis.write('\x01vorbis');
  vorbis[11] = 2;
  vorbis.writeUInt32LE(48000, 12);
  assert.deepEqual(await read(page, vorbis), { codec: 'Vorbis', channels: 2, sampleRate: 48000 });
  const opus = Buffer.alloc(19);
  page[27] = opus.length;
  opus.write('OpusHead');
  opus[8] = opus[9] = 1;
  assert.deepEqual(await read(page, opus), { codec: 'Opus', channels: 1 });
  opus.writeUInt32LE(44100, 12);
  assert.deepEqual(await read(page, opus), { codec: 'Opus', channels: 1, sampleRate: 44100 });
});

test('头部截断、无效 MPEG 标记或文件不可读时不提供推测值', async () => {
  for (const header of ['', 'RIFF0000WAVEfmt ', 'OggS', 'ID3', 'fLaC', Buffer.from([0xff, 0xfb, 0x9c, 0])])
    assert.deepEqual(await read(header), {});
  assert.deepEqual(await readAudioMetadata({ slice() { throw Error('无法读取'); } }), {});
});
