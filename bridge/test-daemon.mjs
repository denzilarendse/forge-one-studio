import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const here=resolve(new URL('.',import.meta.url).pathname);
const home=mkdtempSync(join(tmpdir(),'forge-daemon-test-'));
const workspace=join(home,'workspace');
const envFile=join(here,'.forge-bridge.env');
const backup=existsSync(envFile)?readFileSync(envFile):null;
const port='39921';
const baseEnv={...process.env,HOME:home,FORGE_WORKSPACE_ROOT:workspace,FORGE_BRIDGE_PORT:port};
delete baseEnv.PREFIX;
function run(script,args=[],env=baseEnv){return spawnSync('/bin/bash',[join(here,script),...args],{encoding:'utf8',env});}
function tokenFromEnv(){const text=readFileSync(envFile,'utf8');return text.match(/^export FORGE_BRIDGE_TOKEN="([^"]+)"$/m)?.[1]||'';}
const checks=[];
function check(name,ok,detail=''){checks.push(Boolean(ok));console.log(`${ok?'PASS':'FAIL'} ${name}${detail?` — ${detail}`:''}`)}
try{
  let r=run('setup-termux.sh');
  const token1=tokenFromEnv();
  check('first setup creates hidden fallback token',r.status===0&&token1.length>=32&&!r.stdout.includes(token1));
  r=run('setup-termux.sh');
  const token2=tokenFromEnv();
  check('repeated setup preserves existing token',r.status===0&&token1===token2);

  // setup writes the default port; adjust only the test env file port without touching the token.
  let cfg=readFileSync(envFile,'utf8').replace('export FORGE_BRIDGE_PORT=38791',`export FORGE_BRIDGE_PORT=${port}`);
  const { writeFileSync }=await import('node:fs');
  writeFileSync(envFile,cfg,'utf8');

  r=run('forge-daemon.sh',['start']);
  check('background daemon starts healthy',r.status===0&&/started in background|already reachable|already running/.test(r.stdout),r.stderr.trim());
  await sleep(100);
  r=run('forge-daemon.sh',['status']);
  check('background daemon status reports healthy',r.status===0&&/HEALTHY/.test(r.stdout));
  r=run('forge-daemon.sh',['restart']);
  check('background daemon restarts cleanly',r.status===0&&/started in background/.test(r.stdout));

  r=run('forge-autostart.sh',['install']);
  const bootFile=join(home,'.termux','boot','forge-one-studio.sh');
  check('Termux boot autostart entry is generated',r.status===0&&existsSync(bootFile)&&readFileSync(bootFile,'utf8').includes('forge-daemon.sh'));
  r=run('forge-autostart.sh',['status']);
  check('autostart status detects installed entry',r.status===0&&/INSTALLED/.test(r.stdout));
  r=run('forge-autostart.sh',['remove']);
  check('autostart entry can be removed',r.status===0&&!existsSync(bootFile));

  r=run('forge-daemon.sh',['stop']);
  check('background daemon stops cleanly',r.status===0&&/stopped|not running/.test(r.stdout));

  if(checks.every(Boolean))console.log(`\n${checks.length}/${checks.length} daemon/autostart checks passed`);
  else process.exitCode=1;
} finally {
  try{run('forge-daemon.sh',['stop']);}catch{}
  if(backup!==null){const {writeFileSync}=await import('node:fs');writeFileSync(envFile,backup);} else {try{rmSync(envFile)}catch{}}
  rmSync(home,{recursive:true,force:true});
}
