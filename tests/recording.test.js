import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {encodeWav} from '../recording.js';

test('WAV header and PCM preserve sample rate, length, clipping and polarity', async () => {
  const blob = encodeWav([new Float32Array([-2, -.5, 0]), new Float32Array([.5, 2])], 48000);
  const data = Buffer.from(await blob.arrayBuffer());
  assert.equal(blob.type, 'audio/wav');
  assert.equal(data.toString('ascii', 0, 4), 'RIFF');
  assert.equal(data.toString('ascii', 8, 12), 'WAVE');
  assert.equal(data.readUInt32LE(4), data.length - 8);
  assert.equal(data.readUInt16LE(20), 1);
  assert.equal(data.readUInt16LE(22), 1);
  assert.equal(data.readUInt32LE(24), 48000);
  assert.equal(data.readUInt32LE(28), 96000);
  assert.equal(data.readUInt16LE(34), 16);
  assert.equal(data.readUInt32LE(40), 10);
  assert.deepEqual(Array.from({length: 5}, (_, i) => data.readInt16LE(44 + i * 2)), [-32768, -16384, 0, 16384, 32767]);
});

test('worklet captures selected channel only while recording, without overlapping analysis frames', async () => {
  let Processor;
  const messages = [];
  const source = (await readFile(new URL('../feature-worklet.js', import.meta.url), 'utf8')).replace(/^import .*;\r?\n/, '');
  vm.runInNewContext(source, {
    FeatureExtractor: class {}, sampleRate: 48000, currentTime: 0,
    AudioWorkletProcessor: class { constructor() { this.port = {postMessage: data => messages.push(data)}; } },
    registerProcessor: (_name, value) => { Processor = value; }
  });
  const processor = new Processor();
  const input = [[new Float32Array([.2, .4]), new Float32Array([.6, .8])]];
  processor.process(input); assert.equal(messages.length, 0);
  processor.port.onmessage({data: {recordId: 1, channel: 'right'}});
  processor.process(input);
  assert.equal(messages[0].recordId, 1);
  assert.deepEqual([...messages[0].samples], [...input[0][1]]);
  processor.port.onmessage({data: {recordId: null}});
  processor.process(input); assert.equal(messages.length, 1);
  const wav = encodeWav([messages[0].samples], 48000);
  assert.equal(wav.size, 48);
});
