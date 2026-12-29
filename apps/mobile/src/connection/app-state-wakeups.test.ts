import { describe, expect, it } from "@effect/vitest";

import { mobileApplicationActiveWakeup } from "./app-state-wakeups";

describe("mobileApplicationActiveWakeup", () => {
  it("checks a kept-alive socket as a brief switch even after a long absence", () => {
    expect(mobileApplicationActiveWakeup(0, 3_600_000, true)).toBe("application-active-probe");
    expect(mobileApplicationActiveWakeup(null, 3_600_000, true)).toBeNull();
  });

  it.each([
    ["inactive without background", null, 5_000, null],
    ["background just under 10 s", 0, 9_999, "application-active-probe"],
    ["background of 10 s or more", 0, 10_000, "application-active-long"],
  ] as const)("%s", (_case, backgroundedAtMs, activeAtMs, expected) => {
    expect(mobileApplicationActiveWakeup(backgroundedAtMs, activeAtMs)).toBe(expected);
  });
});
