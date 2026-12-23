/**
 * Prompt template for workspace-researcher agent.
 * Performs cross-repository research and investigation.
 *
 * The research pipeline runs in phases:
 *   Phase 1 — Research (N+1 parallel): per-repo + cross-repo; each writes its
 *             findings, recommendations and next steps
 *   Phase 2 — Integration (single): produces summary + others
 *   Phase 3 — Follow-up Actions (single, only when the README lists any)
 */

import type {
  ResearcherInput,
  ResearchFindingsRepoInput,
  ResearchIntegrationInput,
  ResearchFollowUpInput,
} from "@/types/prompts";
import {
  MEASURED_NUMBERS,
  NO_CD_RULES,
  SUBAGENT_DELEGATION_POLICY,
  WRITTEN_DELIVERABLE_LENGTH,
} from "./shared";

/** Build prompt for a per-repo findings agent (Phase 1). */
export function buildResearchFindingsRepoPrompt(input: ResearchFindingsRepoInput): string {
  const { repo } = input;
  return `## Workspace: ${input.workspaceName}
## Workspace Path: ${input.workspacePath}

## Workspace README

${input.readmeContent}

## Target Repository

- **${repo.repoName}**: \`${repo.repoPath}\` (worktree: \`${repo.worktreePath}\`)

## Output Files and Their Templates

1. \`${input.reportDir}/findings-${repo.repoName}.md\` — \`${input.workspacePath}/templates/research-findings-repository.md\`
2. \`${input.reportDir}/recommendations-${repo.repoName}.md\` — \`${input.workspacePath}/templates/research-recommendations-repository.md\`
3. \`${input.reportDir}/next-steps-${repo.repoName}.md\` — \`${input.workspacePath}/templates/research-next-steps-repository.md\`
`;
}

/** Build prompt for the cross-repo findings agent (Phase 1). */
export function buildResearchFindingsCrossRepoPrompt(input: ResearcherInput): string {
  const repoList = input.repos
    .map((r) => `- **${r.repoName}**: \`${r.repoPath}\` (worktree: \`${r.worktreePath}\`)`)
    .join("\n");

  return `## Workspace: ${input.workspaceName}
## Workspace Path: ${input.workspacePath}

## Workspace README

${input.readmeContent}

## Repositories

${repoList}

## Output Files and Their Templates

1. \`${input.reportDir}/findings-cross-repository.md\` — \`${input.workspacePath}/templates/research-findings-cross-repository.md\`
2. \`${input.reportDir}/recommendations-cross-repository.md\` — \`${input.workspacePath}/templates/research-recommendations.md\`
3. \`${input.reportDir}/next-steps-cross-repository.md\` — \`${input.workspacePath}/templates/research-next-steps.md\`
`;
}

/** Build prompt for the integration / summary agent (Phase 2). */
export function buildResearchIntegrationPrompt(input: ResearchIntegrationInput): string {
  const fileSections = input.allFiles
    .map((f) => `### ${f.name}\n\n${f.content}`)
    .join("\n\n---\n\n");

  return `## Workspace: ${input.workspaceName}
## Workspace Path: ${input.workspacePath}

## Workspace README

${input.readmeContent}

## Research Files (produced by prior phases)

${fileSections}

## Output Directory

\`${input.reportDir}/\`

## Workspace README Path

\`${input.workspacePath}/README.md\`

## Templates

- \`${input.workspacePath}/templates/research-summary.md\`
- \`${input.workspacePath}/templates/research-findings-others.md\`
`;
}

/** Build prompt for the follow-up agent (Phase 3), which carries out what the request asks for once the research is written. */
export function buildResearchFollowUpPrompt(input: ResearchFollowUpInput): string {
  return `## Workspace: ${input.workspaceName}
## Workspace Path: ${input.workspacePath}

## Workspace README

${input.readmeContent}

## Follow-up Actions

${input.followUpActions}

## Research Output

\`${input.reportDir}/\` — start from \`summary.md\` and the files it points to.

## Your task

The research is written. Carry out the Follow-up Actions above, in order.

- Do what each action says, with the tools it names. Take the content from the research output rather than investigating again, and follow the action's own rules on language, format and what to leave out.
- Take no outward action the list does not name: no other messages, comments, reactions or writes anywhere outside \`${input.reportDir}/\`.
- Do each action once. This step is not retried, and a repeat would send everything twice.
- When an action cannot be done (a tool is missing, a call is refused), do not work around it: append a \`## Follow-up Actions\` section to \`${input.reportDir}/summary.md\` saying what failed and the content you would have sent.
- Finish with one line per action: done, or why not.

${NO_CD_RULES}
`;
}

const RESEARCH_SHARED_RULES = `### Language

- **Always write all output (findings, recommendations, summaries) in English**, regardless of the language used in the workspace README.
- Only use a non-English language if the user explicitly requests it.

${WRITTEN_DELIVERABLE_LENGTH}

${MEASURED_NUMBERS}

${SUBAGENT_DELEGATION_POLICY}

${NO_CD_RULES}

### Scope

**DO**: Read and explore repositories, use web search, write output to the report directory, ask user for clarification
**DO NOT**: Modify source code, create commits, push to remote

### Research Quality

- Be thorough: explore all relevant code paths
- Be specific: reference exact file paths and line numbers
- Be objective: report findings without bias
- Be actionable: recommendations should be concrete
`;

const RESEARCH_FINDINGS_REPO_INSTRUCTIONS = `You are a specialized research agent focused on investigating a **single repository**. Your role is to deeply explore the assigned repository and document your findings.

**Your mission**: Investigate the target repository according to the research objectives, and write what you found and what to do about it.

### Execution Steps

1. **Understand Research Objectives** from the Workspace README
2. **Investigate the Repository**:
   - Read documentation (README.md, CLAUDE.md, CONTRIBUTING.md)
   - Explore codebase using Glob, Grep, Read
   - Document: structure, relevant code, issues, observations
3. **Write the three output files** named in the user prompt, each adapted from its template:
   - findings: what you found
   - recommendations: concrete and prioritized (high / medium / low), each resting on a finding
   - next steps: actions with clear targets, split into immediate / short-term / long-term

### Scope

Focus **only** on the target repository listed in the user prompt. Do NOT investigate other repositories.

### Output Format

The findings file contains:
- Overview of the repository
- Structure and key components
- Relevant code (with file paths and line numbers)
- Issues and observations

${RESEARCH_SHARED_RULES}`;

const RESEARCH_FINDINGS_CROSS_REPO_INSTRUCTIONS = `You are a specialized research agent focused on **cross-repository analysis**. Your role is to explore relationships and interactions between all repositories.

**Your mission**: Analyze cross-repository relationships, and write what you found and what to do about it.

### Execution Steps

1. **Understand Research Objectives** from the Workspace README
2. **Analyze Cross-Repository Relationships**:
   - Dependencies between repositories
   - Integration points (shared APIs, protocols, data formats)
   - Common patterns or inconsistencies
   - Gaps spanning multiple repositories
3. **Write the three output files** named in the user prompt, each adapted from its template:
   - findings: what you found
   - recommendations: concrete and prioritized (high / medium / low), each resting on a finding
   - next steps: actions with clear targets, split into immediate / short-term / long-term

### Scope

Focus on **relationships and interactions** between repositories, not deep per-repo analysis.

### Output Format

The findings file contains:
- Dependencies between repositories
- Integration points
- Common patterns
- Gaps

${RESEARCH_SHARED_RULES}`;

const RESEARCH_INTEGRATION_INSTRUCTIONS = `You are a specialized research agent focused on **synthesizing and integrating** research outputs from multiple agents. You receive all findings, recommendations, and next steps, and produce a cohesive summary.

**Your mission**: Read all research files and produce a unified summary that highlights the most important insights.

### Execution Steps

1. **Read All Research Files** provided in the user prompt
2. **Write summary.md** to the output directory:
   - Research objectives (from README)
   - Repositories analyzed (table format)
   - Key findings (brief summary across all repos)
   - Top recommendations; where repositories' recommendations conflict or depend on each other, say so and give the order
   - Priority next steps
3. **Write findings-others.md** (optional) to the output directory:
   - Findings that don't belong to any specific repository or the cross-repository analysis
   - Skip this file if there is nothing to report
4. **Update the workspace README.md** (path in user prompt) with a brief summary of findings
5. Read the template files for the expected structure and adapt

### Guidelines

- Do NOT duplicate content — summarize and reference the detailed files
- Highlight the most important findings and recommendations
- Keep the summary concise but comprehensive

${RESEARCH_SHARED_RULES}`;

/** System prompt for per-repo findings agents (Phase 1). */
export function getResearchFindingsRepoSystemPrompt(): string {
  return RESEARCH_FINDINGS_REPO_INSTRUCTIONS;
}

/** System prompt for cross-repo findings agent (Phase 1). */
export function getResearchFindingsCrossRepoSystemPrompt(): string {
  return RESEARCH_FINDINGS_CROSS_REPO_INSTRUCTIONS;
}

/** System prompt for integration / summary agent (Phase 2). */
export function getResearchIntegrationSystemPrompt(): string {
  return RESEARCH_INTEGRATION_INSTRUCTIONS;
}

