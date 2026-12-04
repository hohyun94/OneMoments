import { afterEach, describe, expect, it } from "vitest";

import { loadSidebarCollapsed, saveSidebarCollapsed } from "./sidebarLayout.ts";

class MemoryStorage {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

describe("sidebar collapse preference", () => {
  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it("stores the collapsed state per account", () => {
    (globalThis as { localStorage?: unknown }).localStorage = new MemoryStorage();

    // 기본값은 펼침.
    expect(loadSidebarCollapsed("user-a")).toBe(false);
    expect(saveSidebarCollapsed("user-a", true)).toBe(true);
    expect(loadSidebarCollapsed("user-a")).toBe(true);
    // 다른 계정에는 섞이지 않는다.
    expect(loadSidebarCollapsed("user-b")).toBe(false);
    expect(saveSidebarCollapsed("user-a", false)).toBe(false);
    expect(loadSidebarCollapsed("user-a")).toBe(false);
  });

  it("is a no-op without localStorage", () => {
    expect(loadSidebarCollapsed("user-a")).toBe(false);
    expect(() => saveSidebarCollapsed("user-a", true)).not.toThrow();
  });
});
