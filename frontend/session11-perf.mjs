// Run from frontend with Node 22.12+ and Chrome installed.
import { build, preview } from 'vite';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, writeFileSync, readdirSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = promisify(execFile);
const base = execFileSync('git', ['show', '8fbc0b9:frontend/src/App.tsx'], {encoding:'utf8'});
if (!readFileSync('src/App.tsx','utf8').includes('lazy(')) throw Error('Apply patch 01 first');
const api = 'http://localhost:8084';
const origin = 'http://localhost:5173';
process.env.VITE_API_BASE_URL = api;
const bundleOnly = process.argv.includes('--bundle-only');
const out = '../docs/perf/frontend';
const results = [];

async function checkApi() {
  for (const probe of ['health','ready']) {
    const res = await fetch(`${api}/${probe}`, {headers:{Origin:origin},signal:AbortSignal.timeout(5000)});
    const data = await res.json();
    if (!res.ok || ![origin,'*'].includes(res.headers.get('access-control-allow-origin')) ||
        typeof data.service !== 'string' || (probe === 'health' ? data.status !== 'UP' :
        data.status !== 'READY' || data.database !== 'CONNECTED')) throw Error(`Check ${probe}, database and CORS for ${origin}`);
  }
}

async function measure(dir) {
  const server = await preview({build:{outDir:dir},preview:{host:'localhost',port:5173,strictPort:true,open:false}});
  try {
    const args = ['--yes','lighthouse@12.8.2',`${origin}/health`,'--only-categories=performance',
      '--form-factor=mobile','--chrome-flags=--headless','--quiet','--output=json','--output-path=stdout'];
    let report;
    for (let i=1;i<=2;i++) {
      console.log(`Mobile Lighthouse ${i}/2`);
      const win = process.platform === 'win32';
      const {stdout} = await run(win?'cmd.exe':'npx',win?['/d','/c','npx',...args]:args,{maxBuffer:64*1024*1024});
      report = JSON.parse(stdout);
      if (report.runtimeError) throw Error(report.runtimeError.message);
    }
    const a = report.audits;
    const values = [report.categories.performance.score,a['largest-contentful-paint'].numericValue,
      a['total-blocking-time'].numericValue,a['cumulative-layout-shift'].numericValue];
    if (!values.every(Number.isFinite)) throw Error('Incomplete audit');
    const rows = a['network-requests'].details.items.filter(r=>r.url.startsWith(origin+'/') || r.url.startsWith(api+'/'))
      .map(r=>({name:new URL(r.url).pathname.split('/').pop(),api:r.url.startsWith(api+'/') || r.url.startsWith(origin+'/api/probes/'),status:r.statusCode,
        start:r.rendererStartTime ?? r.networkRequestTime ?? r.startTime,end:r.networkEndTime ?? r.endTime}));
    for (const p of ['health','ready']) {
      if (!rows.some(r=>r.api && r.name===p && r.status===200)) throw Error(`Missing successful ${p} request`);
    }
    if (rows.some(r=>!Number.isFinite(r.start)||!Number.isFinite(r.end)||r.end<r.start)) throw Error('Unsupported network timing format');
    const [score,lcp,tbt,cls] = values;
    return {rows,version:report.lighthouseVersion,date:report.fetchTime,metrics:`${Math.round(score*100)} | ${lcp.toFixed(0)} | ${tbt.toFixed(0)} | ${cls.toFixed(4)}`};
  } finally { await new Promise(resolve=>server.httpServer.close(resolve)); }
}

function waterfall(rows,scale) {
  const body = rows.map((r,i)=>{
    const y=44+i*26;
    const name=(r.api?'API ':'')+r.name.replace(/[^a-zA-Z0-9_.-]/g,'');
    return `<text x="8" y="${y}">${name} (${r.status})</text><rect x="${335+r.start*scale}" y="${y-12}" width="${Math.max(1,(r.end-r.start)*scale)}" height="12" fill="${r.api?'#00796b':'#3157b4'}"/><text x="860" y="${y}">${r.start.toFixed(1)} - ${r.end.toFixed(1)}</text>`;
  }).join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1050" height="${60+26*rows.length}" font-family="monospace" font-size="13"><rect width="100%" height="100%" fill="white"/><text x="8" y="18">Resource (HTTP)</text><text x="335" y="18">Navigation start</text><text x="860" y="18">Start - End (ms)</text>${body}</svg>\n`;
}

for (const label of ['before','after']) {
  const dir = mkdtempSync(join(tmpdir(),'s11-'));
  try {
    // Only App.tsx changed in production code. Replace it in memory, never on disk.
    const plugins = label==='before' ? [{name:'baseline-app',enforce:'pre',load(id){
      if (id.replaceAll('\\','/').endsWith('/src/App.tsx')) return base;
    }}] : [];
    await build({plugins,build:{outDir:dir,emptyOutDir:true}});
    const assets=join(dir,'assets');
    const sizes=readdirSync(assets).filter(n=>/^index-.*\.js$/.test(n)).map(n=>readFileSync(join(assets,n))).sort((a,b)=>b.length-a.length);
    const gzip=(gzipSync(sizes[0]).length/1000).toFixed(2);
    console.log(label,gzip,'kB gzip');
    if (!bundleOnly) {
      await checkApi();
      results.push({label,gzip,...await measure(dir)});
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
if (!bundleOnly) {
  const scale=510/Math.max(1,...results.flatMap(r=>r.rows.map(row=>row.end)));
  mkdirSync(out,{recursive:true});
  let md='# Mobile results: /health\n\nProduction preview, localhost:5173; API localhost:8084. Second of two navigation runs per variant.\n\nVariant | Entry gzip kB | Performance | LCP ms | TBT ms | CLS\n---|---:|---:|---:|---:|---:\n';
  for (const r of results) md+=`${r.label} | ${r.gzip} | ${r.metrics}\n`;
  for (const r of results) {
    writeFileSync(`${out}/${r.label}.svg`,waterfall(r.rows,scale));
    md+=`\n## ${r.label} — Lighthouse ${r.version}, ${r.date}\n\n![Network waterfall](./${r.label}.svg)\n`;
  }
  writeFileSync(`${out}/results.md`,md+'\nWaterfalls plotted from Lighthouse network records on a shared scale, not DevTools screenshots. Timings are observed, not simulated metric estimates.\n');
  console.log(md);
}
