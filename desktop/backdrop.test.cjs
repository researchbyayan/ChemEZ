const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

test('watchBackdrop reports dark without spawning osascript/sips or polling timers, and stops when closed',async()=>{
  const window=new EventEmitter();window.webContents=new EventEmitter();
  window.isDestroyed=()=>false;window.getBounds=()=>({x:0,y:0,width:800,height:600});
  let calls=0,intervals=0;const sent=[];
  const context={module:{exports:{}},process:{platform:'darwin'},setTimeout:()=>1,clearTimeout:()=>{},setInterval:()=>{intervals++;return 1;},clearInterval:()=>{},require:name=>{
    if(name==='node:child_process')return {execFile:()=>{calls++;}};
    return require(name);
  }};
  vm.runInNewContext(readFileSync(require.resolve('./backdrop.cjs'),'utf8'),context);
  context.module.exports.watchBackdrop(window,value=>sent.push(value));
  window.webContents.emit('did-finish-load');
  window.emit('moved');window.emit('resize');window.emit('focus');
  assert.equal(calls,0);
  assert.equal(intervals,0);
  assert.deepEqual(sent,['dark']);
  window.emit('closed');
  window.webContents.emit('did-finish-load');
  assert.deepEqual(sent,['dark']);
});
