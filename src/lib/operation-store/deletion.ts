import { deleteOperation as dbDeleteOperation } from "../db";
import { validateId } from "./constants";

/**
 * Delete a stored operation log.
 * CASCADE deletes associated events automatically.
 * Returns true if the operation was deleted.
 */
export function deleteStoredOperation(operationId: string, _workspace?: string): boolean {
  if (!validateId(operationId)) return false;
  return dbDeleteOperation(operationId);
}
