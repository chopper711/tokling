#!/bin/bash
# 发布到公开仓库 github.com/chopper711/tokenpet
#   scripts/publish.sh code "说明"   把当前 HEAD 的代码作为一个新提交推到公开仓库的 main（不带本地提交历史）
#   scripts/publish.sh site          把 website/（连同 website/downloads/ 里的安装包）推到 gh-pages，GitHub Pages 从这里出网站
# 公开提交的作者用 GitHub 的 noreply 邮箱，不暴露个人邮箱
set -euo pipefail
cd "$(dirname "$0")/.."
REMOTE=git@github.com:chopper711/tokenpet.git
export GIT_AUTHOR_NAME=Chopper711 GIT_AUTHOR_EMAIL=chopper711@users.noreply.github.com
export GIT_COMMITTER_NAME=$GIT_AUTHOR_NAME GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL

case "${1:-}" in
  code)
    MSG=${2:-"更新"}
    [[ -z "$(git status --porcelain)" ]] || { echo "✗ 工作区有没提交的改动，先提交" >&2; exit 1; }
    git fetch -q "$REMOTE" main:refs/remotes/public/main 2>/dev/null || true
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
    echo "✓ 代码已发布：$C"
    ;;
  site)
    [[ -d website ]] || { echo "✗ 没有 website/" >&2; exit 1; }
    T=$(mktemp -d)
    cp -R website/. "$T/"
    touch "$T/.nojekyll"
    (cd "$T" && git init -q -b gh-pages && git add -A && git commit -q -m "网站" && git push -q --force "$REMOTE" gh-pages)
    rm -rf "$T"
    echo "✓ 网站已发布到 gh-pages（GitHub Pages 的来源要选 gh-pages 分支）"
    ;;
  *) sed -n '2,5p' "$0"; exit 1 ;;
esac
