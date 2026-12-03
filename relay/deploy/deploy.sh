#!/usr/bin/env bash
# 把中转部署到服务器：传代码 → 装 systemd 服务和 Caddy 配置 → 重启 → 查健康。
# 服务器地址、登录方式、域名都在仓库根目录的 relay.local.json（不进代码仓库，格式见 relay.local.example.json）。
# 用法：relay/deploy/deploy.sh
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"
CONF="$DIR/../relay.local.json"
[[ -f "$CONF" ]] || { echo "✗ 没有 relay.local.json：照 relay.local.example.json 在仓库根目录建一个" >&2; exit 1; }
read_conf() { bun -e "const c = require(process.argv[1]); process.stdout.write(String(c[process.argv[2]] ?? ''))" "$CONF" "$1"; }
HOST=$(read_conf ssh)
KEY=$(read_conf sshKey)
DOMAIN=$(read_conf domain)
KEY="${KEY/#\~/$HOME}"
[[ -n "$HOST" && -n "$KEY" && -n "$DOMAIN" ]] || { echo "✗ relay.local.json 里 ssh、sshKey、domain 都要填" >&2; exit 1; }
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "✗ domain 格式不对：$DOMAIN" >&2; exit 1; }
SSH=(ssh -i "$KEY" -o ConnectTimeout=15 "$HOST")

COPYFILE_DISABLE=1 tar --no-xattrs -C "$DIR" -czf - package.json src deploy | "${SSH[@]}" "set -e
sudo mkdir -p /opt/tokling/relay /opt/tokling/data
sudo rm -rf /opt/tokling/relay/src
sudo tar -C /opt/tokling/relay -xzf -
sudo chown -R tokling:tokling /opt/tokling/relay /opt/tokling/data
sudo chmod 700 /opt/tokling/data
sudo cp /opt/tokling/relay/deploy/tokling-relay.service /etc/systemd/system/
sudo sed 's/__RELAY_DOMAIN__/$DOMAIN/' /opt/tokling/relay/deploy/Caddyfile | sudo tee /etc/caddy/Caddyfile >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable --now tokling-relay >/dev/null 2>&1
sudo systemctl restart tokling-relay
sudo caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1 || { echo 'Caddy 配置不对'; exit 1; }
sudo systemctl reload caddy
sleep 1
curl -fsS http://127.0.0.1:8787/healthz && echo
systemctl is-active tokling-relay"
