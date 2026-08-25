export const OPS_DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Medexa Operations</title>
  <style>
    :root{color-scheme:dark;--bg:#07111f;--panel:#0d1b2d;--line:#20334b;--muted:#8da2bd;--text:#e8f0fa;--cyan:#39d0d8;--green:#4ade80;--amber:#fbbf24;--red:#fb7185}
    *{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 10% 0,#12304a 0,transparent 34%),var(--bg);color:var(--text);font:14px Inter,Segoe UI,sans-serif}
    main{max-width:1440px;margin:auto;padding:28px}.top{display:flex;justify-content:space-between;gap:20px;align-items:center;margin-bottom:24px}
    h1{margin:0;font-size:25px;letter-spacing:-.5px}.brand{display:flex;gap:12px;align-items:center}.logo{width:38px;height:38px;border-radius:11px;background:linear-gradient(135deg,var(--cyan),#3478f6);display:grid;place-items:center;font-weight:800}
    .status{display:flex;gap:8px;align-items:center;color:var(--muted)}.dot{width:9px;height:9px;border-radius:50%;background:var(--green);box-shadow:0 0 15px var(--green)}
    .cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-bottom:18px}.card,.panel{background:linear-gradient(180deg,rgba(18,38,61,.94),rgba(9,24,42,.96));border:1px solid var(--line);border-radius:14px;box-shadow:0 18px 45px rgba(0,0,0,.18)}
    .card{padding:17px}.label{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.8px}.value{font-size:25px;font-weight:750;margin-top:8px}.unit{font-size:12px;color:var(--muted);font-weight:400}
    .layout{display:grid;grid-template-columns:1fr 1.65fr;gap:18px}.panel{padding:18px;min-width:0}.panel h2{font-size:15px;margin:0}.panel-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:15px}
    button,select{background:#132842;color:var(--text);border:1px solid #2a4564;border-radius:8px;padding:7px 10px}.metrics{display:grid;grid-template-columns:1fr 1fr;gap:10px}.metric{padding:13px;border-radius:10px;background:#0a1728;border:1px solid #1b3049}.metric strong{display:block;font-size:18px;margin-top:5px}
    .logs{height:490px;overflow:auto;border-radius:10px;background:#050d18;border:1px solid #182a40}.row{padding:10px 12px;border-bottom:1px solid #142339;font:12px ui-monospace,SFMono-Regular,Consolas,monospace}.meta{display:flex;gap:10px;color:var(--muted);margin-bottom:5px}.level{font-weight:800}.ERROR{color:var(--red)}.WARN{color:var(--amber)}.INFO,.LOG{color:var(--cyan)}.message{white-space:pre-wrap;word-break:break-word;color:#c9d7e8}
    .empty{padding:50px;text-align:center;color:var(--muted)}.error{color:var(--red)}@media(max-width:900px){.cards{grid-template-columns:1fr 1fr}.layout{grid-template-columns:1fr}}@media(max-width:520px){main{padding:16px}.cards{grid-template-columns:1fr}.top{align-items:flex-start;flex-direction:column}}
  </style>
</head>
<body><main>
  <div class="top"><div class="brand"><div class="logo">M</div><div><h1>Medexa Operations</h1><div class="status"><span class="dot"></span><span id="updated">Connecting to CloudWatch…</span></div></div></div><button id="refresh">Refresh now</button></div>
  <section class="cards">
    <div class="card"><div class="label">API requests · 15m</div><div class="value" id="requests">—</div></div>
    <div class="card"><div class="label">API errors · 5xx</div><div class="value" id="errors">—</div></div>
    <div class="card"><div class="label">Average latency</div><div class="value" id="latency">— <span class="unit">ms</span></div></div>
    <div class="card"><div class="label">Aurora connections</div><div class="value" id="connections">—</div></div>
  </section>
  <section class="layout">
    <div class="panel"><div class="panel-head"><h2>Runtime signals</h2></div><div class="metrics">
      <div class="metric"><span class="label">ECS CPU used</span><strong id="cpu">—</strong></div>
      <div class="metric"><span class="label">ECS memory used</span><strong id="memory">—</strong></div>
      <div class="metric"><span class="label">Unhealthy targets</span><strong id="unhealthy">—</strong></div>
      <div class="metric"><span class="label">Aurora capacity</span><strong id="capacity">—</strong></div>
      <div class="metric"><span class="label">Client errors · 4xx</span><strong id="clientErrors">—</strong></div>
      <div class="metric"><span class="label">Refresh</span><strong>5 sec</strong></div>
    </div></div>
    <div class="panel"><div class="panel-head"><h2>Near-live application logs</h2><select id="window"><option value="15">15 minutes</option><option value="60">1 hour</option><option value="360">6 hours</option></select></div><div class="logs" id="logs"><div class="empty">Loading logs…</div></div></div>
  </section>
</main><script>
const fmt=(value,digits=1)=>value==null?'—':Number(value).toLocaleString(undefined,{maximumFractionDigits:digits});
async function load(){
  try{
    const minutes=document.getElementById('window').value;
    const [summary,logs]=await Promise.all([
      fetch('/api/v1/ops/summary').then(check).then(r=>r.json()),
      fetch('/api/v1/ops/logs?sinceMinutes='+minutes+'&limit=120').then(check).then(r=>r.json())
    ]);
    const m=summary.metrics;
    set('requests',fmt(m.apiRequests,0));set('errors',fmt(m.api5xx,0));set('latency',fmt(m.apiLatencyMs)+' ms');set('connections',fmt(m.auroraConnections));
    set('cpu',fmt(m.ecsCpuUnits)+' units');set('memory',fmt(m.ecsMemoryMb)+' MB');set('unhealthy',fmt(m.unhealthyTargets,0));set('capacity',fmt(m.auroraCapacity)+' ACU');set('clientErrors',fmt(m.api4xx,0));
    document.getElementById('updated').textContent='Live · updated '+new Date(summary.generatedAt).toLocaleTimeString();
    renderLogs(logs.events);
  }catch(error){document.getElementById('updated').innerHTML='<span class="error">'+escapeHtml(error.message)+'</span>'}
}
function check(response){if(!response.ok)throw new Error('Request failed: '+response.status);return response}
function set(id,value){document.getElementById(id).textContent=value}
function escapeHtml(value){const el=document.createElement('div');el.textContent=value??'';return el.innerHTML}
function renderLogs(events){const root=document.getElementById('logs');if(!events.length){root.innerHTML='<div class="empty">No log events in this window</div>';return}root.innerHTML=events.map(e=>'<div class="row"><div class="meta"><span class="level '+e.level+'">'+e.level+'</span><span>'+escapeHtml(e.timestamp?new Date(e.timestamp).toLocaleString():'')+'</span>'+(e.correlationId?'<span>'+escapeHtml(e.correlationId)+'</span>':'')+'</div><div class="message">'+escapeHtml(e.message)+'</div></div>').join('')}
document.getElementById('refresh').onclick=load;document.getElementById('window').onchange=load;load();setInterval(load,5000);
</script></body></html>`;
