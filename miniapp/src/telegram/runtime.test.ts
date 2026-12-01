import { describe, expect, it } from "vitest";
import { createTelegramRuntime, noTelegramRuntime, themeToCssVars } from "./runtime";

describe("themeToCssVars", () => {
  it("maps snake_case and camelCase keys to Telegram CSS variables", () => {
    expect(themeToCssVars({ bg_color: "#112233", buttonTextColor: "#ffffff" })).toEqual({
      "--tg-theme-bg-color": "#112233",
      "--tg-theme-button-text-color": "#ffffff",
    });
  });

  it("drops values that are not plain #RRGGBB colours", () => {
    expect(
      themeToCssVars({ bg_color: "red; background: url(x)", text_color: "#12345", hint_color: 7, "x;y": "#000000" }),
    ).toEqual({});
    expect(themeToCssVars(undefined)).toEqual({});
  });

  it("is inert outside Telegram", () => {
    const applied: Record<string, string>[] = [];
    noTelegramRuntime.watchTheme((vars) => applied.push({ ...vars }))();
    noTelegramRuntime.showBackButton(() => {})();
    noTelegramRuntime.ready();
    expect(applied).toEqual([]);
  });
});


it("keeps Telegram identity in memory and removes the old SDK cache", () => {
  const original = window.location.href;
  sessionStorage.setItem("tapps/launchParams", "old signed identity");
  window.history.replaceState(null, "", "#tgWebAppVersion=9.0&tgWebAppPlatform=android&tgWebAppData=auth_date%3D123");
  try {
    const runtime = createTelegramRuntime();
    expect(runtime.isMiniApp).toBe(true);
    expect(runtime.rawInitData()).toBe("auth_date=123");
    expect(sessionStorage.getItem("tapps/launchParams")).toBeNull();
    expect(runtime.rawInitData()).toBe("auth_date=123");
    expect(sessionStorage.getItem("tapps/launchParams")).toBeNull();
  } finally { window.history.replaceState(null, "", original); }
});
