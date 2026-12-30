# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Web UI dashboard for a multi-repository workspace manager for Claude Code. Browser UI on `localhost:3741` to view workspaces (README, TODOs, reviews, changes, PRs, artifacts) and trigger operations (init, execute, review, create-pr, autonomous, …) that run `claude -p --output-format stream-json` via `Bun.spawn`. WebSocket chat server on port 3742 for interactive Claude sessions; optional Slack bot.

## Commands

```bash
bunx github:sters/ai-workspace-v2 [/path/to/ai-workspace]  # Run via bunx
bun install
bun run start                   # Start (the page is bundled on startup; a code change needs a restart)
mise install                    # Bun version from .tool-versions
bun check                       # Type check
bun lint                        # Rules in bunfig.toml; warnings fail it too
bun fmt                         # Format (--check only reports)
bun run test                    # All tests
bun run test src/__tests__/lib/parsers/todo.test.ts  # Single file; plain `bun test` skips the DOM setup
bun run bench --root ~/ai-workspace --workspace <ws> --step verify-completion --configs opus/medium,claude-haiku-5-5/xhigh  # billed; answers go to .ai-workspace/bench/, read and compare them; --list, --dry-run
bun run bench:execute --root ~/ai-workspace --workspace <ws> --repo <worktree> --configs opus/medium,claude-sonnet-5-6/high  # billed; reruns the planned TODO from the commit it started on, in sandbox worktrees; writes patch, commits, TODO and constraint results per attempt
```

## Configuration

`{workspaceRoot}/.ai-workspace/config.yml`; priority env > config.yml > defaults (`src/lib/config/resolver.ts`, cached). Workspace root: CLI arg > `AIW_WORKSPACE_ROOT` > cwd. Env vars: `AIW_WORKSPACE_ROOT`, `AIW_PORT` (3741), `AIW_CHAT_PORT` (3742), `AIW_CLAUDE_PATH`, `AIW_DISABLE_ACCESS_LOG`. String values may use `{ENV:VAR_NAME}` (`env-substitution.ts`).

Notable keys: `operations.maxGroupConcurrency` (per parallel group, `getMaxGroupConcurrency()`), `operations.batchSize` (TODO groups per executor call), `operations.fetchIntervalMinutes` (reuse a clone fetched within N minutes, by `FETCH_HEAD` mtime; 0 = always fetch), `claude.trustClones` (opt-in: each repository setup marks the clone trusted in `~/.claude.json`; Claude Code keys a worktree's trust by its main clone, so chats' `--add-dir` of worktrees asks nothing), `operations.defaultInteractionLevel`, `model` / `effort` (global, per operation, per step), `claude.models` (the models every model setting and a scheduled task's pin may name; one outside it is ignored with a warning, code defaults are not checked), `hooks.*`, `suggest.enabled`, `slack.*` (`slack.inboxUserId` turns the Slack inbox on, `slack.userToken` is that user's `xoxp` token for reply drafts and sending). When changing per-step defaults, update `TYPE_OVERRIDE_HINT_LINES` (`src/lib/config/migration.ts`).

**config.yml or the database.** config.yml holds how aiw starts and runs: what a process needs at startup, secrets and machine-specific values (tokens, paths, ports), and behaviour tuning (models, effort, concurrency, timeouts, hooks) — text a person edits, diffs and may keep in dotfiles. Lists a person builds up from buttons in the UI, one entry at a time, live in SQLite with a Settings page: snippets, chat start prompts, scheduled tasks, repo lessons, openers and inbox reactions (`src/lib/db/settings-lists.ts`, edited through `ListSettingsEditor`). A key that moves to the database becomes a `LEGACY_TOP_LEVEL_KEYS` entry its migration reads once (`openers`, like `watcher`).

## Architecture

React 19 + TanStack Router, TypeScript strict, Tailwind CSS 4, SWR, Bun runtime.

- **Web server** — `bin/web-server.ts` is one `Bun.serve`: the HTTP API, `public/`, and the page at every other path, bundled from `src/client/index.html` on startup and kept in memory (`src/lib/web/page-routes.ts`, `Bun.build` with the Tailwind plugin and the React Compiler, which `Bun.serve`'s own HTML imports cannot run). There is no hot reload: a code change needs a restart. Each `src/app/api/<path>/route.ts` serves `/api/<path>` (`[param]` → `:param`), its exported `GET` / `POST` / … taking `(request, { params })` with `params` a promise (`src/lib/web/api-routes.ts`). The page's routes are defined in code in `src/client/router.tsx` from the components under `src/app/` (`page.tsx` / `layout.tsx` are only names now); components navigate through `@/lib/router/link` and `@/lib/router/navigation` (`useRouter` / `usePathname` / `useSearchParams` / `useParams`, search params kept as plain strings). Values the page needs from the server's environment come from `/api/client-config`, not build-time env.
- **Processes** — `bin/start.ts` spawns the web server (`bin/web-server.ts`), the chat server (`bin/chat-server.ts`), the background worker (`bin/worker.ts`: the scheduled-task tick, once a minute) and optionally the Slack bot (`bin/slack-server.ts`).
- **SQLite** — `.ai-workspace/db.sqlite` via `bun:sqlite` (`src/lib/db/`). Events are buffered and flushed asynchronously (`event-buffer.ts`). Each pipeline child's CLI-reported cost lands in `claude_runs` (written by `wire-child.ts`, kept past operation pruning) and is broken down at Run Costs. A chat's cost is read on exit from its transcript's `cost-state` line (`chat-server/cost.ts`), which is why chats start with `--session-id`.
- **Pipelines** — an operation is a list of `PipelinePhase`s (single child, parallel group, or TS function) run by `startOperationPipeline()` (`src/lib/pipeline/orchestrator.ts`; max 3 concurrent). Definitions in `src/lib/pipelines/` (`build*Pipeline()`), reusable pieces in `pipelines/actions/`. Function phases get a `PhaseFunctionContext` (`emitStatus` / `emitResult` / `emitAsk` / `runChild` / `runChildGroup` / `appendPhases` / `setWorkspace` / `signal`). Phases have `maxRetries` (default 2) and `timeoutMs`; time spent waiting out a usage limit or for a person's answer (AskUserQuestion) is not counted against it. Interrupted operations are settled as failed on restart (`failStaleOperations()`), never resumed. Phase state travels as `__phaseUpdate:` / `__setWorkspace:` status events.
- **Claude CLI** — `src/lib/claude/cli.ts`. `allowedTools` replaces the patterns `addDirs` would generate. `Grep` / `Glob` are always added to it: on macOS and Linux the CLI offers them only when that flag names one. `noTools` loads no tools at all, for a child that answers from its prompt alone. It adds to the workspace root's `.claude/settings*.json` allows rather than replacing them, so it narrows only what those settings leave out. A child runs from its operation's workspace directory (`pipeline/child-cwd.ts`; the root when the operation is filed under a label), and a chat from its workspace's; the CLI reads settings and `.mcp.json` only from its cwd, so a CLI started outside the root gets the root's through `--settings` / `--mcp-config` (`claude/root-config.ts`; the CLI reads only the last `--settings`, so a root with both settings files gets them merged). Rules in the root's settings that start with `/`, or have no prefix, resolve against that cwd: write them absolute (`//abs/path/**`). Children speak stream-json on stdin too, with `--permission-prompt-tool stdio` unless `skipAskUserQuestion`: that is the only way `-p` offers AskUserQuestion, answered in the same process by `submitAnswer`; every other permission request is denied, as plain `-p` would.
- **Model / effort** — `resolveModel()` / `resolveEffort()` (`src/lib/config/model.ts`): explicit > config (per-op per-step > per-op > global) > `STEP_DEFAULT_MODELS` / `STEP_DEFAULT_EFFORTS` > CLI default. Pick a step's default pairing from the published price list and cost-per-task benchmarks (e.g. artificialanalysis.ai, agentic-coding first), against what a wrong answer from that step costs; a smaller model at higher effort often beats a larger one at `low`, but higher effort can multiply generated tokens and wall clock. Measure a candidate with `bun run bench` before changing a default, and confirm on real runs in Run Costs. Both tables cover every step (`effort.test.ts`); when changing them, update `TYPE_OVERRIDE_HINT_LINES`. The smaller models are pinned to full IDs (`CLAUDE_MODELS.SONNET_5_6` / `HAIKU_5_5`) so that an alias moving to a new release does not change what a step runs on.
- **MCP server** — `/api/mcp` (`src/app/api/mcp/`) serves stateless MCP over Streamable HTTP, one JSON-RPC message per POST (`src/lib/mcp/protocol.ts`, hand-written, tools only). Operation tools call the existing routes' `POST`, so validation and defaults stay in the route; a new operation route gets a tool in `tools.ts`. `write_readme_sections` / `add_todo_items` write README / TODO files directly from structured input (`workspace/workspace-files.ts`, rendered in the parsers' format) and commit, refused while an operation runs on the workspace; chats use them to record what a conversation settled. `write_artifact` writes a `.md` file under `artifacts/` (not `reviews/` or `research/`) the same way, and `write_research` a research workspace's `artifacts/research/` (the Research tab, `summary.md` by default); scheduled tasks use it to leave findings in a workspace they created, waiting for its init with `get_operation`'s `waitSeconds`. `send_slack_message_as_bot` posts with `slack.botToken`; its description prefers other Slack tools and asks for the user's instruction or agreement, quoted in the required `userRequest`; nothing else gates it, so a grant of the whole server grants it too.
- **Who may call** — neither server has authentication, so `isTrustedOrigin` (`web/origin.ts`) refuses writes and chat connections from another site's page; the UI under any name of this machine passes, and local tools send no `Origin`. `bindRouteHandlers` applies it to every route's non-`GET` methods, so a `GET` must not change anything.
- **Validation** — Zod: `src/lib/schemas.ts` (HTTP bodies) and `src/lib/runtime-schemas.ts` (untrusted runtime data), kept separate.
- **Managed hooks** — `src/lib/claude/hooks/sync.ts` writes `aiw-`-prefixed hooks into `.claude/settings.local.json` on startup, by absolute path (`$CLAUDE_PROJECT_DIR` is the workspace directory for agents) (git context on SessionStart; blocks `rm -rf /`, force push, `git reset --hard`). Non-`aiw-` hooks are preserved.

### Workspace model

- **README done-contract** (`src/lib/templates/readme.ts`) — `## Goal`, `## Non-Goal`, `## Assumptions`, `## Requirements`, `## Acceptance Criteria` (checkboxes tagged `(auto)` / `(manual)`, parsed by `parseAcceptanceCriteria()`). Verifiers and the autonomous gate treat it as authoritative, so prompts that write it must ground it in the request and never fabricate.
- **Research follow-up** — a research workspace has no TODO and its execute only writes reports, so init puts what the request asks to be done afterwards (post the report somewhere, …) under `## Follow-up Actions`; execute's last phase runs them in one child with this server's MCP, not retried, and skips when the section is absent (`parseFollowUpActions`).
- **TODO files** — `TODO-<repo>.md` per worktree with `[ ]` / `[~]` / `[x]` / `[!]` (`src/lib/parsers/todo.ts`).
- **Artifacts** — `artifacts/` holds reviews (`reviews/<ts>/`, incl. `baseline.json`; its `VERIFY-README-*` / `VERIFY-TODO-*` and `SUMMARY.md` are rendered by code from the completion verifier's structured verdict and the reports' finding lists, `workspace/review-summary.ts`, so counts never disagree with items), `known-findings.md` (findings deliberately not acted on, read by reviewers and the gate), `repo-guidance/<repo>.md`, `pr-validations.json`, `finding-groundings.json`, `memo.md`.
- **Repository setup** — `setupRepository` / `setupRepositories` (`pipelines/actions/setup-repository.ts`). `repo:alias` gives another worktree of one clone. `setupRepositories` (init and quick create) fetches each clone once and checks out worktrees in parallel, with branch creation serialized per clone (`withCloneLock`: concurrent `worktree add -b` fail on the `.git/config` lock); a setup reaching a clone whose fetch or clone is in flight waits on that one instead of starting its own. A failed fetch proceeds on local refs; a failed clone is fatal. The picker's clone list (`/api/repositories`) is served from memory (`workspace/selectable-repositories.ts`): refreshed on startup and every 5 min, dropped when aiw clones or prunes.
- **Constraints** — `## Repository Constraints` in the README is written by constraint discovery (probes each tool, never runs lint/test/build; cached per clone in `.ai-workspace/repo-constraints/`; worktrees of one clone with the same key share one discovery; bump `FINGERPRINT_VERSION` when key rules change) and executed only by review's `Verify constraints` phase. A command may be scoped to the branch with `{base}` / `{changed_files}` plus a `(full: …)` fallback, expanded at run time (`workspace/constraint-scope.ts`); discovery decides per repository whether to scope.
- **Verification** — the `verify` operation (`pipelines/verify.ts`, Verify tab, MCP `verify`): one agent checks the change in the running software, locally or in an environment this machine reaches, finding how from the repositories' own docs and skills (browser included), and writes `artifacts/verification/<YYYYMMDD-HHMMSS>/report.md` with screenshots beside it (served by `artifacts/file?raw=1`). It may run any command but writes only its report directory and changes no code; it asks (AskUserQuestion) for sign-ins, judgements and every write to a shared environment. A read-only `verify-review` child then judges the report against the README and the request (uncovered criteria, passes whose evidence does not show them, avoidable stops); gaps a run can close start one more Verify → Review round (two rounds in all), and gaps only a person can unblock go into the result. The latest earlier report is the verifier's input on the next run; no other operation reads the reports.
- **Guidance** — agents run from the workspace directory, so a repository's own CLAUDE.md and agents never load for them, and its skills are listed only where the worktree itself is in `--add-dir` (`addDirs` covers only the directory's own `.claude/skills/`; the executor, the reviewers, the verifier and chat pass it, reviewers with `writeGrants` so they still write only the review directory). Guidance discovery (`pipelines/actions/discover-guidance.ts`, run alongside constraint discovery, best-effort) writes `artifacts/repo-guidance/<repo>.md` with `## Implementation` / `## Review` bullets of repo-relative paths, cached per clone in `.ai-workspace/repo-guidance/`. Planner and executor get the first section, the code and cross-repository reviewers the second, through `repoGuidanceSection` (`shared.ts`), which takes a skill's criteria and leaves its procedure unrun.

### Features described in `.claude/rules/`

Each file loads when you work on the paths it names; read it first when a change reaches the feature from elsewhere, and keep it current with the code.

- `pr-watcher-and-lessons.md` — the PR watcher, its suggestions, archiving, repository lessons
- `inbox.md` — inbox items, the PR and Slack sources, reply drafts
- `scheduled-tasks.md` — workflow and command tasks, the planner, the worker's tick
- `chat-and-slack.md` — the browser chat, the Slack bot, threads bound to a workspace

### Autonomous loop

`autonomous.ts`: init (README → `Analyze README clarity` gate) → cycles of Execute → Review → Gate, and while looping `Update TODO` → Execute → Review → Gate, up to `maxLoops` (default 3); `create-pr` on success.

- **Gate bar** — loop only for Critical / Must-Fix / Should-Fix findings, unmet actionable `(auto)` criteria, pending in-scope TODOs, or requested fixes the `verify-fixes` child reports unlanded. Suggestions, low-confidence findings, ledger (recurring) findings and `(manual)` criteria never loop. Hitting `maxLoops` with work left stops without a PR (`FINAL_CYCLE_STOP_PREFIX`).
- **Every cycle has one shape** with the full reviewer set; don't add reduced-review shortcuts.
- **Per-repo completion** — the gate's `unfinishedRepositories` narrows later cycles' per-repo work; it fails toward keeping repos open. PRs are created at the end.
- **Incremental review** — reviews diff against the previous review's `baseline.json` (`workspace/review-baseline.ts`, `getIncrementalChanges()`); constraint and README verification stay full-scope.

### Prompts

`src/lib/templates/prompts/` has one `build*Prompt()` per agent; shared fragments in `shared.ts` (`worktreeCdRules` vs `NO_CD_RULES`, `WRITTEN_DELIVERABLE_LENGTH`, `REPO_SEARCH_EFFICIENCY`, `SCOPE_DISCIPLINE`, `NO_WORKSPACE_REFERENCES`, `REVIEW_COVERAGE_POLICY`, `SEVERITY_CALIBRATION`, `RECURRING_FINDINGS_POLICY`, …). Compose from fragments rather than restating them; `shared.test.ts` enforces adoption. Style: positive examples over stacks of "Do NOT", mark example lists non-exhaustive, no "double-check your work".

### Directories

`src/lib/db/` SQLite · `src/lib/claude/` CLI · `src/lib/pipeline/` engine · `src/lib/pipelines/` operation definitions · `src/lib/workspace/` filesystem + git · `src/lib/parsers/` markdown/stream parsing · `src/lib/templates/prompts/` prompts · `src/lib/chat-server/` · `src/lib/slack-server/` · `src/lib/operation-store/` completed operations · `src/hooks/` SWR hooks · `src/components/{dashboard,workspace,operation,shared}/`.

## Development Rules

- **Never start, stop or restart the server** unless asked. An instance is normally running, on the code it was started with; find its port with `pgrep -fl "bin/start.ts"`.
- **Never `pkill -f`** anything this project may be running — every pattern also matches the live instance. Kill only pids you started. If you kill the instance, report it; don't try to restart it.
- **Never block the event loop in server code.** Use `runProcess` / `exec` / `execArgs` / `runGit`, `await Bun.sleep()`, `Bun.file` / `Bun.write` (creates the parent directory), `node:fs/promises` for the rest, `pathExists` / `globScan` (`@/lib/fs`). `bun lint` rejects sync APIs under `src/` except the cached init code listed in `bunfig.toml`. When making a function async, make sure every caller awaits it (`await f(x).y` is `await (f(x).y)`).
- **Keep the tool generic.** This is a public, general-purpose repository: nothing in it may depend on or point to a specific company, business, product or codebase. That covers prompts, test fixtures, comments, docs and commit messages, and it includes org and repo names, identifiers and file paths, ticket keys, internal tool or stack descriptions, and business-domain vocabulary. An example taken from a real run is rewritten into a neutral one (`acme/widgets`, `github.com/org/repo`, users / orders, `PROJ-123`) before it lands; swapping only the org name is not enough.
- **TDD**: write a failing test first.
- **Before committing**: `bun check`, `bun lint`, `bun fmt --check` and `bun run test` must pass.
- **Git**: run `git add`, `git commit`, `git push` as separate commands; no `$()` in git commands.

## Conventions

- Path alias `@/*` → `./src/*`; types in `src/types/`; tests in `src/__tests__/` mirroring `src/`.
- Mutable server state (DB, operations, config, chat sessions, locks) is module-level; each process has its own.
- Components and hooks are compiled by the React Compiler, in the page and in tests, so a value read during render must come from props, state or a hook: the compiled code skips work when those are unchanged. The compiler only reads `.tsx`, so a file with a hook has that extension even without JSX. It skips a component it cannot handle, which `bun lint` reports (`react-hooks/todo`): use `whilePending` (`src/lib/while-pending.ts`) for `finally`, a function outside the component for `throw` in `try` or `import()`, and `useEffectEvent` rather than suppressing `exhaustive-deps`. Write `useMemo` / `useCallback` only for a value an effect depends on, or that a hook returns for one.
- Page titles are set by `useDocumentTitle` in each page.
- Lint: unused vars prefixed `_`. Rules are disabled in code with `eslint-disable` comments, which `bun lint` reads.
- `bun.lock` must not carry a registry URL: a mirror configured in `~/.npmrc` is recorded as each package's tarball URL, which others cannot reach. After `bun install`, clear them: `sed -i '' -E 's#"https://[^"]*/-/[^"]*\.tgz"#""#' bun.lock`.

## Testing

`bun test --parallel` (one isolated global per file) + Testing Library; `bunfig.toml` preloads `src/test-setup.ts`. A test that needs a DOM starts with `// @vitest-environment happy-dom`, which makes the preload add `src/test-setup-dom.ts`; the others keep Bun's own `fetch`, `Request` and `Response`. `vi.mock` is hoisted above the imports, so its factory cannot read the file's top-level variables while it runs: spread the real module with the factory's `importOriginal` into a partial mock, and create a mock the factory returns directly with `vi.hoisted`. A factory's exports are all a module gets: one it leaves out throws when read. Bound any loop a permissive `vi.fn()` mock could make endless (`mock.calls` grows without limit). Kill a runaway test worker by pid.

## Gotchas

- `getConfig()` is cached; tests reset with `_resetDb()` → `_resetConfig()` → `_resetWorkspaceRoot()`. The workspace root must be set before config/DB.
- Events reach the DB asynchronously; don't query them right after emitting.
- Running operations are in memory (`src/lib/pipeline/store.ts`), completed ones on disk; `/api/operations` merges both.
- `runSubPhases` ignores sub-phase `timeoutMs` / `effort`: under autonomous only the wrapping phase budget (`CYCLE_BUDGETS_MS`, `executeCycleBudgetMs()`) applies.
- `globals.css` limits Tailwind's class detection to `src/` (`source("..")`); without it Tailwind scans `node_modules` too and emits classes for words found there.
