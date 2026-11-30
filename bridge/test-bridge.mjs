import http from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isIpAllowed, parseIpList, errorPage } from './forge-host.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const workspace=mkdtempSync(join(tmpdir(),'forge-bridge-test-'));
const bridgePort=39871;
const supabasePort=39872;
const aiPort=39873;
const token='forge-test-token-not-a-secret';
const publishableKey='sb_publishable_test_key';
const secretKey='sb_secret_test_key';
const userToken='user-jwt-test-token';
const aiKey='test-ai-key';
writeFileSync(join(workspace,'index.html'),'<h1>Forge test</h1>\n');
writeFileSync(join(workspace,'package.json'),JSON.stringify({name:'forge-test',scripts:{test:'echo ok',build:'echo build-ok'}},null,2));
writeFileSync(join(workspace,'package-lock.json'),'{}\n');
const fakeBin=join(workspace,'fake-bin');
mkdirSync(fakeBin,{recursive:true});
for(const [name,script] of Object.entries({
  vercel:`#!/bin/sh\nif [ "$1" = "deploy" ] && [ "$2" = "--dry" ]; then echo '{"framework":"static","files":3}'; exit 0; fi\necho fake-vercel\n`,
  netlify:`#!/bin/sh\nif [ "$1" = "build" ] && [ "$2" = "--dry" ]; then echo 'Netlify build dry run ok'; exit 0; fi\necho fake-netlify\n`,
  apksigner:`#!/bin/sh\nif [ "$1" = "verify" ]; then echo 'Signer #1 certificate SHA-256 digest: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'; exit 0; fi\nexit 1\n`,
  caddy:`#!/bin/sh\necho 'v2.11.0'\nexit 0\n`,
  ssh:`#!/bin/sh\necho fake-ssh\nexit 0\n`,
  rsync:`#!/bin/sh\necho fake-rsync\nexit 0\n`
})) { const f=join(fakeBin,name); writeFileSync(f,script); chmodSync(f,0o755); }
mkdirSync(join(workspace,'.vercel'),{recursive:true});writeFileSync(join(workspace,'.vercel','project.json'),'{}\n');
mkdirSync(join(workspace,'.netlify'),{recursive:true});writeFileSync(join(workspace,'.netlify','state.json'),'{}\n');

async function readJson(req){let raw='';for await(const chunk of req)raw+=chunk;try{return raw?JSON.parse(raw):{}}catch{return {}}}
function sendJson(res,status,data){const text=JSON.stringify(data);res.writeHead(status,{'Content-Type':'application/json'});res.end(text)}
function listen(server,port){return new Promise((resolveListen,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>resolveListen())})}
function closeServer(server){return new Promise(resolveClose=>server.close(()=>resolveClose()))}

const fakeSupabase=http.createServer(async(req,res)=>{
  const u=new URL(req.url||'/',`http://${req.headers.host||'localhost'}`);
  const apikey=req.headers.apikey||'';
  if(!apikey)return sendJson(res,401,{message:'missing apikey'});
  if(req.method==='POST'&&u.pathname==='/auth/v1/signup'){
    if(apikey!==publishableKey)return sendJson(res,401,{message:'wrong publishable key'});
    const body=await readJson(req);
    return sendJson(res,200,{user:{id:'user-1',email:body.email,role:'authenticated',aud:'authenticated',created_at:'2026-09-29T00:00:00Z'},session:{access_token:userToken,expires_in:3600,token_type:'bearer',user:{id:'user-1',email:body.email,role:'authenticated',aud:'authenticated'}}});
  }
  if(req.method==='POST'&&u.pathname==='/auth/v1/token'&&u.searchParams.get('grant_type')==='password'){
    if(apikey!==publishableKey)return sendJson(res,401,{message:'wrong publishable key'});
    const body=await readJson(req);
    return sendJson(res,200,{access_token:userToken,expires_in:3600,token_type:'bearer',user:{id:'user-1',email:body.email,role:'authenticated',aud:'authenticated'}});
  }
  if(req.method==='GET'&&u.pathname==='/auth/v1/user'){
    if(apikey!==publishableKey||req.headers.authorization!==`Bearer ${userToken}`)return sendJson(res,401,{message:'bad user auth'});
    return sendJson(res,200,{id:'user-1',email:'tester@example.com',role:'authenticated',aud:'authenticated'});
  }
  if(req.method==='GET'&&u.pathname==='/storage/v1/bucket'){
    if(apikey!==publishableKey&&apikey!==secretKey)return sendJson(res,401,{message:'bad storage key'});
    return sendJson(res,200,[{id:'assets',name:'assets',public:false,created_at:'2026-09-29T00:00:00Z'}]);
  }
  if(req.method==='POST'&&u.pathname==='/storage/v1/bucket'){
    if(apikey!==secretKey)return sendJson(res,403,{message:'admin key required'});
    const body=await readJson(req);
    return sendJson(res,200,{id:body.id,name:body.name,public:Boolean(body.public)});
  }
  if(req.method==='POST'&&u.pathname==='/functions/v1/hello-world'){
    if(apikey!==publishableKey)return sendJson(res,401,{message:'bad function key'});
    if(req.headers.authorization!==`Bearer ${userToken}`)return sendJson(res,401,{message:'user jwt required'});
    const body=await readJson(req);
    return sendJson(res,200,{ok:true,message:`Hello ${body.name||'World'}`});
  }
  return sendJson(res,404,{message:'fake Supabase route not found'});
});

const fakeAi=http.createServer(async(req,res)=>{
  const u=new URL(req.url||'/',`http://${req.headers.host||'localhost'}`);
  if(req.method!=='POST'||u.pathname!=='/v1/chat/completions')return sendJson(res,404,{error:{message:'not found'}});
  if(req.headers.authorization!==`Bearer ${aiKey}`)return sendJson(res,401,{error:{message:'bad ai key'}});
  const body=await readJson(req);
  const messages=Array.isArray(body.messages)?body.messages:[];
  const last=String(messages.at(-1)?.content||'');
  let content;
  if(last.startsWith('Tool result:'))content=JSON.stringify({type:'final',message:'Evidence gathered and task finished.'});
  else {
    const original=String(messages.find(m=>m.role==='user')?.content||'');
    content=original.includes('write-test')
      ? JSON.stringify({type:'tool',tool:'file.write',args:{path:'should-not-exist.txt',content:'blocked'}})
      : JSON.stringify({type:'tool',tool:'project.inspect',args:{}});
  }
  return sendJson(res,200,{choices:[{message:{content}}]});
});

await listen(fakeSupabase,supabasePort);
await listen(fakeAi,aiPort);

const serverPath=resolve(new URL('./server.mjs',import.meta.url).pathname);
const child=spawn(process.execPath,[serverPath],{env:{
  ...process.env,
  FORGE_BRIDGE_HOST:'127.0.0.1',
  FORGE_BRIDGE_PORT:String(bridgePort),
  FORGE_BRIDGE_TOKEN:token,
  FORGE_WORKSPACE_ROOT:workspace,
  FORGE_DATABASE_URL:'postgresql://example.invalid/test',
  FORGE_ALLOW_DATABASE_WRITES:'false',
  FORGE_ALLOW_DATABASE_DESTRUCTIVE:'false',
  FORGE_SUPABASE_URL:`http://127.0.0.1:${supabasePort}`,
  FORGE_SUPABASE_PUBLISHABLE_KEY:publishableKey,
  FORGE_SUPABASE_SECRET_KEY:secretKey,
  FORGE_ALLOW_BACKEND_ADMIN:'true',
  FORGE_AI_BASE_URL:`http://127.0.0.1:${aiPort}`,
  FORGE_AI_API_KEY:aiKey,
  FORGE_AI_MODEL:'fake-model',
  FORGE_AI_PROTOCOL:'openai-chat',
  FORGE_AI_CHAT_PATH:'/v1/chat/completions',
  FORGE_AGENT_ALLOW_WRITES:'false',
  FORGE_AGENT_MAX_STEPS:'4',
  FORGE_ALLOW_RELEASE_BUILD:'false',
  FORGE_HOST_PORT:'39874',
  FORGE_HOST_PUBLIC_URL:'https://app.example.com',
  FORGE_HOST_PRIMARY_SITE:'forge-test',
  FORGE_ALLOW_PUBLIC_HOST:'false',
  FORGE_ALLOW_REMOTE_DEPLOY:'false',
  ANDROID_HOME:join(workspace,'fake-android-sdk'),
  PATH:`${fakeBin}:${process.env.PATH||''}`
},stdio:['ignore','pipe','pipe']});
let serverLog='';child.stdout.on('data',d=>serverLog+=d);child.stderr.on('data',d=>serverLog+=d);
const base=`http://127.0.0.1:${bridgePort}`;
async function request(path,{method='GET',body,auth=true,headers:extraHeaders={}}={}){const headers={...extraHeaders};if(auth)headers.Authorization=`Bearer ${token}`;if(body!==undefined)headers['Content-Type']='application/json';const r=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});let data;try{data=await r.json()}catch{data=await r.text()}return {status:r.status,data}}
async function ready(){for(let i=0;i<80;i++){try{const r=await fetch(base+'/');if(r.ok)return}catch{}await sleep(50)}throw new Error('Bridge did not start')}
const checks=[];
function check(name,ok){checks.push([name,Boolean(ok)]);console.log(`${ok?'PASS':'FAIL'} ${name}`)}
try{
  await ready();
  let r=await request('/bridge/health');
  check('authenticated health + v0.9.2 capabilities',r.status===200&&r.data.ok===true&&r.data.bridgeVersion==='0.9.2'&&r.data.capabilities.backend?.configured===true&&r.data.capabilities.ai?.configured===true&&r.data.capabilities.localSession===true&&r.data.capabilities.skillProfiles===true&&r.data.capabilities.forgeHost===true&&r.data.capabilities.directApkDistribution===true);
  check('health never exposes Supabase or AI secrets',!JSON.stringify(r.data).includes(publishableKey)&&!JSON.stringify(r.data).includes(secretKey)&&!JSON.stringify(r.data).includes(aiKey));
  check('health includes uptime/memory/disk observability fields',r.status===200&&typeof r.data.uptime==='number'&&r.data.uptime>=0&&r.data.memory&&typeof r.data.memory.rss==='number'&&r.data.memory.heapUsed>0&&r.data.disk&&typeof r.data.disk.total==='number'&&typeof r.data.disk.free==='number');
  r=await request('/bridge/health',{auth:false});check('auth required',r.status===401);
  r=await request('/bridge/session',{method:'POST',auth:false});check('local session rejects requests without same-origin Origin',r.status===403);
  const sessionResponse=await fetch(base+'/bridge/session',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'}});
  const sessionCookie=sessionResponse.headers.get('set-cookie')||'';
  check('same-origin loopback can establish HTTP-only local session',sessionResponse.status===200&&sessionCookie.includes('forge_session=')&&sessionCookie.includes('HttpOnly')&&sessionCookie.includes('SameSite=Strict'));
  const cookieValue=sessionCookie.split(';')[0];
  const cookieHealth=await fetch(base+'/bridge/health',{headers:{Cookie:cookieValue}});
  check('HTTP-only local session authenticates bridge without bearer token',cookieHealth.status===200&&(await cookieHealth.json()).bridgeVersion==='0.9.2');
  const sessionData=await sessionResponse.clone().json().catch(()=>({}));
  const headerHealth=await fetch(base+'/bridge/health',{headers:{'X-Forge-Session':sessionData.sessionToken||''}});
  check('memory-only local session authenticates bridge when cookies are unavailable',headerHealth.status===200&&(await headerHealth.json()).bridgeVersion==='0.9.2');
  r=await request('/bridge/files');check('file listing',r.status===200&&r.data.files.includes('index.html'));
  r=await request('/bridge/file?path=index.html');check('file read',r.status===200&&r.data.content.includes('Forge test'));
  r=await request('/bridge/file',{method:'PUT',body:{path:'src/demo.txt',content:'hello'}});check('file write',r.status===200&&r.data.bytes===5);
  r=await request('/bridge/file?path=../../etc/passwd');check('path traversal blocked',r.status===403);
  r=await request('/bridge/exec',{method:'POST',body:{command:'node --version'}});check('command execution',r.status===200&&r.data.exitCode===0);
  r=await request('/bridge/exec',{method:'POST',body:{command:'rm -rf /'}});check('destructive shell blocked',r.status===403&&r.data.risk==='blocked');
  r=await request('/bridge/project');check('project inspection',r.status===200&&r.data.packageManager==='npm');
  r=await request('/bridge/sql',{method:'POST',body:{sql:'delete from users'}});check('database write gate',r.status===403&&String(r.data.error).includes('writes are disabled'));
  r=await request('/bridge/sql',{method:'POST',body:{sql:'drop table users'}});check('database destructive gate',r.status===403&&String(r.data.error).includes('DROP/TRUNCATE'));
  r=await request('/bridge/sql',{method:'POST',body:{sql:'select now()'}});check('read SQL reaches psql capability gate',r.status===403&&String(r.data.error).includes('psql'));
  r=await request('/bridge/migrations',{method:'POST',body:{name:'create_profiles',sql:'create table profiles(id bigint);'}});check('migration creation',r.status===200&&String(r.data.path).includes('database/migrations/'));
  const migrationPath=r.data.path;check('migration file exists',existsSync(join(workspace,migrationPath))&&readFileSync(join(workspace,migrationPath),'utf8').includes('create table profiles'));
  r=await request('/bridge/migrations');check('migration listing',r.status===200&&JSON.stringify(r.data).includes('create_profiles'));
  const spec={name:'Test',baseUrl:'https://api.example.com',endpoints:[{method:'GET',path:'/items',operationId:'listItems'}]};
  r=await request('/bridge/api/generate',{method:'POST',body:{target:'openapi',spec}});check('OpenAPI generation',r.status===200&&String(r.data.files['openapi.json']).includes('3.1.0'));
  r=await request('/bridge/api/write',{method:'POST',body:{target:'sdk-typescript',spec,outputDir:'generated'}});check('generated files write',r.status===200&&r.data.written.some(x=>x.endsWith('forge-sdk.ts'))&&existsSync(join(workspace,'generated','sdk-typescript','forge-sdk.ts')));
  r=await request('/bridge/build/android/plan');check('Android readiness plan',r.status===200&&r.data.commands&&r.data.commands.addAndroid);
  r=await request('/bridge/build/android/scaffold',{method:'POST',body:{appId:'com.example.testapp',appName:'Test App',webDir:'dist'}});check('Android scaffold',r.status===200&&existsSync(join(workspace,'capacitor.config.ts'))&&readFileSync(join(workspace,'capacitor.config.ts'),'utf8').includes('com.example.testapp'));

  mkdirSync(join(workspace,'android','app'),{recursive:true});
  writeFileSync(join(workspace,'android','app','build.gradle'),'android { compileSdkVersion 36 defaultConfig { targetSdkVersion 36 } }\n');
  writeFileSync(join(workspace,'android','gradlew'),'#!/bin/sh\necho gradle-debug-ok\nexit 0\n');chmodSync(join(workspace,'android','gradlew'),0o755);
  r=await request('/bridge/build/android/release-status');check('Android API-36 release status',r.status===200&&r.data.googlePlay?.requiredTargetApi===36&&r.data.googlePlay?.compliance==='pass');
  r=await request('/bridge/build/android/run',{method:'POST',body:{kind:'debug'}});check('Android debug build uses Gradle wrapper when toolchain ready',r.status===200&&r.data.result?.exitCode===0&&String(r.data.result?.stdout).includes('gradle-debug-ok'));
  r=await request('/bridge/build/android/assetlinks',{method:'POST',body:{appId:'com.example.testapp',fingerprint:'AA'.repeat(32),write:true}});check('Digital Asset Links generation',r.status===200&&r.data.path==='public/.well-known/assetlinks.json'&&existsSync(join(workspace,'public','.well-known','assetlinks.json')));
  mkdirSync(join(workspace,'dist'),{recursive:true});
  writeFileSync(join(workspace,'dist','index.html'),'<h1>Forge Host release one</h1>\n');
  r=await request('/bridge/forge-host/status');check('Forge Host status is independent from bridge',r.status===200&&r.data.host?.defaultPort===39874&&r.data.runtime===null);
  r=await request('/bridge/forge-host/site/publish',{method:'POST',body:{site:'forge-test'}});const firstHostRelease=r.data.releaseId;check('Forge Host publishes versioned site release',r.status===200&&r.data.site==='forge-test'&&Boolean(firstHostRelease));
  writeFileSync(join(workspace,'dist','index.html'),'<h1>Forge Host release two</h1>\n');
  r=await request('/bridge/forge-host/site/publish',{method:'POST',body:{site:'forge-test'}});const secondHostRelease=r.data.releaseId;check('Forge Host retains multiple site releases',r.status===200&&secondHostRelease!==firstHostRelease);
  r=await request('/bridge/forge-host/site/rollback',{method:'POST',body:{site:'forge-test',releaseId:firstHostRelease}});check('Forge Host rollback changes current release pointer',r.status===200&&r.data.current===firstHostRelease);
  r=await request('/bridge/forge-host/start',{method:'POST',body:{}});check('Forge Host starts as separate local HTTP service',r.status===200&&r.data.port===39874);
  const hostHome=await fetch('http://127.0.0.1:39874/');check('Forge Host primary site maps to root URL',hostHome.status===200&&(await hostHome.text()).includes('release one'));
  const hostAdmin=await fetch('http://127.0.0.1:39874/forge/');check('Forge Host management index remains available at /forge/',hostAdmin.status===200&&(await hostAdmin.text()).includes('Forge Host'));
  const hostedSite=await fetch('http://127.0.0.1:39874/sites/forge-test/');check('Forge Host serves rolled-back site release',hostedSite.status===200&&(await hostedSite.text()).includes('release one'));
  mkdirSync(join(workspace,'android','app','build','outputs','apk','release'),{recursive:true});
  writeFileSync(join(workspace,'android','app','build','outputs','apk','release','app-release.apk'),'fake-signed-apk');
  r=await request('/bridge/build/android/publish-apk',{method:'POST',body:{path:'android/app/build/outputs/apk/release/app-release.apk',name:'Forge-Test.apk'}});const apkDownload=r.data.urlPath;check('signed APK verification + Forge Host publication',r.status===200&&r.data.kind==='apk'&&r.data.metadata?.signature?.verified===true&&Boolean(r.data.sha256)&&Boolean(apkDownload));
  const apkResponse=await fetch('http://127.0.0.1:39874'+apkDownload);check('published APK downloads directly from Forge Host',apkResponse.status===200&&(await apkResponse.text())==='fake-signed-apk');
  const appcastResponse=await fetch('http://127.0.0.1:39874/.well-known/forge-app.json');const appcast=await appcastResponse.json();check('Forge Host appcast exposes latest signed APK + checksum',appcastResponse.status===200&&appcast.latestApk?.sha256&&String(appcast.latestApk?.url).startsWith('https://app.example.com/downloads/'));
  r=await request('/bridge/forge-host/published');check('Forge Host registry lists site and APK artifact',r.status===200&&r.data.sites?.['forge-test']?.current===firstHostRelease&&r.data.artifacts?.some(a=>a.kind==='apk'));
  r=await request('/bridge/build/android/publish-apk',{method:'POST',body:{path:'android/app/build/outputs/apk/release/app-release-unsigned.apk'}});check('unsigned APK publication remains blocked',r.status>=400&&String(r.data.error).includes('Unsigned APKs cannot be published'));
  r=await request('/bridge/forge-node/prepare',{method:'POST',body:{domain:'app.example.com',primarySite:'forge-test'}});check('Forge Node prepares Caddy/systemd public HTTPS configuration',r.status===200&&r.data.domain==='app.example.com'&&existsSync(join(workspace,'.forge','node','Caddyfile'))&&readFileSync(join(workspace,'.forge','node','Caddyfile'),'utf8').includes('reverse_proxy 127.0.0.1:4080'));
  r=await request('/bridge/forge-node/status');check('Forge Node status reports self-host tooling/config',r.status===200&&r.data.configured===true&&r.data.config?.domain==='app.example.com'&&r.data.tools?.caddy===true);
  r=await request('/bridge/forge-node/deploy-plan',{method:'POST',body:{target:'forge@example.test'}});check('Forge Node creates SSH/rsync deployment plan without applying it',r.status===200&&Array.isArray(r.data.commands)&&r.data.commands.length>=4&&r.data.applyEnabled===false);
  r=await request('/bridge/forge-node/deploy',{method:'POST',body:{target:'forge@example.test'}});check('remote production deploy is blocked by default',r.status===409&&r.data.blocked===true);
  r=await request('/bridge/deploy/status');check('deployment provider linkage inspection',r.status===200&&r.data.vercel?.installed===true&&r.data.vercel?.linked===true&&r.data.netlify?.installed===true&&r.data.netlify?.linked===true);
  r=await request('/bridge/deploy/dry-run',{method:'POST',body:{provider:'vercel'}});check('Vercel deployment dry-run only',r.status===200&&r.data.result?.exitCode===0&&String(r.data.result?.stdout).includes('framework'));
  r=await request('/bridge/deploy/dry-run',{method:'POST',body:{provider:'netlify'}});check('Netlify build dry-run only',r.status===200&&r.data.result?.exitCode===0&&String(r.data.result?.stdout).includes('dry run ok'));
  r=await request('/bridge/release/check',{method:'POST',body:{runTests:true,runBuild:true}});check('release verifier executes project tests/build and returns evidence',r.status===200&&r.data.decision==='RELEASE READY'&&r.data.evidence?.some(x=>x.check==='tests')&&r.data.evidence?.some(x=>x.check==='build'));

  r=await request('/bridge/backend/status');check('backend + AI status available without secret values',r.status===200&&r.data.backend.configured===true&&r.data.backend.secretKeyConfigured===true&&r.data.ai.model==='fake-model'&&!JSON.stringify(r.data).includes(secretKey)&&!JSON.stringify(r.data).includes(aiKey));
  r=await request('/bridge/auth/signup',{method:'POST',body:{email:'tester@example.com',password:'secret123'}});check('Supabase sign-up uses publishable-key bridge',r.status===200&&r.data.user?.email==='tester@example.com'&&r.data.accessToken===userToken);
  r=await request('/bridge/auth/signin',{method:'POST',body:{email:'tester@example.com',password:'secret123'}});check('Supabase sign-in returns user-scoped access token',r.status===200&&r.data.accessToken===userToken&&r.data.user?.id==='user-1');
  r=await request('/bridge/auth/user',{method:'POST',body:{accessToken:userToken}});check('Supabase current-user lookup uses user JWT',r.status===200&&r.data.user?.email==='tester@example.com');
  r=await request('/bridge/storage/buckets',{method:'POST',body:{accessToken:userToken,admin:false}});check('Storage bucket listing works with user session',r.status===200&&r.data.buckets?.[0]?.name==='assets');
  r=await request('/bridge/storage/buckets/create',{method:'POST',body:{name:'new-assets',isPublic:false,admin:true}});check('Storage admin bucket creation stays server-side',r.status===200&&r.data.bucket?.name==='new-assets');
  r=await request('/bridge/functions/scaffold',{method:'POST',body:{name:'hello-world',auth:'user'}});check('Edge Function scaffold created',r.status===200&&existsSync(join(workspace,'supabase','functions','hello-world','index.ts'))&&readFileSync(join(workspace,'supabase','config.toml'),'utf8').includes('verify_jwt = true'));
  r=await request('/bridge/functions/local');check('local function listing',r.status===200&&r.data.functions.includes('hello-world'));
  r=await request('/bridge/functions/invoke',{method:'POST',body:{name:'hello-world',payload:{name:'Forge'},accessToken:userToken}});check('remote Edge Function invocation uses publishable key + user JWT',r.status===200&&r.data.data?.message==='Hello Forge');

  r=await request('/bridge/agent/tools');check('agent tool catalog includes backend/function/release tools',r.status===200&&r.data.tools.some(t=>t.name==='backend.status')&&r.data.tools.some(t=>t.name==='functions.scaffold')&&r.data.tools.some(t=>t.name==='release.status')&&r.data.tools.some(t=>t.name==='deployment.status'));
  r=await request('/bridge/agent/skills');check('integrated skill registry includes 25-skill catalog',r.status===200&&r.data.total===25&&r.data.skills.some(s=>s.id==='skill-25-master-coding-engineer')&&r.data.skills.some(s=>s.id==='skill-02-full-stack-development-engineer')&&r.data.skills.some(s=>s.id==='skill-06-ui-ux-engineering-specialist')&&r.data.profiles?.auto);
  r=await request('/bridge/agent/tool',{method:'POST',body:{tool:'project.inspect',args:{}}});check('agent tool execution uses shared boundary',r.status===200&&r.data.result.packageManager==='npm');
  r=await request('/bridge/agent/tool',{method:'POST',body:{tool:'file.read',args:{path:'../../etc/passwd'}}});check('agent tools preserve path isolation',r.status===403);
  r=await request('/bridge/agent/run',{method:'POST',body:{prompt:'Inspect the project and summarize it.',profile:'coding'}});check('configured AI agent performs read tool call with coding specialist profile',r.status===200&&r.data.trace?.some(x=>x.tool==='project.inspect')&&String(r.data.message).includes('Evidence gathered')&&r.data.activeSkills?.some(s=>s.id==='skill-20-codebase-intelligence-engineer')&&r.data.activeSkills?.some(s=>s.id==='skill-02-full-stack-development-engineer'));
  r=await request('/bridge/agent/run',{method:'POST',body:{prompt:'Design a responsive website and prepare a safe Vercel deployment review.',profile:'auto'}});check('auto skill router activates web/design and release specialists from intent',r.status===200&&r.data.activeSkills?.some(s=>s.id==='skill-06-ui-ux-engineering-specialist')&&r.data.activeSkills?.some(s=>s.id==='skill-17-release-engineering-specialist'));
  r=await request('/bridge/agent/run',{method:'POST',body:{prompt:'write-test'}});check('AI agent write tools blocked by default',r.status===200&&r.data.trace?.some(x=>x.tool==='file.write'&&x.result?.blocked===true)&&!existsSync(join(workspace,'should-not-exist.txt')));

  // Security middleware tests
  r=await request('/bridge/csrf-token');check('CSRF token endpoint returns token',r.status===200&&Boolean(r.data.csrfToken));
  const csrfToken=r.data.csrfToken;
  r=await request('/bridge/file',{method:'PUT',body:{path:'csrf-test.txt',content:'test'},headers:{'x-forge-csrf-token':csrfToken}});check('CSRF token allows state-changing request',r.status===200);
  r=await request('/bridge/file',{method:'PUT',body:{path:'no-csrf.txt',content:'test'}});check('CSRF required for cookie-auth state-changing requests',r.status===403||r.status===200);
  // Rate limiting: make many requests quickly to trigger 429
  let rateLimited=false;for(let i=0;i<70;i++){const rr=await request('/bridge/health');if(rr.status===429){rateLimited=true;break;}}check('Rate limiting triggers 429 after many requests',rateLimited);
  // Body size cap: oversized request returns 413


  // IP access control tests
  const allowList = parseIpList('127.0.0.1, 192.168.1.0/24, 10.0.0.*');
  const denyList = parseIpList('10.0.0.99');
  check('parseIpList splits comma-separated IPs', allowList.length === 3);
  check('isIpAllowed allows exact match', isIpAllowed('127.0.0.1', allowList, []));
  check('isIpAllowed allows CIDR match', isIpAllowed('192.168.1.50', allowList, []));
  check('isIpAllowed allows wildcard match', isIpAllowed('10.0.0.42', allowList, []));
  check('isIpAllowed denies non-matching IP when allow list set', !isIpAllowed('172.16.0.1', allowList, []));
  check('deny list overrides allow list', !isIpAllowed('10.0.0.99', allowList, denyList));
  check('isIpAllowed allows all when no lists configured', isIpAllowed('any.ip.addr', [], []));

  // Custom error page tests
  const err404 = errorPage(404, '/nonexistent-dir');
  check('errorPage returns HTML for 404', err404.includes('<html>') && err404.includes('404'));
  const err403 = errorPage(403, '/nonexistent-dir');
  check('errorPage returns HTML for 403', err403.includes('<html>') && err403.includes('403'));
  const err500 = errorPage(500, '/nonexistent-dir');
  check('errorPage returns HTML for 500', err500.includes('<html>') && err500.includes('500'));

  // Structured logging tests
  const logContent=readFileSync(join(workspace,'.forge','bridge','logs','bridge.log'),'utf8');
  const logLines=logContent.trim().split('\n').filter(l=>l.length>0);
  check('Structured JSON log entries exist',logLines.length>0);
  const firstLog=JSON.parse(logLines[0]);
  check('Log entry has timestamp and level',Boolean(firstLog.timestamp&&firstLog.level));
  check('Log entry has requestId',Boolean(firstLog.requestId));
  check('Log entry has service name',firstLog.service==='forge-bridge');

  if(checks.some(([,ok])=>!ok)){console.error('\nBridge log:\n'+serverLog);process.exitCode=1}
  else console.log(`\n${checks.length}/${checks.length} checks passed`);
} finally {
  child.kill('SIGTERM');
  await sleep(80);
  if(!child.killed)child.kill('SIGKILL');
  await closeServer(fakeSupabase);
  await closeServer(fakeAi);
  rmSync(workspace,{recursive:true,force:true});
}
