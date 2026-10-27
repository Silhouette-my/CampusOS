import { describe, expect, it } from "vitest";
import { isOfflineFixtureRequestAllowed } from "./offlineFixtureRequestPolicy";

const rendererRoot = "/repo/packages/core/out/renderer";

describe("offline fixture Electron request policy", () => {
  it("lets installed plugin assets reach the existing local sandbox protocol handler", () => {
    expect(isOfflineFixtureRequestAllowed("campusmod://dev.example.hello/__campusos__/index.html", rendererRoot)).toBe(true);
    expect(isOfflineFixtureRequestAllowed("campusmod://dev.example.hello/renderer/index.js", rendererRoot)).toBe(true);
    expect(isOfflineFixtureRequestAllowed("https://dev.example.hello/renderer/index.js", rendererRoot)).toBe(false);
    expect(isOfflineFixtureRequestAllowed("file:///repo/packages/core/plugins/hello/renderer.js", rendererRoot)).toBe(false);
  });

  it("allows bundled renderer files and assets only below the renderer root", () => {
    expect(isOfflineFixtureRequestAllowed("file:///repo/packages/core/out/renderer/index.html", rendererRoot)).toBe(true);
    expect(isOfflineFixtureRequestAllowed("file:///repo/packages/core/out/renderer/assets/app%20bundle.js", rendererRoot)).toBe(true);
    expect(isOfflineFixtureRequestAllowed("file:///repo/packages/core/out/main/main.js", rendererRoot)).toBe(false);
  });

  it("rejects arbitrary file paths and encoded traversal", () => {
    expect(isOfflineFixtureRequestAllowed("file:///etc/passwd", rendererRoot)).toBe(false);
    expect(isOfflineFixtureRequestAllowed("file:///repo/packages/core/out/renderer/../../../../etc/passwd", rendererRoot)).toBe(false);
    expect(isOfflineFixtureRequestAllowed("file:///repo/packages/core/out/renderer/%2e%2e/%2e%2e/secret.txt", rendererRoot)).toBe(false);
    expect(isOfflineFixtureRequestAllowed("file://remote-host/repo/packages/core/out/renderer/index.html", rendererRoot)).toBe(false);
  });

  it("allows loopback dev and HMR traffic while rejecting external hosts", () => {
    expect(isOfflineFixtureRequestAllowed("http://localhost:5173/src/main.tsx", rendererRoot)).toBe(true);
    expect(isOfflineFixtureRequestAllowed("ws://127.0.0.1:5173/", rendererRoot)).toBe(true);
    expect(isOfflineFixtureRequestAllowed("wss://[::1]:5173/", rendererRoot)).toBe(true);
    expect(isOfflineFixtureRequestAllowed("https://courses.zju.edu.cn/", rendererRoot)).toBe(false);
    expect(isOfflineFixtureRequestAllowed("wss://example.com/", rendererRoot)).toBe(false);
    expect(isOfflineFixtureRequestAllowed("data:text/html,hello", rendererRoot)).toBe(false);
    expect(isOfflineFixtureRequestAllowed("javascript:alert(1)", rendererRoot)).toBe(false);
  });
});
