#!/bin/bash
# 发布到公开仓库 github.com/chopper711/tokling，代码同时推一份到 gitee.com/chopper711/tokling（国内访问快）
#   scripts/publish.sh code "说明"   把当前 HEAD 的代码作为一个新提交推到 GitHub 和 Gitee 公开仓库的 main（不带本地提交历史，两边提交完全相同）
#   scripts/publish.sh site          把 website/ 推到 gh-pages，GitHub Pages 从这里出网站（不带 website/downloads/）
#   scripts/publish.sh release       把 website/downloads/ 里的安装包传到 GitHub Releases（标签 v<小助手版本>），要先 gh auth login
# 公开提交的作者用 GitHub 的 noreply 邮箱，不暴露个人邮箱
set -euo pipefail
cd "$(dirname "$0")/.."
REMOTE=git@github.com:chopper711/tokling.git
GITEE_REMOTE=git@gitee.com:chopper711/tokling.git
# 2026-11-29 前仓库叫 tokenpet。老地址 chopper711.github.io/tokenpet 由同名小仓库接着：
# 每次发官网都给它推跳转页 + 一份 helper/latest.json（老版本小助手在那里查更新）
LEGACY_REMOTE=git@github.com:chopper711/tokenpet.git
NEW_SITE=https://chopper711.github.io/tokling
export GIT_AUTHOR_NAME=Chopper711 GIT_AUTHOR_EMAIL=chopper711@users.noreply.github.com
export GIT_COMMITTER_NAME=$GIT_AUTHOR_NAME GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL

case "${1:-}" in
  code)
    MSG=${2:-"更新"}
    [[ -z "$(git status --porcelain)" ]] || { echo "✗ 工作区有没提交的改动，先提交" >&2; exit 1; }
    git fetch -q "$REMOTE" +main:refs/remotes/public/main 2>/dev/null || true  # 加 + 号：本机旧记录和远端分叉时也要更新，否则会误判成第一次发布而强推覆盖
    PARENT=()
    # 公开 main 是我们之前发布的快照就接在后面；否则（第一次）从头开始
    if git rev-parse -q --verify refs/remotes/public/main >/dev/null && git cat-file -e "refs/remotes/public/main:helper/package.json" 2>/dev/null; then
      PARENT=(-p refs/remotes/public/main)
      FORCE=""
    else
      FORCE="--force"
    fi
    C=$(git commit-tree "HEAD^{tree}" ${PARENT[@]+"${PARENT[@]}"} -m "$MSG")
    git push $FORCE "$REMOTE" "$C:refs/heads/main"
    echo "✓ 代码已发布到 GitHub：$C"
    # Gitee 只做镜像：以 GitHub 为准，强推保证两边一致
    git push --force "$GITEE_REMOTE" "$C:refs/heads/main"
    echo "✓ 代码已发布到 Gitee：https://gitee.com/chopper711/tokling"
    ;;
  site)
    [[ -d website ]] || { echo "✗ 没有 website/" >&2; exit 1; }
    T=$(mktemp -d)
    # 安装包放 GitHub Releases（scripts/publish.sh release），不进网站：单个文件太大，网站仓库也会越来越大
    rsync -a --exclude downloads/ website/ "$T/"
    touch "$T/.nojekyll"
    (cd "$T" && git init -q -b gh-pages && git add -A && git commit -q -m "网站" && git push -q --force "$REMOTE" gh-pages)
    rm -rf "$T"
    echo "✓ 网站已发布到 gh-pages（GitHub Pages 的来源要选 gh-pages 分支）"
    # 老地址：所有页面跳到新官网同一路径，latest.json 原样放一份
    L=$(mktemp -d)
    mkdir -p "$L/helper" && cp website/helper/latest.json "$L/helper/"
    REDIRECT='<!doctype html><meta charset="utf-8"><title>Tokling</title><meta name="robots" content="noindex"><script>location.replace("'"$NEW_SITE"'"+location.pathname.replace(/^\/tokenpet/,"")+location.search+location.hash)</script><p>Tokling 搬家了 / Moved: <a href="'"$NEW_SITE"'/">'"$NEW_SITE"'/</a></p>'
    for f in index.html 404.html privacy.html support.html; do echo "$REDIRECT" > "$L/$f"; done
    touch "$L/.nojekyll"
    (cd "$L" && git init -q -b gh-pages && git add -A && git commit -q -m "跳转到新官网" && git push -q --force "$LEGACY_REMOTE" gh-pages)
    rm -rf "$L"
    echo "✓ 老地址跳转已发布（chopper711/tokenpet 的 gh-pages）"
    ;;
  release)
    command -v gh >/dev/null || { echo "✗ 没装 gh：brew install gh，再 gh auth login" >&2; exit 1; }
    VERSION=$(sed -n 's/^  "version": "\(.*\)",/\1/p' helper/package.json)
    FILES=(website/downloads/*)
    [[ -e "${FILES[0]}" ]] || { echo "✗ website/downloads/ 里没有安装包" >&2; exit 1; }
    REPO=chopper711/tokling
    if gh release view "v$VERSION" --repo "$REPO" >/dev/null 2>&1; then
      gh release upload "v$VERSION" "${FILES[@]}" --repo "$REPO" --clobber
    else
      # 公开仓库 main 上还没有对应提交时，标签打在 main 最新的那个提交上
      gh release create "v$VERSION" "${FILES[@]}" --repo "$REPO" --target main --title "Tokling $VERSION" --notes "安装包 / Downloads：https://chopper711.github.io/tokling/#download"
    fi
    echo "✓ 安装包已传到 https://github.com/$REPO/releases/tag/v$VERSION"
    ;;
  *) sed -n '2,6p' "$0"; exit 1 ;;
esac
