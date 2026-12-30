/**
 * Whether a constraint that fails on the branch also fails on its merge-base.
 *
 * The check runs in the worktree itself, which has the dependencies installed,
 * so it has to leave the worktree as it found it, whatever fails on the way:
 * the reviewers and the next execute read it afterwards.
 */

import { execConstraintCommand } from "./constraint-runner";
import { runGit } from "./git-exec";

/** Shorter than a constraint's own timeout: this is the second run of the same command. */
const BASE_CHECK_TIMEOUT_MS = 3 * 60 * 1000;

/** The stash entry `message` names. Found by name, since every worktree of a clone shares one stash list. */
async function findStash(worktreePath: string, message: string): Promise<string | null> {
  const list = await runGit(["stash", "list", "--format=%gd%x00%gs"], worktreePath);
  if (!list.ok) return null;
  for (const line of list.out.split("\n")) {
    const [ref, subject] = line.split("\0");
    if (subject?.endsWith(message)) return ref;
  }
  return null;
}

/** "FAIL", the branch's own failure, unless the merge-base is seen to fail too. */
export async function checkPreExisting(
  command: string,
  worktreePath: string,
  baseBranch: string,
  signal?: AbortSignal,
): Promise<"FAIL" | "PRE-EXISTING"> {
  const git = (...args: string[]) => runGit(args, worktreePath);

  const mergeBase = await git("merge-base", "HEAD", `origin/${baseBranch}`);
  if (!mergeBase.ok || !mergeBase.out) return "FAIL";

  const branch = await git("symbolic-ref", "--quiet", "--short", "HEAD");
  const original = branch.ok && branch.out ? branch : await git("rev-parse", "HEAD");
  if (!original.ok || !original.out) return "FAIL";

  const status = await git("status", "--porcelain");
  if (!status.ok) return "FAIL";
  const stashMessage = `aiw-base-check-${crypto.randomUUID()}`;
  if (status.out !== "") {
    const stashed = await git("stash", "push", "--include-untracked", "--message", stashMessage);
    if (!stashed.ok) return "FAIL";
  }

  try {
    const checkout = await git("checkout", "--quiet", mergeBase.out);
    if (!checkout.ok) return "FAIL";
    const base = await execConstraintCommand(command, {
      cwd: worktreePath,
      timeoutMs: BASE_CHECK_TIMEOUT_MS,
      signal,
    });
    return base.exitCode !== 0 && !signal?.aborted ? "PRE-EXISTING" : "FAIL";
  } finally {
    // Forced: the command may have rewritten tracked files, which are the
    // merge-base's and worth nothing.
    const back = await git("checkout", "--quiet", "--force", original.out);
    if (!back.ok) console.warn(`[review] could not return ${worktreePath} to ${original.out}: ${back.out}`);
    if (status.out !== "") {
      const stash = await findStash(worktreePath, stashMessage);
      const popped = stash ? await git("stash", "pop", stash) : null;
      if (popped && !popped.ok) {
        console.warn(`[review] could not restore the changes in ${worktreePath} (kept as ${stash}): ${popped.out}`);
      }
    }
  }
}
