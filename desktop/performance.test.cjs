const {test}=require('node:test');
const assert=require('node:assert/strict');
const {timer}=require('./performance.cjs');
test('timings are opt-in, bounded to known stages, and emitted once',()=>{
  const original=process.env.CHEMEZ_PERF,log=console.info,records=[];
  console.info=value=>records.push(value);
  try{
    delete process.env.CHEMEZ_PERF;timer('chat.complete')();assert.equal(records.length,0);
    process.env.CHEMEZ_PERF='1';timer('arbitrary user text')();assert.equal(records.length,0);
    const finish=timer('backend.health');finish();finish();assert.equal(records.length,1);
    const result=JSON.parse(records[0]);assert.deepEqual(Object.keys(result).sort(),['ms','stage','type']);assert.equal(result.stage,'backend.health');assert.ok(result.ms>=0);
  }finally{console.info=log;if(original===undefined)delete process.env.CHEMEZ_PERF;else process.env.CHEMEZ_PERF=original;}
});
test('backend diagnostic forwarding strips everything except allowlisted numeric timings',()=>{
  const {timingReceiver}=require('./performance.cjs');const original=process.env.CHEMEZ_PERF,log=console.info,records=[];
  console.info=value=>records.push(JSON.parse(value));
  try{
    process.env.CHEMEZ_PERF='1';const receive=timingReceiver();
    receive('native error containing private data\n');receive('{"type":"timing","stage":"unknown","ms":4}\n');
    receive('{"type":"timing","stage":"chemistry","ms":');receive('12.5,"private":"must never be logged"}\n');
    assert.deepEqual(records,[{type:'timing',stage:'chemistry',ms:12.5}]);
  }finally{console.info=log;if(original===undefined)delete process.env.CHEMEZ_PERF;else process.env.CHEMEZ_PERF=original;}
});
