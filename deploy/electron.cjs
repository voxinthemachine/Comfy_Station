const {
  app,
  BrowserWindow,
  session,
  shell,
  Menu,
  dialog,
} = require("electron");
const path = require("node:path");
const rawPort = process.env.STATION_PORT || "3000";
const port =
  /^\d+$/.test(rawPort) && Number(rawPort) >= 1 && Number(rawPort) <= 65535
    ? Number(rawPort)
    : 3000;
const origin = "http://127.0.0.1:" + port;
const icon = path.join(__dirname, "station.png");
app.setName("Comfy Station");
app.setDesktopName("comfy-station.desktop");
app.setPath("userData", path.join(app.getPath("appData"), "comfy-station"));
app.enableSandbox();
let main;
const webPreferences = {
  nodeIntegration: false,
  contextIsolation: true,
  sandbox: true,
  webSecurity: true,
  webviewTag: false,
};
function focusStation() {
  if (!main || main.isDestroyed()) return;
  if (main.isMinimized()) main.restore();
  main.show();
  main.focus();
}
function guard(win) {
  win.webContents.on("will-navigate", (e, url) => {
    try {
      const parsed = new URL(url);
      if (
        parsed.origin !== origin ||
        !["/", "/index.html"].includes(parsed.pathname)
      )
        e.preventDefault();
    } catch {
      e.preventDefault();
    }
  });
  win.webContents.on("will-redirect", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    let target;
    try {
      target = new URL(url);
    } catch {
      return { action: "deny" };
    }
    if (
      target.origin === origin &&
      /^\/api\/(?:library\/[a-f0-9]{64}\/original|characters\/[a-f0-9-]{36}\/image|outputs\/[a-f0-9-]{36}\/download)$/.test(
        target.pathname,
      )
    ) {
      const viewer = new BrowserWindow({
        parent: main,
        width: 960,
        height: 840,
        icon,
        webPreferences,
        backgroundColor: "#171923",
      });
      guard(viewer);
      viewer.loadURL(url).catch(() => viewer.close());
    } else if (
      (target.origin === "https://github.com" &&
        target.pathname.startsWith("/Comfy-Org/")) ||
      (target.origin === "https://ko-fi.com" &&
        (target.pathname === "/voxinthemachine" ||
          target.pathname === "/voxinthemachine/"))
    )
      shell.openExternal(url);
    return { action: "deny" };
  });
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", focusStation);
  app.on("window-all-closed", () => app.quit());
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    const allowed = (wc, p) =>
      wc === main?.webContents &&
      wc.getURL().startsWith(origin + "/") &&
      p === "notifications";
    session.defaultSession.setPermissionRequestHandler((wc, p, cb) =>
      cb(allowed(wc, p)),
    );
    session.defaultSession.setPermissionCheckHandler((wc, p) => allowed(wc, p));
    main = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 500,
      minHeight: 520,
      show: false,
      icon,
      backgroundColor: "#191c25",
      webPreferences,
    });
    guard(main);
    main.once("ready-to-show", focusStation);
    main.webContents.on("before-input-event", (e, key) => {
      if (key.type !== "keyDown" || !key.control) return;
      const wc = main.webContents;
      if (key.key === "r") wc.reload();
      if (key.key === "0") wc.setZoomLevel(0);
      if (["+", "=", "-"].includes(key.key))
        wc.setZoomLevel(
          Math.max(
            -3,
            Math.min(4, wc.getZoomLevel() + (key.key === "-" ? -1 : 1)),
          ),
        );
    });
    main.loadURL(origin + "/").catch(() => {
      dialog.showErrorBox(
        "Comfy Station",
        "The local dashboard is unavailable. Check the Station tunnel and reopen the launcher.",
      );
      app.quit();
    });
  });
}
