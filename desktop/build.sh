#!/bin/bash
# 打包电脑端：Mac 菜单栏应用（.dmg）和 Windows 版（.zip）
#   desktop/build.sh          两个都打
#   desktop/build.sh mac      只打 Mac
#   desktop/build.sh win      只打 Windows
# 产物在 desktop/dist/
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)
OUT="$ROOT/desktop/dist"
# 版本号只在 helper/package.json 里改，菜单栏应用和安装包文件名都跟着它
VERSION=$(sed -n 's/^  "version": "\(.*\)",/\1/p' helper/package.json)
mkdir -p "$OUT"
WHAT=${1:-all}
# 中转服务器地址不进代码仓库：从本机的 relay.local.json 读出来，编译时编进小助手。没有这个文件就打出不带中转的版本
RELAY_URL=$(cd "$ROOT" && bun -e 'try { const c = require("./relay.local.json"); process.stdout.write(c.relayUrl ?? "") } catch {}')
if [[ -n "$RELAY_URL" ]]; then
  DEFINE=(--define "TOKLING_RELAY_URL=\"$RELAY_URL\"")
  echo "▸ 中转服务器：$RELAY_URL（来自 relay.local.json）"
else
  DEFINE=()
  echo "⚠️  没有 relay.local.json（或里面没有 relayUrl）：打出来的小助手用不了“出门在外也能连”" >&2
fi
# 单个产物的体积上限。小助手编译出来几十 MB，超过这个数多半是把不该带的东西打进去了
MAX_MB=150

# 产物太大就报错退出
check_size() {
  local f=$1 bytes
  bytes=$(wc -c < "$f" | tr -d ' ')
  if (( bytes > MAX_MB * 1024 * 1024 )); then
    echo "✗ $(basename "$f") 有 $(( bytes / 1024 / 1024 ))MB，超过 ${MAX_MB}MB：是不是把 claude-agent-sdk 的平台包带进去了？" >&2
    exit 1
  fi
}

build_mac() {
  echo "▸ 编译小助手（Apple 芯片 + Intel，合成一个）"
  cd "$ROOT/helper"
  bun build src/cli.ts ${DEFINE[@]+"${DEFINE[@]}"} --compile --target=bun-darwin-arm64 --outfile "$OUT/.tokenpet-arm64" >/dev/null
  bun build src/cli.ts ${DEFINE[@]+"${DEFINE[@]}"} --compile --target=bun-darwin-x64 --outfile "$OUT/.tokenpet-x64" >/dev/null
  lipo -create "$OUT/.tokenpet-arm64" "$OUT/.tokenpet-x64" -output "$ROOT/desktop/mac/Resources/tokenpet"
  rm -f "$OUT/.tokenpet-arm64" "$OUT/.tokenpet-x64"
  chmod +x "$ROOT/desktop/mac/Resources/tokenpet"

  echo "▸ 编译菜单栏应用"
  cd "$ROOT/desktop/mac"
  xcodegen -q
  xcodebuild -project TokenPetHelper.xcodeproj -scheme TokenPetHelper -configuration Release \
    -derivedDataPath build ARCHS="arm64 x86_64" ONLY_ACTIVE_ARCH=NO MARKETING_VERSION="$VERSION" build -quiet
  APP="build/Build/Products/Release/Tokling Helper.app"
  # 有公司的 Developer ID 证书就正式签名（加固运行时 + 时间戳），之后公证；没有就用本机临时签名（只能自己用）
  SIGN_ID=$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: [^"]*\)".*/\1/p' | head -1)
  if [[ -n "$SIGN_ID" ]]; then
    echo "▸ 正式签名：$SIGN_ID"
    codesign --force --options runtime --timestamp --entitlements "$ROOT/desktop/mac/tokenpet.entitlements" -s "$SIGN_ID" "$APP/Contents/Resources/tokenpet"
    codesign --force --options runtime --timestamp -s "$SIGN_ID" "$APP"
    codesign --verify --strict --deep "$APP"
  else
    echo "  （没找到 Developer ID 证书，先用临时签名；别人的电脑上打开会被系统拦）"
    codesign --force --deep -s - "$APP"
  fi

  echo "▸ 打 dmg"
  STAGE=$(mktemp -d)
  cp -R "$APP" "$STAGE/"
  ln -s /Applications "$STAGE/Applications"
  rm -f "$OUT/Tokling-Helper-$VERSION.dmg"
  # 不让 hdiutil 自己估镜像大小：估小了会报 No space left on device。按实际大小加 30% 和 20MB 余量
  SIZE_MB=$(( $(du -sm "$STAGE" | cut -f1) * 13 / 10 + 20 ))
  hdiutil create -volname "Tokling 小助手" -srcfolder "$STAGE" -size "${SIZE_MB}m" -ov -format UDZO "$OUT/Tokling-Helper-$VERSION.dmg" >/dev/null
  rm -rf "$STAGE"
  check_size "$OUT/Tokling-Helper-$VERSION.dmg"
  if [[ -n "$SIGN_ID" ]]; then
    codesign --force --timestamp -s "$SIGN_ID" "$OUT/Tokling-Helper-$VERSION.dmg"
    # 公证要先在本机存好凭据（只做一次，见 docs/release.md）：xcrun notarytool store-credentials tokenpet-notary ...
    if xcrun notarytool history --keychain-profile tokenpet-notary >/dev/null 2>&1; then
      echo "▸ 公证（几分钟）"
      xcrun notarytool submit "$OUT/Tokling-Helper-$VERSION.dmg" --keychain-profile tokenpet-notary --wait
      xcrun stapler staple "$OUT/Tokling-Helper-$VERSION.dmg"
    else
      echo "  （本机还没存公证凭据 tokenpet-notary，跳过公证；别人的电脑上打开仍会被拦）"
    fi
  fi
  echo "  → $OUT/Tokling-Helper-$VERSION.dmg"
}

build_win() {
  echo "▸ 编译 Windows 版小助手（不弹黑色命令行窗口）"
  cd "$ROOT/helper"
  STAGE=$(mktemp -d)/Tokling
  mkdir -p "$STAGE"
  # bun 的 --windows-hide-console / --windows-icon 只能在 Windows 上用。
  # 在 Mac 上打包时，改 PE 头里的 Subsystem（3 命令行 → 2 窗口程序），效果和 --windows-hide-console 一样
  bun build src/cli.ts ${DEFINE[@]+"${DEFINE[@]}"} --compile --target=bun-windows-x64 --outfile "$STAGE/Tokling.exe" >/dev/null
  # 写进图标（exe 在资源管理器和任务栏里的样子），再改成窗口程序
  python3 "$ROOT/desktop/win/pe_icon.py" "$STAGE/Tokling.exe" "$ROOT/helper/assets/app.ico"
  python3 "$ROOT/desktop/win/pe_gui.py" "$STAGE/Tokling.exe"
  cp "$ROOT/desktop/win/README.txt" "$STAGE/"
  rm -f "$OUT/Tokling-Windows-$VERSION.zip"
  (cd "$(dirname "$STAGE")" && zip -qr "$OUT/Tokling-Windows-$VERSION.zip" Tokling)
  rm -rf "$(dirname "$STAGE")"
  check_size "$OUT/Tokling-Windows-$VERSION.zip"
  echo "  → $OUT/Tokling-Windows-$VERSION.zip"
}

case "$WHAT" in
  mac) build_mac ;;
  win) build_win ;;
  *) build_mac; build_win ;;
esac
