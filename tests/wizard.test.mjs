import test, {before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {fixtureServer} from './helpers/server.mjs';
let browser;
before(async()=>{browser=await chromium.launch({headless:true});});
after(async()=>{await browser?.close();});
async function wizard(t){
  const f=await fixtureServer(t); const page=await browser.newPage(); t.after(()=>page.close());
  const state={generated:[],failGenerate:false,reportStatus:200,report:{render:{file:'master name.mp4',resolution:'540x960',duration:0.5},outro:{skipped:true}},done:false};
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());let data={};
    if(url.pathname==='/api/jobs') data={jobs:[]};
    else if(url.pathname==='/api/prepare') data={slug:'demo'};
    else if(url.pathname.endsWith('/prepare')) data={winStart:10,winDur:30,tsFile:'Demo.ts',winReason:'manual',lyricsSource:'lrclib',lyrics:[{src:10,text:'Hello world'}]};
    else if(url.pathname==='/api/generate'){
      state.generated.push(route.request().postDataJSON());
      if(state.failGenerate)return route.abort('failed');
      data={slug:'demo'};
    } else data={done:state.generated.length?state.done:true,step:state.generated.length?11:3,song:'Demo',alive:true};
    await route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
  });
  await page.route('**/output/demo/report.json',route=>route.fulfill({status:state.reportStatus,contentType:'application/json',body:JSON.stringify(state.report)}));
  await page.goto(f.base);
  await page.fill('#song','Artist - Demo'); await page.selectOption('#res','1080'); await page.selectOption('#full','1'); await page.click('#prepBtn');
  await page.waitForSelector('#step2Card:not(.hidden)');
  await page.evaluate(()=>{const a=document.getElementById('audioPlayer');Object.defineProperty(a,'duration',{value:120,configurable:true});Object.defineProperty(a,'currentTime',{value:0,writable:true,configurable:true});a.dispatchEvent(new Event('loadedmetadata'));});
  return {page,state};
}

test('audio start/end controls preserve the chosen times and reject invalid end',async t=>{
  const {page}=await wizard(t);
  await page.evaluate(()=>document.getElementById('audioPlayer').currentTime=13.27);await page.click('#setStartBtn');assert.equal(await page.inputValue('#winStart'),'13.27');
  await page.evaluate(()=>document.getElementById('audioPlayer').currentTime=45.81);await page.click('#setEndBtn');assert.equal(await page.inputValue('#winDur'),'32.54');
  await page.evaluate(()=>document.getElementById('audioPlayer').currentTime=8);await page.click('#setEndBtn');
  assert.equal(await page.inputValue('#winDur'),'32.54');assert.match(await page.textContent('#audioMsg'),/akhir|durasi|10/i);
});

test('generate sends the selected options and stops audio preview',async t=>{
  const {page,state}=await wizard(t); assert.equal(await page.inputValue('#res2'),'1080');assert.equal(await page.inputValue('#full2'),'1');
  await page.selectOption('#whisperModel','medium');await page.selectOption('#outroOpt','1');await page.selectOption('#themeOpt','cyber-cyan');await page.fill('#branchOpt','feature/demo');await page.fill('#termNoteOpt',"done 'ok'");await page.fill('#ts2','Custom.ts');
  await page.evaluate(()=>{window.pauseCount=0;document.getElementById('audioPlayer').pause=()=>window.pauseCount++;});
  await page.click('#genBtn');await page.waitForFunction(()=>document.getElementById('genStatus').className==='');
  assert.deepEqual(state.generated[0],{slug:'demo',lyrics:'[ 10.00s]  Hello world',ts:'Custom.ts',start:'10',duration:'30',res:'1080',full:true,whisperModel:'medium',outro:true,theme:'cyber-cyan',branch:'feature/demo',termNote:"done 'ok'"});
  assert.ok(await page.evaluate(()=>window.pauseCount>0));
});

test('invalid window and source bounds block generation with inline errors',async t=>{
  const {page,state}=await wizard(t);
  for(const [start,duration] of [['-1','30'],['0','9'],['110','20'],['','20']]){
    await page.fill('#winStart',start);await page.fill('#winDur',duration);await page.click('#genBtn');
    assert.equal(state.generated.length,0);assert.ok((await page.textContent('#genMsg')).length>0);assert.equal(await page.isEnabled('#genBtn'),true);
  }
});

test('a failed generate request shows recovery and unlocks its button',async t=>{
  const {page,state}=await wizard(t);state.failGenerate=true;await page.click('#genBtn');
  await page.waitForFunction(()=>!document.getElementById('genBtn').disabled,{},{timeout:3000});
  assert.match(await page.textContent('#genMsg'),/gagal|koneksi/i);state.failGenerate=false;await page.click('#genBtn');
  assert.equal(state.generated.length,2);
});

test('result preview handles master-only, TikTok-only and absent media without stale state',async t=>{
  const {page,state}=await wizard(t);state.done=true;await page.click('#genBtn');await page.waitForSelector('#step3Card:not(.hidden)');
  assert.ok((await page.getAttribute('#videoPlayer','src')).includes('master%20name.mp4'));assert.equal(await page.locator('#links a').count(),2);assert.equal(await page.isVisible('#outroImg'),false);
  state.report={tiktok:{file:'tiktok.mp4',duration:0.5},outro:{skipped:true}};await page.evaluate(()=>pollGenerate());
  assert.ok((await page.getAttribute('#videoPlayer','src')).includes('tiktok.mp4'));assert.equal(await page.locator('#videoSwitch button').count(),1);
  state.report={outro:{skipped:true}};await page.evaluate(()=>pollGenerate());
  assert.equal(await page.isVisible('#videoWrap'),false);assert.equal(await page.getAttribute('#videoPlayer','src'),null);assert.equal(await page.locator('#links a').count(),1);
});

test('report fetch failure is visible and keeps a report link without old previews',async t=>{
  const {page,state}=await wizard(t);state.done=true;state.reportStatus=500;state.report={error:'Unavailable'};await page.click('#genBtn');
  await page.waitForSelector('#step3Card:not(.hidden)');await page.waitForFunction(()=>document.getElementById('resultMsg')?.textContent.length>0);
  assert.match(await page.textContent('#resultMsg'),/laporan|report/i);assert.equal(await page.locator('#links a').count(),1);assert.equal(await page.isVisible('#videoWrap'),false);
});

test('wizard controls reflow without horizontal overflow at mobile, tablet and desktop widths',async t=>{
  const {page}=await wizard(t);
  for(const width of [375,768,1280]){
    await page.setViewportSize({width,height:900});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),String(width));
    if(width===375){assert.ok(await page.locator('#setEndBtn').evaluate(el=>el.getBoundingClientRect().height>=44));}
  }
});
// Catch regressions where the selected variant and its visible affordance diverge.
test('video choices switch the actual player source and pressed state',async t=>{
  const {page,state}=await wizard(t);state.done=true;state.report={render:{file:'master.mp4',resolution:'1080x1920',duration:30},tiktok:{file:'tik.mp4',duration:30},outro:{skipped:false,frame:'project/preview/outro.png'}};
  await page.click('#genBtn');await page.waitForSelector('#step3Card:not(.hidden)');await page.waitForSelector('#videoSwitch button');
  await page.locator('#videoSwitch button').nth(1).click();assert.ok((await page.getAttribute('#videoPlayer','src')).includes('master.mp4'));
  assert.equal(await page.locator('#videoSwitch button').nth(1).getAttribute('aria-pressed'),'true');
  await page.click('#newJobBtn');assert.equal(await page.isVisible('#step1Card'),true);assert.equal(await page.getAttribute('#videoPlayer','src'),null);
});

test('audio failures keep a perceivable state and manual generation available',async t=>{
  const {page,state}=await wizard(t);await page.evaluate(()=>document.getElementById('audioPlayer').dispatchEvent(new Event('error')));
  assert.equal(await page.isEnabled('#setStartBtn'),false);assert.match(await page.textContent('#audioMsg'),/gagal|manual/i);
  await page.click('#genBtn');assert.equal(state.generated.length,1);
});

test('keyboard focus and visible text maintain readable contrast',async t=>{
  const {page}=await wizard(t);await page.focus('#winStart');await page.keyboard.press('Tab');assert.equal(await page.evaluate(()=>document.activeElement.id),'winDur');
  const result=await page.evaluate(()=>{
    const rgb=s=>(s.match(/[\d.]+/g)||[]).slice(0,3).map(Number);
    const l=c=>c.map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;}).reduce((a,x,i)=>a+x*[.2126,.7152,.0722][i],0);
    const failures=[];
    for(const el of document.querySelectorAll('h1,h2,p,label,button,.wstep,.muted')){
      if(!el.getClientRects().length||el.disabled||!el.textContent.trim())continue;
      const st=getComputedStyle(el);let node=el,bg='rgba(0, 0, 0, 0)';
      while(node){bg=getComputedStyle(node).backgroundColor;if(bg!=='rgba(0, 0, 0, 0)'&&bg!=='transparent')break;node=node.parentElement;}
      const a=l(rgb(st.color)),b=l(rgb(bg));const ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
      if(ratio<4.5)failures.push({id:el.id||el.tagName,ratio});
    }
    const focus=getComputedStyle(document.activeElement);return {failures,outline:focus.outlineStyle,width:focus.outlineWidth};
  });
  assert.deepEqual(result.failures,[]);assert.notEqual(result.outline,'none');assert.notEqual(result.width,'0px');
});

test('contact sheet scales proportionally on narrow screens',async t=>{
  const {page}=await wizard(t);await page.setViewportSize({width:375,height:900});
  const size=await page.evaluate(async()=>{
    showCard('step3Card');const img=document.getElementById('sheetImg');
    const loaded=new Promise(resolve=>img.onload=resolve);
    img.src='data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="854"></svg>';
    await loaded;img.classList.remove('hidden');const r=img.getBoundingClientRect();return {width:r.width,height:r.height};
  });
  assert.ok(Math.abs((size.width-2)/(size.height-2)-1440/854)<0.02,JSON.stringify(size));
});
