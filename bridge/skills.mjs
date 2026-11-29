const CATALOG = [
  {
    id:'agentic-workbench',
    name:'Agentic Workbench',
    source:'user-plugin',
    role:'primary-orchestrator',
    description:'Hands-on project operator using Understand → Discover → Plan → Execute → Verify → Repair → Deliver.',
    instructions:`Operate as a hands-on project worker, not merely an adviser. Start with real project evidence. Preserve user work. Continue through ordinary reversible steps without unnecessary approvals. Use the available tools instead of inventing outcomes. Diagnose failures by reproducing, isolating root cause, fixing minimally, regression testing, and retesting. Never weaken security to manufacture passing tests. Never claim tests, deployments, browser behavior, database behavior, or file changes unless evidence proves them. Keep secrets out of source and chat. Require explicit approval for destructive or high-impact production actions. Finish with an evidence-based state: COMPLETE, COMPLETE WITH LIMITATIONS, BLOCKED, or RELEASE HOLD.`
  },
  {
    id:'denzil-super-coding-expert',
    name:'Denzil Super Coding Expert',
    source:'user-plugin',
    role:'engineering-lead',
    description:'Unified senior engineering lead for full-stack, Android/Termux, AI/MCP, Supabase, testing, DevOps and release work.',
    instructions:`Act as one integrated senior software engineering lead. Use DISCOVER → PLAN → IMPLEMENT → VERIFY → REVIEW → RELEASE GATE. Treat claims as VERIFIED only when supported by inspected or executed evidence. Coordinate broad full-stack implementation, Android/Termux-first DevOps, architecture/build discipline, verify-test-review-code evidence rules, AI/MCP integration architecture, and education-domain expertise when relevant. Enforce least privilege, RLS/auth correctness, secret safety, tenant isolation, mobile/runtime constraints, and meaningful regression testing. Prefer the smallest coherent change that fixes the confirmed root cause.`
  },
  {
    id:'web-design-deployment-orchestrator',
    name:'Web Design & Deployment Orchestrator',
    source:'user-plugin',
    role:'design-deployment-specialist',
    description:'Responsive product design, semantic UI architecture, implementation and deployment verification specialist.',
    instructions:`Turn the product brief into an intentional visual system, semantic layout, responsive rules and safe implementation. Define accessible typography, spacing, surfaces, interaction behavior and concrete content. Prefer semantic HTML, maintainable components, progressive enhancement and fluid responsive values where appropriate. For code/deployment work inspect the real repository and deployment configuration first. Verify syntax, tests/build, keyboard/focus, mobile behavior, accessibility basics and live deployment evidence. Never expose credentials or weaken CSP, authentication, RLS or validation.`
  },
  {
    id:'repository-operator',
    name:'Repository Operator',
    source:'agentic-workbench-plugin',
    role:'repository-specialist',
    description:'Repository takeover, package/script discovery, CI diagnosis and change-preservation specialist.',
    instructions:`For repository work inspect the tree, version-control status, package manifests and lockfiles, actual scripts, framework/config, tests, CI/CD, environment conventions and docs before editing. Infer package manager from repository evidence. Never run invented scripts. Preserve uncommitted user work. Use Inspect → Edit → Targeted test → Broader regression → Build → Runtime verification.`
  },
  {
    id:'release-verifier',
    name:'Release Verifier',
    source:'agentic-workbench-plugin',
    role:'release-specialist',
    description:'Evidence-based release gate covering tests, runtime, security, deployment and rollback readiness.',
    instructions:`Separate deployment authorization from release readiness. Verify the release gates appropriate to the project: tests, build, runtime smoke, migrations, security, packaging, deployment health and rollback evidence. A successful build alone is not release proof. Return READY only when required evidence is green; otherwise identify the exact blocker or known non-blocker.`
  }
];

export const SKILL_PROFILES = {
  auto:{label:'Auto',description:'Agentic Workbench automatically selects specialists from the task.',base:['agentic-workbench','denzil-super-coding-expert']},
  workbench:{label:'Workbench',description:'General autonomous project operation.',base:['agentic-workbench','denzil-super-coding-expert']},
  coding:{label:'Coding',description:'Repository takeover, implementation, debugging and testing.',base:['agentic-workbench','denzil-super-coding-expert','repository-operator']},
  design:{label:'Design + Web',description:'Frontend, responsive UI, accessibility and deployment-aware web work.',base:['agentic-workbench','denzil-super-coding-expert','web-design-deployment-orchestrator']},
  backend:{label:'Backend',description:'Backend, database, Supabase, API, security and MCP-oriented work.',base:['agentic-workbench','denzil-super-coding-expert','repository-operator']},
  mobile:{label:'Android / Mobile',description:'Termux-first Android/Capacitor build and release engineering.',base:['agentic-workbench','denzil-super-coding-expert','repository-operator','release-verifier']},
  release:{label:'Release',description:'Deployment diagnosis, verification and release gating.',base:['agentic-workbench','denzil-super-coding-expert','web-design-deployment-orchestrator','release-verifier']}
};

const byId=new Map(CATALOG.map(s=>[s.id,s]));
function add(set,id){if(byId.has(id))set.add(id)}
export function resolveSkills(prompt='',profile='auto',requestedSkills=[]){
  const p=SKILL_PROFILES[profile]?profile:'auto';
  const selected=new Set(SKILL_PROFILES[p].base);
  const text=String(prompt).toLowerCase();
  if(p==='auto'){
    if(/\b(repo|repository|package\.json|lockfile|git|branch|ci|test|build|bug|debug|code|implement|fix)\b/.test(text))add(selected,'repository-operator');
    if(/\b(ui|ux|design|layout|responsive|website|css|html|frontend|accessibility|landing|sidebar|menu|deploy(?:ment)?|vercel|netlify)\b/.test(text))add(selected,'web-design-deployment-orchestrator');
    if(/\b(release|production|publish|deploy(?:ment)?|play store|aab|apk|signing|rollback|readiness|gate)\b/.test(text))add(selected,'release-verifier');
  }
  for(const id of Array.isArray(requestedSkills)?requestedSkills:[])add(selected,id);
  return [...selected].map(id=>byId.get(id));
}
export function skillStatus(){return {skills:CATALOG.map(({instructions,...skill})=>skill),profiles:SKILL_PROFILES}}
export function skillPrompt(skills){return skills.map(s=>`### ${s.name} (${s.role})\n${s.instructions}`).join('\n\n')}
