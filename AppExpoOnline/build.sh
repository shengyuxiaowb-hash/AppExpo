#!/bin/bash
# 打包 Worker：同时更新本地预览（根目录）与部署目录
cd "$(dirname "$0")"
npx --yes esbuild src/worker.source.js --bundle --format=esm --platform=neutral --outfile=worker.js
npx --yes esbuild src/worker.source.js --bundle --format=esm --platform=neutral --outfile=deploy/worker.js
echo "worker.js 与 deploy/worker.js 已更新"
