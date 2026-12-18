import {
  GIT_HISTORY_BOUNDS,
  LISTED_SKILLS,
  MEASURED_NUMBERS,
  NO_CD_RULES,
  NO_WORKSPACE_REFERENCES,
  RECURRING_FINDINGS_POLICY,
  BEHAVIOR_PRESERVING_CHANGES,
  REPO_SEARCH_EFFICIENCY,
  REVIEW_COVERAGE_POLICY,
  SCOPE_DISCIPLINE,
  SEVERITY_CALIBRATION,
  STOP_WHEN_ANSWERED,
  SUBAGENT_DELEGATION_POLICY,
  WRITTEN_DELIVERABLE_LENGTH,
  repoGuidanceSection,
  worktreeCdRules,
} from "@/lib/templates/prompts/shared";
import { buildCodeReviewerPrompt } from "@/lib/templates/prompts/code-reviewer";
import { buildCrossRepositoryReviewerPrompt } from "@/lib/templates/prompts/cross-repository-reviewer";
import { buildBatchedExecutorPrompt, buildExecutorPrompt } from "@/lib/templates/prompts/executor";
import { buildPlannerPrompt } from "@/lib/templates/prompts/planner";
import { getFindingGrounderSystemPrompt } from "@/lib/templates/prompts/finding-grounder";
import { getExecutorSystemPrompt } from "@/lib/templates/prompts/executor";
import { getPlannerSystemPrompt, getResearchPlannerSystemPrompt } from "@/lib/templates/prompts/planner";
import { getReviewerSystemPrompt } from "@/lib/templates/prompts/reviewer";
import { getCodeReviewerSystemPrompt } from "@/lib/templates/prompts/code-reviewer";
import { getCrossRepositoryReviewerSystemPrompt } from "@/lib/templates/prompts/cross-repository-reviewer";
import { getCompletionVerifierSystemPrompt } from "@/lib/templates/prompts/completion-verifier";
import { getPRCreatorSystemPrompt } from "@/lib/templates/prompts/pr-creator";
import { getPrCommentValidatorSystemPrompt } from "@/lib/templates/prompts/pr-comment-validator";
import { getCoordinatorSystemPrompt } from "@/lib/templates/prompts/coordinator";
import { getUpdaterSystemPrompt } from "@/lib/templates/prompts/updater";
import { getCreateTodoPlannerSystemPrompt } from "@/lib/templates/prompts/create-todo-planner";
import { getFixVerifierSystemPrompt } from "@/lib/templates/prompts/fix-verifier";
import { getCriteriaFeasibilitySystemPrompt } from "@/lib/templates/prompts/criteria-feasibility";
import { getRepoGuidanceSystemPrompt } from "@/lib/templates/prompts/repo-guidance";
import { getSearchSystemPrompt } from "@/lib/templates/prompts/search";
import {
  getResearchFindingsRepoSystemPrompt,
  getResearchFindingsCrossRepoSystemPrompt,
  getResearchRecommendationsSystemPrompt,
  getResearchIntegrationSystemPrompt,
} from "@/lib/templates/prompts/researcher";
import {
  getChatSystemPrompt,
  getDiscussionChatSystemPrompt,
  getResearchChatSystemPrompt,
  getReviewChatSystemPrompt,
  getStartPromptChatSystemPrompt,
  getTaskChatSystemPrompt,
} from "@/lib/templates/prompts/chat";
import { getSlackWorkspaceChatSystemPrompt } from "@/lib/templates/prompts/slack-workspace-chat";
import { getConflictResolverSystemPrompt } from "@/lib/templates/prompts/conflict-resolver";
import { getVerifierSystemPrompt } from "@/lib/templates/prompts/verifier";

const researchPrompts: Record<string, string> = {
  researchFindingsRepo: getResearchFindingsRepoSystemPrompt(),
  researchFindingsCrossRepo: getResearchFindingsCrossRepoSystemPrompt(),
  researchRecommendations: getResearchRecommendationsSystemPrompt(),
  researchIntegration: getResearchIntegrationSystemPrompt(),
};

describe("worktreeCdRules", () => {
  it("requires a bare cd as the first Bash call", () => {
    const rules = worktreeCdRules({ examples: "`git status`, etc." });
    expect(rules).toContain("### Working Directory");
    expect(rules).toMatch(/first Bash tool call MUST be `cd` alone/);
    expect(rules).toMatch(/Do NOT combine `cd`/);
    expect(rules).toContain("`git status`, etc.");
    expect(rules).toContain("Do NOT use `git -C`");
  });

  it("accepts extra forbidden prefix-flag forms", () => {
    const rules = worktreeCdRules({
      examples: "`make lint`",
      forbidden: "`git -C` or `make -C`",
    });
    expect(rules).toContain("Do NOT use `git -C` or `make -C`");
  });

  it("appends an extra paragraph when given", () => {
    const rules = worktreeCdRules({ examples: "`git diff`", extra: "Extra note here." });
    expect(rules.endsWith("Extra note here.")).toBe(true);
  });
});

describe("working-directory conventions", () => {
  const cdPrompts: Record<string, string> = {
    executor: getExecutorSystemPrompt(),
    planner: getPlannerSystemPrompt(),
    researchPlanner: getResearchPlannerSystemPrompt(),
    reviewer: getReviewerSystemPrompt(),
    codeReviewer: getCodeReviewerSystemPrompt(),
    completionVerifier: getCompletionVerifierSystemPrompt(),
    prCreator: getPRCreatorSystemPrompt(),
    prCommentValidator: getPrCommentValidatorSystemPrompt(),
    fixVerifier: getFixVerifierSystemPrompt(),
  };
  const noCdPrompts: Record<string, string> = {
    coordinator: getCoordinatorSystemPrompt(),
    criteriaFeasibility: getCriteriaFeasibilitySystemPrompt(),
    ...researchPrompts,
  };

  it.each(Object.entries(cdPrompts))(
    "%s carries the canonical worktree cd rule",
    (_name, prompt) => {
      expect(prompt).toMatch(/first Bash tool call MUST be `cd` alone/);
    },
  );

  it.each(Object.entries(noCdPrompts))(
    "%s carries the canonical no-cd rule",
    (_name, prompt) => {
      expect(prompt).toContain(NO_CD_RULES);
    },
  );

  it("gives the guidance discoverer, which has no shell, neither convention", () => {
    // Its child is granted only Write / Edit on its output file; a Bash rule
    // sends it after a tool every call of which is denied.
    const prompt = getRepoGuidanceSystemPrompt();
    expect(prompt).not.toContain(NO_CD_RULES);
    expect(prompt).not.toMatch(/first Bash tool call MUST be `cd` alone/);
    expect(prompt).not.toContain("Bash");
  });

  it("never mixes the two conventions in one prompt", () => {
    for (const [name, prompt] of Object.entries({ ...cdPrompts, ...noCdPrompts })) {
      const requiresCd = /first Bash tool call MUST be `cd` alone/.test(prompt);
      const forbidsCd = prompt.includes("NEVER use `cd` in Bash commands");
      expect(requiresCd && forbidsCd, `${name} states both conventions`).toBe(false);
    }
  });
});

describe("WRITTEN_DELIVERABLE_LENGTH", () => {
  const reportWriters: Record<string, string> = {
    codeReviewer: getCodeReviewerSystemPrompt(),
    crossRepositoryReviewer: getCrossRepositoryReviewerSystemPrompt(),
    // The TODO file is the most re-embedded deliverable in the pipeline: the
    // executor re-reads it once per batch, the verifier audits it, and the
    // autonomous gate reads every one of them each cycle.
    planner: getPlannerSystemPrompt(),
    ...researchPrompts,
  };

  it.each(Object.entries(reportWriters))(
    "%s calibrates the length of the file it writes",
    (_name, prompt) => {
      expect(prompt).toContain(WRITTEN_DELIVERABLE_LENGTH);
    },
  );
});

describe("REPO_SEARCH_EFFICIENCY", () => {
  it("is applied to the planner, whose exploration is otherwise fully serial", () => {
    expect(getPlannerSystemPrompt()).toContain(REPO_SEARCH_EFFICIENCY);
  });

  it("is applied to the PR comment validator, which explores to check one claim", () => {
    expect(getPrCommentValidatorSystemPrompt()).toContain(REPO_SEARCH_EFFICIENCY);
  });

  it.each(Object.entries({
    fixVerifier: getFixVerifierSystemPrompt(),
    criteriaFeasibility: getCriteriaFeasibilitySystemPrompt(),
  }))("is applied to %s, which explores to settle a fixed list", (_name, prompt) => {
    expect(prompt).toContain(REPO_SEARCH_EFFICIENCY);
  });

  it("does not contradict the worktree cd rule it travels with", () => {
    // The cd rule establishes `cd` as how you enter the repo; this fragment must
    // narrow that to shell commands, not forbid cd outright (that is NO_CD_RULES).
    expect(REPO_SEARCH_EFFICIENCY).not.toContain("NEVER use `cd` in Bash commands");
  });

  // The measured failure was not a missing rule. The agent batched its lookups
  // into one Bash string (26 of 54 calls used `;`) while taking exactly one tool
  // call per turn, 73 turns running — it read "one message" as "one command".
  it("names the unit as tool calls in a turn, not a message", () => {
    expect(REPO_SEARCH_EFFICIENCY).toContain("several tool calls in a single turn");
    expect(REPO_SEARCH_EFFICIENCY).not.toContain("in a single message");
  });

  it("rules out packing lookups into one shell command", () => {
    expect(REPO_SEARCH_EFFICIENCY).toMatch(/is \*\*not\*\* the same thing/);
  });

  it.each(["sed", "head", "awk", "wc", "find", "cat"])(
    "covers the %s idiom the transcript actually used",
    (cmd) => {
      expect(REPO_SEARCH_EFFICIENCY).toContain(cmd);
    },
  );

  it("marks its shell-to-tool table non-exhaustive", () => {
    // Claude reads enumerations literally: the closed list `grep`/`find`/`ls`/`cat`
    // left `sed -n 'X,Yp'` feeling permitted, and it became the most used call.
    expect(REPO_SEARCH_EFFICIENCY).toContain("non-exhaustive");
  });

  it("renders after the cd rule in the planner, not before it", () => {
    // Emphasis and position: the cd rule opens with an all-caps MUST about a Bash
    // call, so whichever comes second gets the last word on how to touch the repo.
    const prompt = getPlannerSystemPrompt();
    expect(prompt.indexOf("### Working Directory")).toBeLessThan(
      prompt.indexOf("### Searching the Repository"),
    );
  });
});

describe("GIT_HISTORY_BOUNDS", () => {
  const historyReaders: Record<string, string> = {
    fixVerifier: getFixVerifierSystemPrompt(),
    prCommentValidator: getPrCommentValidatorSystemPrompt(),
    prCreator: getPRCreatorSystemPrompt(),
    completionVerifier: getCompletionVerifierSystemPrompt(),
  };

  it.each(Object.entries(historyReaders))(
    "%s bounds the git history it reads",
    (_name, prompt) => {
      expect(prompt).toContain(GIT_HISTORY_BOUNDS);
    },
  );

  it("agrees with the PR creator that a TODO item missing from the file is finished", () => {
    // The PR creator replies to a review thread as addressed when its TODO item
    // is absent; the fragment must not tell a verifier that absence means anything else.
    expect(getPRCreatorSystemPrompt()).toMatch(/absent from the file\*\* → complete/);
    expect(GIT_HISTORY_BOUNDS).toMatch(/no longer in the TODO file was finished/);
  });
});

describe("STOP_WHEN_ANSWERED", () => {
  const answerSeekers: Record<string, string> = {
    criteriaFeasibility: getCriteriaFeasibilitySystemPrompt(),
    fixVerifier: getFixVerifierSystemPrompt(),
    prCommentValidator: getPrCommentValidatorSystemPrompt(),
    repoGuidance: getRepoGuidanceSystemPrompt(),
    search: getSearchSystemPrompt(),
    completionVerifier: getCompletionVerifierSystemPrompt(),
  };

  it.each(Object.entries(answerSeekers))(
    "%s states when to stop gathering evidence",
    (_name, prompt) => {
      expect(prompt).toContain(STOP_WHEN_ANSWERED);
    },
  );
});

describe("SUBAGENT_DELEGATION_POLICY", () => {
  const delegators: Record<string, string> = {
    executor: getExecutorSystemPrompt(),
    planner: getPlannerSystemPrompt(),
    codeReviewer: getCodeReviewerSystemPrompt(),
    coordinator: getCoordinatorSystemPrompt(),
    ...researchPrompts,
  };

  it.each(Object.entries(delegators))(
    "%s states when delegation is warranted",
    (_name, prompt) => {
      expect(prompt).toContain(SUBAGENT_DELEGATION_POLICY);
    },
  );
});

describe("MEASURED_NUMBERS", () => {
  it.each(Object.entries({ ...researchPrompts, verifier: getVerifierSystemPrompt() }))(
    "%s qualifies the numbers it reports",
    (_name, prompt) => {
      expect(prompt).toContain(MEASURED_NUMBERS);
    },
  );
});

describe("BEHAVIOR_PRESERVING_CHANGES", () => {
  it.each([
    ["planner", getPlannerSystemPrompt],
    ["TODO updater", getUpdaterSystemPrompt],
    ["review-findings TODO planner", getCreateTodoPlannerSystemPrompt],
  ])("is applied to the %s, since each one writes refactor items", (_name, build) => {
    expect(build()).toContain(BEHAVIOR_PRESERVING_CHANGES);
  });
});

describe("SCOPE_DISCIPLINE", () => {
  it("is applied to the executor", () => {
    expect(getExecutorSystemPrompt()).toContain(SCOPE_DISCIPLINE);
  });

  // The updater is the other place a request's scope can grow, because it is what
  // turns a gate's numbered asks into the items an executor works from. On the run
  // this was written for, an ask for two SWR options became a TODO prescribing the
  // neighbouring hook's seven, and undoing the five nobody asked for is what the
  // final cycle spent its loop on.
  it("is applied to the TODO updater", () => {
    expect(getUpdaterSystemPrompt()).toContain(SCOPE_DISCIPLINE);
  });

  // Citing a neighbour is where that widening came from: the five extra options
  // were in the pattern, not in the request. So the rule has to name the pattern
  // itself, not just "don't widen" in the abstract.
  it("limits an existing pattern to the form of the change, not its extent", () => {
    expect(SCOPE_DISCIPLINE).toMatch(/form, not extent/i);
    expect(SCOPE_DISCIPLINE).toMatch(/only the surface the request names/i);
  });
});

describe("REVIEW_COVERAGE_POLICY", () => {
  // Confidence is the one field with a hard "does not justify a loop" rule
  // attached downstream, so it must measure exactly one thing. A reviewer that
  // routed "I verified the mechanism but cannot confirm the input occurs" into a
  // low confidence got a verified regression dropped by the gate.
  it("scopes confidence to the mechanism, not the likelihood of the input", () => {
    expect(REVIEW_COVERAGE_POLICY).toMatch(/mechanism/i);
    expect(REVIEW_COVERAGE_POLICY).toMatch(/does not lower|not lowered/i);
    expect(REVIEW_COVERAGE_POLICY).toMatch(/state (it|the unconfirmed)/i);
  });

  // A "no blocking issues / merge-ready" line is itself filtering, and it is the
  // one form of it the report template used to invite. The gate is told the review
  // does not filter, so the two ends disagreed about the same file.
  it("withholds the ship/no-ship verdict from the reviewer", () => {
    expect(REVIEW_COVERAGE_POLICY).toMatch(/merge-ready|ready to ship|no blocking/i);
    expect(REVIEW_COVERAGE_POLICY).toMatch(/do not (state|write|declare)/i);
  });
});

describe("SEVERITY_CALIBRATION", () => {
  // Untested paths are the class the label drifts on across cycles, because the cost
  // of writing the test is the most available thing to reason from. Measured on
  // one autonomous run: cycle 1 filed an untested transaction-failure path as a
  // Suggestion *because* covering it needed a change to a shared mock, and cycle 3
  // filed untested error returns as Warnings on a diff a tenth the size. Both read
  // the price of the test into the severity, in opposite directions.
  it("decides untested paths by what the behavior is, not by what the test costs", () => {
    expect(SEVERITY_CALIBRATION).toMatch(/untested/i);
    // Three rungs, and the middle one is the gap: without it every reachable branch
    // is a Warning, which is the unscoped coverage rule this file already rejects.
    expect(SEVERITY_CALIBRATION).toMatch(/earlier cycle/i);
    expect(SEVERITY_CALIBRATION).toMatch(/defensive guard/i);
  });

  // The mirror of the replaced-capability rule: a construct copied from a
  // neighbouring call site is new code, but the defect in it belongs to the
  // repository's convention, not to this change. On the run this was written for,
  // an option block copied from a sibling hook (five other pre-existing sites had
  // it verbatim) became the high-confidence Warning that spent the final cycle and
  // cost the run its PR.
  it("treats a construct copied from pre-existing sites as a repo-level Suggestion", () => {
    expect(SEVERITY_CALIBRATION).toMatch(/new but not novel/i);
    expect(SEVERITY_CALIBRATION).toMatch(/pre-existing sites/i);
    // Inert unless the reviewer is told to go look for the other sites.
    expect(SEVERITY_CALIBRATION).toMatch(/check whether it already exists/i);
    // Coverage is untouched — it is filed lower, not dropped.
    expect(SEVERITY_CALIBRATION).toMatch(/report it with the sites/i);
  });

  it.each([
    ["codeReviewer", getCodeReviewerSystemPrompt()],
    ["crossRepositoryReviewer", getCrossRepositoryReviewerSystemPrompt()],
  ])("%s carries the severity calibration alongside coverage", (_name, prompt) => {
    expect(prompt).toContain(SEVERITY_CALIBRATION);
    expect(prompt).toContain(REVIEW_COVERAGE_POLICY);
  });
});

describe("NO_WORKSPACE_REFERENCES", () => {
  // The measured failure: a PR body that ended "the approach taken and the
  // alternatives rejected are recorded in the workspace's
  // artifacts/PROJ-123-design.md". The reviewer has no workspace.
  it("names the workspace files a reader outside it cannot open", () => {
    expect(NO_WORKSPACE_REFERENCES).toMatch(/artifacts\//);
    expect(NO_WORKSPACE_REFERENCES).toMatch(/TODO-\*\.md/);
    expect(NO_WORKSPACE_REFERENCES).toMatch(/README/);
  });

  it.each([
    ["prCreator", getPRCreatorSystemPrompt()],
    ["findingGrounder", getFindingGrounderSystemPrompt()],
    ["executor", getExecutorSystemPrompt()],
  ])("%s writes for a reader who has only the repository", (_name, prompt) => {
    expect(prompt).toContain(NO_WORKSPACE_REFERENCES);
  });
});

describe("RECURRING_FINDINGS_POLICY", () => {
  it("compresses recurrences instead of suppressing them", () => {
    expect(RECURRING_FINDINGS_POLICY).toContain("Known / Accepted Findings");
    expect(RECURRING_FINDINGS_POLICY).toContain("(Recurring)");
    // Coverage must survive: the finding is still reported, just not re-argued.
    expect(RECURRING_FINDINGS_POLICY).toMatch(/report it/i);
    expect(RECURRING_FINDINGS_POLICY).toMatch(/one line/i);
  });

  it.each([
    ["codeReviewer", getCodeReviewerSystemPrompt()],
    ["crossRepositoryReviewer", getCrossRepositoryReviewerSystemPrompt()],
  ])("%s carries the recurring-findings policy alongside coverage", (_name, prompt) => {
    expect(prompt).toContain(RECURRING_FINDINGS_POLICY);
    expect(prompt).toContain(REVIEW_COVERAGE_POLICY);
  });
});

describe("repoGuidanceSection", () => {
  const GUIDANCE = "- `.claude/skills/pr-review/references/lens-prompts.md` — the four review lenses";

  it("anchors the repository-relative paths at the worktree", () => {
    const section = repoGuidanceSection({ worktreePath: "/wt/web", guidance: GUIDANCE, use: "review" });
    expect(section).toContain("`/wt/web`");
    expect(section).toContain(GUIDANCE);
  });

  // The listed files include skills written for an interactive session: they
  // set up their own worktree, post PR comments and approve.
  it("takes the criteria from a skill and leaves its procedure unrun", () => {
    const section = repoGuidanceSection({ worktreePath: "/wt/web", guidance: GUIDANCE, use: "review" });
    expect(section).toMatch(/leave their steps and scripts unrun/);
    expect(section).toMatch(/post nothing/);
  });

  // A one-line summary of each file reads as if it were the file, so agents
  // skipped opening them; the per-file record is what makes skipping visible.
  it.each([
    ["review", /review report/],
    ["implementation", /TODO file's Notes/],
  ] as const)("asks a %s agent to open every file first and record what it took, in its own output", (use, where) => {
    const section = repoGuidanceSection({ worktreePath: "/wt/web", guidance: GUIDANCE, use });
    expect(section).toMatch(/Before you start, open every file listed below/);
    expect(section).toMatch(where);
  });

  // Reviewers "opened" a skill with `wc -l`, `head -5` or a sed piped to
  // /dev/null and then worked from the one-line summary instead.
  it("says a partial look does not count as opening a file", () => {
    const section = repoGuidanceSection({ worktreePath: "/wt/web", guidance: GUIDANCE, use: "review" });
    expect(section).toMatch(/Read tool/);
    expect(section).toMatch(/`wc`.*`head`.*`grep`/);
  });

  it.each([undefined, "", "  \n"])("renders nothing for guidance %p", (guidance) => {
    expect(repoGuidanceSection({ worktreePath: "/wt/web", guidance, use: "review" })).toBe("");
  });

  const repo = { workspaceName: "ws", repoName: "web", repoPath: "github.com/acme/web", worktreePath: "/wt/web" };
  const consumers: Record<string, (repoGuidance?: string) => string> = {
    codeReviewer: (repoGuidance) => buildCodeReviewerPrompt({
      ...repo, baseBranch: "main", reviewTimestamp: "t", readmeContent: "# r", repoChanges: "d",
      reviewFilePath: "/r.md", repoGuidance,
    }),
    crossRepositoryReviewer: (repoGuidance) => buildCrossRepositoryReviewerPrompt({
      workspaceName: "ws", reviewTimestamp: "t", readmeContent: "# r", reviewFilePath: "/r.md",
      repos: [{ repoName: "web", repoPath: "github.com/acme/web", baseBranch: "main", worktreePath: "/wt/web", repoChanges: "d", repoGuidance }],
    }),
    planner: (repoGuidance) => buildPlannerPrompt({ ...repo, readmeContent: "# r", taskType: "feature", repoGuidance }),
    executor: (repoGuidance) => buildExecutorPrompt({
      ...repo, readmeContent: "# r", todoContent: "- [ ] a", workspacePath: "/ws", repoGuidance,
    }),
    batchedExecutor: (repoGuidance) => buildBatchedExecutorPrompt({
      ...repo, readmeContent: "# r", todoContent: "- [ ] a", workspacePath: "/ws", repoGuidance,
      batchIndex: 0, totalBatches: 2, batchTodoContent: "- [ ] a",
    }),
  };

  it.each(Object.entries(consumers))("%s carries the guidance it is given", (_name, build) => {
    expect(build(GUIDANCE)).toContain(GUIDANCE);
    expect(build(undefined)).not.toContain("Repository Guidance");
  });
});

// The CLI lists every available skill with its description, and agents that
// write or review code still loaded almost none of them until told to.
describe("LISTED_SKILLS", () => {
  const chats: Record<string, string> = {
    chat: getChatSystemPrompt(),
    reviewChat: getReviewChatSystemPrompt(),
    researchChat: getResearchChatSystemPrompt(),
    taskChat: getTaskChatSystemPrompt(),
    discussionChat: getDiscussionChatSystemPrompt(),
    startPromptChat: getStartPromptChatSystemPrompt(),
    slackWorkspaceChat: getSlackWorkspaceChatSystemPrompt(),
  };

  it.each(Object.entries({ ...chats, executor: getExecutorSystemPrompt(), conflictResolver: getConflictResolverSystemPrompt() }))(
    "%s carries it",
    (_name, prompt) => {
      expect(prompt).toContain(LISTED_SKILLS);
    },
  );

  // Chats get no Repository Guidance section, so they need the path to find it.
  it.each(Object.entries(chats))("%s points at the workspace's repo guidance", (_name, prompt) => {
    expect(prompt).toContain("artifacts/repo-guidance/");
  });
});
