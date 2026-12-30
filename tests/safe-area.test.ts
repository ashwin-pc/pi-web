import { afterEach, expect, it, vi } from "vitest";
import { safeAreaBounds } from "../src/app/safeArea.js";

afterEach(() => vi.unstubAllGlobals());

function setup(values: Record<string, string> = {}, viewport?: { offsetLeft: number; offsetTop: number; width: number; height: number }) {
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: (key: string) => values[key] || "0px" }));
  vi.stubGlobal("window", { innerWidth: 852, innerHeight: 393, visualViewport: viewport });
}

it("preserves the existing gutters without display cutouts", () => {
  setup();
  expect(safeAreaBounds(8)).toEqual({ left: 8, top: 8, right: 844, bottom: 385 });
});

it("uses the larger existing gutter or matching safe edge, not their sum", () => {
  setup({ "--safe-left": "59px", "--safe-right": "59px", "--safe-bottom": "21px" });
  expect(safeAreaBounds(8)).toEqual({ left: 59, top: 8, right: 793, bottom: 372 });
});

it("reads changed edges after rotation and accounts for a reduced visual viewport", () => {
  const values = { "--safe-top": "59px", "--safe-bottom": "34px", "--app-top": "0px" };
  setup(values, { offsetLeft: 10, offsetTop: 20, width: 400, height: 260 });
  expect(safeAreaBounds(8)).toEqual({ left: 18, top: 79, right: 402, bottom: 246 });
  values["--safe-top"] = "0px";
  values["--app-top"] = "32px";
  expect(safeAreaBounds(8).top).toBe(40);
});
