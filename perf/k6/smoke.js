// Short performance guard for CI (section 5 of the homework): 30 seconds at a low rate.
// It catches big regressions (a lost index, an N+1), not small ones: CI runners are noisy.
//
//   k6 run -e BASE_URL=http://localhost:8082/api/v1 -e PATH_TEMPLATE='/accounts/{id}/entries?limit=100' \
//          -e IDS=data/ids-ci.txt -e P95_MS=600 k6/smoke.js
import http from 'k6/http';
import { check } from 'k6';
import { SharedArray } from 'k6/data';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080/api/v1';
const PATH_TEMPLATE = __ENV.PATH_TEMPLATE || '/health';
const P95_MS = Number(__ENV.P95_MS || 500);
const ids = new SharedArray('ids', () =>
  open(`../${__ENV.IDS || 'data/ids-ci.txt'}`).split(/\r?\n/).map((s) => s.trim()).filter(Boolean));

export const options = {
  scenarios: {
    smoke: { executor: 'constant-arrival-rate', rate: Number(__ENV.RATE || 5), timeUnit: '1s',
             duration: __ENV.DURATION || '30s', preAllocatedVUs: 5, maxVUs: 50 },
  },
  thresholds: {
    http_req_duration: [`p(95)<${P95_MS}`],
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
  },
};

export default function () {
  const id = ids[Math.floor(Math.random() * ids.length)];
  const res = http.get(BASE_URL + PATH_TEMPLATE.replace('{id}', id), { tags: { name: `GET ${PATH_TEMPLATE}` } });
  check(res, { 'status is 200': (r) => r.status === 200 });
}
