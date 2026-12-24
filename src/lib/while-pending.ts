/**
 * Runs `task` with `setPending(true)` before it and `setPending(false)` after,
 * however it ends. The React Compiler skips a component that has `finally` in
 * it, so components use this instead.
 */
export async function whilePending<T>(setPending: (pending: boolean) => void, task: () => Promise<T>): Promise<T> {
  setPending(true);
  try {
    return await task();
  } finally {
    setPending(false);
  }
}
