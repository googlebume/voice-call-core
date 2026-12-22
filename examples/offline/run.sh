#!/usr/bin/env bash
# Runs the whole core on this machine without AI keys: Postgres and LiveKit in Docker, the server
# and the agent from the sources. Removes everything it started. Needs docker, go, bun and node.
#   run.sh        a talk in a browser room
#   run.sh phone  phone calls in both directions through LiveKit SIP
set -euo pipefail
cd "$(dirname "$0")"
mode=${1:-check}
work=$(mktemp -d)
pids=()
cleanup() {
  code=$?
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  if [ "$code" -ne 0 ]; then
    echo "--- server"; tail -n 40 "$work/server.log" 2>/dev/null || true
    echo "--- agent"; tail -n 60 "$work/agent.log" 2>/dev/null || true
    [ "$mode" = phone ] && { echo "--- sip"; docker logs --tail 40 vcc-offline-sip 2>&1 || true; }
  fi
  docker rm -f vcc-offline-pg vcc-offline-livekit vcc-offline-sip vcc-offline-redis >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

random() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
export LIVEKIT_API_KEY=offline LIVEKIT_API_SECRET=$(random) SIP_PORT=15060
redis=()
if [ "$mode" = phone ]; then
  # LiveKit and its SIP service talk to each other through Redis.
  docker run -d --rm --name vcc-offline-redis -p 127.0.0.1:56379:6379 redis:7-alpine >/dev/null
  redis=(--redis-host 127.0.0.1:56379)
fi
docker run -d --rm --name vcc-offline-pg -e POSTGRES_PASSWORD=offline -p 127.0.0.1:55440:5432 postgres:17-alpine >/dev/null
docker run -d --rm --name vcc-offline-livekit --network host -e "LIVEKIT_KEYS=$LIVEKIT_API_KEY: $LIVEKIT_API_SECRET" livekit/livekit-server:latest \
  --dev --bind 127.0.0.1 --node-ip 127.0.0.1 "${redis[@]}" >/dev/null
if [ "$mode" = phone ]; then
  docker run -d --name vcc-offline-sip --network host -e "SIP_CONFIG_BODY=
api_key: $LIVEKIT_API_KEY
api_secret: $LIVEKIT_API_SECRET
ws_url: ws://127.0.0.1:7880
redis: {address: 127.0.0.1:56379}
sip_port: $SIP_PORT
listen_ip: 127.0.0.1
rtp_port: 20000-20100
use_external_ip: false
logging: {level: info}" livekit/sip:latest >/dev/null
fi

export LIVEKIT_URL=ws://127.0.0.1:7880 LIVEKIT_AGENT_NAME=offline-agent
export DATABASE_URL='postgres://postgres:offline@127.0.0.1:55440/postgres?sslmode=disable'
export VOICE_CORE_ADDR=127.0.0.1:18080 VOICE_CORE_URL=http://127.0.0.1:18080
export VOICE_CORE_INTERNAL_TOKEN=$(random) VOICE_CORE_CLIENT_SECRET=$(random) HOST_API_KEY=$(random)
export VOICE_CORE_API_KEYS="$HOST_API_KEY=*" VOICE_CORE_ABSENCE_GRACE=3s VOICE_CORE_RATE_API=100000
export VOICE_CORE_SECRET_KEY=$(head -c 32 /dev/urandom | base64)

(cd ../../server && go build -o "$work/voicecored" ./cmd/voicecored)
bun run --cwd ../../packages/agent build >/dev/null
for _ in $(seq 60); do docker exec vcc-offline-pg pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 0.5; done
"$work/voicecored" >"$work/server.log" 2>&1 & pids+=($!)
for _ in $(seq 60); do curl -fsS "$VOICE_CORE_URL/readyz" >/dev/null 2>&1 && break; sleep 0.25; done
npx tsx agent.ts start >"$work/agent.log" 2>&1 & pids+=($!)
for _ in $(seq 120); do grep -q 'registered worker' "$work/agent.log" && break; sleep 0.25; done
# LiveKit's client library logs every stream nobody reads.
timeout 120 npx tsx "$mode.ts" | { grep -v '"name":"lk-rtc"' || true; }
