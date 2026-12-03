import type { ConfigEntry } from "@opencode/client/promise"
import { globalConfigDocuments } from "@/settings/general/controllers"

/**
 * Whether a global configuration document overrides the model's display name.
 * The config writer only edits global documents, so project documents are skipped.
 */
export function hasModelNameOverride(entries: readonly ConfigEntry[] | undefined, providerID: string, modelID: string) {
  if (!entries) return false

  return globalConfigDocuments(entries).some(
    (entry) => entry.info.providers?.[providerID]?.models?.[modelID]?.name !== undefined,
  )
}
