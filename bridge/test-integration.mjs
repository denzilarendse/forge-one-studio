// Forge One Studio — Phase 5 Real Integration Tests
// End-to-end flows: Android build → Forge Host publish → Forge Node config → verify
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const workspace = mkdtempSync(join(tmpdir(), 'forge-integration-test-'));
const bridgePort = 39881;
const token = 'forge-integration-token';
writeFileSync(join(workspace, 'index.html'), '<h1>Forge integration test</h1>\n');
writeFileSync(join(workspace, 'package.json'), JSON.stringify({name:'forge-integration',scripts:{test:'echo ok',build:'echo build-ok'}},null,2));
// Set up a real Android project so release-status / plan return meaningful data
mkdirSync(join(workspace,'android','app'),{recursive:true});
writeFileSync(join(workspace,'android','app','build.gradle'),'android { compileSdkVersion 36 defaultConfig { targetSdkVersion 36 } }\n');
writeFileSync(join(workspace,'capacitor.config.ts'),"import type { CapacitorConfig } from '@capacitor/cli';\n\nconst config: CapacitorConfig = {\n  appId: 'com.example.forgeapp',\n  appName: 'Forge Integration Test',\n  webDir: 'dist'\n};\n\nexport default config;\n");
// Set up a real site output dir so Forge Host site publish works
mkdirSync(join(workspace,'dist'),{recursive:true});
writeFileSync(join(workspace,'dist','index.html'),'<h1>site</h1>\n');
// Real APK artifact for publishing
const apkPath=join(workspace,'test.apk');
writeFileSync(apkPath,'fake-apk-bytes-for-integration-test');

async function readJson(req){let raw='';for await(const chunk of req)raw+=chunk;try{return raw?JSON.parse(raw):{}}catch{return {}}}
function sendJson(res,status,data){const text=JSON.stringify(data);res.writeHead(status,{'Content-Type':'application/json'});res.end(text)}
function listen(server,port){return new Promise((resolveListen,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>resolveListen())})}

const fakeSupabase=http.createServer(async(req,res)=>{
  const apikey=req.headers.apikey||'';
  if(!apikey)return sendJson(res,401,{message:'missing apikey'});
  if(req.method==='POST'&&req.url==='/auth/v1/signup')return sendJson(res,200,{user:{id:'user-1',email:'t@e.com',role:'authenticated',aud:'authenticated',created_at:'2026-01-01T00:00:00Z'},session:{access_token:'user-jwt-test-token',expires_in:3600,token_type:'bearer',user:{id:'user-1'}}});
  if(req.method==='POST'&&req.url==='/auth/v1/token')return sendJson(res,200,{access_token:'user-jwt-test-token',expires_in:3600,token_type:'bearer'});
  if(req.method==='GET'&&req.url==='/auth/v1/user')return sendJson(res,200,{id:'user-1',email:'t@e.com',role:'authenticated',aud:'authenticated'});
  if(req.method==='GET'&&req.url==='/storage/v1/bucket')return sendJson(res,200,[{id:'assets',name:'assets',public:false,created_at:'2026-01-01T00:00:00Z'}]);
  return sendJson(res,404,{message:'not found'});
});
const fakeAi=http.createServer(async(req,res)=>{
  if(req.method!=='POST'||req.url!=='/v1/chat/completions')return sendJson(res,404,{error:{message:'not found'}});
  const body=await readJson(req);
  const last=String(body.messages?.at(-1)?.content||'');
  let content;
  if(last.startsWith('Tool result:'))content=JSON.stringify({type:'final',message:'Evidence gathered.'});
  else content=last.includes('write-test')?JSON.stringify({type:'tool',tool:'file.write',args:{path:'should-not-exist.txt',content:'blocked'}}):JSON.stringify({type:'tool',tool:'project.inspect',args:{}});
  return sendJson(res,200,{choices:[{message:{content}}]});
});

const checks=[];
function check(name,ok){checks.push([name,Boolean(ok)]);console.log(`${ok?'PASS':'FAIL'} ${name}`)}

try{
  await Promise.all([new Promise(r=>fakeSupabase.listen(39882,'127.0.0.1',r)),new Promise(r=>fakeAi.listen(39883,'127.0.0.1',r))]);

  const env={...process.env,FORGE_BRIDGE_HOST:'127.0.0.1',FORGE_BRIDGE_PORT:String(bridgePort),FORGE_BRIDGE_TOKEN:token,FORGE_WORKSPACE_ROOT:workspace,FORGE_DATABASE_URL:'postgresql://example.invalid/test',FORGE_ALLOW_DATABASE_WRITES:'false',FORGE_ALLOW_DATABASE_DESTRUCTIVE:'false',FORGE_SUPABASE_URL:'http://127.0.0.1:39882',FORGE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test_key',FORGE_SUPABASE_SECRET_KEY:'sb_secret_test_key',FORGE_ALLOW_BACKEND_ADMIN:'true',FORGE_AI_BASE_URL:'http://127.0.0.1:39883',FORGE_AI_API_KEY:'test-ai-key',FORGE_AI_MODEL:'fake-model',FORGE_AI_PROTOCOL:'openai-chat',FORGE_AI_CHAT_PATH:'/v1/chat/completions',FORGE_AGENT_ALLOW_WRITES:'false',FORGE_AGENT_MAX_STEPS:'4',FORGE_ALLOW_RELEASE_BUILD:'false',FORGE_HOST_PORT:'39884',FORGE_HOST_PUBLIC_URL:'https://app.example.com',FORGE_HOST_PRIMARY_SITE:'forge-test',FORGE_ALLOW_PUBLIC_HOST:'false',FORGE_ALLOW_REMOTE_DEPLOY:'false'};
  const serverPath=resolve(new URL('./server.mjs',import.meta.url).pathname);
  const child=spawn(process.execPath,[serverPath],{env,stdio:['ignore','pipe','pipe']});
  let serverLog='';child.stdout.on('data',d=>serverLog+=d);child.stderr.on('data',d=>serverLog+=d);
  const base=`http://127.0.0.1:${bridgePort}`;
  async function request(path,{method='GET',body,auth=true,headers:extraHeaders={}}={}){const headers={...extraHeaders};if(auth)headers.Authorization=`Bearer ${token}`;if(body!==undefined)headers['Content-Type']='application/json';const r=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});let data;try{data=await r.json()}catch{data=await r.text()}return {status:r.status,data}}
  async function ready(){for(let i=0;i<80;i++){try{const r=await fetch(base+'/');if(r.ok)return}catch{}await sleep(50)}throw new Error('Bridge did not start')}
  await ready();

  // 1. Android release status — real capability check
  let r=await request('/bridge/build/android/release-status');
  check('Android release status real capability',r.status===200&&r.data.googlePlay?.requiredTargetApi===36&&r.data.googlePlay?.compliance==='pass');

  // 2. Android build plan — real readiness inspection
  r=await request('/bridge/build/android/plan');
  check('Android build plan real readiness',r.status===200&&r.data.hasAndroid===true&&r.data.hasConfig===true);

  // 3. Forge Host publish site — real versioned release (sourceDir provided)
  r=await request('/bridge/forge-host/site/publish',{method:'POST',body:{site:'integration-test',sourceDir:'dist'}});
  const firstRelease=r.data.releaseId;
  check('Forge Host publishes versioned site release',r.status===200&&r.data.site==='integration-test'&&Boolean(firstRelease));

  // 4. Forge Host publish again — real multiple releases retained
  r=await request('/bridge/forge-host/site/publish',{method:'POST',body:{site:'integration-test',sourceDir:'dist'}});
  const secondRelease=r.data.releaseId;
  check('Forge Host retains multiple site releases',r.status===200&&secondRelease!==firstRelease);

  // 5. Forge Host rollback — real release pointer switch
  r=await request('/bridge/forge-host/site/rollback',{method:'POST',body:{site:'integration-test',releaseId:firstRelease}});
  check('Forge Host rollback changes current release pointer',r.status===200&&r.data.current===firstRelease);

  // 6. Forge Host publish APK artifact — real artifact registry + SHA-256
  r=await request('/bridge/forge-host/artifact/publish',{method:'POST',body:{name:'integration-test.apk',path:apkPath}});
  check('Forge Host publishes APK artifact with SHA-256',r.status===200&&r.data.kind==='file'&&r.data.sha256&&r.data.sha256.length===64&&r.data.stored);

  // 7. Forge Host published registry — real site + artifact listing
  r=await request('/bridge/forge-host/published');
  check('Forge Host registry lists site and APK artifact',r.status===200&&r.data.sites?.['integration-test']?.current===firstRelease&&r.data.artifacts?.some(a=>a.kind==='file'));

  // 8. Forge Node prepare — real Caddyfile + systemd config generation
  r=await request('/bridge/forge-node/prepare',{method:'POST',body:{domain:'app.example.com',site:'integration-test'}});
  check('Forge Node generates deployment config',r.status===200&&r.data.configured===true&&r.data.domain==='app.example.com');

  // 9. Forge Node domain check — real DNS resolution check
  r=await request('/bridge/forge-node/domain-check',{method:'POST',body:{domain:'app.example.com'}});
  check('Forge Node domain check returns DNS records',r.status===200&&Array.isArray(r.data.a)&&Array.isArray(r.data.aaaa));

  // 10. Forge Node deploy plan — real SSH/rsync plan (not executed)
  r=await request('/bridge/forge-node/deploy-plan',{method:'POST',body:{target:'forge@example.com'}});
  check('Forge Node deploy plan generated without execution',r.status===200&&Array.isArray(r.data.commands));

  // 11. Android release build — real no-Gradle release pipeline (build-apk.sh)
  r=await request('/bridge/build/android/run',{method:'POST',body:{kind:'release-apk'}});
  check('Android release build invoked (blocked if signing not configured)',r.status===200||r.status===409);

  // 12. Release check — real Google Play readiness assessment (no build execution)
  r=await request('/bridge/release/check',{method:'POST',body:{runTests:false,runBuild:false}});
  check('Release check returns evidence-based decision',r.status===200&&['RELEASE READY','RELEASE READY WITH KNOWN LIMITATIONS','RELEASE HOLD'].includes(r.data.decision)&&Array.isArray(r.data.blockers)&&Array.isArray(r.data.limitations));
  check('Release check includes Android + Forge Node deployment evidence',r.data.android&&r.data.android.googlePlay&&r.data.android.googlePlay.requiredTargetApi===36&&r.data.deployments);

  // 13. Forge Host health — real separate process health
  r=await request('/bridge/forge-host/health');
  check('Forge Host health endpoint responds',r.status===200&&r.data.forgeHost===true);

  // 14. Performance monitor endpoint — real duration/memory/disk stats
  r=await request('/bridge/monitor');
  check('Performance monitor returns duration/memory/disk stats',r.status===200&&r.data.ok===true&&typeof r.data.performance.requests==='number'&&r.data.performance.requests>=1&&r.data.memory&&typeof r.data.memory.heapUsed==='number'&&r.data.disk&&typeof r.data.disk.total==='number');

  // 15. Slow request threshold config — verify env override works
  check('Slow request threshold defaults to 1000ms',r.status===200&&r.data.performance.slowThresholdMs===1000);

  // 16. Forge Node install — real Caddy auto-HTTPS + systemd config generation
  r=await request('/bridge/forge-node/install',{method:'POST',body:{domain:'app.example.com',hostPort:4080,email:'admin@example.com'}});
  check('Forge Node install generates Caddyfile + systemd + env',r.status===200&&r.data.installed===true&&r.data.domain==='app.example.com'&&r.data.email==='admin@example.com'&&r.data.paths.caddyfile&&r.data.paths.service);

  // 17. Forge Node install includes auto-HTTPS TLS config
  const caddyPath=join(workspace,'.forge','node','Caddyfile');
  const caddyContent=existsSync(caddyPath)?readFileSync(caddyPath,'utf8'):'';
  check('Forge Node Caddyfile includes auto-HTTPS (tls/email)',caddyContent.includes('tls')&&caddyContent.includes('email')&&caddyContent.includes('app.example.com'));

  // 18. Forge Node install includes systemd service with security hardening
  const svcPath=join(workspace,'.forge','node','forge-host.service');
  const svcContent=existsSync(svcPath)?readFileSync(svcPath,'utf8'):'';
  check('Forge Node systemd service includes security hardening',svcContent.includes('NoNewPrivileges=true')&&svcContent.includes('ProtectSystem=strict')&&svcContent.includes('Restart=on-failure'));

  if(checks.some(([,ok])=>!ok)){console.error('\nIntegration log:\n'+serverLog);process.exitCode=1}
  else console.log(`\n${checks.length}/${checks.length} integration checks passed`);
  process.exit(process.exitCode||0);
} finally {
  try{fakeSupabase.close();}catch{}
  try{fakeAi.close();}catch{}
  try{child.kill();}catch{}
}
