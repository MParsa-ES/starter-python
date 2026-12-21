// Shared parts of the session-11 k6 scripts: scenarios, thresholds and a short summary.
// Nothing to change here; every script is configured with -e KEY=VALUE (see README.md of the pack).

export function seconds(s) {
  const m = String(s).match(/^(\d+)(ms|s|m|h)$/);
  if (!m) throw new Error(`bad duration: ${s}`);
  return Number(m[1]) * { ms: 0.001, s: 1, m: 60, h: 3600 }[m[2]];
}

export const RATE = Number(__ENV.RATE || 10);          // requests per second, from your NFR
export const P95_MS = Number(__ENV.P95_MS || 200);     // threshold, from your NFR
export const WARMUP = __ENV.WARMUP || '30s';           // not measured
export const DURATION = __ENV.DURATION || '3m';        // measured
export const NAME = __ENV.NAME || 'run';               // used in the result file name

// Open model: RATE new requests start every second, however slow the service is.
export function loadOptions() {
  return {
    scenarios: {
      warmup: {
        executor: 'constant-arrival-rate', rate: Math.max(1, Math.ceil(RATE / 4)), timeUnit: '1s',
        duration: WARMUP, preAllocatedVUs: 10, maxVUs: 100, tags: { phase: 'warmup' },
      },
      load: {
        executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: DURATION,
        startTime: WARMUP, preAllocatedVUs: Math.max(10, RATE), maxVUs: Math.max(100, RATE * 10),
        tags: { phase: 'load' },
      },
    },
    thresholds: {
      'http_req_duration{phase:load}': [`p(95)<${P95_MS}`],
      'http_req_failed{phase:load}': ['rate<0.01'],
      'http_reqs{phase:load}': ['count>=0'],          // only so that the summary can read it
      dropped_iterations: ['count<=' + Math.ceil(RATE * seconds(DURATION) * 0.01)],
    },
    summaryTrendStats: ['avg', 'p(50)', 'p(95)', 'p(99)', 'max'],
  };
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function allThresholdsOk(metrics) {
  return Object.values(metrics).every((m) => !m.thresholds || Object.values(m.thresholds).every((t) => t.ok));
}

// Prints one table and writes the same numbers to results/<NAME>-<time>.json.
export function loadSummary(data) {
  const m = data.metrics;
  const v = (k) => (m[k] ? m[k].values : {});
  const d = v('http_req_duration{phase:load}');
  const loadSecs = seconds(DURATION);
  const row = {
    name: NAME,
    time: new Date().toISOString(),
    offered_rps: RATE,
    duration_s: loadSecs,
    p50_ms: +(d['p(50)'] || 0).toFixed(1),
    p95_ms: +(d['p(95)'] || 0).toFixed(1),
    p99_ms: +(d['p(99)'] || 0).toFixed(1),
    max_ms: +(d.max || 0).toFixed(1),
    throughput_rps: +((v('http_reqs{phase:load}').count || 0) / loadSecs).toFixed(1),
    error_rate: +(v('http_req_failed{phase:load}').rate || 0).toFixed(4),
    dropped_iterations: v('dropped_iterations').count || 0,
    nfr_p95_ms: P95_MS,
    thresholds_ok: allThresholdsOk(m),
  };
  // p95 alone is not enough: failed requests are fast, and dropped requests were never measured.
  row.nfr_met = row.p95_ms < P95_MS && row.error_rate < 0.01 &&
                row.dropped_iterations <= Math.ceil(RATE * loadSecs * 0.01);
  const text = [
    '',
    `  ${NAME}: offered ${row.offered_rps} req/s for ${loadSecs}s (after ${WARMUP} warm-up)`,
    '  ---------------------------------------------------------------',
    `  p50 ${row.p50_ms} ms   p95 ${row.p95_ms} ms   p99 ${row.p99_ms} ms   max ${row.max_ms} ms`,
    `  throughput ${row.throughput_rps} req/s   errors ${(row.error_rate * 100).toFixed(2)}%   dropped ${row.dropped_iterations}`,
    `  NFR p95 < ${P95_MS} ms at ${RATE} req/s: ${row.nfr_met ? 'MET' : 'NOT MET'}` +
      (row.error_rate >= 0.01 ? '   (too many errors: fix them first)' : '') +
      (row.dropped_iterations > Math.ceil(RATE * loadSecs * 0.01) ? '   (k6 dropped requests: see README)' : ''),
    `  RESULT ${JSON.stringify(row)}`,
    '',
  ].join('\n');
  return { stdout: text, [`results/${NAME}-${stamp()}.json`]: JSON.stringify(row, null, 2) };
}
