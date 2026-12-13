#!/usr/bin/env bash
# Send N concurrent requests split across two S4-RSK instances (ports 8084 and 9084).
# Uses valid UUIDv4 values for Idempotency-Key as required by S4-RSK.
set -euo pipefail

n=20; method=POST; ports=8084,9084; base=http://localhost; keymode=unique; path=""; body=""
headers=()
while getopts "u:d:n:X:p:b:k:H:" opt; do
  case $opt in
    u) path=$OPTARG ;;
    d) body=$OPTARG ;;
    n) n=$OPTARG ;;
    X) method=$OPTARG ;;
    p) ports=$OPTARG ;;
    b) base=$OPTARG ;;
    k) keymode=$OPTARG ;;
    H) headers+=(-H "$OPTARG") ;;
    *) echo "Usage: $0 -u PATH [-d body.json] [-n 20] [-p 8084,9084] [-k unique|same|none] [-H Header]"; exit 2 ;;
  esac
done
[ -n "$path" ] || { echo "missing -u PATH"; exit 2; }
[ -z "$body" ] || [ -f "$body" ] || { echo "body file not found: $body"; exit 2; }
case $keymode in unique|same|none) ;; *) echo "-k must be unique, same or none"; exit 2 ;; esac

new_uuid() {
  if [ -r /proc/sys/kernel/random/uuid ]; then
    cat /proc/sys/kernel/random/uuid
  else
    python3 -c 'import uuid; print(uuid.uuid4())'
  fi
}

IFS=, read -r -a port_list <<< "$ports"
run=$(date +%Y%m%d-%H%M%S)
out="fire-results/$run"
mkdir -p "$out"
go="$out/.go"
shared_key=$(new_uuid)

one() {
  local i=$1 port=${port_list[$(( $1 % ${#port_list[@]} ))]}
  local args=(-s -o "$out/$i.json" -w "%{http_code}" -X "$method" "$base:$port$path"
              -H "Content-Type: application/json" -H "X-Correlation-ID: fire-$run-$i")
  case $keymode in
    unique) args+=(-H "Idempotency-Key: $(new_uuid)") ;;
    same)   args+=(-H "Idempotency-Key: $shared_key") ;;
  esac
  if [ -n "$body" ]; then
    sed -e "s/{i}/$i/g" -e "s/{run}/$run/g" "$body" > "$out/$i.body"
    args+=(--data-binary "@$out/$i.body")
  fi
  while [ ! -e "$go" ]; do sleep 0.01; done
  local code
  code=$(curl "${args[@]}" "${headers[@]}" || echo 000)
  echo "$port $code" > "$out/$i.status"
}

for ((i = 1; i <= n; i++)); do one "$i" & done
sleep 1
touch "$go"
wait

echo "$method $path  x$n  ports=$ports  key=$keymode   (responses in $out/)"
echo "per port:"
cat "$out"/*.status | sort | uniq -c | sed 's/^/  /'
echo "total:"
cut -d' ' -f2 "$out"/*.status | sort | uniq -c | sed 's/^/  /'
echo "000 means the request did not reach the service (wrong port, service down)."