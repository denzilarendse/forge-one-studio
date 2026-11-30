import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { publishArtifact } from './forge-host.mjs';

const requiredPlayTargetApi=36;
const verifiedPlayPolicyDate='2026-09-29';
const timeoutMs=Math.min(Number(process.env.FORGE_RELEASE_TIMEOUT_MS||180000),600000);
const maxOutput=Math.min(Number(process.env.FORGE_MAX_OUTPUT_BYTES||1048576),10*1048576);
const preferredShell=[process.env.SHELL,'/data/data/com.termux/files/usr/bin/bash','/bin/bash','/bin/sh'].find(v=>v&&existsSync(v));
const allowReleaseBuild=String(process.env.FORGE_ALLOW_RELEASE_BUILD||'false').toLowerCase()==='true';

function commandExists(name){if(!preferredShell)return false;return spawnSync(preferredShell,['-c',`command -v ${name}`],{stdio:'ignore'}).status===0}
function capture(root,command){if(!preferredShell)return {status:127,stdout:'',stderr:'No shell'};return spawnSync(preferredShell,['-c',command],{cwd:root,encoding:'utf8',env:process.env})}
function run(root,command){return new Promise(resolveRun=>{if(!preferredShell){resolveRun({exitCode:127,stdout:'',stderr:'No compatible shell found',durationMs:0});return}const start=Date.now();const child=spawn(preferredShell,['-c',command],{cwd:root,env:process.env,stdio:['ignore','pipe','pipe']});let stdout='',stderr='',killed=false;const collect=(which,chunk)=>{const s=chunk.toString();if(which==='out'&&Buffer.byteLength(stdout)<maxOutput)stdout+=s.slice(0,maxOutput-Buffer.byteLength(stdout));if(which==='err'&&Buffer.byteLength(stderr)<maxOutput)stderr+=s.slice(0,maxOutput-Buffer.byteLength(stderr))};child.stdout.on('data',c=>collect('out',c));child.stderr.on('data',c=>collect('err',c));const timer=setTimeout(()=>{killed=true;child.kill('SIGTERM');setTimeout(()=>child.kill('SIGKILL'),1000).unref()},timeoutMs);child.on('close',(code,signal)=>{clearTimeout(timer);resolveRun({exitCode:typeof code==='number'?code:124,stdout,stderr,signal,killed,durationMs:Date.now()-start})});child.on('error',err=>{clearTimeout(timer);resolveRun({exitCode:127,stdout,stderr:String(err.message),killed,durationMs:Date.now()-start})})})}
function readJson(path){try{return JSON.parse(readFileSync(path,'utf8'))}catch{return null}}
function packageManager(root){if(existsSync(join(root,'pnpm-lock.yaml')))return 'pnpm';if(existsSync(join(root,'yarn.lock')))return 'yarn';if(existsSync(join(root,'bun.lock'))||existsSync(join(root,'bun.lockb')))return 'bun';return 'npm'}
function scriptCommand(pm,script){if(pm==='pnpm')return `pnpm run ${script}`;if(pm==='yarn')return `yarn ${script}`;if(pm==='bun')return `bun run ${script}`;return `npm run ${script}`}
function safeInside(root,path){const full=resolve(root,path);const rel=relative(root,full);if(rel==='')return full;if(rel==='..'||rel.startsWith('..'+sep))throw new Error('Path escapes workspace');return full}

function parseAndroidSdkFromText(text){
  const target=[...String(text).matchAll(/targetSdk(?:Version)?\s*(?:=|\s)\s*(\d+)/g)].map(m=>Number(m[1]));
  const compile=[...String(text).matchAll(/compileSdk(?:Version)?\s*(?:=|\s)\s*(\d+)/g)].map(m=>Number(m[1]));
  return {target:target.length?Math.max(...target):null,compile:compile.length?Math.max(...compile):null};
}
export function androidReleaseStatus(root){
  const pkg=readJson(join(root,'package.json'))||{};
  const deps={...(pkg.dependencies||{}),...(pkg.devDependencies||{})};
  const candidates=['android/app/build.gradle','android/app/build.gradle.kts','android/variables.gradle','android/build.gradle','android/build.gradle.kts'];
  let targetSdk=null,compileSdk=null;
  for(const rel of candidates){const p=join(root,rel);if(!existsSync(p))continue;const parsed=parseAndroidSdkFromText(readFileSync(p,'utf8'));if(parsed.target)targetSdk=Math.max(targetSdk||0,parsed.target);if(parsed.compile)compileSdk=Math.max(compileSdk||0,parsed.compile)}
  const forgeAndroid=readJson(join(root,'forge.android.json'));
  const hasAndroid=existsSync(join(root,'android'));
  const gradlew=existsSync(join(root,'android','gradlew'));
  const java=commandExists('java');
  const androidSdk=Boolean(process.env.ANDROID_HOME||process.env.ANDROID_SDK_ROOT);
  let compliance='not-initialized';
  if(hasAndroid)compliance=targetSdk===null?'unknown':(targetSdk>=requiredPlayTargetApi?'pass':'fail');
  return {
    hasAndroid,
    appId:forgeAndroid?.appId||null,
    capacitorVersion:deps['@capacitor/core']||null,
    targetSdk,
    compileSdk,
    googlePlay:{requiredTargetApi:requiredPlayTargetApi,policyEffective:'2026-08-31',verifiedAsOf:verifiedPlayPolicyDate,compliance},
    toolchain:{java,androidSdk,gradleWrapper:gradlew},
    releaseBuildEnabled:allowReleaseBuild,
    signing:'owner-controlled'
  };
}

export async function androidBuild(root,{kind='debug'}={}){
  if(!['debug','release-apk','release-aab'].includes(kind))throw new Error('Android build kind must be debug, release-apk or release-aab.');
  const status=androidReleaseStatus(root);
  if(!status.hasAndroid)return {blocked:true,error:'Android project is not generated yet.',status};

  // No-Gradle real build pipeline (build-apk.sh): preferred on Termux/Android.
  const buildApk=join(root,'android','build-apk.sh');
  if(existsSync(buildApk)){
    const releaseKind=kind==='release-apk'?'release':kind==='release-aab'?'release':kind;
    if(releaseKind==='release'&&!allowReleaseBuild)return {blocked:true,error:'Release builds are disabled. Set FORGE_ALLOW_RELEASE_BUILD=true locally only after owner-controlled signing configuration is ready.',status};
    const result=await run(root,`bash ${buildApk} ${releaseKind}`);
    const outDir=join(root,'android','app','build','outputs','apk',releaseKind);
    const outputPath=existsSync(join(outDir,`app-${releaseKind}.apk`))?join(outDir,`app-${releaseKind}.apk`):null;
    return {kind,command:`bash android/build-apk.sh ${releaseKind}`,result,outputPath,status:androidReleaseStatus(root),noGradle:true};
  }

  // Gradle fallback
  if(!status.toolchain.gradleWrapper)return {blocked:true,error:'android/gradlew is missing and android/build-apk.sh is not present.',status};
  if(!status.toolchain.java)return {blocked:true,error:'Java is not available in PATH.',status};
  if(!status.toolchain.androidSdk)return {blocked:true,error:'ANDROID_HOME or ANDROID_SDK_ROOT is not configured.',status};
  if((kind==='release-apk'||kind==='release-aab')&&!allowReleaseBuild)return {blocked:true,error:'Release builds are disabled. Set FORGE_ALLOW_RELEASE_BUILD=true locally only after owner-controlled signing configuration is ready.',status};
  const command=kind==='debug'?'cd android && ./gradlew assembleDebug':(kind==='release-apk'?'cd android && ./gradlew assembleRelease':'cd android && ./gradlew bundleRelease');
  const result=await run(root,command);
  const outputCandidates=kind==='debug'?[
    'android/app/build/outputs/apk/debug/app-debug.apk'
  ]:kind==='release-apk'?[
    'android/app/build/outputs/apk/release/app-release.apk',
    'android/app/build/outputs/apk/release/app-release-unsigned.apk'
  ]:[
    'android/app/build/outputs/bundle/release/app-release.aab'
  ];
  const outputPath=outputCandidates.find(rel=>existsSync(join(root,rel)))||null;
  return {kind,command,result,outputPath,status:androidReleaseStatus(root)};
}


export function publishAndroidApk(root,{path,name,metadata={}}={}){
  const rel=String(path||'android/app/build/outputs/apk/release/app-release.apk');
  if(rel.endsWith('-unsigned.apk'))throw new Error('Unsigned APKs cannot be published. Configure owner-controlled release signing first.');
  const full=safeInside(root,rel);
  if(!existsSync(full))throw new Error('APK file not found. Build the release APK first.');
  let signature={verified:false,tool:null,certificateSha256:null};
  if(commandExists('apksigner')){
    const v=spawnSync('apksigner',['verify','--print-certs',full],{encoding:'utf8'});
    if(v.status!==0)throw new Error('APK signature verification failed. Forge will not publish this APK.');
    const m=String(v.stdout).match(/Signer #1 certificate SHA-256 digest:\s*([A-Fa-f0-9]+)/);
    signature={verified:true,tool:'apksigner',certificateSha256:m?m[1].toUpperCase():null};
  } else if(commandExists('jarsigner')){
    const v=spawnSync('jarsigner',['-verify',full],{encoding:'utf8'});
    if(v.status!==0)throw new Error('APK signature verification failed. Forge will not publish this APK.');
    signature={verified:true,tool:'jarsigner',certificateSha256:null};
  } else {
    throw new Error('Cannot verify APK signature because apksigner/jarsigner is unavailable. Install Android build-tools or a JDK before publishing.');
  }
  return publishArtifact(root,{path:rel,name:name||basename(rel),kind:'apk',metadata:{applicationId:androidReleaseStatus(root).appId||null,signature,...metadata}});
}

export function generateAssetLinks(root,{appId,fingerprint,outputPath='public/.well-known/assetlinks.json',write=false}={}){
  const id=String(appId||'').trim();
  if(!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(id))throw new Error('A valid Android application ID is required.');
  const raw=String(fingerprint||'').trim().replace(/[^A-Fa-f0-9]/g,'').toUpperCase();
  if(raw.length!==64)throw new Error('SHA-256 certificate fingerprint must contain 64 hex characters.');
  const formatted=raw.match(/.{2}/g).join(':');
  const data=[{relation:['delegate_permission/common.handle_all_urls'],target:{namespace:'android_app',package_name:id,sha256_cert_fingerprints:[formatted]}}];
  let path=null;
  if(write){const full=safeInside(root,outputPath);mkdirSync(resolve(full,'..'),{recursive:true});writeFileSync(full,JSON.stringify(data,null,2)+'\n','utf8');path=relative(root,full).split(sep).join('/')}
  return {appId:id,fingerprint:formatted,path,json:data};
}

export function deploymentStatus(root){
  const vercelLinked=existsSync(join(root,'.vercel','project.json'));
  const netlifyLinked=existsSync(join(root,'.netlify','state.json'));
  return {
    forge:{hostRegistry:existsSync(join(root,'.forge','host','registry.json')),nodeConfigured:existsSync(join(root,'.forge','node','node.json')),primary:true},
    vercel:{installed:commandExists('vercel'),linked:vercelLinked,config:existsSync(join(root,'vercel.json')),dryRunCommand:'vercel deploy --dry --format=json',previewCommand:'vercel deploy',productionCommand:'vercel deploy --prod'},
    netlify:{installed:commandExists('netlify'),linked:netlifyLinked,config:existsSync(join(root,'netlify.toml')),dryRunCommand:'netlify build --dry',previewCommand:'netlify deploy',productionCommand:'netlify deploy --prod'},
    note:'Forge Host + Forge Node are the primary self-hosted path in v0.9. Vercel/Netlify remain optional compatibility providers.'
  };
}

export async function deploymentDryRun(root,{provider}={}){
  const status=deploymentStatus(root);
  if(provider==='vercel'){
    if(!status.vercel.installed)return {blocked:true,error:'Vercel CLI is not installed.',provider,status:status.vercel};
    if(!status.vercel.linked)return {blocked:true,error:'Vercel project is not linked; dry-run requires an existing linked project.',provider,status:status.vercel};
    return {provider,command:status.vercel.dryRunCommand,result:await run(root,status.vercel.dryRunCommand)};
  }
  if(provider==='netlify'){
    if(!status.netlify.installed)return {blocked:true,error:'Netlify CLI is not installed.',provider,status:status.netlify};
    if(!status.netlify.linked&&!status.netlify.config)return {blocked:true,error:'Netlify project/config is not detected.',provider,status:status.netlify};
    return {provider,command:status.netlify.dryRunCommand,result:await run(root,status.netlify.dryRunCommand)};
  }
  throw new Error('Provider must be vercel or netlify.');
}

export async function releaseCheck(root,{runTests=false,runBuild=false}={}){
  const pkg=readJson(join(root,'package.json'))||{};
  const scripts=pkg.scripts||{};
  const pm=packageManager(root);
  const evidence=[];
  const blockers=[];
  const limitations=[];
  const project={packageManager:pm,packageName:pkg.name||null,scripts:Object.keys(scripts)};
  if(commandExists('git')){const inside=capture(root,'git rev-parse --is-inside-work-tree 2>/dev/null');if(inside.status===0&&inside.stdout.trim()==='true'){const st=capture(root,'git status --porcelain');project.gitChanges=st.stdout.trim()?st.stdout.trim().split('\n').length:0;if(project.gitChanges)limitations.push(`${project.gitChanges} uncommitted Git change(s) remain.`)}}
  if(runTests){
    if(scripts.test){const command=scriptCommand(pm,'test');const result=await run(root,command);evidence.push({check:'tests',command,result});if(result.exitCode!==0)blockers.push('Project test command failed.')}else limitations.push('No project test script is defined.');
  } else limitations.push('Project tests were not executed by this release check.');
  if(runBuild){
    if(scripts.build){const command=scriptCommand(pm,'build');const result=await run(root,command);evidence.push({check:'build',command,result});if(result.exitCode!==0)blockers.push('Project build command failed.')}else limitations.push('No project build script is defined.');
  } else limitations.push('Project build was not executed by this release check.');
  const android=androidReleaseStatus(root);
  if(android.hasAndroid){
    if(android.googlePlay.compliance==='fail')blockers.push(`Android targetSdk ${android.targetSdk} is below current Google Play requirement API ${requiredPlayTargetApi}.`);
    else if(android.googlePlay.compliance==='unknown')limitations.push('Android targetSdk could not be determined from the local Gradle files.');
    if(!android.toolchain.java||!android.toolchain.androidSdk||!android.toolchain.gradleWrapper)limitations.push('Android local build toolchain is incomplete.');
  } else limitations.push('Android native project has not been generated yet.');
  const deployments=deploymentStatus(root);
  if(!deployments.forge.nodeConfigured)limitations.push('Forge Node public domain/HTTPS configuration has not been prepared yet.');
  const decision=blockers.length?'RELEASE HOLD':limitations.length?'RELEASE READY WITH KNOWN LIMITATIONS':'RELEASE READY';
  return {decision,blockers,limitations,evidence,project,android,deployments};
}
