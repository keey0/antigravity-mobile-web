/*!
 * Antigravity Glacier Liquid Glass Runtime (Lightweight CSS Adapter)
 *
 * Replaces the legacy baked-PNG 3D droplet generator with pure CSS frosted
 * liquid glass (backdrop-filter + specular rim + subtle cyan edge refraction),
 * preserving the public API for existing callers.
 */

let initialized = false;

export function isLiquidGlassSupported() {
  return typeof CSS !== "undefined" && (
    CSS.supports("backdrop-filter", "blur(10px)") ||
    CSS.supports("-webkit-backdrop-filter", "blur(10px)")
  );
}

export function registerLiquidGlass() {}

export function refreshLiquidGlass() {}

export function syncLiquidGlassTheme() {}

export function initLiquidGlass() {
  if (initialized) return;
  initialized = true;
  document.documentElement.setAttribute("data-lg-supported", isLiquidGlassSupported() ? "1" : "0");
  document.documentElement.setAttribute("data-lg-mode", "glacier-css");

  const oldHost = document.getElementById("lgFilterHost");
  if (oldHost) oldHost.remove();

  window.LiquidGlass = {
    supported: isLiquidGlassSupported,
    mode: "glacier-css",
    info: () => ({ mode: "glacier-css" }),
    refresh: refreshLiquidGlass,
    syncTheme: syncLiquidGlassTheme,
    register: registerLiquidGlass,
    count: () => document.querySelectorAll(".lg-glass").length,
    activeFilters: () => 0,
  };
}
