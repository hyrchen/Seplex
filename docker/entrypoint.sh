#!/bin/sh
set -eu

# 确保挂载卷归属 node 用户；随后降权运行，避免业务进程以 root 运行
if [ "$(id -u)" = "0" ]; then
  # 仅管理专用卷，不对外部传入的任意路径递归改权。
  if [ "$(stat -c %u /data)" != "$(id -u node)" ]; then
    chown -Rh node:node /data
  fi
  exec setpriv --reuid=node --regid=node --clear-groups "$@"
fi

exec "$@"
