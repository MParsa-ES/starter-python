// Load test for a GET endpoint (S1, S2, S5, and any list or detail endpoint).
//
//   bash perf/run.sh k6/get.js 3 -e NAME=baseline -e BASE_URL=http://ledger:8082/api/v1 \
//        -e PATH_TEMPLATE='/accounts/{id}/entries?limit=100' -e IDS=data/ids.txt -e RATE=20 -e P95_MS=200
//
// {id} is replaced by a random line of the IDS file, so the test does not hit one hot row.
import http from 'k6/http';
import { check } from 'k6';
import { SharedArray } from 'k6/data';
import { loadOptions, loadSummary } from './lib/common.js';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080/api/v1';
const PATH_TEMPLATE = __ENV.PATH_TEMPLATE || '/accounts/{id}';
const TOKEN = __ENV.TOKEN || '';
const ids = new SharedArray('ids', () =>
  open(`../${__ENV.IDS || 'data/ids.txt'}`).split(/\r?\n/).map((s) => s.trim()).filter(Boolean));

export const options = loadOptions();

export default function () {
  const id = ids[Math.floor(Math.random() * ids.length)];
  const headers = { 'X-Correlation-ID': `k6-${__VU}-${__ITER}` };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  const res = http.get(BASE_URL + PATH_TEMPLATE.replace('{id}', id), {
    headers,
    tags: { name: `GET ${PATH_TEMPLATE}` },     // one name for all ids
  });
  check(res, { 'status is 200': (r) => r.status === 200 });
}

export function handleSummary(data) {
  return loadSummary(data);
}
