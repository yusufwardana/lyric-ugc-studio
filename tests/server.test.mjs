import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import {fixtureServer,post} from './helpers/server.mjs';

test('media returns full bytes, bounded/open/suffix ranges and HEAD metadata',async t=>{
  const {root,base}=await fixtureServer(t);
  await fs.writeFile(path.join(root,'output/demo/audio.wav'),'0123456789');
  const url=base+'/output/demo/audio.wav';
  for(const [range,status,body,contentRange] of [[null,200,'0123456789',null],['bytes=2-5',206,'2345','bytes 2-5/10'],['bytes=7-',206,'789','bytes 7-9/10'],['bytes=-3',206,'789','bytes 7-9/10'],['bytes=8-99',206,'89','bytes 8-9/10'],['bytes=-99',206,'0123456789','bytes 0-9/10']]){
    const r=await fetch(url,{headers:range?{range}:{}});
    assert.equal(r.status,status); assert.equal(r.headers.get('content-range'),contentRange);
    assert.equal(r.headers.get('accept-ranges'),'bytes'); assert.equal(r.headers.get('content-type'),'audio/wav');
    assert.equal(await r.text(),body);
  }
  const head=await fetch(url,{method:'HEAD',headers:{range:'bytes=2-5'}});
  assert.equal(head.status,200); assert.equal(head.headers.get('content-length'),'10'); assert.equal(await head.text(),'');
});

test('unsatisfiable ranges are 416; malformed or multipart ranges are ignored',async t=>{
  const {root,base}=await fixtureServer(t);
  await fs.writeFile(path.join(root,'output/demo/data.mp4'),'0123456789');
  await fs.writeFile(path.join(root,'output/demo/empty.mp4'),'');
  for(const range of ['bytes=10-','bytes=4-2','bytes=-0']){
    const r=await fetch(base+'/output/demo/data.mp4',{headers:{range}});
    assert.equal(r.status,416,range); assert.equal(r.headers.get('content-range'),'bytes */10'); await r.arrayBuffer();
  }
  for(const range of ['bytes=-','bytes=0-1,4-5','units=1-2','bytes=oops']){
    const r=await fetch(base+'/output/demo/data.mp4',{headers:{range}});
    assert.equal(r.status,200,range); assert.equal(await r.text(),'0123456789');
  }
  const r=await fetch(base+'/output/demo/empty.mp4',{headers:{range:'bytes=0-'}});
  assert.equal(r.status,416); assert.equal(r.headers.get('content-range'),'bytes */0'); await r.arrayBuffer();
});

test('output path cannot read sibling-prefix directories or junction targets',async t=>{
  const {root,base}=await fixtureServer(t);
  const outside=path.join(root,'output-archive'); await fs.mkdir(outside); await fs.writeFile(path.join(outside,'secret.txt'),'private');
  for(const relative of ['%2e%2e%2foutput-archive/secret.txt','%2e%2e%5coutput-archive%5csecret.txt']){
    const r=await fetch(base+'/output/'+relative); assert.equal(r.status,404); await r.arrayBuffer();
  }
  await fs.symlink(outside,path.join(root,'output/linked'),process.platform==='win32'?'junction':'dir');
  const r=await fetch(base+'/output/linked/secret.txt'); assert.equal(r.status,404); await r.arrayBuffer();
  const malformed=await fetch(base+'/output/%ZZ'); assert.equal(malformed.status,400);
});

test('invalid JSON shapes/options are rejected before a job is started',async t=>{
  const {base}=await fixtureServer(t);
  for(const data of [null,[],{}, {song:'Demo',res:720},{song:'Demo',start:-1},{song:'Demo',duration:9},{song:'Demo',duration:'Infinity'},{song:'Demo',whisperModel:'large'},{song:'Demo',theme:'unknown'},{song:'Demo',full:'false'},{song:'Demo',outro:'false'},{song:'Demo',smoke:-5}]){
    const r=await post(base,'/api/generate',data); assert.equal(r.status,400,JSON.stringify(data)); assert.ok((await r.json()).error);
  }
  assert.equal((await fetch(base+'/api/jobs')).status,200);
});

test('prepare accepts start zero and immediately replaces stale finished status',async t=>{
  const f=await fixtureServer(t);
  await fs.mkdir(path.join(f.root,'output/artist-demo'),{recursive:true});
  await fs.writeFile(path.join(f.root,'output/artist-demo/status.json'),JSON.stringify({done:true,step:11}));
  const r=await post(f.base,'/api/prepare',{song:'Artist - Demo',start:0,duration:20,res:540});assert.equal(r.status,200);
  const args=await f.args();assert.equal(args[args.indexOf('--start')+1],'0');assert.ok(args.includes('--prepare-only'));
  const status=await fetch(f.base+'/api/jobs/artist-demo/status').then(r=>r.json());assert.equal(status.done,false);assert.equal(status.step,0);
});

test('wizard forwards zero start and explicit options to the child CLI',async t=>{
  const f=await fixtureServer(t);
  const r=await post(f.base,'/api/generate',{slug:'demo',lyrics:'[ 0.00s] Hello',ts:'Custom.ts',start:0,duration:20,res:1080,full:true,outro:true,whisperModel:'medium',theme:'rose-neon',branch:'feature/demo',termNote:"done 'ok'"});
  assert.equal(r.status,200); const args=await f.args();
  for(const [flag,value] of [['--start','0'],['--duration','20'],['--res','1080'],['--ts','Custom.ts'],['--whisper-model','medium'],['--theme','rose-neon'],['--branch','feature/demo'],['--term-note',"done 'ok'"]]) assert.equal(args[args.indexOf(flag)+1],value,flag);
  assert.ok(args.includes('--full')); assert.ok(args.includes('--outro')); assert.ok(args.includes('--reuse'));
  assert.equal(await fs.readFile(path.join(f.root,'output/demo/lyrics_edit.txt'),'utf8'),'[ 0.00s] Hello\n');
});

test('legacy direct generation accepts zero and false flags without enabling them',async t=>{
  const f=await fixtureServer(t);
  const r=await post(f.base,'/api/generate',{song:'Artist - Demo',start:0,full:false,outro:false}); assert.equal(r.status,200);
  const args=await f.args(); assert.equal(args[args.indexOf('--start')+1],'0'); assert.ok(!args.includes('--full'));assert.ok(!args.includes('--outro'));
});

test('only one job starts when request bodies finish concurrently',async t=>{
  const {base}=await fixtureServer(t);
  const requests=[0,1].map(()=>{
    let done;const result=new Promise(resolve=>{done=resolve;});
    const req=http.request(base+'/api/generate',{method:'POST',headers:{'content-type':'application/json',Expect:'100-continue'}},r=>{r.resume();r.on('end',()=>done(r.statusCode));});
    const ready=once(req,'continue');
    req.flushHeaders(); return {req,result,ready};
  });
  await Promise.all(requests.map(x=>x.ready));
  for(const {req} of requests) req.end(JSON.stringify({song:'Demo'}));
  assert.deepEqual((await Promise.all(requests.map(x=>x.result))).sort(),[200,409]);
});

test('job list uses output directory identity even when CLI slug is title-only',async t=>{
  const f=await fixtureServer(t);await fs.writeFile(path.join(f.root,'output/demo/status.json'),JSON.stringify({slug:'title-only',song:'Artist - Title'}));
  const j=await fetch(f.base+'/api/jobs').then(r=>r.json());assert.equal(j.jobs[0].slug,'demo');
});

test('LRCLIB search endpoint returns only synced matches and validates the query',async t=>{
  const stub=http.createServer((req,res)=>{
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify([
      {id:1,trackName:'Sinarengan',artistName:'Denny Caknan',albumName:'Album',duration:200,syncedLyrics:'[00:01.00] satu'},
      {id:2,trackName:'Sinarengan',artistName:'Band Lain',duration:200,syncedLyrics:'[00:01.00] satu'},
      {id:3,trackName:'Sinarengan',artistName:'Denny Caknan',duration:200,syncedLyrics:null,plainLyrics:'satu'},
    ]));
  });
  stub.listen(0,'127.0.0.1');await once(stub,'listening');t.after(()=>new Promise(resolve=>stub.close(resolve)));
  const {base}=await fixtureServer(t,{LRCLIB_BASE:'http://127.0.0.1:'+stub.address().port});
  assert.equal((await fetch(base+'/api/lrclib/search?q=a')).status,400);
  assert.equal((await fetch(base+'/api/lrclib/search')).status,400);
  const r=await fetch(base+'/api/lrclib/search?q='+encodeURIComponent('Denny Caknan Sinarengan'));
  assert.equal(r.status,200);const body=await r.json();
  assert.equal(body.results.length,1);assert.equal(body.results[0].id,1);assert.equal(body.results[0].synced,true);
});

test('prepare forwards the selected LRCLIB track and enforces LRCLIB-only by default',async t=>{
  const f=await fixtureServer(t);
  const r=await post(f.base,'/api/prepare',{song:'Denny Caknan - Sinarengan',artist:'Denny Caknan',title:'Sinarengan',lrclibId:123,trackDuration:200,allowWhisper:false});
  assert.equal(r.status,200);const args=await f.args();
  assert.equal(args[args.indexOf('--lrclib-id')+1],'123');
  assert.equal(args[args.indexOf('--lrclib-duration')+1],'200');
  assert.equal(args[args.indexOf('--artist')+1],'Denny Caknan');
  assert.equal(args[args.indexOf('--title')+1],'Sinarengan');
  assert.ok(args.includes('--lrclib-only'));
});

test('allowWhisper lets prepare continue without a strict LRCLIB match',async t=>{
  const f=await fixtureServer(t);
  const g=await post(f.base,'/api/prepare',{song:'Artist - Demo',allowWhisper:true});
  assert.equal(g.status,200);assert.ok(!(await f.args()).includes('--lrclib-only'));
});

test('prepare rejects invalid LRCLIB fields before starting a job',async t=>{
  const f=await fixtureServer(t);
  for(const data of [{song:'Artist - Demo',lrclibId:-1},{song:'Artist - Demo',lrclibId:'abc'},{song:'Artist - Demo',trackDuration:0},{song:'Artist - Demo',trackDuration:'Infinity'},{song:'Artist - Demo',allowWhisper:'yes'}]){
    assert.equal((await post(f.base,'/api/prepare',data)).status,400,JSON.stringify(data));
  }
});
