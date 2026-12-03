import { describe, expect, test } from "bun:test"
import type { ConfigEntry } from "@opencode/client/promise"
import { AbsolutePath } from "@opencode/schema/schema"
import { hasModelNameOverride } from "./override"

const document = (providers: Record<string, { models: Record<string, { name?: string }> }>): ConfigEntry => ({
  type: "document",
  info: { providers },
})

const directory: ConfigEntry = { type: "directory", path: AbsolutePath.make("/project") }

describe("hasModelNameOverride", () => {
  test("is false before config loads and for models without a global name override", () => {
    expect(hasModelNameOverride(undefined, "anthropic", "claude")).toBe(false)
    expect(hasModelNameOverride([document({})], "anthropic", "claude")).toBe(false)
    expect(hasModelNameOverride([document({ anthropic: { models: { claude: {} } } })], "anthropic", "claude")).toBe(
      false,
    )
  })

  test("finds a name in a global document", () => {
    const entries = [document({ anthropic: { models: { claude: { name: "Sonnet" } } } })]

    expect(hasModelNameOverride(entries, "anthropic", "claude")).toBe(true)
    expect(hasModelNameOverride(entries, "openai", "claude")).toBe(false)
  })

  test("ignores project documents, which the writer cannot reset", () => {
    const entries = [
      document({}),
      directory,
      document({ anthropic: { models: { claude: { name: "Project Sonnet" } } } }),
    ]

    expect(hasModelNameOverride(entries, "anthropic", "claude")).toBe(false)
  })
})
