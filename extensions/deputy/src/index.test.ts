import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import entry from "./index.js";
import {getToolPluginMetadata} from "openclaw/plugin-sdk/tool-plugin";

const expectedTools = [
  "deputy_status",
  "deputy_employees",
  "deputy_timesheets",
  "deputy_leave",
  "deputy_rosters",
  "deputy_locations",
  "deputy_areas",
  "deputy_pay",
];

describe("deputy plugin", () => {
  it("declares the official-API tool surface", () => {
    expect(getToolPluginMetadata(entry)?.id).toBe("arcforgelabs-deputy");
    expect(getToolPluginMetadata(entry)?.tools.map((tool) => tool.name)).toEqual(expectedTools);
  });

  it("accepts protected store SecretRefs", () => {
    const manifest = readFileSync(resolve(import.meta.dirname, "../openclaw.plugin.json"), "utf8");
    expect(manifest).toContain('"const": "store"');
    expect(manifest).toContain('"path": "apiToken"');
    expect(manifest).not.toContain('"filePath"');
    expect(manifest).not.toContain("privateIntegrationToken");
    expect(manifest).not.toContain("api.fergus.com");
    expect(manifest).not.toContain("fergus_");
    expect(manifest).not.toContain("ghl_");
  });

  it("exposes every tool through intended profiles with explicit safety metadata", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../openclaw.plugin.json"), "utf8"),
    );
    expect(Object.keys(manifest.toolMetadata)).toEqual(expectedTools);
    for (const name of expectedTools) {
      expect(manifest.toolMetadata[name].profiles).toEqual(["coding", "full"]);
      expect(manifest.toolMetadata[name].replaySafe).toBe(name === "deputy_status");
      expect(manifest.toolMetadata[name].sideEffecting).toBe(name !== "deputy_status");
    }
  });

  it("declares an OpenClaw floor without an upper bound", () => {
    const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8"));
    expect(pkg.peerDependencies.openclaw).toBe(">=2026.9.3");
    expect(pkg.openclaw.compat.pluginApi).toBe(">=2026.9.3");
    expect(pkg.openclaw.compat.minGatewayVersion).toBe("2026.9.3");
    expect(pkg.peerDependencies.openclaw).not.toMatch("<=");
    expect(pkg.openclaw.compat.pluginApi).not.toMatch("<=");
    expect(pkg.openclaw.build.openclawVersion).toMatch(/^\d{4}\.\d+\.\d+$/);
    expect(pkg.openclaw.build.pluginSdkVersion).toMatch(/^\d{4}\.\d+\.\d+$/);
    expect(pkg.openclaw.build.openclawVersion).not.toMatch(/[<>=]/);
    expect(pkg.files).toEqual(["lib", "openclaw.plugin.json", "README.md", "skills", "LICENSE"]);
    expect(pkg.bin.deputy).toBe("./lib/cli.js");
  });
});
