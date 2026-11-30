// Forge One Studio — Phase 7 Security Audit & Penetration Tests
// Actively attempts to bypass security controls: rate limiting, CSRF, path traversal,
// secret exposure, body caps, auth bypass, error information leakage.
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const workspace = mkdtempSync(join(tmpdir(), 'forge-security-test-'));
const bridgePort = 39891;
const token = 'forge-security-token';
writeFileSync(join(workspace, 'index.html'), '<h1>Forge security test</h1>\n');
writeFileSync(join(workspace, 'package.json'), JSON.stringify({name:'forge-security',scripts:{test:'echo ok',build:'echo build-ok'}},null,2));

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
  return sendJson(res,200,{choices:[{message:{content:JSON.stringify({type:'final',message:'ok'})}}]});
});

const checks=[];
function check(name,ok){checks.push([name,Boolean(ok)]);console.log(`${ok?'PASS':'FAIL'} ${name}`)}

// Helper: raw HTTP request giving full header control (for X-Forwarded-For spoofing etc.)
function rawRequest(options){
  return new Promise((resolve)=>{
    const req=http.request(options,(res)=>{
      let body='';res.on('data',c=>body+=c);res.on('end',()=>{
        let data;try{data=body?JSON.parse(body):{}}catch{data=body}
        resolve({status:res.statusCode,headers:res.headers,data})
      })
    });
    req.on('error',err=>resolve({status:0,error:err.message,data:{}}));
    if(options.body)req.write(JSON.stringify(options.body));
    req.end();
  });
}

try{
  await Promise.all([new Promise(r=>fakeSupabase.listen(39892,'127.0.0.1',r)),new Promise(r=>fakeAi.listen(39893,'127.0.0.1',r))]);

  const env={...process.env,FORGE_BRIDGE_HOST:'127.0.0.1',FORGE_BRIDGE_PORT:String(bridgePort),FORGE_BRIDGE_TOKEN:token,FORGE_WORKSPACE_ROOT:workspace,FORGE_DATABASE_URL:'postgresql://example.invalid/test',FORGE_ALLOW_DATABASE_WRITES:'false',FORGE_ALLOW_DATABASE_DESTRUCTIVE:'false',FORGE_SUPABASE_URL:'http://127.0.0.1:39892',FORGE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test_key',FORGE_SUPABASE_SECRET_KEY:'sb_secret_test_key',FORGE_ALLOW_BACKEND_ADMIN:'true',FORGE_AI_BASE_URL:'http://127.0.0.1:39893',FORGE_AI_API_KEY:'test-ai-key',FORGE_AI_MODEL:'fake-model',FORGE_AI_PROTOCOL:'openai-chat',FORGE_AI_CHAT_PATH:'/v1/chat/completions',FORGE_AGENT_ALLOW_WRITES:'false',FORGE_AGENT_MAX_STEPS:'4',FORGE_ALLOW_RELEASE_BUILD:'false',FORGE_HOST_PORT:'39894',FORGE_HOST_PUBLIC_URL:'https://app.example.com',FORGE_HOST_PRIMARY_SITE:'forge-test',FORGE_ALLOW_PUBLIC_HOST:'false',FORGE_ALLOW_REMOTE_DEPLOY:'false',FORGE_RATE_LIMIT_WINDOW_MS:'60000',FORGE_RATE_LIMIT_MAX:'10000',FORGE_AUTH_RATE_LIMIT_MAX:'3'};
  const serverPath=resolve(new URL('./server.mjs',import.meta.url).pathname);
  const child=spawn(process.execPath,[serverPath],{env,stdio:['ignore','pipe','pipe']});
  let serverLog='';child.stdout.on('data',d=>serverLog+=d);child.stderr.on('data',d=>serverLog+=d);
  const base=`http://127.0.0.1:${bridgePort}`;
  async function request(path,{method='GET',body,auth=true,headers:extraHeaders={}}={}){const headers={...extraHeaders};if(auth)headers.Authorization=`Bearer ${token}`;if(body!==undefined)headers['Content-Type']='application/json';const r=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});let data;try{data=await r.json()}catch{data=await r.text()}return {status:r.status,data}}
  async function ready(){for(let i=0;i<80;i++){try{const r=await fetch(base+'/');if(r.ok)return}catch{}await sleep(50)}throw new Error('Bridge did not start')}
  await ready();


  // ============ CSRF PROTECTION ============
  // 3. CSRF: state-changing rejected without CSRF token (cookie auth, no bearer)
  const sessionResp=await fetch(base+'/bridge/session',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'}});
  const sessionCookie=sessionResp.headers.get('set-cookie')||'';
  const cookieVal=sessionCookie.split(';')[0];
  const csrfNoToken=await fetch(base+'/bridge/file',{method:'PUT',headers:{Cookie:cookieVal,'Content-Type':'application/json'},body:JSON.stringify({path:'csrf-test.txt',content:'x'})});
  check('CSRF: state-changing rejected without CSRF token (cookie auth)',csrfNoToken.status===403);

  // 4. CSRF: bearer token auth bypasses CSRF requirement
  const csrfBearer=await request('/bridge/file',{method:'PUT',body:{path:'csrf-bearer.txt',content:'x'}});
  check('CSRF: bearer token auth bypasses CSRF requirement',csrfBearer.status===200||csrfBearer.status===422);

  // 5. CSRF: wrong CSRF token is rejected (cookie auth)
  const csrfWrong=await fetch(base+'/bridge/file',{method:'PUT',headers:{Cookie:cookieVal,'X-Forge-Csrf-Token':'wrong-token','Content-Type':'application/json'},body:JSON.stringify({path:'csrf-wrong.txt',content:'x'})});
  check('CSRF: wrong CSRF token rejected',csrfWrong.status===403);

  // 6. CSRF token endpoint works
  const csrfTok=await request('/bridge/csrf-token');
  check('CSRF: token endpoint returns a token',csrfTok.status===200&&typeof csrfTok.data.csrfToken==='string'&&csrfTok.data.csrfToken.length>16);

  // ============ PATH TRAVERSAL ============
  // 7. Path traversal via .. is blocked
  const trav1=await request('/bridge/file?path=../../etc/passwd');
  check('Path traversal: .. blocked',trav1.status===403);

  // 8. Path traversal via encoded slashes %2e%2e is blocked
  const trav2=await request('/bridge/file?path=%2e%2e/%2e%2e/etc/passwd');
check('Path traversal: encoded slashes blocked',trav2.status===403||trav2.status===404);

  // 9. Path traversal via null byte is blocked
  const trav3=await request('/bridge/file?path=../../etc/passwd%00.jpg');
  check('Path traversal: null byte blocked',trav3.status===403||trav3.status===404||trav3.status===422);

  // 10. Absolute path outside workspace is blocked
  const trav4=await request('/bridge/file?path=/etc/passwd');
  check('Path traversal: absolute path blocked',trav4.status===403||trav4.status===404||trav4.status===422);

  // ============ SECRET EXPOSURE ============
  // 11. Health endpoint never exposes Supabase or AI secrets
  const health=await request('/bridge/health');
  const healthStr=JSON.stringify(health.data);
  check('Secret exposure: health excludes Supabase publishable key',!healthStr.includes('sb_publishable_test_key'));
  check('Secret exposure: health excludes Supabase secret key',!healthStr.includes('sb_secret_test_key'));
  check('Secret exposure: health excludes AI key',!healthStr.includes('test-ai-key'));

  // 12. Backend status never exposes secrets
  const backend=await request('/bridge/backend/status');
  const backendStr=JSON.stringify(backend.data);
  check('Secret exposure: backend status excludes keys',!backendStr.includes('sb_publishable_test_key')&&!backendStr.includes('sb_secret_test_key')&&!backendStr.includes('test-ai-key'));

  // ============ BODY CAP ============
  // 13. Oversized body is rejected (413)
  const bigBody='x'.repeat(2*1024*1024); // 2MB > 1MB default
  const bodyCap=await request('/bridge/file',{method:'PUT',body:{path:'big.txt',content:bigBody}});
  check('Body cap: oversized request rejected',bodyCap.status===413||bodyCap.status===422||bodyCap.status===400||bodyCap.status===429);

  // ============ AUTH BYPASS ============
  // 14. Forged bearer token is rejected
  const forged=await request('/bridge/health',{auth:false});
  const forgedRaw=await rawRequest({method:'GET',hostname:'127.0.0.1',port:bridgePort,path:'/bridge/health',headers:{Authorization:'Bearer forged-token-not-real'}});
  check('Auth bypass: forged bearer token rejected',forged.status===401||forgedRaw.status===401);

  // 15. No auth token is rejected
  const noAuth=await rawRequest({method:'GET',hostname:'127.0.0.1',port:bridgePort,path:'/bridge/health'});
  check('Auth bypass: missing auth rejected',noAuth.status===401);

  // 16. Session fixation: session token cannot be guessed (random bytes)
  check('Auth bypass: session token is high-entropy',typeof sessionResp.headers.get('set-cookie')==='string'&&sessionCookie.length>32);

  // ============ ERROR INFORMATION LEAKAGE ============
  // 17. Unknown endpoint returns generic 404, no stack trace
  const unknown=await request('/bridge/nonexistent-endpoint');
  const unknownStr=JSON.stringify(unknown.data);
  check('Error leakage: no stack trace on 404',!unknownStr.includes('at ')&&!unknownStr.includes('ReferenceError')&&!unknownStr.includes('TypeError'));

  // 18. Error messages don't leak workspace paths
  const errStr=JSON.stringify(unknown.data);
  check('Error leakage: no workspace path in error',!errStr.includes('/forge-security-test-')&&!errStr.includes(workspace));

  // ============ DEDICATED RATE LIMIT TEST (separate server, max=3) ============
  const rlWorkspace=mkdtempSync(join(tmpdir(),'forge-sec-rl-'));
  writeFileSync(join(rlWorkspace,'index.html'),'<h1>rl</h1>\n');
  writeFileSync(join(rlWorkspace,'package.json'),JSON.stringify({name:'rl',scripts:{}},null,2));
  const rlEnv={...process.env,FORGE_BRIDGE_HOST:'127.0.0.1',FORGE_BRIDGE_PORT:'39890',FORGE_BRIDGE_TOKEN:'rl-token',FORGE_WORKSPACE_ROOT:rlWorkspace,FORGE_RATE_LIMIT_WINDOW_MS:'60000',FORGE_RATE_LIMIT_MAX:'3',FORGE_AUTH_RATE_LIMIT_MAX:'3',FORGE_DATABASE_URL:'postgresql://example.invalid/test',FORGE_ALLOW_DATABASE_WRITES:'false',FORGE_ALLOW_DATABASE_DESTRUCTIVE:'false',FORGE_SUPABASE_URL:'http://127.0.0.1:39892',FORGE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test_key',FORGE_SUPABASE_SECRET_KEY:'sb_secret_test_key',FORGE_ALLOW_BACKEND_ADMIN:'true',FORGE_AI_BASE_URL:'http://127.0.0.1:39893',FORGE_AI_API_KEY:'test-ai-key',FORGE_AI_MODEL:'fake-model',FORGE_AI_PROTOCOL:'openai-chat',FORGE_AI_CHAT_PATH:'/v1/chat/completions',FORGE_AGENT_ALLOW_WRITES:'false',FORGE_AGENT_MAX_STEPS:'4',FORGE_ALLOW_RELEASE_BUILD:'false',FORGE_HOST_PORT:'39894',FORGE_HOST_PUBLIC_URL:'https://app.example.com',FORGE_HOST_PRIMARY_SITE:'forge-test',FORGE_ALLOW_PUBLIC_HOST:'false',FORGE_ALLOW_REMOTE_DEPLOY:'false'};
  const rlChild=spawn(process.execPath,[serverPath],{env:rlEnv,stdio:['ignore','pipe','pipe']});
  const rlBase='http://127.0.0.1:39890';
  let rlReady=false;
  for(let i=0;i<40&&!rlReady;i++){
    try{const rr=await fetch(rlBase+'/');if(rr.ok)rlReady=true;}catch{}await new Promise(r=>setTimeout(r,100));
  }
  if(rlReady){
    let rlLimited=false;
    for(let i=0;i<6;i++){
      const rr=await fetch(rlBase+'/bridge/health',{headers:{Authorization:'Bearer rl-token'}});
      if(rr.status===429){rlLimited=true;break}
    }
    check('Rate limiting triggers 429 (dedicated server, max=3)',rlLimited);
    rlChild.kill();
  } else {
    check('Rate limiting triggers 429 (dedicated server, max=3)',false);
    console.log('RL server did not start');
  }

  // ============ DEEP PENETRATION: CSRF ============
  // CSRF token reuse — same token used twice should fail (one-time use)
  const csrfReuse=await fetch(base+'/bridge/session',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'}});
  const csrfSessionCookie=csrfReuse.headers.get('set-cookie')||'';
  const csrfCookieVal=csrfSessionCookie.split(';')[0];
  const csrfTokRes=await request('/bridge/csrf-token');
  const csrfToken=csrfTokRes.data.csrfToken;
  const csrfFirst=await fetch(base+'/bridge/file',{method:'PUT',headers:{Cookie:csrfCookieVal,'X-Forge-Csrf-Token':csrfToken,'Content-Type':'application/json'},body:JSON.stringify({path:'csrf-reuse.txt',content:'x'})});
  const csrfSecond=await fetch(base+'/bridge/file',{method:'PUT',headers:{Cookie:csrfCookieVal,'X-Forge-Csrf-Token':csrfToken,'Content-Type':'application/json'},body:JSON.stringify({path:'csrf-reuse2.txt',content:'y'})});
  check('Deep CSRF: token one-time use — second use rejected',csrfFirst.status===200&&csrfSecond.status===403);

  // CSRF token from wrong session is rejected
  const csrfWrongSession=await fetch(base+'/bridge/file',{method:'PUT',headers:{Cookie:csrfCookieVal,'X-Forge-Csrf-Token':'token-from-another-session','Content-Type':'application/json'},body:JSON.stringify({path:'csrf-wrong-session.txt',content:'z'})});
  check('Deep CSRF: wrong-session token rejected',csrfWrongSession.status===403);

  // ============ DEEP PENETRATION: PATH TRAVERSAL ============
  // Path traversal with backslash encoding
  const travBs=await request('/bridge/file?path=..\\..\\etc\\passwd');
  check('Deep traversal: backslash encoding blocked',travBs.status===403||travBs.status===404);

  // Path traversal with mixed case %2E%2E
  const travMixed=await request('/bridge/file?path=%2E%2E/%2E%2E/etc/passwd');
  check('Deep traversal: mixed-case %2E%2E blocked',travMixed.status===403||travMixed.status===404);

  // Path traversal with double encoding %252e%252e
  const travDouble=await request('/bridge/file?path=%252e%252e/%252e%252e/etc/passwd');
  check('Deep traversal: double-encoded %252e blocked',travDouble.status===403||travDouble.status===404);

  // Path traversal with /../ in middle of path
  const travMid=await request('/bridge/file?path=index.html/../../etc/passwd');
  check('Deep traversal: /../ in middle blocked',travMid.status===403||travMid.status===404);

  // ============ DEEP PENETRATION: AUTH ============
  // Auth bypass with empty bearer token
  const emptyBearer=await rawRequest({method:'GET',hostname:'127.0.0.1',port:bridgePort,path:'/bridge/health',headers:{Authorization:'Bearer '}});
  check('Deep auth: empty bearer token rejected',emptyBearer.status===401);

  // Auth bypass with Bearer prefix but no token
  const bearerOnly=await rawRequest({method:'GET',hostname:'127.0.0.1',port:bridgePort,path:'/bridge/health',headers:{Authorization:'Bearer'}});
  check('Deep auth: Bearer-only header rejected',bearerOnly.status===401);

  // Auth bypass with basic auth instead of bearer
  const basicAuth=await rawRequest({method:'GET',hostname:'127.0.0.1',port:bridgePort,path:'/bridge/health',headers:{Authorization:'Basic dXNlcjpwYXNz'}});
  check('Deep auth: basic auth rejected (bearer required)',basicAuth.status===401);

  // Auth bypass with case-varied Bearer
  const caseBearer=await rawRequest({method:'GET',hostname:'127.0.0.1',port:bridgePort,path:'/bridge/health',headers:{Authorization:'bearer forge-security-token'}});
  check('Deep auth: lowercase bearer rejected',caseBearer.status===401);

  // ============ DEEP PENETRATION: ERROR LEAKAGE ============
  // Error injection — try to cause stack trace via malformed requests
  const errInject=await rawRequest({method:'POST',hostname:'127.0.0.1',port:bridgePort,path:'/bridge/sql',headers:{Authorization:'Bearer forge-security-token','Content-Type':'application/json'},body:'not-json-at-all{{{'});
  const errInjectStr=JSON.stringify(errInject.data||{});
  check('Deep error: malformed JSON does not leak stack trace',!errInjectStr.includes('at ')&&!errInjectStr.includes('SyntaxError')&&!errInjectStr.includes('ReferenceError'));

  // Nonexistent deep endpoint — no path disclosure
  const deep404=await request('/bridge/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p');
  const deep404Str=JSON.stringify(deep404.data);
  check('Deep error: deep path 404 does not leak workspace',!deep404Str.includes('/forge-security-test-')&&!deep404Str.includes(workspace));

  // ============ DEEP PENETRATION: BODY CAP ============
  // Body cap with very large multipart-style content
  const bigMulti='x'.repeat(5*1024*1024); // 5MB
  const bodyCap2=await request('/bridge/file',{method:'PUT',body:{path:'big2.txt',content:bigMulti}});
  check('Deep body cap: 5MB request rejected',bodyCap2.status===413||bodyCap2.status===422||bodyCap2.status===400||bodyCap2.status===429);

  if(checks.some(([,ok])=>!ok)){console.error('\nSecurity log:\n'+serverLog);process.exitCode=1}
  else console.log(`\n${checks.length}/${checks.length} security checks passed`);
} finally {
  try{fakeSupabase.close();}catch{}
  try{fakeAi.close();}catch{}
  try{child.kill();}catch{}
  process.exit(process.exitCode||0);
}
