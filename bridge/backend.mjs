import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const supabaseUrl=(process.env.FORGE_SUPABASE_URL||'').replace(/\/$/,'');
const publishableKey=process.env.FORGE_SUPABASE_PUBLISHABLE_KEY||'';
const secretKey=process.env.FORGE_SUPABASE_SECRET_KEY||'';
const allowAdmin=String(process.env.FORGE_ALLOW_BACKEND_ADMIN||'false').toLowerCase()==='true';
const requestTimeoutMs=Math.min(Number(process.env.FORGE_BACKEND_TIMEOUT_MS||30000),120000);
const maxResponseBytes=Math.min(Number(process.env.FORGE_BACKEND_MAX_RESPONSE_BYTES||1048576),5*1048576);

export function backendStatus(workspaceRoot){
  const functionsDir=join(workspaceRoot,'supabase','functions');
  const localFunctions=existsSync(functionsDir)
    ? readdirSync(functionsDir).filter(name=>{
        try{return statSync(join(functionsDir,name)).isDirectory()}catch{return false}
      }).sort()
    : [];
  return {
    provider:'supabase',
    configured:Boolean(supabaseUrl&&publishableKey),
    urlConfigured:Boolean(supabaseUrl),
    publishableKeyConfigured:Boolean(publishableKey),
    secretKeyConfigured:Boolean(secretKey),
    adminEnabled:allowAdmin,
    localFunctions,
    keyModel:'publishable-secret-2026'
  };
}

function requirePublicConfig(){
  if(!supabaseUrl||!publishableKey)throw new Error('Supabase backend is not configured. Set FORGE_SUPABASE_URL and FORGE_SUPABASE_PUBLISHABLE_KEY on the local bridge.');
}
function cleanToken(value){return typeof value==='string'&&value.trim()?value.trim():null}
function headers({accessToken=null,admin=false,json=true}={}){
  requirePublicConfig();
  if(admin){
    if(!allowAdmin)throw new Error('Backend admin actions are disabled. Set FORGE_ALLOW_BACKEND_ADMIN=true locally to enable them.');
    if(!secretKey)throw new Error('FORGE_SUPABASE_SECRET_KEY is not configured.');
  }
  const key=admin?secretKey:publishableKey;
  const out={apikey:key};
  if(json)out['Content-Type']='application/json';
  const token=cleanToken(accessToken);
  if(token)out.Authorization=`Bearer ${token}`;
  return out;
}
async function fetchJson(path,{method='GET',body,accessToken=null,admin=false,headers:extraHeaders={}}={}){
  requirePublicConfig();
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),requestTimeoutMs);
  try{
    const response=await fetch(`${supabaseUrl}${path}`,{
      method,
      headers:{...headers({accessToken,admin,json:body!==undefined}),...extraHeaders},
      body:body===undefined?undefined:JSON.stringify(body),
      signal:controller.signal
    });
    const raw=await response.text();
    if(Buffer.byteLength(raw)>maxResponseBytes)throw new Error('Backend response exceeded Forge size limit.');
    let data=null;
    if(raw){try{data=JSON.parse(raw)}catch{data={text:raw}}}
    if(!response.ok){
      const message=data?.msg||data?.message||data?.error_description||data?.error||`Backend HTTP ${response.status}`;
      const error=new Error(String(message));
      error.status=response.status;
      error.details=data;
      throw error;
    }
    return {status:response.status,data};
  } finally {clearTimeout(timer)}
}
function sanitizeUser(user){if(!user||typeof user!=='object')return null;return {id:user.id||null,email:user.email||null,phone:user.phone||null,role:user.role||null,aud:user.aud||null,created_at:user.created_at||null,last_sign_in_at:user.last_sign_in_at||null}}
function sanitizeSessionPayload(data){
  const session=data?.session||data||{};
  return {
    user:sanitizeUser(data?.user||session?.user),
    accessToken:session?.access_token||null,
    expiresIn:session?.expires_in||null,
    tokenType:session?.token_type||null,
    needsEmailConfirmation:Boolean(data?.user&&!session?.access_token)
  };
}

export async function authSignUp({email,password}){
  if(typeof email!=='string'||!email.includes('@'))throw new Error('A valid email is required.');
  if(typeof password!=='string'||password.length<6)throw new Error('Password must be at least 6 characters.');
  const {data}=await fetchJson('/auth/v1/signup',{method:'POST',body:{email,password}});
  return sanitizeSessionPayload(data);
}
export async function authSignIn({email,password}){
  if(typeof email!=='string'||!email.includes('@'))throw new Error('A valid email is required.');
  if(typeof password!=='string'||!password)throw new Error('Password is required.');
  const {data}=await fetchJson('/auth/v1/token?grant_type=password',{method:'POST',body:{email,password}});
  return sanitizeSessionPayload(data);
}
export async function authUser(accessToken){
  const token=cleanToken(accessToken);if(!token)throw new Error('User access token is required.');
  const {data}=await fetchJson('/auth/v1/user',{accessToken:token});
  return {user:sanitizeUser(data)};
}
export async function storageListBuckets({accessToken=null,admin=false}={}){
  const {data}=await fetchJson('/storage/v1/bucket',{accessToken,admin});
  return {buckets:Array.isArray(data)?data.map(b=>({id:b.id,name:b.name,public:Boolean(b.public),created_at:b.created_at||null,updated_at:b.updated_at||null,file_size_limit:b.file_size_limit??null,allowed_mime_types:b.allowed_mime_types??null})):[]};
}
export async function storageCreateBucket({name,isPublic=false,accessToken=null,admin=true}){
  const id=String(name||'').trim();
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(id))throw new Error('Bucket name must use letters, numbers, dots, underscores or hyphens.');
  const {data}=await fetchJson('/storage/v1/bucket',{method:'POST',accessToken,admin,body:{id,name:id,public:Boolean(isPublic)}});
  return {bucket:data||{id,name:id,public:Boolean(isPublic)}};
}
export async function invokeFunction({name,payload={},accessToken=null}){
  const functionName=String(name||'').trim();
  if(!/^[A-Za-z0-9_-]{1,80}$/.test(functionName))throw new Error('A valid function name is required.');
  const {status,data}=await fetchJson(`/functions/v1/${encodeURIComponent(functionName)}`,{method:'POST',body:payload??{},accessToken});
  return {status,data};
}
export function scaffoldFunction(workspaceRoot,{name,auth='user',overwrite=false}={}){
  const functionName=String(name||'').trim().toLowerCase().replace(/[^a-z0-9_-]+/g,'-').replace(/^-+|-+$/g,'');
  if(!functionName)throw new Error('Function name is required.');
  if(!['user','public'].includes(auth))throw new Error('Function auth must be user or public.');
  const dir=resolve(workspaceRoot,'supabase','functions',functionName);
  const indexFile=join(dir,'index.ts');
  if(existsSync(indexFile)&&!overwrite)throw new Error('Function already exists. Pass overwrite=true to replace it.');
  mkdirSync(dir,{recursive:true});
  const code=`// Generated by Forge One Studio\n// Auth mode: ${auth}\n\nDeno.serve(async (req) => {\n  if (req.method === 'OPTIONS') {\n    return new Response('ok', { headers: {\n      'Access-Control-Allow-Origin': '*',\n      'Access-Control-Allow-Headers': 'authorization, apikey, content-type',\n      'Access-Control-Allow-Methods': 'POST, OPTIONS'\n    } });\n  }\n\n  let body = {};\n  try { body = await req.json(); } catch {}\n\n  return Response.json({ ok: true, function: ${JSON.stringify(functionName)}, body }, {\n    headers: { 'Access-Control-Allow-Origin': '*' }\n  });\n});\n`;
  writeFileSync(indexFile,code,'utf8');
  const configFile=join(workspaceRoot,'supabase','config.toml');
  if(!existsSync(configFile)){
    mkdirSync(join(workspaceRoot,'supabase'),{recursive:true});
    writeFileSync(configFile,'# Forge One Supabase configuration\n','utf8');
  }
  const existing=String(awaitableRead(configFile));
  const block=`\n[functions.${functionName}]\nverify_jwt = ${auth==='user'?'true':'false'}\n`;
  if(!existing.includes(`[functions.${functionName}]`))writeFileSync(configFile,existing.replace(/\s*$/,'')+block,'utf8');
  return {name:functionName,auth,files:[`supabase/functions/${functionName}/index.ts`,'supabase/config.toml']};
}
function awaitableRead(path){
  try{return readFileSync(path,'utf8')}catch{return ''}
}
