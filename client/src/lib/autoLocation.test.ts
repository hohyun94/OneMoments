import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  autoLocationOnChatStartEnabled,
  setAutoLocationOnChatStart,
} from "./autoLocation.ts";

const values = new Map<string, string>();
const localStorageStub = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => {
    values.set(key, value);
  },
  removeItem: (key: string) => {
    values.delete(key);
  },
  clear: () => values.clear(),
  key: () => null,
  length: 0,
} as Storage;

beforeEach(() => {
  values.clear();
  vi.stubGlobal("window", { localStorage: localStorageStub });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("auto location consent", () => {
  it("is off by default and can be explicitly enabled", () => {
    expect(autoLocationOnChatStartEnabled()).toBe(false);
    setAutoLocationOnChatStart(true);
    expect(autoLocationOnChatStartEnabled()).toBe(true);
    setAutoLocationOnChatStart(false);
    expect(autoLocationOnChatStartEnabled()).toBe(false);
  });
});
