import http from 'node:http';
import { spawn, spawnSync, execSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { generateTarget } from './generators.mjs';
import { aiStatus, runAgent } from './ai.mjs';
import { authSignIn, authSignUp, authUser, backendStatus, invokeFunction, scaffoldFunction, storageCreateBucket, storageListBuckets } from './backend.mjs';
import { androidBuild, androidReleaseStatus, deploymentDryRun, deploymentStatus, generateAssetLinks, publishAndroidApk, releaseCheck } from './release.mjs';
import { createForgeHost, forgeHostStatus, listPublished, publishArtifact, publishSite, rollbackSite } from './forge-host.mjs';
import { applyForgeNodeDeploy, forgeNodeDeployPlan, forgeNodeStatus, inspectForgeDomain, forgeNodeInstall, prepareForgeNode } from './forge-node.mjs';
import { skillStatus } from './skills.mjs';

const BRIDGE_VERSION='0.9.2';
const host=process.env.FORGE_BRIDGE_HOST||'127.0.0.1';
const port=Number(process.env.FORGE_BRIDGE_PORT||38791);
const token=process.env.FORGE_BRIDGE_TOKEN||'';
const localSessionSecret=randomBytes(32).toString('base64url');
let localForgeHost=null;
let localForgeHostInfo=null;
const workspaceRoot=resolve((process.env.FORGE_WORKSPACE_ROOT||join(process.env.HOME||process.cwd(),'forge-workspace')).replace(/^~(?=\/|$)/,process.env.HOME||''));
const appRoot=resolve(fileURLToPath(new URL('..',import.meta.url)));
const timeoutMs=Math.min(Number(process.env.FORGE_EXEC_TIMEOUT_MS||120000),600000);
const preferredShell=[process.env.SHELL,'/data/data/com.termux/files/usr/bin/bash','/bin/bash','/bin/sh'].find(v=>v&&existsSync(v));
const maxOutput=Math.min(Number(process.env.FORGE_MAX_OUTPUT_BYTES||1048576),10*1048576);
const allowDangerous=String(process.env.FORGE_ALLOW_DANGEROUS||'false').toLowerCase()==='true';
const databaseUrl=process.env.FORGE_DATABASE_URL||'';
const allowDatabaseWrites=String(process.env.FORGE_ALLOW_DATABASE_WRITES||'false').toLowerCase()==='true';
const allowDatabaseDestructive=String(process.env.FORGE_ALLOW_DATABASE_DESTRUCTIVE||'false').toLowerCase()==='true';

const RATE_LIMIT_WINDOW_MS=Number(process.env.FORGE_RATE_LIMIT_WINDOW_MS||60000);
const RATE_LIMIT_MAX=Number(process.env.FORGE_RATE_LIMIT_MAX||60);
const AUTH_RATE_LIMIT_MAX=Number(process.env.FORGE_AUTH_RATE_LIMIT_MAX||10);
const rateLimits=new Map();
const csrfTokens=new Map();
function rateLimitCheck(ip,isAuth=false){const now=Date.now();const key=ip+(isAuth?":auth":":api");const max=isAuth?AUTH_RATE_LIMIT_MAX:RATE_LIMIT_MAX;const entry=rateLimits.get(key)||{count:0,reset:now+RATE_LIMIT_WINDOW_MS};if(now>entry.reset){rateLimits.set(key,{count:0,reset:now+RATE_LIMIT_WINDOW_MS});return {allowed:true,remaining:max-1,reset:now+RATE_LIMIT_WINDOW_MS}};if(entry.count>=max)return {allowed:false,remaining:0,reset:entry.reset};entry.count++;rateLimits.set(key,entry);return {allowed:true,remaining:max-entry.count,reset:entry.reset}}
function generateCsrfToken(){return randomBytes(32).toString("base64url")}
function validateCsrfToken(req){const token=req.headers["x-forge-csrf-token"]||cookieValue(req,"forge_csrf");if(!token)return false;const stored=csrfTokens.get(token);if(!stored||stored.expires<Date.now())return false;csrfTokens.delete(token);return true}
function isStateChanging(method){return ["POST","PUT","PATCH","DELETE"].includes(method)}


const logDir = join(workspaceRoot, '.forge', 'bridge', 'logs');
const logFile = join(logDir, 'bridge.log');
let requestCounter = 0;
const PERFORMANCE = { requests: 0, totalDurationMs: 0, slowRequests: [], slowThresholdMs: Number(process.env.FORGE_SLOW_REQUEST_THRESHOLD_MS || 1000) };
function diskUsage(path){

  try{
    const out=String(execSync('df -Pk '+JSON.stringify(path),{encoding:'utf8'}));
    const lines=out.trim().split('\n');
    const row=lines[lines.length-1].split(/\s+/);
    const blocks=Number(row[1]||0),used=Number(row[2]||0),avail=Number(row[3]||0);
    return {total:blocks*1024,free:avail*1024,used:used*1024};
  }catch{return null;}
}

function log(level, message, meta = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    service: 'forge-bridge',
    version: BRIDGE_VERSION,
    message,
    ...meta
  };
  try {
    mkdirSync(logDir, { recursive: true });
    writeFileSync(logFile, JSON.stringify(entry) + '\n', { flag: 'a' });
  } catch {}
  // Also output to stdout for container log capture
  process.stdout.write(JSON.stringify(entry) + '\n');
}

function generateRequestId() {
  return 'req_' + randomBytes(8).toString('hex');
}


if(!token){console.error('FORGE_BRIDGE_TOKEN is required. Run bridge/setup-termux.sh first.');process.exit(1)}
mkdirSync(workspaceRoot,{recursive:true});

function json(res,status,data,headers={}){const body=JSON.stringify(data);res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none';",...headers});res.end(body)}
function unauthorized(res){json(res,401,{error:'Unauthorized'})}
function isApi(req){return req.url?.startsWith('/bridge/')}
function cookieValue(req,name){const raw=String(req.headers.cookie||'');for(const part of raw.split(';')){const i=part.indexOf('=');if(i<0)continue;if(part.slice(0,i).trim()===name)return decodeURIComponent(part.slice(i+1).trim())}return ''}
function authenticated(req){const memorySession=String(req.headers['x-forge-session']||'');return (req.headers.authorization||'')===`Bearer ${token}`||cookieValue(req,'forge_session')===localSessionSecret||(isLoopback(req.socket?.remoteAddress)&&memorySession===localSessionSecret)}
function isLoopback(address=''){return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(String(address))}
function sameOrigin(req){const origin=String(req.headers.origin||'');const expected=`http://${req.headers.host||`${host}:${port}`}`;const expectedHttps=`https://${req.headers.host||`${host}:${port}`}`;return origin===expected||origin===expectedHttps}
function localSessionAllowed(req){return isLoopback(req.socket?.remoteAddress)&&sameOrigin(req)}
function safePath(input=''){const decoded=String(input).replace(/\\/g,'/').replace(/^\/+/, '');const full=resolve(workspaceRoot,decoded);const rel=relative(workspaceRoot,full);if(rel===''||(!rel.startsWith('..'+sep)&&rel!=='..'&&!resolve(full).startsWith(resolve(workspaceRoot)+sep)))return full;if(rel.startsWith('..')||resolve(full)===resolve(workspaceRoot))throw new Error('Path escapes workspace');return full}
function relPath(full){return relative(workspaceRoot,full).split(sep).join('/')}
function listFiles(dir=workspaceRoot,depth=0,out=[]){if(depth>8||out.length>1500)return out;for(const name of readdirSync(dir)){if(['node_modules','.git','.next','dist','build','.cache','.gradle'].includes(name))continue;const full=join(dir,name);let st;try{st=statSync(full)}catch{continue}if(st.isDirectory())listFiles(full,depth+1,out);else if(st.isFile()&&st.size<=2*1024*1024)out.push(relPath(full))}return out}
function readBody(req,limit=2*1024*1024){return new Promise((resolveBody,reject)=>{let data='';req.on('data',c=>{data+=c;if(Buffer.byteLength(data)>limit){reject(new Error('Request body too large'));req.destroy()}});req.on('end',()=>{try{resolveBody(data?JSON.parse(data):{})}catch{reject(new Error('Invalid JSON'))}});req.on('error',reject)})}
function classify(command){const c=command.trim();const critical=[/\brm\s+-rf\s+\/?(?:\s|$)/i,/\bmkfs\b/i,/\bdd\s+if=/i,/\breboot\b/i,/\bshutdown\b/i,/\bpoweroff\b/i,/\bhalt\b/i,/\b(?:sudo|su)\b/i,/\biptables\b/i,/:\(\)\s*\{\s*:\|:&\s*\};:/];const elevated=[/\brm\b/i,/\bgit\s+(?:reset\s+--hard|clean\s+-[a-z]*f|push\s+.*--force)/i,/\bchmod\s+-R\b/i,/\bchown\s+-R\b/i,/\btruncate\b/i,/\bkill\s+-9\b/i];if(critical.some(r=>r.test(c)))return 'blocked';if(elevated.some(r=>r.test(c)))return allowDangerous?'allowed':'approval-required';return 'allowed'}
function runCommand(command){return new Promise((resolveRun)=>{const risk=classify(command);if(risk!=='allowed'){resolveRun({blocked:true,risk,error:risk==='blocked'?'Command is blocked by Forge Bridge safety policy.':'Command requires FORGE_ALLOW_DANGEROUS=true on the local bridge.'});return}const start=Date.now();if(!preferredShell){resolveRun({stdout:'',stderr:'No compatible shell found',exitCode:127,killed:false,durationMs:Date.now()-start});return}const child=spawn(preferredShell,['-lc',command],{cwd:workspaceRoot,env:{...process.env,FORGE_WORKSPACE_ROOT:workspaceRoot},stdio:['ignore','pipe','pipe']});let stdout='',stderr='',killed=false;const collect=(which,chunk)=>{const s=chunk.toString();if(which==='out'&&Buffer.byteLength(stdout)<maxOutput)stdout+=s.slice(0,maxOutput-Buffer.byteLength(stdout));if(which==='err'&&Buffer.byteLength(stderr)<maxOutput)stderr+=s.slice(0,maxOutput-Buffer.byteLength(stderr))};child.stdout.on('data',c=>collect('out',c));child.stderr.on('data',c=>collect('err',c));const timer=setTimeout(()=>{killed=true;child.kill('SIGTERM');setTimeout(()=>child.kill('SIGKILL'),1500).unref()},timeoutMs);child.on('close',(code,signal)=>{clearTimeout(timer);resolveRun({stdout,stderr,exitCode:typeof code==='number'?code:124,signal,killed,durationMs:Date.now()-start})});child.on('error',err=>{clearTimeout(timer);resolveRun({stdout,stderr:String(err.message),exitCode:127,killed,durationMs:Date.now()-start})})})}
function commandExists(name){if(!preferredShell)return false;return spawnSync(preferredShell,['-lc',`command -v ${name}`],{stdio:'ignore'}).status===0}
function capture(command){if(!preferredShell)return {status:127,stdout:'',stderr:'No shell'};return spawnSync(preferredShell,['-lc',command],{cwd:workspaceRoot,encoding:'utf8',env:process.env})}
function commandVersion(name,args='--version'){if(!commandExists(name))return null;const r=capture(`${name} ${args} 2>/dev/null | head -1`);return r.status===0?r.stdout.trim()||null:null}
function classifySql(sql){const stripped=String(sql).replace(/--.*$/gm,' ').replace(/\/\*[\s\S]*?\*\//g,' ').trim();const upper=stripped.toUpperCase();if(!upper)return 'empty';if(/\b(DROP|TRUNCATE)\b/.test(upper))return allowDatabaseDestructive?'write':'destructive';const mutation=/\b(INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|GRANT|REVOKE|COMMENT|COPY|VACUUM|ANALYZE|CALL|DO|SET|RESET)\b/.test(upper);if(mutation)return allowDatabaseWrites?'write':'write-blocked';if(/^(SELECT|WITH|SHOW|EXPLAIN|VALUES)\b/.test(upper))return 'read';return allowDatabaseWrites?'write':'write-blocked'}
function runSql(sql){return new Promise((resolveSql)=>{if(!databaseUrl){resolveSql({blocked:true,error:'FORGE_DATABASE_URL is not configured on the local bridge.'});return}const mode=classifySql(sql);if(mode==='empty'){resolveSql({blocked:true,error:'SQL is empty.'});return}if(mode==='destructive'){resolveSql({blocked:true,error:'DROP/TRUNCATE require FORGE_ALLOW_DATABASE_DESTRUCTIVE=true.'});return}if(mode==='write-blocked'){resolveSql({blocked:true,error:'Database writes are disabled. Set FORGE_ALLOW_DATABASE_WRITES=true locally to enable them.'});return}if(!commandExists('psql')){resolveSql({blocked:true,error:'psql is not installed or not available in PATH.'});return}const start=Date.now();const statement=mode==='read'?`BEGIN READ ONLY;\n${sql}\nCOMMIT;`:sql;const args=['--no-psqlrc','--set=ON_ERROR_STOP=1','--pset=pager=off','--dbname',databaseUrl,'--command',statement];const child=spawn('psql',args,{cwd:workspaceRoot,env:{...process.env,PGCONNECT_TIMEOUT:'10'},stdio:['ignore','pipe','pipe']});let stdout='',stderr='';const collect=(which,chunk)=>{const text=chunk.toString();if(which==='out'&&Buffer.byteLength(stdout)<maxOutput)stdout+=text.slice(0,maxOutput-Buffer.byteLength(stdout));if(which==='err'&&Buffer.byteLength(stderr)<maxOutput)stderr+=text.slice(0,maxOutput-Buffer.byteLength(stderr))};child.stdout.on('data',c=>collect('out',c));child.stderr.on('data',c=>collect('err',c));const timer=setTimeout(()=>child.kill('SIGTERM'),Math.min(timeoutMs,120000));child.on('close',(code,signal)=>{clearTimeout(timer);resolveSql({stdout,stderr,exitCode:typeof code==='number'?code:124,signal,mode,durationMs:Date.now()-start})});child.on('error',err=>{clearTimeout(timer);resolveSql({stdout,stderr:String(err.message),exitCode:127,mode,durationMs:Date.now()-start})})})}
function packageData(){const p=join(workspaceRoot,'package.json');if(!existsSync(p))return null;try{return JSON.parse(readFileSync(p,'utf8'))}catch{return null}}
function projectInfo(){const result={workspaceRoot,workspaceName:basename(workspaceRoot),git:{available:commandExists('git'),inside:false,branch:null,changes:null},packageManager:null,scripts:[],packageName:null};if(result.git.available){const inside=capture('git rev-parse --is-inside-work-tree 2>/dev/null');result.git.inside=inside.status===0&&inside.stdout.trim()==='true';if(result.git.inside){const branch=capture('git branch --show-current');const status=capture('git status --porcelain');result.git.branch=branch.stdout.trim()||'(detached)';result.git.changes=status.stdout.trim()?status.stdout.trim().split('\n').length:0}}const data=packageData();if(data){result.scripts=Object.keys(data.scripts||{});result.packageName=data.name||null}if(existsSync(join(workspaceRoot,'pnpm-lock.yaml')))result.packageManager='pnpm';else if(existsSync(join(workspaceRoot,'yarn.lock')))result.packageManager='yarn';else if(existsSync(join(workspaceRoot,'bun.lockb'))||existsSync(join(workspaceRoot,'bun.lock')))result.packageManager='bun';else if(existsSync(join(workspaceRoot,'package-lock.json')))result.packageManager='npm';return result}
function sanitizeName(value='migration'){const out=String(value).trim().toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'').slice(0,80);if(!out)throw new Error('A valid name is required');return out}
function timestamp14(){const d=new Date();const p=n=>String(n).padStart(2,'0');return `${d.getUTCFullYear()}${p(d.getUTCMonth()+1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`}
function listMigrations(){const groups=[];for(const [provider,rel] of [['supabase','supabase/migrations'],['forge','database/migrations']]){const dir=safePath(rel);const files=existsSync(dir)?readdirSync(dir).filter(n=>n.endsWith('.sql')).sort().map(n=>`${rel}/${n}`):[];groups.push({provider,files})}return groups}
function createMigration(name,sql=''){const safe=sanitizeName(name);const hasSupabaseConfig=existsSync(join(workspaceRoot,'supabase','config.toml'));if(hasSupabaseConfig&&commandExists('supabase')){const dir=join(workspaceRoot,'supabase','migrations');mkdirSync(dir,{recursive:true});const before=new Set(readdirSync(dir));const r=capture(`supabase migration new ${safe}`);if(r.status!==0)throw new Error((r.stderr||r.stdout||'supabase migration new failed').trim());const after=readdirSync(dir).filter(n=>!before.has(n)&&n.endsWith('.sql')).sort();if(!after.length)throw new Error('Supabase CLI did not create a migration file');const file=join(dir,after.at(-1));writeFileSync(file,String(sql),'utf8');return {provider:'supabase',path:relPath(file)}}const dir=safePath('database/migrations');mkdirSync(dir,{recursive:true});const file=join(dir,`${timestamp14()}_${safe}.sql`);writeFileSync(file,String(sql),'utf8');return {provider:'forge',path:relPath(file)}}
function writeGenerated(target,spec,outputDir='generated'){const files=generateTarget(spec,target);const written=[];for(const [name,content] of Object.entries(files)){const full=safePath(join(outputDir,target,name));mkdirSync(dirname(full),{recursive:true});writeFileSync(full,content,'utf8');written.push(relPath(full))}return {target,written}}
function androidPlan(){const pkg=packageData();const deps={...(pkg?.dependencies||{}),...(pkg?.devDependencies||{})};const capacitorVersion=deps['@capacitor/core']||null;const hasAndroid=existsSync(join(workspaceRoot,'android'));const hasConfig=['capacitor.config.ts','capacitor.config.js','capacitor.config.json'].some(n=>existsSync(join(workspaceRoot,n)));const pm=projectInfo().packageManager||'npm';const runner=pm==='pnpm'?'pnpm exec':pm==='yarn'?'yarn':pm==='bun'?'bunx':'npx';const install=pm==='pnpm'?'pnpm add @capacitor/core @capacitor/android && pnpm add -D @capacitor/cli':pm==='yarn'?'yarn add @capacitor/core @capacitor/android && yarn add -D @capacitor/cli':pm==='bun'?'bun add @capacitor/core @capacitor/android && bun add -d @capacitor/cli':'npm install @capacitor/core @capacitor/android && npm install -D @capacitor/cli';return {packageManager:pm,capacitorVersion,hasAndroid,hasConfig,toolchain:{node:commandVersion('node'),java:commandVersion('java','-version'),gradle:commandVersion('gradle'),androidSdk:Boolean(process.env.ANDROID_HOME||process.env.ANDROID_SDK_ROOT)},commands:{install,init:`${runner} cap init`,addAndroid:`${runner} cap add android`,sync:`${runner} cap sync android`,open:`${runner} cap open android`,debugBuild:'cd android && ./gradlew assembleDebug',releaseBundle:'cd android && ./gradlew bundleRelease'},notes:['Release signing remains owner-controlled.','If native Gradle tooling is incompatible with Android/Termux, use CI or a remote Linux/Android build runner.']}}
function scaffoldAndroid(body={}){const appId=String(body.appId||'com.example.forgeapp').trim();const appName=String(body.appName||projectInfo().packageName||basename(workspaceRoot)).trim();const webDir=String(body.webDir||'dist').trim();if(!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(appId))throw new Error('appId must be a valid reverse-domain Android application ID');const config=`import type { CapacitorConfig } from '@capacitor/cli';\n\nconst config: CapacitorConfig = {\n  appId: ${JSON.stringify(appId)},\n  appName: ${JSON.stringify(appName)},\n  webDir: ${JSON.stringify(webDir)}\n};\n\nexport default config;\n`;const full=safePath('capacitor.config.ts');if(!existsSync(full)||body.overwrite===true)writeFileSync(full,config,'utf8');const meta=safePath('forge.android.json');writeFileSync(meta,JSON.stringify({schema:'forge.android/v1',appId,appName,webDir,generatedAt:new Date().toISOString(),releaseSigning:'owner-controlled'},null,2),'utf8');return {files:['capacitor.config.ts','forge.android.json'],plan:androidPlan()}}
const AGENT_TOOLS=[
  {name:'project.inspect',risk:'read',description:'Inspect workspace, Git and package metadata.'},
  {name:'file.read',risk:'read',description:'Read a text file inside the workspace.'},
  {name:'file.write',risk:'write',description:'Write a text file inside the workspace.'},
  {name:'terminal.exec',risk:'command-policy',description:'Execute a shell command through Forge safety policy.'},
  {name:'database.sql',risk:'database-policy',description:'Run SQL through read/write/destructive gates.'},
  {name:'api.generate',risk:'write',description:'Generate API/OpenAPI/SDK/server files.'},
  {name:'migration.create',risk:'write',description:'Create a versioned migration file.'},
  {name:'android.plan',risk:'read',description:'Inspect Android/Capacitor build readiness.'},
  {name:'android.scaffold',risk:'write',description:'Create Capacitor/Forge Android config files.'},
  {name:'backend.status',risk:'read',description:'Inspect configured backend capabilities without revealing keys.'},
  {name:'functions.list',risk:'read',description:'List local Supabase Edge Function scaffolds.'},
  {name:'functions.scaffold',risk:'write',description:'Create a local Supabase Edge Function scaffold.'},
  {name:'android.release-status',risk:'read',description:'Inspect Android target API and release toolchain readiness.'},
  {name:'deployment.status',risk:'read',description:'Inspect linked deployment providers without deploying.'},
  {name:'forge-host.status',risk:'read',description:'Inspect Forge One self-hosted sites and downloadable artifacts.'},
  {name:'forge-host.publish-site',risk:'write',description:'Publish a versioned static/PWA release to Forge Host.'},
  {name:'forge-host.rollback',risk:'write',description:'Switch a Forge Host site to an earlier published release.'},
  {name:'forge-node.status',risk:'read',description:'Inspect self-hosted HTTPS/domain deployment readiness.'},
  {name:'forge-node.domain-check',risk:'read',description:'Resolve configured public-domain DNS records.'},
  {name:'forge-node.prepare',risk:'write',description:'Generate Caddy/systemd configuration for a user-controlled Forge Node.'},
  {name:'forge-node.install',risk:'write',description:'Install Forge Node with systemd service and Caddy auto-HTTPS for a public domain.'},
  {name:'forge-node.deploy-plan',risk:'read',description:'Generate an SSH/rsync deployment plan for a user-controlled server.'},
  {name:'android.publish-apk',risk:'write',description:'Publish a signed APK to Forge Host for direct download.'},
  {name:'release.status',risk:'read',description:'Create a non-executing evidence-based release status report.'}
];
async function runAgentTool(tool,args={}){switch(tool){case 'project.inspect':return projectInfo();case 'file.read':{const full=safePath(args.path||'');if(!existsSync(full)||!statSync(full).isFile())throw new Error('File not found');return {path:relPath(full),content:readFileSync(full,'utf8')}}case 'file.write':{if(typeof args.path!=='string'||typeof args.content!=='string')throw new Error('path and content are required');const full=safePath(args.path);mkdirSync(dirname(full),{recursive:true});writeFileSync(full,args.content,'utf8');return {ok:true,path:relPath(full),bytes:Buffer.byteLength(args.content)}}case 'terminal.exec':return runCommand(String(args.command||''));case 'database.sql':return runSql(String(args.sql||''));case 'api.generate':return args.write?writeGenerated(args.target,args.spec,args.outputDir||'generated'):{target:args.target,files:generateTarget(args.spec,args.target)};case 'migration.create':return createMigration(args.name,args.sql||'');case 'android.plan':return androidPlan();case 'android.scaffold':return scaffoldAndroid(args);case 'backend.status':return backendStatus(workspaceRoot);case 'functions.list':return {functions:backendStatus(workspaceRoot).localFunctions};case 'functions.scaffold':return scaffoldFunction(workspaceRoot,args);case 'android.release-status':return androidReleaseStatus(workspaceRoot);case 'deployment.status':return deploymentStatus(workspaceRoot);case 'forge-host.status':return forgeHostStatus(workspaceRoot);case 'forge-host.publish-site':return publishSite(workspaceRoot,args);case 'forge-host.rollback':return rollbackSite(workspaceRoot,args);case 'forge-node.status':return forgeNodeStatus(workspaceRoot);case 'forge-node.domain-check':return inspectForgeDomain(workspaceRoot,args);case 'forge-node.prepare':return prepareForgeNode(workspaceRoot,args);case 'forge-node.deploy-plan':return forgeNodeDeployPlan(workspaceRoot,args);case 'android.publish-apk':return publishAndroidApk(workspaceRoot,args);case 'release.status':return releaseCheck(workspaceRoot,{runTests:false,runBuild:false});default:throw new Error(`Unknown agent tool: ${tool}`)}}
function contentType(path){return ({'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.webmanifest':'application/manifest+json','.svg':'image/svg+xml'})[extname(path)]||'application/octet-stream'}
function serveStatic(req,res){let path=(req.url||'/').split('?')[0];if(path==='/')path='/index.html';const full=resolve(appRoot,'.'+normalize(path));if(!full.startsWith(appRoot+sep)&&full!==join(appRoot,'index.html'))return json(res,403,{error:'Forbidden'});if(!existsSync(full)||!statSync(full).isFile())return json(res,404,{error:'Not found'});res.writeHead(200,{'Content-Type':contentType(full),'Cache-Control':'no-cache','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'});createReadStream(full).pipe(res)}

const server=http.createServer(async(req,res)=>{try{
    const requestId=generateRequestId();const reqStartTime=Date.now();const clientIp=String(req.socket?.remoteAddress||'');
    res.on('finish',()=>{const duration=Date.now()-reqStartTime;PERFORMANCE.requests++;PERFORMANCE.totalDurationMs+=duration;if(duration>PERFORMANCE.slowThresholdMs){PERFORMANCE.slowRequests.push({requestId,method:req.method,path:req.url,durationMs:duration,statusCode:res.statusCode,clientIp,timestamp:new Date().toISOString()});if(PERFORMANCE.slowRequests.length>50)PERFORMANCE.slowRequests.shift();log('warn','slow_request',{requestId,method:req.method,path:req.url,durationMs:duration,statusCode:res.statusCode,clientIp});}log('info','request_complete',{requestId,method:req.method,path:req.url,statusCode:res.statusCode,durationMs:duration,clientIp});});
    log('info','request_start',{requestId,method:req.method,path:req.url,clientIp});
  const u=new URL(req.url||'/',`http://${req.headers.host||'localhost'}`);
  if(req.method==='POST'&&u.pathname==='/bridge/session'){
    if(!localSessionAllowed(req))return json(res,403,{error:'Local Forge session requires a same-origin loopback request.'});
      const csrfTok=generateCsrfToken();csrfTokens.set(csrfTok,{expires:Date.now()+43200000});
    return json(res,200,{ok:true,mode:'local-session',sessionToken:localSessionSecret,csrfToken:csrfTok}, {'Set-Cookie':`forge_session=${encodeURIComponent(localSessionSecret)}; HttpOnly; SameSite=Strict; Path=/bridge/; Max-Age=43200`});
  }
  if(req.method==='GET'&&u.pathname==='/bridge/csrf-token'){
    const csrfTok=generateCsrfToken();csrfTokens.set(csrfTok,{expires:Date.now()+43200000});
    return json(res,200,{csrfToken:csrfTok},{'Set-Cookie':`forge_csrf=csrfTok; HttpOnly; SameSite=Strict; Path=/bridge/; Max-Age=43200`});
  }
  if(isApi(req)&&!authenticated(req))return unauthorized(res);
  if(isApi(req)){
    const ip=String(req.socket?.remoteAddress||'');
    const isAuthEndpoint=u.pathname.startsWith('/bridge/auth/');
    const limit=rateLimitCheck(ip,isAuthEndpoint);
    if(!limit.allowed)return json(res,429,{error:'Too many requests',retryAfter:Math.ceil((limit.reset-Date.now())/1000)});
    if(isStateChanging(req.method)&&!isAuthEndpoint&&u.pathname!=='/bridge/session'){
      const hasBearer=(req.headers.authorization||'').startsWith('Bearer ');
      if(!hasBearer&&!validateCsrfToken(req))return json(res,403,{error:'CSRF token required. Get one from GET /bridge/csrf-token.'});
    }
    if(req.headers['content-length']&&Number(req.headers['content-length'])>Number(process.env.FORGE_MAX_REQUEST_BODY_BYTES||1048576))return json(res,413,{error:'Request body too large'});
  if(req.method==='GET'&&u.pathname==='/bridge/monitor'){
    const avgDuration=PERFORMANCE.requests>0?Math.round(PERFORMANCE.totalDurationMs/PERFORMANCE.requests):0;
    const mem=process.memoryUsage();
    const disk=diskUsage(workspaceRoot);
    return json(res,200,{ok:true,bridgeVersion:BRIDGE_VERSION,uptime:process.uptime(),performance:{requests:PERFORMANCE.requests,averageDurationMs:avgDuration,slowThresholdMs:PERFORMANCE.slowThresholdMs,slowRequests:PERFORMANCE.slowRequests.slice(-10)},memory:{rss:mem.rss,heapTotal:mem.heapTotal,heapUsed:mem.heapUsed,external:mem.external},disk,slowRequestsCount:PERFORMANCE.slowRequests.length});
  }
  if(req.method==='GET'&&u.pathname==='/bridge/health'){
    const disk=diskUsage(workspaceRoot);
    const mem=process.memoryUsage();
    return json(res,200,{ok:true,bridgeVersion:BRIDGE_VERSION,workspaceRoot,workspaceName:basename(workspaceRoot),host,port,uptime:process.uptime(),memory:{rss:mem.rss,heapTotal:mem.heapTotal,heapUsed:mem.heapUsed,external:mem.external},disk,capabilities:{files:true,exec:true,git:commandExists('git'),node:commandExists('node'),npm:commandExists('npm'),python:commandExists('python')||commandExists('python3'),java:commandExists('java'),gradle:commandExists('gradle'),psql:commandExists('psql'),supabase:commandExists('supabase'),databaseConfigured:Boolean(databaseUrl),databaseWrites:allowDatabaseWrites,databaseDestructive:allowDatabaseDestructive,apiGeneration:true,migrations:true,androidPlan:true,releaseVerification:true,deploymentDryRun:true,forgeHost:true,forgeNode:true,publicHttpsConfig:true,directApkDistribution:true,agentTools:true,skillProfiles:true,localSession:true,backgroundDaemon:true,termuxAutostart:true,backend:backendStatus(workspaceRoot),ai:aiStatus()}});
  }
  }
  if(req.method==='GET'&&u.pathname==='/bridge/files')return json(res,200,{files:listFiles().sort()});
  if(req.method==='GET'&&u.pathname==='/bridge/project')return json(res,200,projectInfo());
  if(req.method==='GET'&&u.pathname==='/bridge/tools')return json(res,200,{versions:{node:commandVersion('node'),npm:commandVersion('npm'),python:commandVersion('python')||commandVersion('python3'),git:commandVersion('git'),psql:commandVersion('psql'),supabase:commandVersion('supabase'),java:commandVersion('java','-version'),gradle:commandVersion('gradle')},environment:{androidSdk:Boolean(process.env.ANDROID_HOME||process.env.ANDROID_SDK_ROOT)}});
  if(req.method==='GET'&&u.pathname==='/bridge/file'){const full=safePath(u.searchParams.get('path')||'');if(!existsSync(full)||!statSync(full).isFile())return json(res,404,{error:'File not found'});if(statSync(full).size>2*1024*1024)return json(res,413,{error:'File too large for editor'});return json(res,200,{path:relPath(full),content:readFileSync(full,'utf8')})}
  if(req.method==='PUT'&&u.pathname==='/bridge/file'){const body=await readBody(req);return json(res,200,await runAgentTool('file.write',body))}
  if(req.method==='POST'&&u.pathname==='/bridge/exec'){const body=await readBody(req,256*1024);if(typeof body.command!=='string'||!body.command.trim())return json(res,422,{error:'command is required'});const result=await runCommand(body.command);if(result.blocked)return json(res,403,result);return json(res,200,result)}
  if(req.method==='POST'&&u.pathname==='/bridge/sql'){const body=await readBody(req,512*1024);if(typeof body.sql!=='string'||!body.sql.trim())return json(res,422,{error:'sql is required'});const result=await runSql(body.sql);if(result.blocked)return json(res,403,result);return json(res,result.exitCode===0?200:422,result)}
  if(req.method==='GET'&&u.pathname==='/bridge/migrations')return json(res,200,{groups:listMigrations()});
  if(req.method==='POST'&&u.pathname==='/bridge/migrations'){const body=await readBody(req,1024*1024);return json(res,200,createMigration(body.name,body.sql||''))}
  if(req.method==='POST'&&u.pathname==='/bridge/api/generate'){const body=await readBody(req);const files=generateTarget(body.spec,body.target);return json(res,200,{target:body.target,files})}
  if(req.method==='POST'&&u.pathname==='/bridge/api/write'){const body=await readBody(req);return json(res,200,writeGenerated(body.target,body.spec,body.outputDir||'generated'))}
  if(req.method==='GET'&&u.pathname==='/bridge/build/android/plan')return json(res,200,androidPlan());
  if(req.method==='POST'&&u.pathname==='/bridge/build/android/scaffold'){const body=await readBody(req);return json(res,200,scaffoldAndroid(body))}
  if(req.method==='GET'&&u.pathname==='/bridge/build/android/release-status')return json(res,200,androidReleaseStatus(workspaceRoot));
  if(req.method==='POST'&&u.pathname==='/bridge/build/android/run'){const body=await readBody(req,128*1024);const result=await androidBuild(workspaceRoot,body);return json(res,result.blocked?409:(result.result?.exitCode===0?200:422),result)}
  if(req.method==='POST'&&u.pathname==='/bridge/build/android/assetlinks'){const body=await readBody(req,128*1024);return json(res,200,generateAssetLinks(workspaceRoot,body))}
  if(req.method==='GET'&&u.pathname==='/bridge/forge-host/status')return json(res,200,{...forgeHostStatus(workspaceRoot),runtime:localForgeHostInfo});
  if(req.method==='GET'&&u.pathname==='/bridge/forge-host/health')return json(res,200,{ok:true,forgeHost:true,running:Boolean(localForgeHostInfo),port:Number(process.env.FORGE_HOST_PORT||4080)});
  if(req.method==='GET'&&u.pathname==='/bridge/forge-host/published')return json(res,200,listPublished(workspaceRoot));
  if(req.method==='POST'&&u.pathname==='/bridge/forge-host/start'){const body=await readBody(req,128*1024);if(localForgeHostInfo)return json(res,200,{alreadyRunning:true,...localForgeHostInfo});const requestedHost=String(body.host||'127.0.0.1');if(requestedHost!=='127.0.0.1'&&requestedHost!=='localhost'&&String(process.env.FORGE_ALLOW_PUBLIC_HOST||'false').toLowerCase()!=='true')return json(res,403,{error:'Public Forge Host binding requires FORGE_ALLOW_PUBLIC_HOST=true locally.'});localForgeHost=createForgeHost(workspaceRoot,{host:requestedHost,port:Number(body.port||process.env.FORGE_HOST_PORT||4080)});localForgeHostInfo=await localForgeHost.start();return json(res,200,localForgeHostInfo)}
  if(req.method==='POST'&&u.pathname==='/bridge/forge-host/stop'){if(localForgeHost?.server?.listening)await new Promise(resolveStop=>localForgeHost.server.close(resolveStop));localForgeHost=null;localForgeHostInfo=null;return json(res,200,{ok:true})}
  if(req.method==='POST'&&u.pathname==='/bridge/forge-host/site/publish'){const body=await readBody(req,128*1024);return json(res,200,publishSite(workspaceRoot,body))}
  if(req.method==='POST'&&u.pathname==='/bridge/forge-host/site/rollback'){const body=await readBody(req,128*1024);return json(res,200,rollbackSite(workspaceRoot,body))}
  if(req.method==='POST'&&u.pathname==='/bridge/forge-host/artifact/publish'){const body=await readBody(req,128*1024);return json(res,200,publishArtifact(workspaceRoot,body))}
  if(req.method==='POST'&&u.pathname==='/bridge/build/android/publish-apk'){const body=await readBody(req,128*1024);return json(res,200,publishAndroidApk(workspaceRoot,body))}
  if(req.method==='GET'&&u.pathname==='/bridge/forge-node/status')return json(res,200,forgeNodeStatus(workspaceRoot));
  if(req.method==='POST'&&u.pathname==='/bridge/forge-node/prepare'){const body=await readBody(req,128*1024);return json(res,200,prepareForgeNode(workspaceRoot,body))}
  if(req.method==='POST'&&u.pathname==='/bridge/forge-node/install'){const body=await readBody(req,128*1024);return json(res,200,forgeNodeInstall(workspaceRoot,body))}
  if(req.method==='POST'&&u.pathname==='/bridge/forge-node/domain-check'){const body=await readBody(req,128*1024);return json(res,200,await inspectForgeDomain(workspaceRoot,body))}
  if(req.method==='POST'&&u.pathname==='/bridge/forge-node/deploy-plan'){const body=await readBody(req,128*1024);return json(res,200,forgeNodeDeployPlan(workspaceRoot,body))}
  if(req.method==='POST'&&u.pathname==='/bridge/forge-node/deploy'){const body=await readBody(req,128*1024);const result=applyForgeNodeDeploy(workspaceRoot,body);return json(res,result.blocked?409:(result.ok?200:422),result)}
  if(req.method==='GET'&&u.pathname==='/bridge/deploy/status')return json(res,200,deploymentStatus(workspaceRoot));
  if(req.method==='POST'&&u.pathname==='/bridge/deploy/dry-run'){const body=await readBody(req,128*1024);const result=await deploymentDryRun(workspaceRoot,body);return json(res,result.blocked?409:(result.result?.exitCode===0?200:422),result)}
  if(req.method==='POST'&&u.pathname==='/bridge/release/check'){const body=await readBody(req,128*1024);return json(res,200,await releaseCheck(workspaceRoot,body))}
  if(req.method==='GET'&&u.pathname==='/bridge/backend/status')return json(res,200,{backend:backendStatus(workspaceRoot),ai:aiStatus()});
  if(req.method==='POST'&&u.pathname==='/bridge/auth/signup'){const body=await readBody(req,128*1024);return json(res,200,await authSignUp(body))}
  if(req.method==='POST'&&u.pathname==='/bridge/auth/signin'){const body=await readBody(req,128*1024);return json(res,200,await authSignIn(body))}
  if(req.method==='POST'&&u.pathname==='/bridge/auth/user'){const body=await readBody(req,128*1024);return json(res,200,await authUser(body.accessToken))}
  if(req.method==='POST'&&u.pathname==='/bridge/storage/buckets'){const body=await readBody(req,128*1024);return json(res,200,await storageListBuckets(body))}
  if(req.method==='POST'&&u.pathname==='/bridge/storage/buckets/create'){const body=await readBody(req,128*1024);return json(res,200,await storageCreateBucket(body))}
  if(req.method==='GET'&&u.pathname==='/bridge/functions/local')return json(res,200,{functions:backendStatus(workspaceRoot).localFunctions});
  if(req.method==='POST'&&u.pathname==='/bridge/functions/scaffold'){const body=await readBody(req,128*1024);return json(res,200,scaffoldFunction(workspaceRoot,body))}
  if(req.method==='POST'&&u.pathname==='/bridge/functions/invoke'){const body=await readBody(req,1024*1024);return json(res,200,await invokeFunction(body))}
  if(req.method==='GET'&&u.pathname==='/bridge/ai/status')return json(res,200,aiStatus());
  if(req.method==='GET'&&u.pathname==='/bridge/agent/tools')return json(res,200,{tools:AGENT_TOOLS});
  if(req.method==='GET'&&u.pathname==='/bridge/agent/skills')return json(res,200,skillStatus());
  if(req.method==='POST'&&u.pathname==='/bridge/agent/tool'){const body=await readBody(req);if(typeof body.tool!=='string')return json(res,422,{error:'tool is required'});const result=await runAgentTool(body.tool,body.args||{});if(result?.blocked)return json(res,403,result);return json(res,200,{tool:body.tool,result})}
  if(req.method==='POST'&&u.pathname==='/bridge/agent/run'){const body=await readBody(req,512*1024);const result=await runAgent({prompt:body.prompt,tools:AGENT_TOOLS,runTool:runAgentTool,projectSummary:projectInfo(),profile:body.profile||'auto',requestedSkills:body.skills||[]});return json(res,200,result)}
  if(isApi(req))return json(res,404,{error:'Unknown bridge endpoint'});
  return serveStatic(req,res);
  }catch(err){let msg=err?.message||'Internal error';let status=500;if(msg.includes('Path escapes workspace')){msg='Access denied.';status=403;}else if(msg.includes('File not found')||msg.includes('ENOENT')){msg='Resource not found.';status=404;}else if(msg.includes('/')&&msg.includes('workspace')){msg='Internal server error.';}if(Number.isInteger(err?.status)&&err.status>=400&&err.status<600)status=err.status;return json(res,status,{error:msg})}});
server.listen(port,host,()=>{console.log(`Forge Bridge v${BRIDGE_VERSION}`);console.log(`Studio: http://${host}:${port}/`);console.log(`Workspace: ${workspaceRoot}`);console.log('Security: localhost bind + HTTP-only local session / bearer fallback + workspace path isolation');});
let shuttingDown=false;
function shutdown(signal){
  if(shuttingDown)return;
  shuttingDown=true;
  log('info','shutdown_start',{signal});
  server.close(()=>{log('info','server_closed');});
  if(localForgeHost){localForgeHost.stop().then(()=>log('info','forge_host_stopped')).catch(()=>{})}
  setTimeout(()=>process.exit(0),5000).unref();
}
process.on('SIGTERM',()=>shutdown('SIGTERM'));
process.on('SIGINT',()=>shutdown('SIGINT'));

