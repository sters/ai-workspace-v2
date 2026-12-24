import { spawnClaudeAuth, checkAuthStatus } from "@/lib/claude/login";
import type { PipelinePhaseFunction } from "@/types/pipeline";

export function buildClaudeLoginPhase(): PipelinePhaseFunction {
  return {
    kind: "function",
    label: "Claude Login",
    fn: async (ctx) => {
      ctx.emitStatus("Checking current auth status...");
      try {
        const status = await checkAuthStatus();
        ctx.emitStatus(`Current status: ${status}`);
      } catch (err) {
        ctx.emitStatus(`Auth status check failed: ${err}`);
      }

      ctx.emitStatus("Running claude auth login...");

      const proc = spawnClaudeAuth("login");

      const aborted = new Promise<"aborted">((resolve) => {
        ctx.signal.addEventListener(
          "abort",
          () => {
            ctx.emitStatus("Operation cancelled");
            proc.kill();
            resolve("aborted");
          },
          { once: true },
        );
      });

      const completed = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);

      const result = await Promise.race([completed, aborted]);

      if (result === "aborted") {
        return false;
      }

      const [stdout, stderr, exitCode] = result;

      if (exitCode !== 0) {
        ctx.emitStatus(`Login failed: ${stderr.trim() || `Exit code ${exitCode}`}`);
        return false;
      }

      const output = stdout.trim();
      if (output) ctx.emitStatus(output);
      ctx.emitStatus("Login completed successfully!");
      return true;
    },
  };
}
