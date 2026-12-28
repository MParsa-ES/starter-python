// Load test for a POST endpoint (S3 POST /transfers, S4 POST /assessments).
//
//   bash perf/run.sh k6/post.js 3 -e NAME=baseline -e BASE_URL=http://payment:8083/api/v1 \
//        -e PATH_TEMPLATE=/transfers -e BODY=data/transfer-body.json -e IDS=data/ids.txt -e RATE=20 -e P95_MS=800
//
// The BODY file is a JSON template. These placeholders are replaced in every request:
//   {id}    a random line of the IDS file (for example a source account)
//   {id2}   another random line of the IDS file (for example a destination account)
//   {uuid}  a new random UUID (for example transfer_id)
//   {n}     a random integer between 1 and 1000 (for example an amount multiplier)
// Every request gets its own Idempotency-Key, so nothing is answered from the idempotency table.
import http from 'k6/http';
import { check } from 'k6';
import { SharedArray } from 'k6/data';
import { loadOptions, loadSummary } from './lib/common.js';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080/api/v1';
const PATH_TEMPLATE = __ENV.PATH_TEMPLATE || '/transfers';
const TOKEN = __ENV.TOKEN || '';
const SERVICE_KEY = __ENV.SERVICE_KEY || '';
const OK = (__ENV.OK_STATUS || '200,201,202').split(',').map(Number);
const body = open(`../${__ENV.BODY || 'data/body.json'}`);
const ids = new SharedArray('ids', () =>
  open(`../${__ENV.IDS || 'data/ids.txt'}`).split(/\r?\n/).map((s) => s.trim()).filter(Boolean));

function uuid() {
  const h = '0123456789abcdef';
  let s = '';
  for (let i = 0; i < 32; i++) s += h[Math.floor(Math.random() * 16)];
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-4${s.slice(13, 16)}-8${s.slice(17, 20)}-${s.slice(20)}`;
}
const pick = () => ids[Math.floor(Math.random() * ids.length)];

export const options = loadOptions();

export default function () {
  const payload = body
    .replaceAll('{id}', pick())
    .replaceAll('{id2}', pick())
    .replaceAll('{uuid}', uuid())
    .replaceAll('{n}', String(1 + Math.floor(Math.random() * 1000)));
  const headers = {
    'Content-Type': 'application/json',
    'Idempotency-Key': uuid(),
    'X-Correlation-ID': `k6-${__VU}-${__ITER}`,
  };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  if (SERVICE_KEY) headers['X-Service-Key'] = SERVICE_KEY;
  const res = http.post(BASE_URL + PATH_TEMPLATE, payload, { headers, tags: { name: `POST ${PATH_TEMPLATE}` } });
  check(res, { 'status is 2xx as expected': (r) => OK.includes(r.status) });
}

export function handleSummary(data) {
  return loadSummary(data);
}
