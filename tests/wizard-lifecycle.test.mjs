import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {fixtureServer} from './helpers/server.mjs';

for (const [nextSlug, reportStatus] of [['job-b',200],['job-a',200],['job-b',500]]) {
test('delayed report cannot repopulate a replaced run ('+nextSlug+', HTTP '+reportStatus+')',async t=>{
  const f=await fixtureServer(t),browser=await chromium.launch({headless:true});t.after(()=>browser.close());
  const page=await browser.newPage();let slug='job-a',generated=false,release,requested;
  const gate=new Promise(resolve=>release=resolve), seen=new Promise(resolve=>requested=resolve);
  await page.addInitScript(()=>{
    const fetch=window.fetch.bind(window);
    window.fetch=async(...args)=>{
      const r=await fetch(...args);
      if(String(args[0]).endsWith('/report.json')){
        const json=r.json.bind(r);r.json=async()=>{const j=await json();setTimeout(()=>window.reportHandled=true,0);return j;};
      }
      return r;
    };
  });
  await page.route('**/api/**',async route=>{
    const p=new URL(route.request().url()).pathname;let j;
    if(p==='/api/jobs')j={jobs:[]};
    else if(p==='/api/prepare')j={slug};
    else if(p.endsWith('/prepare'))j={winStart:10,winDur:30,tsFile:'Demo.ts',winReason:'manual',lyricsSource:'lrclib',lyrics:[{src:10,text:'Hello world'}]};
    else if(p==='/api/generate'){generated=true;j={slug};}
    else j={done:true,error:null,step:generated?11:3,song:'Demo',alive:true};
    return route.fulfill({contentType:'application/json',body:JSON.stringify(j)});
  });
  await page.route('**/output/job-a/report.json',async route=>{requested();await gate;await route.fulfill({status:reportStatus,contentType:'application/json',body:JSON.stringify({render:{file:'old-master.mp4',resolution:'540x960',duration:30},outro:{skipped:true}})});});
  await page.goto(f.base);await page.fill('#song','Artist - Demo');await page.click('#prepBtn');await page.waitForSelector('#step2Card:not(.hidden)');
  await page.click('#genBtn');await seen;await page.waitForSelector('#step3Card:not(.hidden)');
  await page.click('#newJobBtn');slug=nextSlug;generated=false;await page.fill('#song','Artist - Next');await page.click('#prepBtn');await page.waitForSelector('#step2Card:not(.hidden)');
  release();await page.waitForFunction(()=>window.reportHandled);
  const result=await page.evaluate(()=>({src:document.getElementById('videoPlayer').getAttribute('src'),hidden:document.getElementById('videoWrap').classList.contains('hidden'),links:[...document.querySelectorAll('#links a')].map(a=>a.getAttribute('href')),message:document.getElementById('resultMsg').textContent}));
  assert.equal(result.src,null,'old job media must stay cleared after replacing the job');
  assert.equal(result.hidden,true);assert.deepEqual(result.links,[]);assert.equal(result.message,'');
});
}


test('a delayed generate status cannot reopen results or lock controls after going back',async t=>{
  const f=await fixtureServer(t),browser=await chromium.launch({headless:true});t.after(()=>browser.close());
  const page=await browser.newPage();let slug='job-a',phase='prepare',held=false,release,requested;
  const gate=new Promise(resolve=>release=resolve), seen=new Promise(resolve=>requested=resolve);
  await page.addInitScript(()=>{
    const fetch=window.fetch.bind(window);
    window.fetch=async(...args)=>{
      const tracked=window.trackOldStatus===true&&String(args[0]).endsWith('/status');
      const r=await fetch(...args);
      if(tracked){const json=r.json.bind(r);r.json=async()=>{const j=await json();setTimeout(()=>window.oldStatusHandled=true,0);return j;};}
      return r;
    };
  });
  await page.route('**/api/**',async route=>{
    const p=new URL(route.request().url()).pathname;let j;
    if(p==='/api/jobs')j={jobs:[]};
    else if(p==='/api/prepare')j={slug};
    else if(p.endsWith('/prepare'))j={winStart:10,winDur:30,tsFile:'Demo.ts',winReason:'manual',lyricsSource:'lrclib',lyrics:[{src:10,text:'Hello world'}]};
    else if(p==='/api/generate'){phase='generate';j={slug};}
    else if(phase==='generate'&&!held){held=true;requested();await gate;j={done:true,error:null,step:11,song:'Old job'};}
    else j={done:true,error:null,step:3,song:'New job'};
    return route.fulfill({contentType:'application/json',body:JSON.stringify(j)});
  });
  await page.route('**/report.json',route=>route.fulfill({contentType:'application/json',body:JSON.stringify({outro:{skipped:true}})}));
  await page.goto(f.base);await page.fill('#song','Artist - Demo');await page.click('#prepBtn');await page.waitForSelector('#step2Card:not(.hidden)');
  await page.evaluate(()=>window.trackOldStatus=true);await page.click('#genBtn');await seen;
  await page.evaluate(()=>window.trackOldStatus=false);await page.click('#backBtn');slug='job-b';phase='prepare';
  await page.fill('#song','Artist - Next');await page.click('#prepBtn');await page.waitForSelector('#step2Card:not(.hidden)');
  release();await page.waitForFunction(()=>window.oldStatusHandled);
  assert.equal(await page.isVisible('#step2Card'),true,'old status must not replace the current editor');
  assert.equal(await page.isEnabled('#genBtn'),true,'current run controls must not stay locked by the old submission');
  assert.equal(await page.getAttribute('#videoPlayer','src'),null);
});
