import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ProgressNarrator, progressSentence } from './progress-speech.mjs';
import { BoardSpeaker } from './board-speaker.mjs';

const task = status => ({ status: 'running', plan: [{goal:'检查接口',status}, {goal:'验证语音',status:'pending'}], items:[{text:'PRIVATE_MESSAGE'}] });
test('startup introduction waits for speaker readiness, plays once and preserves the minute interval', async () => {
  let now=0; const said=[];
  const narrator=new ProgressNarrator({clock:()=>now,speak:async text=>{said.push(text);return true;}});
  await narrator.introduce('你好呀',true);assert.equal(said.length,0);
  await narrator.introduce('你好呀');assert.equal(narrator.introDone,true);
  await narrator.introduce('你好呀');assert.equal(said.length,1);
  await narrator.consider(task('inProgress'),'a');now=59000;
  await narrator.consider(task('completed'),'a');assert.equal(said.length,1);
  now=60000;await narrator.consider(task('completed'),'a');assert.equal(said.length,2);
});
test('one-minute interval, changed progress only, recording suppression and chat reset', async () => {
  let now=0; const said=[];
  const narrator=new ProgressNarrator({intervalSeconds:60,clock:()=>now,speak:async text=>said.push(text)});
  await narrator.consider(task('inProgress'),'a');
  now=59000; await narrator.consider(task('completed'),'a'); assert.equal(said.length,0);
  now=60000; await narrator.consider(task('completed'),'a',true); assert.equal(said.length,0);
  await narrator.consider(task('completed'),'a'); assert.equal(said.length,1);
  now=180000; await narrator.consider(task('completed'),'a'); assert.equal(said.length,1);
  await narrator.consider(task('inProgress'),'b'); assert.equal(said.length,1);
  assert.ok(!progressSentence(task('completed')).includes('PRIVATE_MESSAGE'));
});
test('chat changes during synthesis invalidate the queued speech', async () => {
  let now=0, finish; let current;
  const narrator=new ProgressNarrator({clock:()=>now,speak:async(_,check)=>{current=check;await new Promise(r=>finish=r);}});
  await narrator.consider(task('inProgress'),'a'); now=60000;
  const pending=narrator.consider(task('completed'),'a');
  await narrator.consider(task('inProgress'),'b'); assert.equal(current(),false); finish(); await pending;
});
test('board PCM upload waits for every chunk ACK and playback completion', async () => {
  const bridge=new EventEmitter();const speaker=new BoardSpeaker(bridge);speaker.speechSupported=true;
  const pcm=Buffer.alloc(5000,3); const chunks=[];
  bridge.wire=async(type,payload)=>{
    if(type===12)assert.equal(payload.readUInt32LE(4),pcm.length);
    if(type===13){assert.equal(payload.readUInt32LE(4),chunks.reduce((n,b)=>n+b.length,0));chunks.push(payload.subarray(8));}
    const reply=Buffer.concat([payload.subarray(0,4),Buffer.from([type===14?0:10])]);
    bridge.emit('wire',{type:31,payload:reply});
  };
  await speaker.speakPCM(pcm);assert.deepEqual(Buffer.concat(chunks),pcm);assert.equal(speaker.speechBusy,false);
});
