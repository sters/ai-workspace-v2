export { getDb, _resetDb, _setDbPath } from "./connection";
export { runMigrations } from "./migrations";

export {
  insertOperation,
  updateOperationStatus,
  updateOperationWorkspace,
  updateOperationMeta,
  fillMissingOperationResultSummary,
  getOperation,
  getOperationListItem,
  listOperations,
  listRunningOperations,
  listOperationsWithAge,
  deleteOperation,
  listRecentFinishedOperations,
  listOperationTypes,
  listLatestOperationPerWorkspace,
  listRecentOperationsByTypes,
} from "./operations";

export { appendEvents, getEvents } from "./events";

export {
  insertClaudeRun,
  listClaudeRuns,
  insertPendingChatCost,
  takePendingChatCost,
  listPendingChatCostIds,
} from "./claude-runs";
export type { ClaudeRun, ClaudeRunInput, PendingChatCost } from "./claude-runs";

export { bufferEvent, flushEvents, startAutoFlush, stopAutoFlush } from "./event-buffer";

export { migrateJsonlToSqlite } from "./migrate-jsonl";

export { addPushSubscription, removePushSubscription, getAllPushSubscriptions } from "./push";

export { upsertChatSession, markChatSessionExited, deleteChatSession, markAllSessionsExited } from "./chat-sessions";

export { insertSuggestion, listActiveSuggestions, dismissSuggestion } from "./suggestions";

export {
  archiveWorkspace,
  unarchiveWorkspace,
  isWorkspaceArchived,
  listArchivedWorkspaces,
  getArchivedNameSet,
} from "./archives";
export type { ArchivedWorkspace } from "./archives";

export { insertSnippet, updateSnippet, deleteSnippet, listSnippets } from "./snippets";

export {
  insertChatStartPrompt,
  updateChatStartPrompt,
  deleteChatStartPrompt,
  listChatStartPrompts,
} from "./chat-start-prompts";
