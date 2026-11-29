# Forge One Agentic Skill Stack

Forge One v0.9 uses Agentic Workbench as the runtime operator and composes specialist skills by task.

| Skill | Forge role | When selected |
|---|---|---|
| Agentic Workbench | Primary orchestrator | Always |
| Denzil Super Coding Expert | Engineering lead | Standard engineering profiles |
| Repository Operator | Repo discovery/implementation | Coding/repository intent |
| Web Design & Deployment Orchestrator | UI/responsive/deployment specialist | Design/web/self-hosting intent |
| Release Verifier | Evidence-based release gate | Release/production/deployment intent |

The skill router remains separate from model-provider code, so Forge can change AI providers without losing its operating methodology.

v0.9 adds Forge Node tools to the same shared safety boundary:

- `forge-node.status`
- `forge-node.domain-check`
- `forge-node.prepare`
- `forge-node.deploy-plan`

Actual remote deployment remains outside automatic agent execution unless the owner explicitly enables it locally.
