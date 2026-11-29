import { resolveSkills, skillPrompt } from './skills.mjs';
const aiBaseUrl=(process.env.FORGE_AI_BASE_URL||'').replace(/\/$/,'');
const aiApiKey=process.env.FORGE_AI_API_KEY||'';
const aiModel=process.env.FORGE_AI_MODEL||'';
const aiPath=process.env.FORGE_AI_CHAT_PATH||'/v1/chat/completions';
const aiProtocol=process.env.FORGE_AI_PROTOCOL||'openai-chat';
const timeoutMs=Math.min(Number(process.env.FORGE_AI_TIMEOUT_MS||90000),180000);
const maxSteps=Math.min(Number(process.env.FORGE_AGENT_MAX_STEPS||6),12);
const allowWrites=String(process.env.FORGE_AGENT_ALLOW_WRITES||'false').toLowerCase()==='true';

export function aiStatus(){
  return {
    configured:Boolean(aiBaseUrl&&aiModel),
    baseUrlConfigured:Boolean(aiBaseUrl),
    apiKeyConfigured:Boolean(aiApiKey),
    model:aiModel||null,
    protocol:aiProtocol,
    writesEnabled:allowWrites,
    maxSteps
  };
}

function extractText(data){
  if(aiProtocol==='openai-chat')return data?.choices?.[0]?.message?.content??'';
  if(aiProtocol==='ollama')return data?.message?.content??data?.response??'';
  return data?.choices?.[0]?.message?.content??data?.message?.content??data?.output_text??'';
}
async function callModel(messages){
  if(!aiBaseUrl||!aiModel)throw new Error('AI provider is not configured. Set FORGE_AI_BASE_URL and FORGE_AI_MODEL locally.');
  const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
    let url,body,headers={'Content-Type':'application/json'};
    if(aiProtocol==='ollama'){
      url=`${aiBaseUrl}${aiPath==='/v1/chat/completions'?'/api/chat':aiPath}`;
      body={model:aiModel,messages,stream:false};
    } else {
      url=`${aiBaseUrl}${aiPath}`;
      body={model:aiModel,messages,temperature:0.2};
      if(aiApiKey)headers.Authorization=`Bearer ${aiApiKey}`;
    }
    const response=await fetch(url,{method:'POST',headers,body:JSON.stringify(body),signal:controller.signal});
    const text=await response.text();
    let data;try{data=text?JSON.parse(text):{}}catch{data={text}}
    if(!response.ok){const message=data?.error?.message||data?.message||data?.error||`AI HTTP ${response.status}`;throw new Error(String(message))}
    const content=String(extractText(data)||'').trim();
    if(!content)throw new Error('AI provider returned an empty response.');
    return content;
  } finally {clearTimeout(timer)}
}
function parseAgentJson(text){
  const raw=String(text).trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
  try{return JSON.parse(raw)}catch{}
  const start=raw.indexOf('{'),end=raw.lastIndexOf('}');
  if(start>=0&&end>start){try{return JSON.parse(raw.slice(start,end+1))}catch{}}
  return {type:'final',message:raw};
}
function toolRisk(name,tools){return tools.find(t=>t.name===name)?.risk||'unknown'}
function canAgentUse(name,tools){
  const risk=toolRisk(name,tools);
  if(risk==='read')return true;
  return allowWrites;
}
export async function runAgent({prompt,tools,runTool,projectSummary=null,profile='auto',requestedSkills=[]}){
  if(typeof prompt!=='string'||!prompt.trim())throw new Error('Agent prompt is required.');
  const selectedSkills=resolveSkills(prompt,profile,requestedSkills);
  const toolDescriptions=tools.map(t=>`${t.name} [${t.risk}]: ${t.description}`).join('\n');
  const specialistContext=skillPrompt(selectedSkills);
  const system=`You are Forge Agent, powered by Agentic Workbench and the owner's specialist skill stack. You are an evidence-driven software project operator.\n\nYou may call ONLY the tools listed below. Do not claim an action succeeded unless a tool result proves it. The runtime enforces security. Agent writes are ${allowWrites?'enabled':'disabled'} by local owner policy.\n\nActive specialist skills:\n${specialistContext}\n\nAvailable tools:\n${toolDescriptions}\n\nRespond with exactly one JSON object and no markdown. To call a tool: {"type":"tool","tool":"project.inspect","args":{}}. To finish: {"type":"final","message":"concise evidence-based answer"}. Use at most one tool per response. Prefer inspection before edits. Never ask for passwords, secret keys or signing keys.\n${projectSummary?`\nInitial project context:\n${JSON.stringify(projectSummary)}`:''}`;
  const messages=[{role:'system',content:system},{role:'user',content:prompt}];
  const trace=[];
  for(let step=0;step<maxSteps;step++){
    const content=await callModel(messages);
    const action=parseAgentJson(content);
    if(action?.type==='final')return {message:String(action.message||'Done.'),trace,steps:step+1,profile,activeSkills:selectedSkills.map(s=>({id:s.id,name:s.name,role:s.role}))};
    if(action?.type!=='tool'||typeof action.tool!=='string'){
      messages.push({role:'assistant',content});
      messages.push({role:'user',content:'Return valid JSON using either type=tool or type=final.'});
      continue;
    }
    if(!canAgentUse(action.tool,tools)){
      const blocked={blocked:true,error:`Agent tool ${action.tool} is not allowed because FORGE_AGENT_ALLOW_WRITES=false.`,risk:toolRisk(action.tool,tools)};
      trace.push({tool:action.tool,args:action.args||{},result:blocked});
      messages.push({role:'assistant',content:JSON.stringify(action)});
      messages.push({role:'user',content:`Tool result: ${JSON.stringify(blocked)}`});
      continue;
    }
    let result;
    try{result=await runTool(action.tool,action.args||{})}catch(err){result={error:err?.message||'Tool failed'}}
    trace.push({tool:action.tool,args:action.args||{},result});
    messages.push({role:'assistant',content:JSON.stringify(action)});
    messages.push({role:'user',content:`Tool result: ${JSON.stringify(result)}`});
  }
  return {message:'Agent stopped after reaching the configured step limit.',trace,steps:maxSteps,limited:true,profile,activeSkills:selectedSkills.map(s=>({id:s.id,name:s.name,role:s.role}))};
}
