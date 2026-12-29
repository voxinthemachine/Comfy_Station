// Set the palette before first paint; the preference belongs to this profile.
(() => {
  const system = matchMedia("(prefers-color-scheme: dark)");
  function apply() {
    let preference;
    try {
      preference = localStorage.getItem("station-theme");
    } catch {}
    const theme = ["dark", "light"].includes(preference)
      ? preference
      : system.matches
        ? "dark"
        : "light";
    document.documentElement.dataset.theme = theme;
    document.querySelector("meta[name=theme-color]").content =
      theme === "dark" ? "#151720" : "#f5f6f9";
  }
  system.addEventListener("change", apply);
  addEventListener("storage", apply);
  addEventListener("station-theme", apply);
  apply();
})();
