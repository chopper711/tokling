// 小助手的版本号。唯一来源是 helper/package.json，打包脚本也从那里读
import pkg from "../package.json";

export const VERSION: string = pkg.version;

/** 比较两个版本号（"0.2.0" 这种，前面带 v 也行）。a 新返回正数，一样返回 0 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, "")
      .split(/[.-]/)
      .slice(0, 3)
      .map((x) => parseInt(x, 10) || 0);
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
