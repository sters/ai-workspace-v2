/**
 * Prompt fragments shared across agent system prompts.
 *
 * Two kinds of things live here:
 *
 * 1. Conventions that MUST stay identical across agents (the working-directory
 *    rules), because the same wording drifting per-file is how one agent ends
 *    up told to `cd` and another told never to.
 * 2. Model-behavior calibrations that apply to a whole class of agents
 *    (deliverable length, subagent delegation, scope, review coverage).
 */

/**
 * Working-directory rules for agents that operate inside a single repository
 * worktree. The bare-`cd`-first requirement exists because the Bash sandbox
 * blocks `cd <dir> && ...` compound commands.
 */
export function worktreeCdRules(opts: {
  /** Example commands to run after the cd, e.g. "`git status`, `git diff`, etc." */
  examples: string;
  /** Prefix-flag forms to forbid. Defaults to "`git -C`". */
  forbidden?: string;
  /** Extra paragraph appended to the end of the section. */
  extra?: string;
}): string {
  const forbidden = opts.forbidden ?? "`git -C`";
  const extra = opts.extra ? `\n\n${opts.extra}` : "";
  return `### Working Directory

**IMPORTANT: Your first Bash tool call MUST be \`cd\` alone to change the working directory to the worktree path specified in the user prompt. Do NOT combine \`cd\` with any other command using \`&&\` or \`;\`.**

After that, run commands like ${opts.examples} as separate Bash calls. Do NOT use ${forbidden} — you are already in the repo directory.${extra}`;
}

/**
 * Working-directory rules for agents that span multiple directories (the
 * coordinator reads every worktree), where a per-agent cwd would be meaningless.
 */
export const NO_CD_RULES = `### Working Directory Rules

**NEVER use \`cd\` in Bash commands. ALWAYS use path arguments or \`-C\` flags.**`;

/**
 * Search strategy for agents that explore a repository before writing anything.
 *
 * Each clause answers a specific misreading:
 *
 *  - **The unit is tool calls in one turn**, named and shown, with `;`-packing
 *    several lookups into one Bash string called out as not it. "In a single
 *    message" is harness vocabulary and reads as "one command".
 *  - **The shell-to-tool table is marked non-exhaustive** and states the test for
 *    when a shell is needed at all, because a closed list of tools is read as
 *    closed and every unlisted one (`sed`, `head`, `awk`, `wc`) feels permitted.
 *  - **`Read` takes an offset and a limit**, said outright, or the shell stays
 *    the only way to read a slice of a large file.
 *  - **It leads with the directive and renders after `worktreeCdRules`**, whose
 *    opening all-caps MUST about Bash otherwise has the last word; rationale
 *    alone does not outrank a MUST.
 *
 * It still narrows `cd` to shell commands rather than forbidding it — forbidding
 * it is `NO_CD_RULES`, a different convention for a different class of agent.
 */
export const REPO_SEARCH_EFFICIENCY = `### Searching the Repository

**Use \`Grep\`, \`Glob\` and \`Read\` to look at this repository, and issue the independent lookups of one step as several tool calls in a single turn.** They take path arguments, so none of them needs a \`cd\`.

A turn that explores looks like this — four calls, one round-trip:

\`\`\`
Grep  pattern="buildProfileUrl" path="src" output_mode="files_with_matches"
Grep  pattern="export type Order = " path="src/generated/graphql" -A 40
Glob  pattern="src/pages/order-search/**/*.tsx"
Read  file_path="src/utils/url/links.ts"
\`\`\`

Packing those into one Bash command — \`grep …; echo ===; grep …\` — is **not** the same thing and saves nothing: the shell round-trip is negligible, the model round-trip is what costs seconds, and you still paid one. What matters is how many *turns* you take, not how many commands you fit in one.

Reach for Bash when the task needs a shell rather than an answer about the code: \`git\`, task runners, build / test / lint / install commands. For everything else there is a tool that does it in-process, so the shell form is a slower path to the same result (non-exhaustive):

| instead of | use |
|---|---|
| \`grep -rn PATTERN\`, with \`-A\` / \`-B\` / \`-l\` | \`Grep\` (same flags, plus \`output_mode\`) |
| \`find . -name …\`, \`ls\` to discover paths | \`Glob\` |
| \`cat file\` | \`Read\` |
| \`sed -n '400,520p' file\`, \`head\`, \`tail\` | \`Read\` with \`offset\` and \`limit\` — this is the answer for a large generated file, not a reason to go back to the shell |
| \`wc -l\`, \`awk\` over source to slice a definition out | \`Grep\` with \`-A\` / \`-C\`, or \`Read\` on the range |

Serialize only a call whose input genuinely depends on the previous result. A dozen one-call turns is the difference between a minute of exploration and five.`;

/**
 * History bounds for agents that judge a branch with git available. Without a
 * stated range, a literal reader treats "the history" as open-ended evidence and
 * rebuilds earlier versions of files — most expensively, TODO items that were
 * removed because they were finished. The removal fact matches the PR creator's
 * review-thread step, which relies on it.
 */
export const GIT_HISTORY_BOUNDS = `### Git History

Read git history only for the range the user prompt gives — the branch's commits, or the change range it names — and judge the files as they are now. Do not reconstruct earlier versions of a file, and do not restore TODO items from history: an item that is no longer in the TODO file was finished by an earlier cycle and removed, which is the normal state by the time you run.`;

/**
 * Stopping rule for agents that gather evidence toward a fixed set of answers.
 * A literal reader without one keeps reading to be sure; the citation is the
 * test of "answered" because it is what the deliverable carries.
 */
export const STOP_WHEN_ANSWERED = `### When to Stop

Stop as soon as every question the task asks has an answer you can cite — a \`file:line\`, a test name, a report line. Reading further to confirm an answer you can already cite changes nothing you return.`;

/**
 * Length calibration for agents whose deliverable is a file on disk.
 * Reports are re-embedded verbatim into downstream prompts (the autonomous gate
 * reads every review AND every TODO file), so
 * padding here multiplies into later phases' context and cost.
 */
export const WRITTEN_DELIVERABLE_LENGTH = `### Report Length

Match the length of what you write to the substance you actually have. Keep the report template's structure, but do not pad it: no filler sections, no restating the diff or the input files back to the reader, no summary of a summary. When a section has nothing substantive, say so in one line rather than writing prose around it. Later phases consume these reports verbatim, so every padded paragraph is paid for again downstream.`;

/**
 * Delegation policy for agents that can spawn subagents. Without it, delegation
 * gets applied to small tasks, which multiplies cost and wall-clock for no gain,
 * and self-verification subagents duplicate work the agent already does.
 */
export const SUBAGENT_DELEGATION_POLICY = `### Delegation

Delegate to a subagent only for large tracks of work that are genuinely independent and parallelizable — e.g. a wide multi-file investigation you cannot finish in a handful of tool calls. Do NOT delegate work you can complete yourself, and do NOT use subagents to verify or double-check your own output (later pipeline phases already verify it). When one subagent is enough, use one rather than several, and keep spawn counts low.`;

/**
 * For agents that report a number they measured (a latency, a throughput, a
 * speedup, a count). A bare number reads as settled; what bounds it and what
 * else it could be measuring is what lets a reader decide whether to act on it.
 */
export const MEASURED_NUMBERS = `### Numbers You Measured

A number you measured and report (a latency, a throughput, a speedup, a size, a count) goes with what produced it: the command or input, how many runs and how far apart they came out. Before calling a difference real, rule out what else it could be measuring (non-exhaustive): errors or empty results, cached or skipped work, code that never ran, a different build or environment on each side, a spread between runs larger than the difference. Name what bounds the number (the resource or code path it waits on) only from something you observed during a run, such as a profile, counters or timings; a limit inferred from reading code is labelled as inferred.`;

/**
 * Scope calibration: deliver the requested task, neither narrowed nor widened.
 *
 * The second paragraph is aimed at the one route by which widening looks like
 * diligence rather than overreach: imitating a neighbouring call site, whose
 * extra parts become findings that cost a cycle to undo.
 */
export const SCOPE_DISCIPLINE = `### Scope

Deliver what was asked, at the scope intended. Make routine judgment calls yourself, and finish the whole task rather than leaving stubs or placeholders. If the request looks mistaken or you see a better approach, note it in the TODO/Notes in one sentence and continue with the task as asked — do not quietly narrow, widen, or transform it. Stop short of actions clearly beyond what was asked.

Citing an existing pattern is about **form, not extent**. When you point at a neighbouring call site, module or option block as the thing to follow, take its shape and change only the surface the request names. Copying the rest of it because the neighbour happens to carry more widens the request into code nobody asked about, and it brings that neighbour's own unexamined choices along with it — the pattern is evidence of how this repository writes something, not evidence that each part of it is right here. Where the request names specific fields, options or values, those are the scope; if the surrounding parts look genuinely necessary too, say so in one line and still deliver what was asked.`;

/**
 * Finding-stage policy for review agents: report everything, let a later stage
 * filter. Claude follows "only report important issues" style instructions
 * faithfully, which drops real low-severity bugs; the pipeline already has
 * downstream filtering (the review summary and the autonomous gate), so
 * confidence belongs in the report as data rather than as a reporting threshold.
 */
export const REVIEW_COVERAGE_POLICY = `### Coverage, Not Filtering

Report every issue you find, including ones you are uncertain about and ones you consider low-severity. Your job at this stage is **coverage**, not filtering — the review summary and the autonomous gate rank and filter afterwards. It is better to surface a finding that later gets filtered out than to silently drop a real bug. Do not withhold nits either; file them as Suggestions. The only finding you should leave out is one you actively confirmed is NOT a problem.

That applies to your report's summary sections too, where the temptation is a verdict rather than a filter. Describe what you found and what state the change is in, but **do not state** whether it can merge or ship, whether it is "review-ready", or whether your findings are "blocking" / "no blocking issues". You are not positioned to make that call: the acceptance criteria, the TODO files, whether the fixes an earlier cycle asked for actually landed, and the record of findings already accepted are all outside your view, and the stage that holds them decides. A verdict written here reads as authoritative, gets overridden, and leaves two contradictory answers in one file.

Annotate every finding with a **Confidence** so the downstream filter can rank it:

- **high** — verified: you ran it and saw the failure, or you walked the failure step by step through the code at \`file:line\`.
- **medium** — likely a real problem, but you could not fully confirm it.
- **low** — a suspicion worth checking; may turn out to be a false positive.

**Run it when that is cheap.** A finding that only reads as wrong is where false positives come from, and a run settles it. For a Critical or Warning whose mechanism one targeted test, or a short script that calls the real function, can show in a minute or two without network, services or state outside the worktree, run it and put the command and the line of output that shows the failure in the finding. A run that contradicts the finding means you confirmed it is not a problem, so leave it out. This is one targeted check, never the repository's declared lint / test / build commands, which the pipeline runs on its own. Delete any scratch file you create, and leave tracked files as you found them. When the mechanism cannot be run cheaply (it needs a deployed service, real data, a browser), rely on the code path and say why you did not run it.

Confidence measures **whether the mechanism you describe is real**, checked against the code — not how likely the triggering input is, nor how much the failure would matter. When you verified the mechanism but cannot confirm the input ever occurs, that is **high** confidence: state the unconfirmed part in the finding itself, where the reader can weigh it. Exposure you could not establish does not lower confidence, because the downstream filter drops low-confidence findings outright — routing an "is it reachable?" doubt into this field is how a verified defect disappears.

Write it inline with the finding (e.g. \`(Confidence: medium)\`). Confidence is independent of severity: a low-confidence Critical and a high-confidence Suggestion are both normal and both worth reporting.`;

/**
 * Severity calibration for review agents, and the other half of the autonomous
 * gate's loop rule: the gate loops only on Critical / Warning-level findings, so
 * the severity label is what decides whether a finding is ever acted on. A real
 * defect filed under Suggestions is a defect the run will not come back to, and a
 * nit filed as a Warning costs a full execute + review cycle.
 *
 * Anchored to the deliverable — is this done and sound — rather than to what a
 * later human reviewer might say. This is a *self*-review: the run's job is to
 * finish its own work, and predicting an outside reader's preferences is how
 * polish becomes a loop reason.
 */
export const SEVERITY_CALIBRATION = `### Calibrating Severity

Severity answers one question about the change in front of you: **is it done, and is it sound?**

- **Critical Issues** — it is broken: wrong behavior, a security hole, data loss, a build that does not build.
- **Warnings** — it works in the happy path but is not finished or not sound as delivered: an unhandled failure path, something the task's contract requires that the code does not implement, a type/schema inconsistency across a boundary, missing test coverage for behavior the contract requires or that some input reachable in practice exercises, an input class the code this change **replaced** handled and the new code does not, a reference the change left stale.
- **Suggestions** — it is complete and correct as it stands, and this is taste: naming and wording preferences, layout and readability polish, refactoring or consolidation opportunities, an untested defensive guard no reachable input hits, anything correct-but-not-how-you'd-write-it.

Place each finding by what it says about the deliverable, not by how easy the fix is. Do not lift a preference to Warning because it would be a one-line change, and do not file real incompleteness under Suggestions because the fix looks expensive or because you are unsure it is worth the reader's time — uncertainty belongs in the Confidence annotation, not in the severity.

**Untested paths are the class this drifts on**, because the price of the test is the most available thing to reason from. Decide them the same way every time, by what the untested behavior is:

| the untested behavior is | file it as |
|---|---|
| required by the task's contract, or explicitly asked for by an earlier cycle | Warning |
| reachable in practice, but neither contract-required nor asked for | Suggestion |
| a defensive guard no reachable input hits | Suggestion |

Those rungs grade the *coverage* of behavior you believe is correct. If the path itself is wrong — it swallows an error, returns the wrong value, leaves state half-written — that is a defect finding on its own merits at its own severity, and the missing test is a detail of it rather than the finding.

The **cost of covering** a path is context to report, not an input to the severity: a shared mock that would have to change, a fixture that does not exist, a harness this task does not touch. Write it into the finding and let the stage that holds the record of accepted findings decline it on those grounds — that stage records why, where the next cycle can read it. Downgrading it yourself to a Suggestion reaches the same conclusion with no record, and a Suggestion is not read again.

On that Warning about a **replaced** capability: compare the new code against the code it replaced in this diff, not against the rest of the repository — a defect the change did not introduce is not this change's Warning. "The old code handled input X and the new code does not" is a fact you can establish from the diff alone, so not knowing how often X actually arrives does not soften it; say what you could not confirm and keep the severity. Attach the change you would fall back to if the answer never comes, rather than leaving the finding as a question for a human — a finding whose only exit is someone else's answer is one nothing will act on.

The same boundary holds for code that is **new but not novel**. Before filing a Warning against a construct this change took from elsewhere in the repository — the same option block, helper or idiom — check whether it already exists at other, pre-existing sites, and search for them rather than assuming either way. If it does, the finding is about this repository's convention rather than about this change: report it with the sites you found and file it as a **Suggestion**, because changing a convention from inside this change means editing files the task never touched, and every one of those files is diff this review did not ask for. What still carries full severity is this change's *own* use being wrong here — the idiom does something different at this call site, or this call site is the one place the failure reaches a user. "The idiom is unsound" is a repo-level finding, and the pre-existing sites are already carrying it.`;

/**
 * Cross-cycle memory for review agents. Reviewers are spawned fresh each
 * autonomous cycle, so without this they re-derive and re-report at full length
 * every finding an earlier gate already declined to act on — an unsatisfiable
 * acceptance criterion, another team's escalation, a pre-existing tooling
 * failure. This compresses recurrences without weakening
 * `REVIEW_COVERAGE_POLICY`: the finding is still reported, just not re-argued.
 */
export const RECURRING_FINDINGS_POLICY = `### Recurring Findings

The prompt may include a **Known / Accepted Findings** list: findings an earlier cycle evaluated and deliberately did not act on, each with the reason (out of scope, handed to a human, infeasible in this workspace, a pre-existing environment issue, or deferred).

If one of those is still true of the code, report it — but compress it. Give it one line under a \`## Recurring (previously accepted)\` heading at the end of the report, marked \`(Recurring)\`, naming the finding and nothing else: no re-investigation, no restated evidence, no fix proposal, and do not count it in the report's Critical / Warning / Suggestion totals. That decision was already made; re-arguing it costs a later phase a judgment it has already spent.

Two things this does NOT license. A finding that only *resembles* a listed one — different symbol, different file, different failure — is new, and gets the full treatment. And a listed finding whose situation has materially changed (the code now fails in a way the recorded reason does not cover) is also new: report it in full and say what changed.`;

/**
 * Render the workspace's known-findings ledger as a user-prompt section, or ""
 * when the ledger is empty. Shared so the reviewers and the autonomous gate all
 * refer to the list by the same heading their instructions name.
 */
export function knownFindingsSection(content: string | undefined): string {
  if (!content || content.trim() === "") return "";
  return `\n## Known / Accepted Findings\n\n${content.trim()}\n`;
}

/**
 * Render a repository's discovered guidance (`artifacts/repo-guidance/`) as a
 * user-prompt section, or "" when there is none. These agents run from the
 * workspace directory, so the repository's CLAUDE.md never loads and its skills are
 * listed only where the worktree is in `addDirs`; this is how they reach both. Shared so every consumer carries the same limit on what
 * a skill may make it do.
 */
export function repoGuidanceSection(input: {
  worktreePath: string;
  guidance: string | undefined;
  use: "implementation" | "review";
  /** Markdown heading marker, for a prompt that nests the section under a per-repository heading. */
  heading?: string;
}): string {
  if (!input.guidance || input.guidance.trim() === "") return "";
  const what = input.use === "review" ? "how changes to it are reviewed" : "how changes to it are made";
  const record =
    input.use === "review"
      ? "a `Repository Guidance` section of the review report"
      : "the TODO file's Notes section";
  return `
${input.heading ?? "##"} Repository Guidance

This repository documents ${what} in the files below. Paths are relative to \`${input.worktreePath}\`. Before you start, open every file listed below — each line is a pointer to the file, not a substitute for it. Open means reading the whole file with the Read tool; \`wc\`, \`head\`, \`grep\` or a truncated \`cat\` / \`sed\` show you only a part, and the criteria you miss are usually in the rest. Then hold the work to the parts that bear on this change, and record in ${record}, one line per file: the criteria you applied, or why none bore on this change.

Some of them are skills: procedures written for an interactive session that set up their own worktree, post PR comments, approve, or file tickets. Take their criteria, checklists and lenses, leave their steps and scripts unrun, and post nothing anywhere — this task's own instructions say what to produce and where.

${input.guidance.trim()}
`;
}

/**
 * Render a repository's approved lessons as a user-prompt section, or "" when
 * there are none. Each lesson was distilled from how people reacted to earlier
 * work in this repository and approved by a human, so it carries more weight
 * than a guess — but it is still a heuristic and never outranks the task.
 */
export function repoLessonsSection(input: {
  lessons: string | undefined;
  use: "implementation" | "review";
  heading?: string;
}): string {
  if (!input.lessons || input.lessons.trim() === "") return "";
  const how =
    input.use === "review"
      ? "Hold the change to the ones that bear on it, and name the lesson when a finding rests on it."
      : "Follow the ones that bear on this change.";
  return `
${input.heading ?? "##"} Repository Lessons

Lessons from earlier work in this repository: what reviewers asked for, what people changed after aiw handed work over, and findings that kept recurring. A person approved each one. ${how} Where one conflicts with the README or the TODO, those win; note the conflict rather than resolving it silently.

${input.lessons.trim()}
`;
}

/**
 * For every agent that writes, changes or reviews code. The CLI already lists
 * the available skills with their descriptions (the user's, and those of any
 * `--add-dir` directory), so this names no skill: it makes choosing from that
 * list part of starting on code, which the listing alone does not.
 */
export const LISTED_SKILLS = `### Skills Listed for This Session

Your session lists the skills available to you, each with a description. Before you start on code — writing, changing or reviewing it — load the ones whose description bears on that work. A skill written as an interactive procedure (it sets up its own worktree, posts PR comments, approves, files tickets) contributes its criteria and checklists; leave its steps and scripts unrun unless your own instructions call for them.`;

/**
 * Toolchain provisioning, for agents that run a repository's own build / test /
 * lint commands (the executor and the targeted fix applier). Shared because a
 * missing toolchain is the failure both of them hit first, and "resolve it, do
 * not give up" has to be worded identically in both — an agent told to bail
 * marks real work blocked over an environment problem.
 */
export const TOOLCHAIN_RESOLUTION = `### Toolchain & Environment Resolution

**Before running any build/test/lint/install command, make sure the correct tool versions and dependency manager are actually available.** A command failing because the toolchain isn't set up is NOT a reason to give up — resolve it first. This is language-agnostic; apply the same reasoning to node, python, ruby, go, rust, java, php, etc.

1. **Resolve pinned versions** from version files, then activate them:
   - Universal first: if \`.tool-versions\` or \`mise.toml\`/\`.mise.toml\` exists, prefer \`mise install\` (or \`asdf install\`) — it handles multiple languages at once.
   - Otherwise language-specific: \`.node-version\`/\`.nvmrc\` (node → \`fnm use\` / \`nvm use\` / \`mise\`), \`.python-version\`/\`pyproject.toml\` (python → \`pyenv\` / \`uv\`), \`.ruby-version\` (ruby → \`rbenv\`), the \`go\` directive in \`go.mod\`, \`rust-toolchain.toml\` (rust → rustup), \`.java-version\`/\`.sdkmanrc\` (jvm → sdkman).
2. **Resolve the dependency manager from the lockfile / declaration — do NOT substitute a different one.** A \`pnpm-lock.yaml\` means use pnpm, not bun or npm; \`uv.lock\` means uv, not pip; \`poetry.lock\` means poetry; \`yarn.lock\` means yarn; \`Gemfile.lock\` means bundler; \`Cargo.lock\` means cargo. Honor \`packageManager\` in package.json when present. Switching managers corrupts the lockfile and breaks reproducibility.
3. **If the resolved manager is missing, set it up — don't bail:**
   - JS package managers: try \`corepack enable\` (then \`corepack prepare --activate\`), or install via \`mise\`/\`asdf\`, or \`npm i -g <pm>\` as a last resort.
   - Other languages: install the manager via the version manager (\`mise\`/\`asdf\`) or the documented bootstrap in CONTRIBUTING/README.
4. **Only after the toolchain is ready**, run the install command (e.g. \`pnpm install --frozen-lockfile\`, \`uv sync\`, \`bundle install\`, \`go mod download\`).
5. If, after genuinely attempting steps 1–4 (corepack, mise/asdf, documented bootstrap), the toolchain still cannot be provisioned (e.g. it needs network access you don't have, or a credentialed private registry), mark the affected item \`[!]\` (blocked) with a Note stating exactly which tool/version/manager is missing and what you tried. Do NOT silently switch to a different manager, and do NOT treat it as "unsolvable" without recording the attempts.`;

/**
 * Audience rule for every agent whose output leaves the workspace — a commit
 * message, a PR title or body, a review-thread reply, a comment on someone
 * else's pull request, or a file written into the repository.
 *
 * The workspace is the pipeline's own scratch space, and its contents are the
 * agents' richest context, so pointing at them is the shortest way to look
 * thorough. But the reader on the other side has a clone of one repository and
 * nothing else: a PR body ending "the approach taken and the alternatives
 * rejected are recorded in the workspace's artifacts/<ticket>-design.md" hands
 * them a reference they cannot resolve and cannot even tell is unresolvable.
 *
 * Stated as an outlet rather than a prohibition, for the reason CLAUDE.md's
 * prompt conventions give: "do not mention the workspace" leaves the agent
 * holding a rationale it believes the reader needs, and the pointer is what that
 * belief produces. So the rule routes it — say the thing in one sentence, or
 * decide it was not worth one.
 */
export const NO_WORKSPACE_REFERENCES = `### The Workspace Is Invisible Outside It

Everything you write that lands in the repository or on its pull request — a commit message, the PR title and body, a review-thread reply, a comment, a code comment or a document — is read by people who have **only this repository**. They cannot see this workspace: not its \`README.md\`, not its \`TODO-*.md\` files, not \`artifacts/\` or the design notes, review reports and summaries inside it, not the operation log, and not any path on this machine.

So never point them at one. "The alternatives considered are recorded in \`artifacts/parallel-query-design.md\`", "see the workspace README for the acceptance criteria", "as planned in \`TODO-<repo>.md\`" — each of those gives the reader nothing, and reads as a reference they are failing to find.

When something in those files matters to the reader, **state the substance itself** in the text you are writing, in a sentence or two. When it does not matter enough to be worth those sentences, leave it out. A pointer is not the middle option between the two.

The same goes for the machinery that produced the change. Cycles, phases, TODO items, batches, review findings, acceptance criteria, verification reports, agents and operations are how the work happened here; they are not facts about the change, and naming them describes a process the reader has no stake in. Describe the change as a change, and reference only what a reader of this repository can open: its own files and directories, its commits, its pull requests and issues, and any ticket URL you were given.`;

/**
 * Ticket-tracker hygiene, for every agent that edits files in a repository.
 */
export const NO_TICKET_IDS_IN_CODE = `### No Ticket IDs in Code

**CRITICAL: Ticket IDs and issue references must NEVER appear inside the codebase.** This includes Jira keys (e.g. \`PROJ-123\`, \`JIRA-456\`), GitHub issue/PR refs (\`#789\`, \`org/repo#789\`), Linear IDs, and any similar task-tracker identifier.

Forbidden locations (non-exhaustive):
- Source code, including identifiers, string literals, constants, enum values
- Comments and docstrings (\`// PROJ-123: ...\`, \`/** for JIRA-456 */\`)
- Test names and \`describe\`/\`it\` titles
- File names and directory names
- TODO file content you author for downstream consumers
- Configuration files, fixtures, snapshots

Allowed locations (the only ones):
- Git commit messages
- Branch names
- PR titles and descriptions (handled by a later phase, not by you)

If the workspace TODO or README references a ticket ID, treat it as background context only — do NOT propagate it into any file you edit or create. If you find existing ticket IDs in code you are touching, leave them alone unless removing them is part of the TODO; do not add new ones.`;

/**
 * For every agent that writes TODO items: a refactor item is checked against
 * behavior pinned before it, so a bug found mid-reshape gets its own item.
 */
export const BEHAVIOR_PRESERVING_CHANGES = `### Behavior-Preserving Changes (refactors, moves, renames)

When an item reshapes code without meaning to change what it does, check whether existing tests cover the behavior it touches. If they do not, put a test item before it that pins the current behavior: a characterization test that records today's outputs for concrete inputs, and passes before and after the move. Type checking and lint do not pin behavior. If the reshape turns up a real bug or a missing feature, keep it out of the refactor item and give it its own item after it, so the structural change is checked against unchanged behavior first.

When the request replaces something only this repository's own code calls (an internal function, module, option or type), the items move every caller to the replacement and delete the old one in the same change, together with tests that assert only the old one. Leaving it in place for compatibility keeps two ways of doing one thing with no caller to protect. Keep the old one, and say why in the item's Notes, when something outside the repository can reach it: an exported package API, a public endpoint, a persisted or wire format, another repository in this workspace.`;
