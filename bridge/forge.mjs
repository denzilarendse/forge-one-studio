#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateTarget } from './generators.mjs';
import { aiStatus } from './ai.mjs';
import { backendStatus, scaffoldFunction } from './backend.mjs';
import { androidBuild, androidReleaseStatus, deploymentDryRun, deploymentStatus, generateAssetLinks, publishAndroidApk, releaseCheck } from './release.mjs';
import { createForgeHost, forgeHostStatus, listPublished, publishSite, rollbackSite } from './forge-host.mjs';
import { applyForgeNodeDeploy, forgeNodeDeployPlan, forgeNodeStatus, inspectForgeDomain, prepareForgeNode } from './forge-node.mjs';
import { skillStatus } from './skills.mjs';

const here=resolve(fileURLToPath(new URL('.',import.meta.url)));
const root=resolve((process.env.FORGE_WORKSPACE_ROOT||join(process.env.HOME||process.cwd(),'forge-workspace')).replace(/^~(?=\/|$)/,process.env.HOME||''));
const shell=[process.env.SHELL,'/data/data/com.termux/files/usr/bin/bash','/bin/bash','/bin/sh'].find(v=>v&&existsSync(v));
function has(cmd){return Boolean(shell)&&spawnSync(shell,['-lc',`command -v ${cmd}`],{stdio:'ignore'}).status===0}
function run(cmd){if(!shell){console.error('No compatible shell found');process.exit(1)}const r=spawnSync(shell,['-lc',cmd],{cwd:root,stdio:'inherit',env:process.env});process.exitCode=r.status??1}
function capture(cmd){if(!shell)return {status:127,stdout:'',stderr:'No shell'};return spawnSync(shell,['-lc',cmd],{cwd:root,encoding:'utf8',env:process.env})}
const daemonScript=join(here,'forge-daemon.sh');
const autostartScript=join(here,'forge-autostart.sh');
function runBridge(action,args=[]){if(!shell){console.error('No compatible shell found');process.exitCode=1;return null}const r=spawnSync(shell,[daemonScript,action,...args],{cwd:root,stdio:'inherit',env:process.env});process.exitCode=r.status??1;return r}
function runAutostart(action){if(!shell){console.error('No compatible shell found');process.exitCode=1;return null}const r=spawnSync(shell,[autostartScript,action],{cwd:root,stdio:'inherit',env:process.env});process.exitCode=r.status??1;return r}
function startStudio(){const r=runBridge('start');if((r?.status??1)!==0)return;const url=`http://${process.env.FORGE_BRIDGE_HOST||'127.0.0.1'}:${process.env.FORGE_BRIDGE_PORT||'38791'}/?v=092`;if(has('termux-open-url'))spawnSync('termux-open-url',[url],{stdio:'ignore'});console.log(`Forge One Studio: ${url}`);console.log('Bridge continues running in the background.')}
function packageData(){const p=join(root,'package.json');if(!existsSync(p))return null;try{return JSON.parse(readFileSync(p,'utf8'))}catch{return null}}
function pm(){if(existsSync(join(root,'pnpm-lock.yaml')))return 'pnpm';if(existsSync(join(root,'yarn.lock')))return 'yarn';if(existsSync(join(root,'bun.lock'))||existsSync(join(root,'bun.lockb')))return 'bun';return 'npm'}
function help(){console.log(`Forge CLI v0.9.2

Commands:
  forge doctor                     Check local development toolchain
  forge status                     Show workspace and Git/package status
  forge studio                     Start background bridge + open Forge One Studio
  forge bridge start|stop|restart  Manage the background Forge Bridge daemon
  forge bridge status              Check daemon + health status
  forge bridge logs [lines]        Show background bridge logs
  forge autostart install          Install Termux boot autostart entry
  forge autostart remove           Remove Termux boot autostart entry
  forge autostart status           Check Termux boot autostart entry
  forge test                       Run detected project test script
  forge build                      Run detected project build script
  forge migration list             List Forge/Supabase migration files
  forge migration new <name>       Create a migration file
  forge api generate <target> <file> Generate API/SDK/server output from Forge API JSON
  forge android plan               Show Capacitor/Android build readiness
  forge backend status             Show Supabase backend capability status
  forge functions list             List local Edge Function scaffolds
  forge functions new <name> [auth] Create a user/public Edge Function scaffold
  forge ai status                  Show AI provider + agent policy status
  forge skills                     List integrated Agentic Workbench specialist skills
  forge agent profiles             List available Agentic Workbench profiles
  forge android release-status     Check API-36 + Android release readiness
  forge android build debug        Run Gradle debug build when ready
  forge android build release-apk  Build owner-signed release APK when enabled
  forge android publish-apk [path] Verify + publish signed APK to Forge Host
  forge host start                 Start independent Forge Host server
  forge host status                Inspect Forge Host releases/artifacts
  forge node status                Inspect public HTTPS/self-host readiness
  forge node prepare <domain> [site] Generate Caddy + systemd config for your server
  forge node domain-check [domain]  Resolve A/AAAA records for the public domain
  forge node deploy-plan <user@host> Print SSH/rsync production deployment steps
  forge node deploy <user@host>     Apply remote deploy only when locally enabled
  forge deploy forge publish [site] Publish detected web/PWA output to Forge Host
  forge deploy forge list          List Forge Host releases + downloads
  forge deploy forge rollback <site> [release] Roll back a site release
  forge deploy status              Inspect optional Vercel/Netlify linkage
  forge deploy dry-run <provider>  Run optional Vercel/Netlify dry-run
  forge release check              Evidence-based release check
  forge help                       Show this help
`)}
function migrationList(){for(const rel of ['supabase/migrations','database/migrations']){const dir=join(root,rel);console.log(`${rel}:`);if(!existsSync(dir)){console.log('  (none)');continue}const files=readdirSync(dir).filter(n=>n.endsWith('.sql')).sort();if(!files.length)console.log('  (none)');else files.forEach(f=>console.log(`  ${f}`))}}
function migrationNew(name){const safe=String(name||'').trim().toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'').slice(0,80);if(!safe){console.error('Migration name required');process.exitCode=2;return}if(existsSync(join(root,'supabase','config.toml'))&&has('supabase')){run(`supabase migration new ${safe}`);return}const d=new Date();const p=n=>String(n).padStart(2,'0');const stamp=`${d.getUTCFullYear()}${p(d.getUTCMonth()+1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;const dir=join(root,'database','migrations');mkdirSync(dir,{recursive:true});const out=join(dir,`${stamp}_${safe}.sql`);writeFileSync(out,'-- Forge One migration\n','utf8');console.log(out)}
function androidPlan(){const data=packageData();const deps={...(data?.dependencies||{}),...(data?.devDependencies||{})};const manager=pm();const runner=manager==='pnpm'?'pnpm exec':manager==='yarn'?'yarn':manager==='bun'?'bunx':'npx';console.log(`Workspace: ${root}`);console.log(`Package manager: ${manager}`);console.log(`Capacitor: ${deps['@capacitor/core']||'not installed'}`);console.log(`Android project: ${existsSync(join(root,'android'))?'present':'not generated'}`);console.log(`Java: ${has('java')?'available':'missing'}`);console.log(`Gradle: ${has('gradle')?'available (system)':'not on PATH; wrapper may still be used'}`);console.log(`Android SDK: ${process.env.ANDROID_HOME||process.env.ANDROID_SDK_ROOT?'configured':'not configured'}`);console.log('\nSuggested flow:');console.log(`  ${manager==='npm'?'npm install @capacitor/core @capacitor/android && npm install -D @capacitor/cli':'install @capacitor/core, @capacitor/android and @capacitor/cli with '+manager}`);console.log(`  ${runner} cap init`);console.log(`  ${runner} cap add android`);console.log(`  ${runner} cap sync android`);console.log('  cd android && ./gradlew assembleDebug');console.log('  cd android && ./gradlew bundleRelease   # owner signing/config required for release')}
function apiGenerate(target,file){if(!target||!file){console.error('Usage: forge api generate <target> <spec-file>');process.exitCode=2;return}const full=resolve(root,file);const rel=relative(root,full);if(rel.startsWith('..'+sep)||rel==='..'||!existsSync(full)){console.error('Spec file not found inside workspace');process.exitCode=2;return}let spec;try{spec=JSON.parse(readFileSync(full,'utf8'))}catch(e){console.error(`Invalid JSON: ${e.message}`);process.exitCode=2;return}let files;try{files=generateTarget(spec,target)}catch(e){console.error(e.message);process.exitCode=2;return}const outDir=join(root,'generated',target);mkdirSync(outDir,{recursive:true});for(const [name,content] of Object.entries(files)){writeFileSync(join(outDir,name),content,'utf8');console.log(join('generated',target,name))}}

const [cmd,sub,arg1,arg2]=process.argv.slice(2);
if(!cmd||cmd==='help'||cmd==='--help'||cmd==='-h')help();
else if(cmd==='doctor'){const names=['git','node','npm','python','python3','psql','supabase','java','gradle'];console.log(`Workspace: ${root}`);for(const n of names)console.log(`${has(n)?'✓':'·'} ${n}`);console.log(`Database secret: ${process.env.FORGE_DATABASE_URL?'configured':'not configured'}`);console.log(`Supabase backend: ${backendStatus(root).configured?'configured':'not configured'}`);console.log(`AI provider: ${aiStatus().configured?'configured':'not configured'}`);console.log(`Android SDK: ${process.env.ANDROID_HOME||process.env.ANDROID_SDK_ROOT?'configured':'not configured'}`)}
else if(cmd==='status'){console.log(`Workspace: ${root}`);if(has('git')){const inside=capture('git rev-parse --is-inside-work-tree 2>/dev/null');if(inside.status===0&&inside.stdout.trim()==='true')run('git status --short --branch');else console.log('Git: not initialized')}else console.log('Git unavailable');const pkg=packageData();if(pkg){console.log(`Package: ${pkg.name||'(unnamed)'}`);console.log(`Scripts: ${Object.keys(pkg.scripts||{}).join(', ')||'(none)'}`)}}
else if(cmd==='studio')startStudio();
else if(cmd==='bridge'&&['start','stop','restart','status'].includes(sub))runBridge(sub);
else if(cmd==='bridge'&&sub==='logs')runBridge('logs',[arg1||'80']);
else if(cmd==='autostart'&&['install','remove','status'].includes(sub))runAutostart(sub);
else if(cmd==='test'){const pkg=packageData();if(pkg?.scripts?.test&&has('npm'))run('npm test');else{console.error('No npm test script detected.');process.exitCode=2}}
else if(cmd==='build'){const pkg=packageData();if(pkg?.scripts?.build&&has('npm'))run('npm run build');else{console.error('No npm build script detected.');process.exitCode=2}}
else if(cmd==='migration'&&sub==='list')migrationList();
else if(cmd==='migration'&&sub==='new')migrationNew(arg1);
else if(cmd==='api'&&sub==='generate')apiGenerate(arg1,arg2);
else if(cmd==='android'&&sub==='plan')androidPlan();
else if(cmd==='backend'&&sub==='status')console.log(JSON.stringify(backendStatus(root),null,2));
else if(cmd==='functions'&&sub==='list')backendStatus(root).localFunctions.forEach(name=>console.log(name));
else if(cmd==='functions'&&sub==='new'){try{console.log(JSON.stringify(scaffoldFunction(root,{name:arg1,auth:arg2||'user'}),null,2))}catch(e){console.error(e.message);process.exitCode=2}}
else if(cmd==='ai'&&sub==='status')console.log(JSON.stringify(aiStatus(),null,2));
else if(cmd==='skills'){for(const skill of skillStatus().skills)console.log(`${skill.name} — ${skill.role}\n  ${skill.description}`)}
else if(cmd==='agent'&&sub==='profiles'){for(const [id,p] of Object.entries(skillStatus().profiles))console.log(`${id}: ${p.label} — ${p.description}`)}
else if(cmd==='android'&&sub==='release-status')console.log(JSON.stringify(androidReleaseStatus(root),null,2));
else if(cmd==='android'&&sub==='build'&&arg1==='debug')console.log(JSON.stringify(await androidBuild(root,{kind:'debug'}),null,2));
else if(cmd==='android'&&sub==='build'&&arg1==='release-apk')console.log(JSON.stringify(await androidBuild(root,{kind:'release-apk'}),null,2));
else if(cmd==='android'&&sub==='publish-apk'){try{console.log(JSON.stringify(publishAndroidApk(root,{path:arg1}),null,2))}catch(e){console.error(e.message);process.exitCode=2}}
else if(cmd==='host'&&(!sub||sub==='start')){const h=createForgeHost(root);const info=await h.start();console.log(`Forge Host serving ${info.url}`)}
else if(cmd==='host'&&sub==='status')console.log(JSON.stringify(forgeHostStatus(root),null,2));
else if(cmd==='node'&&sub==='status')console.log(JSON.stringify(forgeNodeStatus(root),null,2));
else if(cmd==='node'&&sub==='prepare'){try{console.log(JSON.stringify(prepareForgeNode(root,{domain:arg1,primarySite:arg2||''}),null,2))}catch(e){console.error(e.message);process.exitCode=2}}
else if(cmd==='node'&&sub==='domain-check'){try{console.log(JSON.stringify(await inspectForgeDomain(root,{domain:arg1}),null,2))}catch(e){console.error(e.message);process.exitCode=2}}
else if(cmd==='node'&&sub==='deploy-plan'){try{console.log(JSON.stringify(forgeNodeDeployPlan(root,{target:arg1}),null,2))}catch(e){console.error(e.message);process.exitCode=2}}
else if(cmd==='node'&&sub==='deploy'){try{const out=applyForgeNodeDeploy(root,{target:arg1});console.log(JSON.stringify(out,null,2));if(out.blocked||out.ok===false)process.exitCode=2}catch(e){console.error(e.message);process.exitCode=2}}
else if(cmd==='deploy'&&sub==='forge'&&arg1==='publish'){try{console.log(JSON.stringify(publishSite(root,{site:arg2}),null,2))}catch(e){console.error(e.message);process.exitCode=2}}
else if(cmd==='deploy'&&sub==='forge'&&arg1==='list')console.log(JSON.stringify(listPublished(root),null,2));
else if(cmd==='deploy'&&sub==='forge'&&arg1==='rollback'){const args=process.argv.slice(5);try{console.log(JSON.stringify(rollbackSite(root,{site:args[0],releaseId:args[1]}),null,2))}catch(e){console.error(e.message);process.exitCode=2}}
else if(cmd==='deploy'&&sub==='status')console.log(JSON.stringify(deploymentStatus(root),null,2));
else if(cmd==='deploy'&&sub==='dry-run')console.log(JSON.stringify(await deploymentDryRun(root,{provider:arg1}),null,2));
else if(cmd==='release'&&sub==='check')console.log(JSON.stringify(await releaseCheck(root,{runTests:true,runBuild:true}),null,2));
else{console.error(`Unknown Forge command: ${[cmd,sub,arg1,arg2].filter(Boolean).join(' ')}`);help();process.exitCode=2}
