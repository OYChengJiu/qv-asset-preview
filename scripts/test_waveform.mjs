import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clockTime, extractPeaks, readWaveform } from '../src/features/audio/waveform.js';

function buffer(...tracks) {
  return { length: tracks[0].length, numberOfChannels: tracks.length, getChannelData: i => tracks[i] };
}

test('合并左右声道峰值，保留单侧及反相信号', () => {
  const audio = buffer([0, .1, .5, -.25], [.25, 0, -.5, -.5]);
  const peaks = extractPeaks(audio);
  assert.deepEqual(peaks, new Float32Array([.5, .2, 1, 1]));
  assert.deepEqual(extractPeaks(buffer([0, 0])), new Float32Array([0, 0]));
});

test('长音频的最后一次瞬态不会被等距采样遗漏', () => {
  const samples = new Float32Array(44101);
  samples[0] = -.25;
  samples[samples.length - 1] = .5;
  const peaks = extractPeaks(buffer(samples));
  assert.equal(peaks[0], .5);
  assert.equal(peaks.at(-1), 1);
  assert.equal(peaks.length, 8192);
});

test('超出波形解码预算时不读取整个音源', async () => {
  const source = {size: 150 * 1024 ** 2, arrayBuffer: () => assert.fail()};
  assert.equal(await readWaveform(source, 100, {}, new AbortController().signal), null);
});

test('短音效精度、分钟及小时进位', () => {
  assert.equal(clockTime(.051, true), '00:00.05');
  assert.equal(clockTime(59.999, true), '01:00.00');
  assert.equal(clockTime(3659.1), '01:00:59');
});
