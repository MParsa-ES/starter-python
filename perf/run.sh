#!/usr/bin/env bash
set -euo pipefail
export MSYS_NO_PATHCONV=1

script=${1:?usage: bash perf/run.sh <script> [N] -e KEY=VALUE ...}
shift
runs=1
if [[ ${1:-} =~ ^[0-9]+$ ]]; then runs=$1; shift; fi
cool_down="${COOL_DOWN:-10}"

mkdir -p perf/results
k6_user="$(id -u):$(id -g)"
lines=()
for ((i = 1; i <= runs; i++)); do
  echo "=== run $i of $runs: $script"
  extra_env=()
  if [[ -n "${AUTH_USER:-}" && -n "${AUTH_PASS:-}" ]]; then
    auth_url="${AUTH_URL:-http://localhost:8084/api/v1/auth/token/}"
    fresh_token=$(curl -fsS -X POST "$auth_url" \
      -H "Content-Type: application/json" \
      -d "{\"username\":\"${AUTH_USER}\",\"password\":\"${AUTH_PASS}\"}" \
      | python3 -c "import sys, json; print(json.load(sys.stdin)['access'])")
    extra_env=(-e "TOKEN=${fresh_token}")
  fi
  out=$(docker compose run --rm --user "$k6_user" k6 run --quiet "$@" "${extra_env[@]}" "$script" 2>&1) || true
  echo "$out" | grep -v '^  RESULT' | grep -vE '^time=.*level=(info|warning)' || true
  line=$(echo "$out" | grep '^  RESULT' | sed 's/^  RESULT //') || true
  [[ -n $line ]] && lines+=("$line")
  if ((i < runs)); then sleep "$cool_down"; fi
done

if ((${#lines[@]} > 1)); then
  echo "=== median of ${#lines[@]} runs"
  for key in p50_ms p95_ms p99_ms throughput_rps med_s; do
    vals=$(printf '%s\n' "${lines[@]}" | grep -o "\"$key\":[0-9.]*" | cut -d: -f2 | sort -n) || true
    [[ -z $vals ]] && continue
    n=$(echo "$vals" | wc -l)
    echo "  $key: $(echo "$vals" | sed -n "$(((n + 1) / 2))p")   (all: $(echo $vals))"
  done
fi
