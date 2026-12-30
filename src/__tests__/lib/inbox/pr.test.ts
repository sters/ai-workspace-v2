import { describe, expect, it } from "bun:test";
import { planPrInbox } from "@/lib/inbox/pr";
import type { PrEvent, PrEventKind, PrWatchSnapshot } from "@/types/pr-watch";

const NOW = Date.parse("2026-11-11T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function snap(repoName: string, overrides: Partial<PrWatchSnapshot> = {}): PrWatchSnapshot {
  return {
    workspace: "ws",
    repoName,
    prUrl: `https://github.com/acme/${repoName}/pull/1`,
    state: "OPEN",
    headSha: "a",
    ci: "passing",
    mergeable: "MERGEABLE",
    seenComments: [],
    settledComments: [],
    ...overrides,
  };
}

let nextId = 1;
function ev(kind: PrEventKind, occurredAt: string, overrides: Partial<PrEvent> = {}): PrEvent {
  const id = nextId++;
  return {
    id,
    workspace: "ws",
    repoName: "widgets",
    prUrl: "https://github.com/acme/widgets/pull/1",
    kind,
    author: "reviewer",
    body: "",
    url: `https://github.com/acme/widgets/pull/1#c${id}`,
    occurredAt,
    ...overrides,
  };
}

const base = {
  self: "me",
  legacyHandledAt: null,
  legacyAddressed: [] as string[],
  reasonsDismissedAt: null,
  ciDismissedAt: {},
};
const states = (plan: ReturnType<typeof planPrInbox>) => plan.entries.map((e) => [e.url, e.state, e.settledBy]);

describe("planPrInbox", () => {
  it("takes a person's comments and a review bot's reviews, but not a bot's notices or the gh user's own", () => {
    const person = ev("comment", ago(30));
    const review = ev("comment", ago(30), {
      author: "review-helper[bot]",
      url: "https://github.com/acme/widgets/pull/1#pullrequestreview-2",
    });
    const notice = ev("comment", ago(30), {
      author: "lint-helper[bot]",
      url: "https://github.com/acme/widgets/pull/1#issuecomment-1",
    });
    const own = ev("comment", ago(30), { author: "me" });
    const plan = planPrInbox({
      ...base,
      snapshots: [snap("widgets")],
      events: [person, review, notice, own, ev("push", ago(5))],
    });
    expect(plan.entries.map((e) => e.url)).toEqual([person.url, review.url]);
  });

  it("starts a comment settled on GitHub, judged addressed, or older than the last handling as done", () => {
    const settled = ev("comment", ago(30));
    const judged = ev("comment", ago(30));
    const handled = ev("comment", ago(60));
    const open = ev("comment", ago(10));
    const plan = planPrInbox({
      ...base,
      legacyHandledAt: ago(45),
      legacyAddressed: [judged.url!],
      snapshots: [snap("widgets", { settledComments: [settled.url!] })],
      events: [settled, judged, handled, open],
    });
    expect(states(plan)).toEqual([
      [settled.url, "done", "github"],
      [judged.url, "done", "judge"],
      [handled.url, "done", "legacy"],
      [open.url, "open", null],
    ]);
    expect(plan.settledOnGitHub).toEqual([settled.url]);
  });

  it("settles every comment on a merged PR, leaving the other repositories' PRs open", () => {
    const merged = ev("comment", ago(30));
    const other = ev("comment", ago(30), { repoName: "gadgets", url: "https://github.com/acme/gadgets/pull/1#c1" });
    const plan = planPrInbox({
      ...base,
      snapshots: [snap("widgets", { state: "MERGED" }), snap("gadgets")],
      events: [merged, other],
    });
    expect(states(plan)).toEqual([
      [merged.url, "done", "github"],
      [other.url, "open", null],
    ]);
    expect(plan.settledOnGitHub).toEqual([merged.url]);
  });

  it("gives failing CI a reason until it is dismissed, and again on a failure after that", () => {
    const failing = [snap("widgets", { ci: "failing" })];
    const failed = ev("ci-failing", ago(10));
    expect(planPrInbox({ ...base, snapshots: failing, events: [failed] }).reasons).toEqual([
      { kind: "ci-failing", repoName: "widgets", since: failed.occurredAt },
    ]);
    expect(planPrInbox({ ...base, reasonsDismissedAt: ago(5), snapshots: failing, events: [failed] }).reasons).toEqual(
      [],
    );
    expect(
      planPrInbox({ ...base, reasonsDismissedAt: ago(15), snapshots: failing, events: [failed] }).reasons,
    ).toHaveLength(1);
    expect(planPrInbox({ ...base, snapshots: [snap("widgets")], events: [failed] }).reasons).toEqual([]);
  });

  it("lets one repository's failing CI go without the others'", () => {
    const events = ["widgets", "gadgets"].map((repoName) => ev("ci-failing", ago(10), { repoName }));
    const snapshots = [snap("widgets", { ci: "failing" }), snap("gadgets", { ci: "failing" })];
    const plan = planPrInbox({ ...base, ciDismissedAt: { widgets: ago(5) }, snapshots, events });
    expect(plan.reasons.map((r) => r.repoName)).toEqual(["gadgets"]);
  });

  it("takes in no comment while the gh user is unknown, and settles their own once it is", () => {
    const own = ev("comment", ago(30), { author: "me" });
    const input = { ...base, snapshots: [snap("widgets")], events: [own] };
    expect(planPrInbox({ ...input, self: null }).entries).toEqual([]);
    expect(planPrInbox(input)).toMatchObject({ entries: [], settledOnGitHub: [own.url] });
  });

  it("gives a conflict on an open PR a reason that a dismissal does not hide", () => {
    const plan = planPrInbox({
      ...base,
      reasonsDismissedAt: ago(1),
      snapshots: [
        snap("widgets", { mergeable: "CONFLICTING" }),
        snap("gadgets", { mergeable: "CONFLICTING", state: "CLOSED" }),
      ],
      events: [],
    });
    expect(plan.reasons).toEqual([{ kind: "conflict", repoName: "widgets", since: null }]);
  });
});
