import type { ConfigEntry } from "@opencode/client/promise"

/**
 * Whether a global configuration document overrides the model's display name.
 * The config writer only edits global documents, so project documents are skipped.
 */
export function hasModelNameOverride(
  entries: readonly ConfigEntry[] | undefined,
  providerID: string,
  modelID: string,
) {
  if (!entries) return false
  const boundary = entries.findIndex((entry) => entry.type === "directory")
  const global = boundary === -1 ? entries : entries.slice(0, boundary)

  return global.some(
    (entry) =>
      entry.type === "document" && entry.info.providers?.[providerID]?.models?.[modelID]?.name !== undefined,
  )
}
