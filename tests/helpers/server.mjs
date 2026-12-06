import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export async function fixtureServer(t, extraEnv = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ugc-test-'));
  await fs.copyFile(path.join(repo, 'server.mjs'), path.join(root, 'server.mjs'));
  await fs.cp(path.join(repo, 'scripts'), path.join(root, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(root, 'public'));
  await fs.copyFile(path.join(repo, 'public/index.html'), path.join(root, 'public/index.html'));
  await fs.mkdir(path.join(root, 'output/demo/project/assets'), { recursive: true });
  await fs.writeFile(path.join(root, 'output/demo/prepare.json'), JSON.stringify({song:'Artist - Demo',winStart:42,winDur:30,tsFile:'Demo.ts'}));
  await fs.writeFile(path.join(root, 'ugc.mjs'), 
    "import fs from 'node:fs'; import {fileURLToPath} from 'node:url'; fs.writeFileSync(fileURLToPath(new URL('./args.json',import.meta.url)),JSON.stringify(process.argv.slice(2))); fs.writeFileSync(fileURLToPath(new URL('./job-pid',import.meta.url)),String(process.pid)); setTimeout(()=>{},60000);");
  const reserve = net.createServer();
  reserve.listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const port = reserve.address().port;
  await new Promise(resolve => reserve.close(resolve));
  const child = spawn(process.execPath, ['server.mjs'], {cwd:root,env:{...process.env,...extraEnv,PORT:String(port)},stdio:['ignore','pipe','pipe']});
  let log = '';
  child.stdout.on('data', b => { log += b; });
  child.stderr.on('data', b => { log += b; });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid',String(child.pid),'/T','/F'],{stdio:'ignore'});
      else {
        try { const pid=Number(await fs.readFile(path.join(root,'job-pid'),'utf8')); if(pid>0)process.kill(-pid,'SIGKILL'); } catch { /* no job started */ }
        child.kill();
      }
      await Promise.race([exited, delay(3000)]);
    }
    await fs.rm(root, {recursive:true,force:true});
  });
  for (let i=0; !log.includes('Lyric //VSCode UI:'); i++) {
    if (child.exitCode !== null || i > 100) throw new Error('Server failed: '+log);
    await delay(20);
  }
  const base = 'http://127.0.0.1:'+port;
  return {root,base,child,async args(){
    for(let i=0;i<100;i++) {try{return JSON.parse(await fs.readFile(path.join(root,'args.json'),'utf8'));}catch{await delay(20);}}
    throw new Error('Job did not launch: '+log);
  }};
}
export const post = (base, route, data) => fetch(base+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
