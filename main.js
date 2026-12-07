// MaxRace desktop app: one window, everything inside.
// The built-in server opens the NMEA source (TCP/UDP) and serves the dashboard,
// so the separate bridge is no longer needed.
"use strict";
const { app, BrowserWindow, Menu, shell, dialog, globalShortcut, ShareMenu } = require("electron");
const path = require("path");
const fs = require("fs");
const { startServer, lanAddresses } = require("./server");

let win = null;

// the race report as a PDF, printed by a hidden window from the saved HTML
async function makePdf(htmlFile, pdfFile) {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  try {
    await w.loadFile(htmlFile);
    const data = await w.webContents.printToPDF({ pageSize: "A4", printBackground: true, preferCSSPageSize: true });   // a page's own @page size (briefings: A4 landscape)
    await fs.promises.writeFile(pdfFile, data);
  } finally {
    w.destroy();
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

  app.whenReady().then(async () => {
    let srv;
    try {
      srv = await startServer({
        root: __dirname, port: 8765, log: (m) => console.log("[maxrace] " + m),
        raceDir: path.join(app.getPath("documents"), "MaxRace", "Races"),
        sharedFile: path.join(app.getPath("userData"), "shared.json"),
        makePdf, reveal: (dir) => shell.openPath(dir),
        docDir: path.join(app.getPath("documents"), "MaxRace", "Briefings"),
        navDir: path.join(app.getPath("documents"), "MaxRace", "NavigatorAI"),
        chartDir: path.join(app.getPath("documents"), "MaxRace", "Charts"),
        // NavigatorAI's ears: Apple speech recognition in a small helper (Electron has none)
        pdftextBin: app.isPackaged ? path.join(process.resourcesPath, "mr-pdftext") : path.join(__dirname, "build", "mac", "mr-pdftext"),
        listenBin: app.isPackaged ? path.join(process.resourcesPath, "mr-listen") : path.join(__dirname, "build", "mac", "mr-listen"),
        openFile: (f) => shell.openPath(f),
        // the macOS share menu at the mouse (Mail, Messages, WhatsApp, AirDrop...); elsewhere the file in its folder
        share: (f) => { if (process.platform === "darwin" && ShareMenu && win) { win.focus(); new ShareMenu({ filePaths: [f] }).popup({ window: win }); } else shell.showItemInFolder(f); },
      });
    } catch (e) {
      dialog.showErrorBox("MaxRace", "Could not start the data server: " + e.message);
      app.quit();
      return;
    }

    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
      { label: "File", submenu: [
        { label: "Open races folder", click: () => { const d = path.join(app.getPath("documents"), "MaxRace", "Races"); fs.mkdirSync(d, { recursive: true }); shell.openPath(d); } },
        { type: "separator" },
        process.platform === "darwin" ? { role: "close" } : { role: "quit" },
      ]},
      // without an Edit menu, copy and paste do not work in the window (Cmd/Ctrl+C, V, X, A)
      { role: "editMenu" },
      { label: "View", submenu: [
        { label: "Full screen", accelerator: process.platform === "darwin" ? "Ctrl+Cmd+F" : "F11", click: () => win && win.setFullScreen(!win.isFullScreen()) },
        { role: "reload" },
        { type: "separator" },
        { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" },
      ]},
      { label: "Help", submenu: [
        { label: "Open on a tablet or phone…", click: () => {
          // read now: the computer may have changed network since MaxRace started
          const ads = lanAddresses(), wifi = ads.filter((a) => !a.startsWith("172.20.10.")), hot = ads.filter((a) => a.startsWith("172.20.10."));
          let urls = wifi.map((a) => `http://${a}:${srv.port}`).join("\n");
          if (hot.length) urls += (urls ? "\n\n" : "") + `This computer is on the iPhone hotspot (${hot[0]}): the phone cannot open MaxRace that way. Connect the computer and the phone to the same Wi-Fi.`;
          if (!ads.length) urls = "No network found. Connect this computer to the boat or home Wi-Fi first.";
          else urls += "\n\nNavigatorAI on the phone app (through this Mac): in NavigatorAI choose «Collega il Mac», enter " + (wifi.length ? `http://${wifi[0]}:${srv.port}` : "the address above") + " and the code " + srv.pairCode + ".";
          dialog.showMessageBox(win, { type: "info", title: "MaxRace on other devices", message: "On a tablet or phone on the same network, open:", detail: urls });
        }},
        { role: "toggleDevTools" },
      ]},
    ]));

    win = new BrowserWindow({
      width: 1280, height: 800, minWidth: 360, minHeight: 480,
      backgroundColor: "#000000", title: "MaxRace", autoHideMenuBar: true,
      icon: path.join(__dirname, "build", "icon.png"),
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.loadURL(`http://127.0.0.1:${srv.port}/`);
    win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: "deny" }; });
    win.on("closed", () => { win = null; });
    // right click: cut / copy / paste in text boxes, copy on selected text
    win.webContents.on("context-menu", (e, p) => {
      const items = p.isEditable
        ? [{ role: "undo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { type: "separator" }, { role: "selectAll" }]
        : p.selectionText ? [{ role: "copy" }] : [];
      if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
    });
    // Esc leaves full screen
    win.webContents.on("before-input-event", (e, input) => {
      if (input.type === "keyDown" && input.key === "Escape" && win.isFullScreen()) win.setFullScreen(false);
    });
  });

  app.on("window-all-closed", () => app.quit());
}
