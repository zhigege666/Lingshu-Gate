import { afterEach, describe, expect, it, vi } from "vitest"
import { browserClientSettings, clientConfiguration, clientEndpoint } from "./mcp-client-settings"

afterEach(() => vi.unstubAllGlobals())

describe("MCP client discovery configuration", () => {
  const settings = { name: "gate", endpoint: "https://gate.example.test/mcp" }
  it("uses authorization settings without copying a client mode override", () => {
    expect(clientEndpoint(settings)).toBe(settings.endpoint)
    for (const mode of ["on_demand", "direct"]) {
      expect(clientEndpoint({ ...settings, endpoint: `${settings.endpoint}?tool_mode=${mode}` })).toBe(settings.endpoint)
    }
    expect(JSON.parse(clientConfiguration(settings)).mcpServers.gate.headers.Authorization).toBe("Bearer <YOUR_GATE_TOKEN>")
    expect(JSON.parse(clientConfiguration(settings, "synthetic-token")).mcpServers.gate.headers.Authorization).toBe("Bearer synthetic-token")
  })
  it("rejects embedded secrets, management resources and arbitrary query parameters", () => {
    for (const endpoint of ["https://name:password@gate.example.test/mcp", `${settings.endpoint}?token=secret`, `${settings.endpoint}/manage`, `${settings.endpoint}#secret`]) {
      expect(() => clientEndpoint({ ...settings, endpoint })).toThrow()
    }
  })
  it("uses only the saved name and endpoint when creating a client configuration", () => {
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ name: "custom", endpoint: "https://gate.example.test/mcp" }) })
    const saved = browserClientSettings("https://other.example.test")
    expect(JSON.parse(clientConfiguration(saved, "synthetic-token")).mcpServers.custom).toEqual({
      type: "http", url: "https://gate.example.test/mcp", headers: { Authorization: "Bearer synthetic-token" },
    })
  })
  it("uses the current origin when browser settings are unavailable", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("unavailable") } })
    expect(browserClientSettings("https://gate.example.test")).toEqual(settings)
  })
})
