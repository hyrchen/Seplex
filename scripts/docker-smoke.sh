#!/usr/bin/env bash
# Sepril Docker 冒烟测试脚本（POSIX Bash）
#
# 用法：
#   IMAGE=ghcr.io/hyrchen/sepril:latest bash scripts/docker-smoke.sh
#   bash scripts/docker-smoke.sh --image ghcr.io/hyrchen/sepril:latest --host-port 8443
#   bash scripts/docker-smoke.sh --build --host-port 18443
#
# 参数：
#   --image <name>       被测镜像（默认取环境变量 IMAGE，未设置则为 ghcr.io/hyrchen/sepril:latest）
#   --host-port <port>   宿主机 127.0.0.1 映射端口（默认 8443）
#   --build              本地构建临时镜像而非拉取远程镜像
#   --context <dir>      docker build 上下文（默认仓库根目录）
#   --dockerfile <path>  Dockerfile 路径（默认 docker/Dockerfile，相对于 context）
#
# 验证内容：
#   1. 容器健康运行、curl -k https://127.0.0.1:<port>/healthz 返回 200
#   2. 首次启动日志含 "Setup token:"
#   3. 管理员初始化成功后 /data/setup-token.txt 删除，重启不再打印 Setup token
#   4. /data 持久化（重启后可用原账号密码登录且 /api/auth/me 正常）
#   5. 退出时清理临时容器、临时卷、临时构建镜像与 Cookie 文件

set -euo pipefail

DEFAULT_IMAGE="ghcr.io/hyrchen/sepril:latest"
IMAGE_NAME="${IMAGE:-$DEFAULT_IMAGE}"
HOST_PORT="8443"
DO_BUILD=0
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_CONTEXT="$REPO_ROOT"
DOCKERFILE_REL="docker/Dockerfile"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --image|-Image)
      IMAGE_NAME="$2"; shift 2 ;;
    --host-port)
      HOST_PORT="$2"; shift 2 ;;
    --build)
      DO_BUILD=1; shift ;;
    --context)
      BUILD_CONTEXT="$2"; shift 2 ;;
    --dockerfile)
      DOCKERFILE_REL="$2"; shift 2 ;;
    --help|-h)
      sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *)
      echo "[SMOKE] 未知参数: $1" >&2
      exit 2 ;;
  esac
done

CONTAINER_NAME="sepril-smoke-$$"
VOLUME_NAME="sepril-smoke-data-$$"
COOKIE_FILE="${TMPDIR:-/tmp}/sepril-smoke-cookie-$$.txt"
IMAGE_BUILT_HERE=0

cleanup() {
  echo "[SMOKE] 清理临时容器、临时卷与 Cookie 文件"
  docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  docker volume rm -f "$VOLUME_NAME" >/dev/null 2>&1 || true
  rm -f "$COOKIE_FILE" 2>/dev/null || true
  if [[ "$IMAGE_BUILT_HERE" == "1" ]]; then
    docker rmi -f "$IMAGE_NAME" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

on_error() {
  local exit_code=$?
  echo "[SMOKE] Docker 冒烟测试失败（退出码 $exit_code）" >&2
  if docker ps -a --format '{{.Names}}' 2>/dev/null | grep -Fxq "$CONTAINER_NAME"; then
    echo "[容器日志尾部（已对 Setup token 打码）]" >&2
    docker logs --tail 100 "$CONTAINER_NAME" 2>&1 | sed -E 's/(Setup token:[[:space:]]*)[^[:space:]]+/\1***REDACTED***/g' >&2 || true
  fi
}
trap on_error ERR

log() {
  echo "[SMOKE] $*"
}

http_status_body() {
  # 输出: 最后一行是 HTTP 状态码，前面是响应体；通过 -k 忽略自签证书
  curl -k -sS --max-time 20 -w '\n%{http_code}' -H 'x-sepril-client: web' "$@"
}

wait_healthz() {
  local timeout="${1:-60}"
  local deadline=$(( $(date +%s) + timeout ))
  local last_err=""
  while (( $(date +%s) < deadline )); do
    local out code body
    if out="$(curl -k -sS --max-time 10 -w '\n%{http_code}' "https://127.0.0.1:${HOST_PORT}/healthz" 2>&1)"; then
      code="${out##*$'\n'}"
      body="${out%$'\n'*}"
      if [[ "$code" == "200" ]]; then
        log "https://127.0.0.1:${HOST_PORT}/healthz 返回 200: $body"
        return 0
      fi
      last_err="HTTP $code: $body"
    else
      last_err="$out"
    fi
    sleep 1
  done
  echo "[SMOKE] 等待 /healthz 超时（${timeout}s），最后错误: $last_err" >&2
  return 1
}

wait_container_healthy() {
  local timeout="${1:-90}"
  local deadline=$(( $(date +%s) + timeout ))
  while (( $(date +%s) < deadline )); do
    local st
    st="$(docker inspect --format '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' "$CONTAINER_NAME" 2>/dev/null || true)"
    local run_st="${st%%|*}"
    local health_st="${st#*|}"
    if [[ "$run_st" != "running" ]]; then
      echo "[SMOKE] 容器状态异常: $st" >&2
      return 1
    fi
    if [[ "$health_st" == "healthy" || "$health_st" == "no-healthcheck" ]]; then
      log "容器状态正常: $st"
      return 0
    fi
    sleep 1
  done
  echo "[SMOKE] 容器在 ${timeout}s 内未达到 healthy" >&2
  return 1
}

# 1. Docker 可用性
log "检查 Docker 服务可用性"
docker version --format '{{.Server.Version}}' >/dev/null

# 2. 准备镜像
if [[ "$DO_BUILD" == "1" ]]; then
  IMAGE_NAME="sepril-smoke-local:$$"
  IMAGE_BUILT_HERE=1
  log "本地构建镜像 $IMAGE_NAME"
  docker build -f "$BUILD_CONTEXT/$DOCKERFILE_REL" -t "$IMAGE_NAME" "$BUILD_CONTEXT"
else
  if ! docker pull "$IMAGE_NAME"; then
    if ! docker image inspect "$IMAGE_NAME" >/dev/null 2>&1; then
      echo "[SMOKE] 拉取镜像 $IMAGE_NAME 失败且本地无缓存镜像" >&2
      exit 1
    fi
    echo "[SMOKE] 警告：拉取失败，回退使用本地已有镜像" >&2
  fi
fi

# 3. 启动容器（仅绑定 127.0.0.1，挂载临时卷到 /data）
log "创建临时卷 $VOLUME_NAME 并启动容器 $CONTAINER_NAME（127.0.0.1:${HOST_PORT}:8443）"
docker volume create "$VOLUME_NAME" >/dev/null
docker run -d --name "$CONTAINER_NAME" -p "127.0.0.1:${HOST_PORT}:8443" -v "${VOLUME_NAME}:/data" "$IMAGE_NAME" >/dev/null

# 4. 健康检查与 HTTPS healthz
wait_container_healthy 90
wait_healthz 60

# 5. 读取日志中的 Setup token
LOGS_1="$(docker logs "$CONTAINER_NAME" 2>&1)"
TOKEN="$(printf '%s\n' "$LOGS_1" | sed -n -E 's/.*Setup token:[[:space:]]*([^[:space:]]+).*/\1/p' | head -n 1)"
if [[ -z "$TOKEN" ]]; then
  echo "[SMOKE] 首次启动日志中未找到 'Setup token:'" >&2
  exit 1
fi
log "已从容器日志获取 Setup token（不打印明文）"

# 6. 初始化管理员
SETUP_RES="$(http_status_body -X POST -H 'Content-Type: application/json' \
  --data-binary "{\"token\":\"${TOKEN}\",\"username\":\"smoke_admin\",\"password\":\"SmokeAdmin#2026Pass\"}" \
  "https://127.0.0.1:${HOST_PORT}/api/setup/admin")"
SETUP_CODE="${SETUP_RES##*$'\n'}"
SETUP_BODY="${SETUP_RES%$'\n'*}"
if [[ "$SETUP_CODE" != "201" ]]; then
  echo "[SMOKE] POST /api/setup/admin 期望 201，实际 $SETUP_CODE: $SETUP_BODY" >&2
  exit 1
fi
sleep 1
if docker exec "$CONTAINER_NAME" test -f /data/setup-token.txt; then
  echo "[SMOKE] 初始化成功后 /data/setup-token.txt 未删除" >&2
  exit 1
fi
log "管理员初始化成功，setup-token.txt 已删除"

# 7. 重启并验证不重复打印 token + /data 持久化
log "重启容器验证持久化与 token 生命周期"
docker restart "$CONTAINER_NAME" >/dev/null
BEFORE_COUNT="$(docker logs "$CONTAINER_NAME" 2>&1 | grep -c 'Setup token:' || true)"
wait_container_healthy 90
wait_healthz 60
AFTER_COUNT="$(docker logs "$CONTAINER_NAME" 2>&1 | grep -c 'Setup token:' || true)"

if [[ "$AFTER_COUNT" -gt "$BEFORE_COUNT" ]]; then
  echo "[SMOKE] 重启后再次打印了 Setup token（$BEFORE_COUNT -> $AFTER_COUNT）" >&2
  exit 1
fi

LOGIN_RES="$(http_status_body -c "$COOKIE_FILE" -X POST -H 'Content-Type: application/json' \
  --data-binary '{"username":"smoke_admin","password":"SmokeAdmin#2026Pass"}' \
  "https://127.0.0.1:${HOST_PORT}/api/auth/login")"
LOGIN_CODE="${LOGIN_RES##*$'\n'}"
if [[ "$LOGIN_CODE" != "200" ]]; then
  echo "[SMOKE] 重启后登录失败（HTTP $LOGIN_CODE）: ${LOGIN_RES%$'\n'*}" >&2
  exit 1
fi

ME_RES="$(curl -k -sS --max-time 20 -b "$COOKIE_FILE" -w '\n%{http_code}' "https://127.0.0.1:${HOST_PORT}/api/auth/me")"
ME_CODE="${ME_RES##*$'\n'}"
if [[ "$ME_CODE" != "200" || "$ME_RES" != *"smoke_admin"* ]]; then
  echo "[SMOKE] 重启后 /api/auth/me 未返回原管理员（HTTP $ME_CODE）: $ME_RES" >&2
  exit 1
fi

log "Docker 冒烟测试全部通过 ✔"
