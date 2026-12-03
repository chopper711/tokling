// Windows 的图标：托盘用 assets/tray.ico（不再是代码里画的两个方块），exe 打包时写进 assets/app.ico
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

test("托盘图标文件在，并且托盘脚本用它", () => {
  for (const f of ["tray.ico", "app.ico"]) expect(existsSync(join(root, "assets", f))).toBe(true);
  expect(readFileSync(join(root, "src", "tray-win.ts"), "utf8")).toContain('"-IconPath", extractTrayIcon()');
  expect(readFileSync(join(root, "src", "tray-win.ps1"), "utf8")).toMatch(/System\.Drawing\.Icon\(\$IconPath/);
});

test("打 Windows 包时把应用图标写进 exe", () => {
  expect(readFileSync(join(root, "..", "desktop", "build.sh"), "utf8")).toContain('pe_icon.py" "$STAGE/Tokling.exe" "$ROOT/helper/assets/app.ico"');
});

test("ico 里 256 存 PNG、其余存位图（小尺寸存 PNG 时桌面图标、.NET 的 Icon 类可能读不出来）", () => {
  for (const f of ["tray.ico", "app.ico"]) {
    const b = readFileSync(join(root, "assets", f));
    const n = b.readUInt16LE(4);
    for (let i = 0; i < n; i++) {
      const w = b[6 + 16 * i] || 256;
      const off = b.readUInt32LE(6 + 16 * i + 12);
      const png = b.readUInt32BE(off) === 0x89504e47;
      expect(png).toBe(w >= 256);
    }
  }
});
