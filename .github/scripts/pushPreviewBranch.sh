#!/usr/bin/env bash
# 画面差分のプレビュー用の孤立ブランチ（$PREVIEW_BRANCH）の 1 つのフォルダを置き換えて push する
#
# 使い方: pushPreviewBranch.sh <フォルダ名> <置き換える内容のフォルダ（空文字列ならフォルダを削除）> <コミットのメッセージ>
#
# - 他の PR と同時に push すると失敗するため，最新の状態を取り込み直して数回やり直す
# - push したコミットの ID を $GITHUB_OUTPUT の sha に書き出す（内容が変わらない場合は現在のコミットの ID）
# - 必要な環境変数: PREVIEW_BRANCH, GH_TOKEN, GITHUB_REPOSITORY, RUNNER_TEMP
set -euo pipefail

target="$1"
source_dir="$2"
message="$3"
branch_dir="$RUNNER_TEMP/preview-branch-$$"

git init -q "$branch_dir"
cd "$branch_dir"
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git remote add origin "https://x-access-token:${GH_TOKEN}@github.com/${GITHUB_REPOSITORY}.git"

output_sha() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "sha=$1" >> "$GITHUB_OUTPUT"; fi
}

for i in 1 2 3; do
  # ブランチの有無を確かめる（2 = 存在しない。通信エラーなどそれ以外の失敗では失敗させる）
  exists=0
  git ls-remote --exit-code --heads origin "$PREVIEW_BRANCH" > /dev/null || exists=$?
  if [ "$exists" -eq 0 ]; then
    git fetch -q --depth 1 origin "$PREVIEW_BRANCH"
    git checkout -q -B "$PREVIEW_BRANCH" FETCH_HEAD
  elif [ "$exists" -eq 2 ]; then
    if [ -z "$source_dir" ]; then exit 0; fi
    # 初回のみ，履歴を共有しない専用のブランチを作る（やり直しのたびに別名のローカルブランチで作り直す）
    git checkout -q --orphan "init-$i"
    git rm -q -r --cached . > /dev/null 2>&1 || true
  else
    exit "$exists"
  fi

  rm -rf "$target"
  if [ -n "$source_dir" ] && [ -n "$(find "$source_dir" -type f 2>/dev/null)" ]; then
    mkdir -p "$target"
    cp -R "$source_dir"/. "$target/"
  fi
  git add -A
  if git diff --cached --quiet; then
    # 前回と同じ内容のため push しない（画像は現在のコミットから参照する）
    output_sha "$(git rev-parse -q --verify HEAD || true)"
    exit 0
  fi
  git commit -q -m "$message"
  if git push -q origin "HEAD:$PREVIEW_BRANCH"; then
    output_sha "$(git rev-parse HEAD)"
    exit 0
  fi
  git reset -q --hard
  sleep $((i * 5))
done
exit 1
