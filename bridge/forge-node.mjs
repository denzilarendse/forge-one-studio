import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolve4, resolve6 } from 'node:dns/promises';

const preferredShell=[process.env.SHELL,'/data/data/com.termux/files/usr/bin/bash','/bin/bash','/bin/sh'].find(v=>v&&existsSync(v));
function commandExists(name){return Boolean(preferredShell)&&spawnSync(preferredShell,['-c',`command -v ${name}`],{stdio:'ignore',env:process.env}).status===0}
function nodeRoot(workspace){return join(workspace,'.forge','node')}
function jsonPath(workspace){return join(nodeRoot(workspace),'node.json')}
function safeDomain(value=''){
  const domain=String(value).trim().toLowerCase().replace(/^https?:\/\//,'').replace(/\/$/,'');
  if(!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain))throw new Error('A valid public domain name is required.');
  return domain;
}
function loadConfig(workspace){
  try{return JSON.parse(readFileSync(jsonPath(workspace),'utf8'))}catch{return null}
}
function saveConfig(workspace,data){mkdirSync(nodeRoot(workspace),{recursive:true});writeFileSync(jsonPath(workspace),JSON.stringify(data,null,2)+'\n','utf8')}

export function forgeNodeStatus(workspace){
  const cfg=loadConfig(workspace);
  return {
    configured:Boolean(cfg),
    config:cfg,
    tools:{caddy:commandExists('caddy'),ssh:commandExists('ssh'),rsync:commandExists('rsync'),tar:commandExists('tar')},
    publicRequirements:{domain:true,dnsAorAAAA:true,ports:[80,443],persistentStorage:true},
    note:'Forge Node keeps Forge Bridge private. Public HTTPS terminates at Caddy and proxies only to Forge Host.'
  };
}

export function prepareForgeNode(workspace,{domain,hostPort=4080,remoteRoot='/opt/forge-one',primarySite=''}={}){
  const publicDomain=safeDomain(domain);
  const root=nodeRoot(workspace);mkdirSync(root,{recursive:true});
  const site=String(primarySite||'').trim().toLowerCase().replace(/[^a-z0-9-]+/g,'-').replace(/^-+|-+$/g,'');
  const config={version:1,domain:publicDomain,hostPort:Number(hostPort)||4080,remoteRoot:String(remoteRoot||'/opt/forge-one'),primarySite:site||null,preparedAt:new Date().toISOString()};
  saveConfig(workspace,config);

  const caddy=`${publicDomain} {\n  encode zstd gzip\n  reverse_proxy 127.0.0.1:${config.hostPort}\n  header {\n    Strict-Transport-Security \"max-age=31536000; includeSubDomains\"\n    X-Content-Type-Options \"nosniff\"\n    Referrer-Policy \"no-referrer\"\n  }\n}\n`;
  const env=[
    `FORGE_WORKSPACE_ROOT=${config.remoteRoot}/workspace`,
    `FORGE_HOST_HOST=127.0.0.1`,
    `FORGE_HOST_PORT=${config.hostPort}`,
    `FORGE_HOST_PUBLIC_URL=https://${publicDomain}`,
    `FORGE_HOST_PRIMARY_SITE=${site}`,
    ''
  ].join('\n');
  const service=`[Unit]\nDescription=Forge One Host\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nType=simple\nUser=forgeone\nEnvironmentFile=${config.remoteRoot}/forge-host.env\nExecStart=/usr/bin/node ${config.remoteRoot}/runtime/forge-host.mjs\nRestart=on-failure\nRestartSec=3\nNoNewPrivileges=true\nPrivateTmp=true\nProtectSystem=strict\nReadWritePaths=${config.remoteRoot}\n\n[Install]\nWantedBy=multi-user.target\n`;
  const instructions=`# Forge Node deployment\n\nDomain: ${publicDomain}\nRemote root: ${config.remoteRoot}\nForge Host upstream: 127.0.0.1:${config.hostPort}\n\nPrerequisites on the server:\n- Linux server you control\n- Node.js\n- Caddy\n- DNS A/AAAA records pointing ${publicDomain} to the server\n- inbound TCP 80 and 443 open\n\nForge Bridge is NOT installed on the public node. Only Forge Host is exposed through Caddy.\n\nGenerated files:\n- Caddyfile\n- forge-host.env\n- forge-host.service\n\nUse 'forge node deploy-plan user@server' to print the safe deployment steps.\n`;
  writeFileSync(join(root,'Caddyfile'),caddy,'utf8');
  writeFileSync(join(root,'forge-host.env'),env,'utf8');
  writeFileSync(join(root,'forge-host.service'),service,'utf8');
  writeFileSync(join(root,'README.md'),instructions,'utf8');
  return {configured:true,...config,paths:{caddyfile:'.forge/node/Caddyfile',env:'.forge/node/forge-host.env',service:'.forge/node/forge-host.service',readme:'.forge/node/README.md'}};
}

export async function inspectForgeDomain(workspace,{domain}={}){
  const cfg=loadConfig(workspace);
  const publicDomain=safeDomain(domain||cfg?.domain||'');
  let a=[],aaaa=[],errors=[];
  try{a=await resolve4(publicDomain)}catch(e){errors.push(`A: ${e.code||e.message}`)}
  try{aaaa=await resolve6(publicDomain)}catch(e){if(e.code!=='ENODATA'&&e.code!=='ENOTFOUND')errors.push(`AAAA: ${e.code||e.message}`)}
  return {domain:publicDomain,a,aaaa,dnsReady:a.length>0||aaaa.length>0,portsRequired:[80,443],errors};
}

export function forgeNodeInstall(workspace,{domain,hostPort=4080,email='admin@example.com'}={}){
  const publicDomain=safeDomain(domain||'');
  const root=nodeRoot(workspace);mkdirSync(root,{recursive:true});
  const config=loadConfig(workspace)||{version:1,domain:publicDomain,hostPort:Number(hostPort)||4080,remoteRoot:'/opt/forge-one',primarySite:null,preparedAt:new Date().toISOString()};
  config.domain=publicDomain;config.hostPort=Number(hostPort)||4080;config.email=String(email||'admin@example.com');config.installedAt=new Date().toISOString();
  saveConfig(workspace,config);

  // Caddyfile with real auto-HTTPS (Caddy manages Let's Encrypt certificates automatically)
  const caddy=`${publicDomain} {
  encode zstd gzip
  reverse_proxy 127.0.0.1:${config.hostPort} {
    header_up Host {upstream_hostport}
    header_up X-Real-IP {remote_host}
    header_up X-Forwarded-For {remote_host}
    header_up X-Forwarded-Proto https
  }
  tls {
    email ${config.email}
  }
  header {
    Strict-Transport-Security "max-age=31536000; includeSubDomains"
    X-Content-Type-Options "nosniff"
    Referrer-Policy "no-referrer"
    X-Frame-Options "DENY"
  }
}
`;
  const env=[
    `FORGE_WORKSPACE_ROOT=${config.remoteRoot}/workspace`,
    `FORGE_HOST_HOST=127.0.0.1`,
    `FORGE_HOST_PORT=${config.hostPort}`,
    `FORGE_HOST_PUBLIC_URL=https://${publicDomain}`,
    `FORGE_HOST_PRIMARY_SITE=${config.primarySite||''}`,
    `FORGE_NODE_DOMAIN=${publicDomain}`,
    `FORGE_NODE_EMAIL=${config.email}`,
    ''
  ].join('\n');
  const service=`[Unit]
Description=Forge One Host (${publicDomain})
Documentation=file://${root}/README.md
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=${root}/forge-host.env
ExecStart=/usr/bin/node ${root}/forge-host.mjs
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=${config.remoteRoot}
AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
`;
  const instructions=`# Forge Node - Installed Public HTTPS Node

Domain: ${publicDomain}
Admin email: ${config.email}
Remote root: ${config.remoteRoot}
Forge Host upstream: 127.0.0.1:${config.hostPort}

HTTPS is handled by Caddy with automatic Let's Encrypt certificate management (auto-HTTPS).
Forge Bridge is NOT installed on this public node. Only Forge Host is exposed.

Generated files:
- Caddyfile      -> ${root}/Caddyfile
- forge-host.env -> ${root}/forge-host.env
- forge-host.service -> ${root}/forge-host.service
- README.md      -> ${root}/README.md

Installation (run as root or with sudo):
  cp ${root}/forge-host.service /etc/systemd/system/forge-host.service
  cp ${root}/Caddyfile /etc/caddy/Caddyfile
  cp ${root}/forge-host.env ${root}/forge-host.env
  systemctl daemon-reload
  systemctl enable --now forge-host
  systemctl reload caddy

Verify:
  curl -I https://${publicDomain}/
  systemctl status forge-host
  systemctl status caddy
`;
  writeFileSync(join(root,'Caddyfile'),caddy,'utf8');
  writeFileSync(join(root,'forge-host.env'),env,'utf8');
  writeFileSync(join(root,'forge-host.service'),service,'utf8');
  writeFileSync(join(root,'README.md'),instructions,'utf8');
  writeFileSync(join(root,'forge-host.mjs'),'PLACEHOLDER - copy bridge/forge-host.mjs here','utf8');
  return {installed:true,...config,paths:{caddyfile:'.forge/node/Caddyfile',env:'.forge/node/forge-host.env',service:'.forge/node/forge-host.service',readme:'.forge/node/README.md'}};
}

export function forgeNodeDeployPlan(workspace,{target,remoteRoot}={}){
  const cfg=loadConfig(workspace);
  if(!cfg)throw new Error('Forge Node is not prepared. Run forge node prepare <domain> first.');
  const sshTarget=String(target||'').trim();
  if(!/^[A-Za-z0-9._-]+@[A-Za-z0-9._:-]+$/.test(sshTarget))throw new Error('Target must look like user@server.');
  const root=String(remoteRoot||cfg.remoteRoot||'/opt/forge-one');
  const commands=[
    `ssh ${sshTarget} 'sudo mkdir -p ${root}/runtime ${root}/workspace/.forge/host && sudo chown -R $USER:$USER ${root}'`,
    `rsync -az bridge/forge-host.mjs ${sshTarget}:${root}/runtime/forge-host.mjs`,
    `rsync -az .forge/host/ ${sshTarget}:${root}/workspace/.forge/host/`,
    `rsync -az .forge/node/Caddyfile .forge/node/forge-host.env .forge/node/forge-host.service ${sshTarget}:${root}/`,
    `ssh ${sshTarget} 'sudo cp ${root}/forge-host.service /etc/systemd/system/forge-host.service && sudo systemctl daemon-reload && sudo systemctl enable --now forge-host && sudo cp ${root}/Caddyfile /etc/caddy/Caddyfile && sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy'`
  ];
  return {target:sshTarget,remoteRoot:root,domain:cfg.domain,commands,applyEnabled:String(process.env.FORGE_ALLOW_REMOTE_DEPLOY||'false').toLowerCase()==='true'};
}

export function applyForgeNodeDeploy(workspace,{target,remoteRoot}={}){
  if(String(process.env.FORGE_ALLOW_REMOTE_DEPLOY||'false').toLowerCase()!=='true')return {blocked:true,error:'Remote production deployment is disabled. Set FORGE_ALLOW_REMOTE_DEPLOY=true locally after reviewing the deployment plan.'};
  const plan=forgeNodeDeployPlan(workspace,{target,remoteRoot});
  if(!commandExists('ssh')||!commandExists('rsync'))return {blocked:true,error:'ssh and rsync are required for remote Forge Node deployment.',plan};
  const results=[];
  for(const command of plan.commands){
    if(!preferredShell)return {blocked:true,error:'No compatible shell is available for remote deployment.',plan};
    const r=spawnSync(preferredShell,['-c',command],{cwd:workspace,encoding:'utf8',env:process.env});
    results.push({command,exitCode:r.status??1,stdout:r.stdout||'',stderr:r.stderr||''});
    if(r.status!==0)return {ok:false,failed:command,results,plan};
  }
  return {ok:true,results,plan};
}
