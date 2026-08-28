export const OPS_DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>Medexa Operations</title>
  <style>
    :root{--teal:#0d9488;--teal-dark:#0f766e;--teal-soft:#e6fffb;--ink:#182230;--muted:#667085;--line:#e4e7ec;--surface:#fff;--canvas:#f7f9fc;--danger:#d92d20;--danger-soft:#fef3f2;--warning:#b54708;--warning-soft:#fffaeb;--success:#027a48;--success-soft:#ecfdf3;--info:#175cd3;--info-soft:#eff8ff;--shadow:0 18px 48px rgba(16,24,40,.14)}
    *{box-sizing:border-box}html,body{height:100%}body{margin:0;background:var(--canvas);color:var(--ink);font:14px/1.45 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
    button,input,select{font:inherit}button{cursor:pointer}.app{min-height:100%;display:grid;grid-template-columns:264px minmax(0,1fr)}
    .sidebar{position:fixed;inset:0 auto 0 0;width:264px;background:#fff;border-right:1px solid var(--line);display:flex;flex-direction:column;z-index:30;transition:width .2s ease}
    .brand{height:72px;display:flex;align-items:center;gap:11px;padding:0 20px;border-bottom:1px solid #f0f2f5}.brand-mark{width:36px;height:36px;border-radius:11px;background:linear-gradient(145deg,#16b8a6,var(--teal-dark));color:#fff;display:grid;place-items:center;font-weight:800;box-shadow:0 7px 16px rgba(13,148,136,.25)}.brand-copy strong{display:block;font-size:15px}.brand-copy span{font-size:12px;color:var(--muted)}
    .collapse{margin-left:auto;border:0;background:#f2f4f7;color:#475467;width:30px;height:30px;border-radius:8px}.nav{padding:18px 12px;display:grid;gap:5px}.nav button{border:0;background:transparent;color:#475467;border-radius:9px;padding:11px 12px;display:flex;align-items:center;gap:12px;text-align:left;font-weight:600}.nav button:hover{background:#f7faf9;color:var(--teal-dark)}.nav button.active{background:var(--teal-soft);color:var(--teal-dark)}.nav-icon{width:20px;text-align:center;font-size:16px}.sidebar-foot{margin-top:auto;padding:18px 20px;border-top:1px solid var(--line);color:var(--muted);font-size:12px}.secure{display:flex;align-items:center;gap:7px;color:var(--success);font-weight:700;margin-bottom:4px}.logout{width:100%;margin-top:12px;border-color:#fecdca;color:var(--danger)}.logout:hover{background:var(--danger-soft)}
    .main{grid-column:2;min-width:0;padding:28px 32px 44px}.topbar{display:flex;align-items:flex-start;justify-content:space-between;gap:24px;margin-bottom:24px}.eyebrow{color:var(--teal-dark);text-transform:uppercase;font-weight:800;font-size:11px;letter-spacing:.09em}.topbar h1{margin:3px 0 3px;font-size:27px;line-height:1.2;letter-spacing:-.025em}.subtitle{color:var(--muted)}.live-chip{display:flex;align-items:center;gap:8px;background:#fff;border:1px solid var(--line);padding:9px 12px;border-radius:999px;color:#344054;box-shadow:0 2px 6px rgba(16,24,40,.04)}.pulse{width:8px;height:8px;border-radius:50%;background:#12b76a;box-shadow:0 0 0 4px #d1fadf}
    .view{display:none}.view.active{display:block}.panel{background:var(--surface);border:1px solid var(--line);border-radius:14px;box-shadow:0 2px 5px rgba(16,24,40,.03)}.toolbar{padding:14px 16px;display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap;border-bottom:1px solid var(--line)}.field{display:grid;gap:5px}.field label{font-size:11px;color:var(--muted);font-weight:700}.field.grow{flex:1;min-width:180px}.control{height:38px;border:1px solid #d0d5dd;background:#fff;color:#344054;border-radius:8px;padding:0 11px;outline:none}.control:focus{border-color:#5ccfc2;box-shadow:0 0 0 3px rgba(13,148,136,.12)}.search{width:100%}.btn{height:38px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#344054;padding:0 13px;font-weight:700}.btn:hover{background:#f9fafb}.btn.primary{background:var(--teal);border-color:var(--teal);color:#fff}.btn.primary:hover{background:var(--teal-dark)}.btn:disabled{opacity:.45;cursor:not-allowed}
    .cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-bottom:16px}.stat{padding:18px}.stat-top{display:flex;justify-content:space-between;align-items:center;color:var(--muted);font-size:12px}.stat strong{display:block;font-size:27px;margin-top:8px;letter-spacing:-.03em}.stat small{color:var(--muted)}.stat-icon{width:34px;height:34px;border-radius:9px;background:var(--teal-soft);color:var(--teal-dark);display:grid;place-items:center}
    .runtime{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:1px;background:var(--line);overflow:hidden}.runtime-item{background:#fff;padding:18px}.runtime-item span{display:block;color:var(--muted);font-size:12px}.runtime-item strong{display:block;font-size:18px;margin-top:5px}
    .table-wrap{overflow:auto;max-height:calc(100vh - 260px);min-height:330px}.data-table{width:100%;border-collapse:separate;border-spacing:0;min-width:840px}.data-table th{position:sticky;top:0;z-index:2;background:#f9fafb;color:#475467;text-align:left;padding:11px 14px;border-bottom:1px solid var(--line);font-size:11px;text-transform:uppercase;letter-spacing:.035em}.data-table td{padding:13px 14px;border-bottom:1px solid #f0f2f5;color:#344054;vertical-align:middle}.data-table tbody tr{cursor:pointer}.data-table tbody tr:hover,.data-table tbody tr.selected{background:#f0fdfa}.mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px}.muted{color:var(--muted)}.badge{display:inline-flex;align-items:center;white-space:nowrap;border-radius:999px;padding:3px 8px;font-size:11px;font-weight:800}.badge.success{background:var(--success-soft);color:var(--success)}.badge.danger{background:var(--danger-soft);color:var(--danger)}.badge.warning{background:var(--warning-soft);color:var(--warning)}.badge.info{background:var(--info-soft);color:var(--info)}.badge.neutral{background:#f2f4f7;color:#475467}
    .state{min-height:330px;display:grid;place-items:center;text-align:center;color:var(--muted);padding:50px}.state-box{max-width:380px}.state-icon{width:44px;height:44px;margin:0 auto 12px;border-radius:12px;background:#f2f4f7;display:grid;place-items:center;font-size:19px}.state h3{color:#344054;margin:0 0 5px}.skeleton{display:grid;gap:10px;width:min(620px,80%)}.skeleton span{height:14px;border-radius:6px;background:linear-gradient(90deg,#f1f3f6 25%,#e6e9ee 38%,#f1f3f6 63%);background-size:400% 100%;animation:shine 1.2s infinite}@keyframes shine{0%{background-position:100% 0}100%{background-position:0 0}}
    .pager{min-height:58px;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 16px;border-top:1px solid var(--line);color:var(--muted)}.pager-actions{display:flex;gap:8px}.updated{font-size:12px}
    .environment-grid{padding:18px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}.environment-card{border:1px solid var(--line);border-radius:11px;padding:16px;background:#fcfcfd}.environment-card span{color:var(--muted);font-size:12px}.environment-card strong{display:block;margin-top:6px;overflow-wrap:anywhere}
    .drawer-backdrop{position:fixed;inset:0;background:rgba(16,24,40,.28);z-index:70;opacity:0;pointer-events:none;transition:opacity .2s}.drawer-backdrop.open{opacity:1;pointer-events:auto}.drawer{position:fixed;inset:0 0 0 auto;width:min(620px,94vw);background:#fff;z-index:80;transform:translateX(103%);transition:transform .24s ease;box-shadow:var(--shadow);display:flex;flex-direction:column}.drawer.open{transform:none}.drawer-head{height:68px;padding:0 20px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--line)}.drawer-title{font-weight:800;font-size:17px}.close{border:0;background:#f2f4f7;width:34px;height:34px;border-radius:9px;font-size:20px}.tabs{display:flex;gap:8px;padding:12px 18px;border-bottom:1px solid var(--line)}.tab{border:1px solid #d0d5dd;background:#fff;border-radius:999px;padding:7px 13px;color:#344054;font-size:12px;font-weight:800}.tab.active{background:var(--teal);border-color:var(--teal);color:#fff}.drawer-body{overflow:auto;padding:18px;background:#f8fafc;flex:1}.json{margin:0;border:1px solid #d9e1ea;background:#fff;border-radius:11px;padding:16px;white-space:pre-wrap;overflow-wrap:anywhere;color:#17324d;font:12px/1.65 ui-monospace,SFMono-Regular,Consolas,monospace;box-shadow:0 2px 5px rgba(16,24,40,.03)}
    .mobile-menu{display:none}.sidebar.collapsed{width:80px}.sidebar.collapsed .brand-copy,.sidebar.collapsed .nav-label,.sidebar.collapsed .sidebar-foot{display:none}.sidebar.collapsed .brand{padding:0 13px}.sidebar.collapsed .collapse{position:absolute;left:64px;top:20px;box-shadow:0 2px 5px rgba(16,24,40,.12)}.sidebar.collapsed .nav button{justify-content:center}.app.collapsed{grid-template-columns:80px minmax(0,1fr)}
    @media(max-width:1050px){.cards{grid-template-columns:repeat(2,1fr)}.runtime{grid-template-columns:repeat(3,1fr)}.environment-grid{grid-template-columns:repeat(2,1fr)}}@media(max-width:760px){.app{display:block}.sidebar{transform:translateX(-102%);box-shadow:var(--shadow)}.sidebar.mobile-open{transform:none}.main{padding:18px}.mobile-menu{display:inline-grid;place-items:center;width:38px;height:38px;border:1px solid var(--line);border-radius:9px;background:#fff}.topbar{align-items:center}.topbar-title{flex:1}.topbar h1{font-size:22px}.live-chip span:last-child{display:none}.cards{grid-template-columns:1fr 1fr}.runtime{grid-template-columns:1fr 1fr}.environment-grid{grid-template-columns:1fr}.toolbar{align-items:stretch}.field,.field.grow{flex:1 1 145px}.toolbar .btn{align-self:end}.table-wrap{max-height:calc(100vh - 300px)}}@media(max-width:450px){.cards{grid-template-columns:1fr}.runtime{grid-template-columns:1fr}.subtitle{display:none}}
  </style>
</head>
<body>
  <div class="app" id="app">
    <aside class="sidebar" id="sidebar">
      <div class="brand"><div class="brand-mark">M</div><div class="brand-copy"><strong>Medexa</strong><span>Operations Console</span></div><button class="collapse" id="sidebar-collapse" aria-label="Collapse sidebar">‹</button></div>
      <nav class="nav" aria-label="Operations views">
        <button class="active" data-view="live-monitoring"><span class="nav-icon">◉</span><span class="nav-label">Live Monitoring</span></button>
        <button data-view="api-general-logs"><span class="nav-icon">≋</span><span class="nav-label">API General Logs</span></button>
        <button data-view="my-agents"><span class="nav-icon">✦</span><span class="nav-label">My Agents</span></button>
        <button data-view="user-activity"><span class="nav-icon">◎</span><span class="nav-label">User Activity</span></button>
        <button data-view="login-activity"><span class="nav-icon">⇥</span><span class="nav-label">Login Activity</span></button>
        <button data-view="environment-details"><span class="nav-icon">◇</span><span class="nav-label">Environment Details</span></button>
      </nav>
      <div class="sidebar-foot"><div class="secure"><span>●</span> Basic Auth protected</div><div>Sanitized operations data only</div><button class="btn logout" id="ops-logout" type="button">Logout</button></div>
    </aside>
    <main class="main">
      <header class="topbar">
        <button class="mobile-menu" id="mobile-menu" aria-label="Open navigation">☰</button>
        <div class="topbar-title"><div class="eyebrow">Operations</div><h1 id="page-title">Live Monitoring</h1><div class="subtitle" id="page-subtitle">Infrastructure health and request signals</div></div>
        <div class="live-chip"><span class="pulse"></span><span id="connection-state">Connecting…</span></div>
      </header>

      <section class="view active" id="view-live-monitoring" data-refresh-policy="live-5000">
        <div class="toolbar panel">
          <div class="field"><label for="live-window">Time window</label><select class="control" id="live-window"><option value="120" selected>2 hours</option><option value="2880">2 days</option><option value="10080">7 days</option><option value="20160">14 days</option><option value="43200">30 days</option><option value="129600">3 months</option></select></div>
          <button class="btn primary" id="live-refresh">Refresh now</button><span class="updated" id="live-updated">Waiting for data</span>
        </div>
        <div style="height:14px"></div>
        <div class="cards" id="live-cards"></div>
        <div class="panel"><div class="runtime" id="live-runtime"></div><div id="live-state"></div></div>
        <div style="height:14px"></div>
        <div class="panel"><div class="toolbar"><strong>Near-live server errors</strong><span class="updated">Sanitized HTTP 5xx events</span></div><div id="live-errors"></div></div>
      </section>

      <section class="view" id="view-api-general-logs" data-refresh-policy="configurable-10000">
        <div class="panel"><div class="toolbar">
          <div class="field"><label for="api-window">Time window</label><select class="control" id="api-window"><option value="120" selected>2 hours</option><option value="2880">2 days</option><option value="10080">7 days</option><option value="20160">14 days</option><option value="43200">30 days</option><option value="129600">3 months</option></select></div>
          <div class="field grow"><label for="api-search">Search</label><input class="control search" id="api-search" maxlength="120" placeholder="Route, request ID, client…"></div>
          <div class="field"><label for="api-status">Status</label><select class="control" id="api-status"><option value="">All</option><option value="200">200</option><option value="400">400</option><option value="401">401</option><option value="403">403</option><option value="404">404</option><option value="500">500</option><option value="502">502</option><option value="503">503</option></select></div>
          <div class="field"><label for="api-limit">Limit</label><select class="control" id="api-limit"><option>25</option><option selected>50</option><option>100</option><option>200</option></select></div>
          <div class="field"><label for="api-rate">Auto refresh</label><select class="control" id="api-rate"><option value="10000" selected>10 seconds</option><option value="30000">30 seconds</option><option value="0">Manual</option></select></div>
          <button class="btn primary" id="api-refresh">Refresh</button>
        </div><div id="api-content"></div><div class="pager" id="api-pager"></div></div>
      </section>

      <section class="view" id="view-my-agents" data-refresh-policy="manual">
        <div class="panel"><div class="toolbar">
          <div class="field"><label for="agents-window">Time window</label><select class="control" id="agents-window"><option value="120" selected>2 hours</option><option value="2880">2 days</option><option value="10080">7 days</option><option value="20160">14 days</option><option value="43200">30 days</option><option value="129600">3 months</option></select></div>
          <div class="field grow"><label for="agents-search">Search</label><input class="control search" id="agents-search" maxlength="120" placeholder="Agent, status, provider…"></div>
          <div class="field"><label for="agents-status">Status</label><select class="control" id="agents-status"><option value="">All</option><option>Pending</option><option>Running</option><option>Completed</option><option>Failed</option><option>Cancelled</option></select></div>
          <div class="field"><label for="agents-limit">Limit</label><select class="control" id="agents-limit"><option>25</option><option selected>50</option><option>100</option></select></div>
          <button class="btn primary" id="agents-refresh">Refresh</button>
        </div><div id="agents-content"></div><div class="pager" id="agents-pager"></div></div>
      </section>

      <section class="view" id="view-user-activity" data-refresh-policy="manual">
        <div class="panel"><div class="toolbar">
          <div class="field"><label for="users-window">Time window</label><select class="control" id="users-window"><option value="120" selected>2 hours</option><option value="2880">2 days</option><option value="10080">7 days</option><option value="20160">14 days</option><option value="43200">30 days</option><option value="129600">3 months</option></select></div>
          <div class="field grow"><label for="users-search">Search</label><input class="control search" id="users-search" maxlength="120" placeholder="Actor, action, category…"></div>
          <div class="field"><label for="users-status">Action</label><select class="control" id="users-status"><option value="">All</option><option>Approve</option><option>Override</option><option>Escalate</option><option>Claim Submitted</option><option>Payment Posted</option></select></div>
          <div class="field"><label for="users-limit">Limit</label><select class="control" id="users-limit"><option>25</option><option selected>50</option><option>100</option></select></div>
          <button class="btn primary" id="users-refresh">Refresh</button>
        </div><div id="users-content"></div><div class="pager" id="users-pager"></div></div>
      </section>

      <section class="view" id="view-login-activity" data-refresh-policy="manual">
        <div class="panel"><div class="toolbar">
          <div class="field"><label for="logins-window">Time window</label><select class="control" id="logins-window"><option value="120" selected>2 hours</option><option value="2880">2 days</option><option value="10080">7 days</option><option value="20160">14 days</option><option value="43200">30 days</option><option value="129600">3 months</option></select></div>
          <div class="field grow"><label for="logins-search">Search</label><input class="control search" id="logins-search" maxlength="120" placeholder="Event or masked email…"></div>
          <div class="field"><label for="logins-status">Event</label><select class="control" id="logins-status"><option value="">All</option><option>Login succeeded</option><option>Login failed</option><option>Logout</option><option>Account locked</option><option>MFA challenge</option></select></div>
          <div class="field"><label for="logins-limit">Limit</label><select class="control" id="logins-limit"><option>25</option><option selected>50</option><option>100</option></select></div>
          <button class="btn primary" id="logins-refresh">Refresh</button>
        </div><div id="logins-content"></div><div class="pager" id="logins-pager"></div></div>
      </section>

      <section class="view" id="view-environment-details" data-refresh-policy="manual">
        <div class="panel"><div class="toolbar"><button class="btn primary" id="environment-refresh">Refresh details</button><span class="updated" id="environment-updated">Manual refresh</span></div><div id="environment-content"></div></div>
      </section>
    </main>
  </div>

  <div class="drawer-backdrop" id="drawer-backdrop"></div>
  <aside class="drawer" id="detail-drawer" aria-label="Log detail" aria-hidden="true">
    <div class="drawer-head"><div><div class="eyebrow">Selected record</div><div class="drawer-title">Log detail</div></div><button class="close" id="drawer-close" aria-label="Close detail">×</button></div>
    <div class="tabs"><button class="tab active" data-detail-tab="full">Full log</button><button class="tab" data-detail-tab="request">Request</button><button class="tab" data-detail-tab="response">Response</button></div>
    <div class="drawer-body"><pre class="json" id="detail-json"></pre></div>
  </aside>

  <script>
  (function(){
    'use strict';
    var endpoints = {
      live: '/api/v1/ops/live',
      api: '/api/v1/ops/api-logs',
      agents: '/api/v1/ops/agents',
      users: '/api/v1/ops/user-activity',
      logins: '/api/v1/ops/login-activity',
      environment: '/api/v1/ops/environment'
    };
    var views = {
      'live-monitoring': { title:'Live Monitoring', subtitle:'Infrastructure health and request signals', key:'live', refreshMs: 5000 },
      'api-general-logs': { title:'API General Logs', subtitle:'Sanitized API Gateway access events', key:'api', refreshMs: 10000 },
      'my-agents': { title:'My Agents', subtitle:'Agent execution health and usage', key:'agents', refreshMs: 0 },
      'user-activity': { title:'User Activity', subtitle:'Safe structured audit activity', key:'users', refreshMs: 0 },
      'login-activity': { title:'Login Activity', subtitle:'Sanitized authentication events', key:'logins', refreshMs: 0 },
      'environment-details': { title:'Environment Details', subtitle:'Allowlisted deployment configuration', key:'environment', refreshMs: 0 }
    };
    var states = {
      api:{history:[],cursor:null,next:null,page:1,loading:false,requestGeneration:0,controller:null},
      agents:{history:[],cursor:null,next:null,page:1,loading:false,requestGeneration:0,controller:null},
      users:{history:[],cursor:null,next:null,page:1,loading:false,requestGeneration:0,controller:null},
      logins:{history:[],cursor:null,next:null,page:1,loading:false,requestGeneration:0,controller:null}
    };
    var activeView = 'live-monitoring';
    var detail = { kind:null, item:null, tab:'full' };
    var liveRequest = {requestGeneration:0,controller:null};
    var environmentRequest = {requestGeneration:0,controller:null};
    var liveTimer;
    var apiTimer;

    function byId(id){ return document.getElementById(id); }
    function node(tag, className, text){
      var element=document.createElement(tag);
      if(className) element.className=className;
      if(text!==undefined && text!==null) element.appendChild(document.createTextNode(String(text)));
      return element;
    }
    function clear(element){ while(element.firstChild) element.removeChild(element.firstChild); }
    function text(id,value){ byId(id).textContent = value===null || value===undefined || value==='' ? '—' : String(value); }
    function formatNumber(value,digits){
      if(value===null || value===undefined || !Number.isFinite(Number(value))) return '—';
      return Number(value).toLocaleString(undefined,{maximumFractionDigits:digits===undefined?1:digits});
    }
    function formatDate(value){
      if(!value) return '—';
      var date=new Date(value);
      return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
    }
    function statusClass(value){
      var normalized=String(value===null?'':value).toLowerCase();
      var code=Number(value);
      if((code>=200&&code<400)||/complete|succeed|approve|resolved|submitted|login succeeded/.test(normalized)) return 'success';
      if(code>=500||/fail|error|reject|locked|cancel/.test(normalized)) return 'danger';
      if(code>=400||/pending|warning|escalat|challenge/.test(normalized)) return 'warning';
      if(/running|queued|login$/.test(normalized)) return 'info';
      return 'neutral';
    }
    function badge(value){
      return node('span','badge '+statusClass(value),value===null||value===undefined?'Unknown':value);
    }
    function check(response){
      if(!response.ok) throw new Error('Request failed ('+response.status+')');
      return response.json();
    }
    function fetchJson(url,options){ return fetch(url,options).then(check); }
    function queryString(key,cursor){
      var params=new URLSearchParams();
      params.set('windowMinutes',byId(key+'-window').value);
      params.set('limit',byId(key+'-limit').value);
      var search=byId(key+'-search').value.trim();
      var status=byId(key+'-status').value;
      if(search) params.set('search',search);
      if(status) params.set(key==='api'?'status':'activityStatus',status);
      if(cursor) params.set('cursor',cursor);
      return '?'+params.toString();
    }
    function loading(root){
      clear(root);
      var state=node('div','state');
      var skeleton=node('div','skeleton');
      for(var i=0;i<7;i++) skeleton.appendChild(node('span'));
      state.appendChild(skeleton); root.appendChild(state);
    }
    function message(root,title,description,retry){
      clear(root);
      var state=node('div','state'),box=node('div','state-box');
      box.appendChild(node('div','state-icon',retry?'!':'○'));
      box.appendChild(node('h3','',title));
      box.appendChild(node('div','',description));
      if(retry){var button=node('button','btn primary','Retry');button.style.marginTop='14px';button.addEventListener('click',retry);box.appendChild(button);}
      state.appendChild(box);root.appendChild(state);
    }
    function cell(row,value,className){
      var td=node('td',className||'');
      if(value instanceof Node) td.appendChild(value); else td.appendChild(document.createTextNode(value===null||value===undefined||value===''?'—':String(value)));
      row.appendChild(td);
    }
    function table(root,columns,items,kind){
      clear(root);
      if(!items.length){message(root,'No records found','Try a wider time window or different filters.');return;}
      var wrap=node('div','table-wrap'),tableNode=node('table','data-table'),thead=node('thead'),headRow=node('tr'),tbody=node('tbody');
      columns.forEach(function(column){headRow.appendChild(node('th','',column.label));});
      thead.appendChild(headRow);tableNode.appendChild(thead);
      items.forEach(function(item){
        var row=node('tr');
        row.tabIndex=0;
        columns.forEach(function(column){cell(row,column.render(item),column.className);});
        function select(){tbody.querySelectorAll('tr').forEach(function(candidate){candidate.classList.remove('selected');});row.classList.add('selected');openDrawer(kind,item);}
        row.addEventListener('click',select);
        row.addEventListener('keydown',function(event){if(event.key==='Enter'||event.key===' '){event.preventDefault();select();}});
        tbody.appendChild(row);
      });
      tableNode.appendChild(tbody);wrap.appendChild(tableNode);root.appendChild(wrap);
    }
    function pager(key,generatedAt){
      var root=byId(key+'-pager'),state=states[key];clear(root);
      root.appendChild(node('span','updated','Page '+state.page+' · Updated '+formatDate(generatedAt)));
      var actions=node('div','pager-actions');
      var previous=node('button','btn','Previous'),next=node('button','btn','Next');
      previous.disabled=state.loading||state.history.length===0;next.disabled=state.loading||!state.next;
      previous.addEventListener('click',function(){if(state.loading)return;state.cursor=state.history.pop()||null;state.page=Math.max(1,state.page-1);loadList(key);});
      next.addEventListener('click',function(){if(state.loading||!state.next)return;state.history.push(state.cursor);state.cursor=state.next;state.page+=1;loadList(key);});
      actions.appendChild(previous);actions.appendChild(next);root.appendChild(actions);
    }
    var columns = {
      api:[
        {label:'Time',render:function(x){return formatDate(x.timestamp);}},
        {label:'Method',render:function(x){return badge(x.method);}},
        {label:'Route',className:'mono',render:function(x){return x.route;}},
        {label:'Status',render:function(x){return badge(x.status);}},
        {label:'Latency',render:function(x){return x.latencyMs===null?'—':formatNumber(x.latencyMs,0)+' ms';}},
        {label:'Source',className:'mono',render:function(x){return x.sourceIp;}},
        {label:'Client',render:function(x){return x.userAgent;}}
      ],
      agents:[
        {label:'Created',render:function(x){return formatDate(x.createdAt);}},
        {label:'Agent',render:function(x){return x.agent;}},
        {label:'Status',render:function(x){return badge(x.status);}},
        {label:'Provider',render:function(x){return x.modelProvider;}},
        {label:'Duration',render:function(x){return x.durationMs===null?'—':formatNumber(x.durationMs,0)+' ms';}},
        {label:'Input / output',render:function(x){return formatNumber(x.inputTokens,0)+' / '+formatNumber(x.outputTokens,0);}},
        {label:'Reference',className:'mono',render:function(x){return x.reference&&x.reference.value;}}
      ],
      users:[
        {label:'Time',render:function(x){return formatDate(x.timestamp);}},
        {label:'Actor',render:function(x){return x.actor;}},
        {label:'Action',render:function(x){return badge(x.action);}},
        {label:'Resource',className:'mono',render:function(x){return x.resource&&x.resource.value;}},
        {label:'Category',render:function(x){return x.category;}}
      ],
      logins:[
        {label:'Time',render:function(x){return formatDate(x.timestamp);}},
        {label:'Event',render:function(x){return badge(x.event);}},
        {label:'Masked email',render:function(x){return x.email;}},
        {label:'Source',className:'mono',render:function(x){return x.ip;}},
        {label:'Client',render:function(x){return x.userAgent;}},
        {label:'Failure category',render:function(x){return x.failureReason;}}
      ]
    };
    function loadList(key,reset){
      var state=states[key];
      if(reset){state.history=[];state.cursor=null;state.next=null;state.page=1;}
      if(state.controller) state.controller.abort();
      state.controller=new AbortController();
      state.requestGeneration+=1;
      var generation=state.requestGeneration;
      var root=byId(key+'-content');state.loading=true;loading(root);clear(byId(key+'-pager'));
      fetchJson(endpoints[key]+queryString(key,state.cursor),{signal:state.controller.signal}).then(function(data){
        if(generation!==state.requestGeneration) return;
        var items=key==='api'?(Array.isArray(data.events)?data.events:[]):(Array.isArray(data.items)?data.items:[]);
        state.loading=false;state.controller=null;
        state.next=typeof data.nextCursor==='string'?data.nextCursor:null;
        table(root,columns[key],items,key);pager(key,data.generatedAt);text('connection-state','Connected');
      }).catch(function(error){
        if(generation!==state.requestGeneration) return;
        state.loading=false;state.controller=null;
        message(root,'This panel could not load',error.message,function(){loadList(key);});
        clear(byId(key+'-pager'));text('connection-state','Data source issue');
      });
    }
    function metricCard(label,value,unit,icon){
      var card=node('div','panel stat'),top=node('div','stat-top');
      top.appendChild(node('span','',label));top.appendChild(node('span','stat-icon',icon));card.appendChild(top);
      card.appendChild(node('strong','',value));card.appendChild(node('small','',unit));return card;
    }
    function runtimeItem(label,value){
      var item=node('div','runtime-item');item.appendChild(node('span','',label));item.appendChild(node('strong','',value));return item;
    }
    function loadLive(){
      if(liveRequest.controller) liveRequest.controller.abort();
      liveRequest.controller=new AbortController();
      liveRequest.requestGeneration+=1;
      var generation=liveRequest.requestGeneration;
      var windowMinutes=encodeURIComponent(byId('live-window').value);
      var root=byId('live-state'),errorRoot=byId('live-errors');loading(root);loading(errorRoot);
      fetchJson(endpoints.live+'?windowMinutes='+windowMinutes,{signal:liveRequest.controller.signal}).then(function(data){
        if(generation!==liveRequest.requestGeneration) return;
        var metrics=data.metrics||{},cards=byId('live-cards'),runtime=byId('live-runtime');clear(cards);clear(runtime);clear(root);
        cards.appendChild(metricCard('API requests',formatNumber(metrics.apiRequests,0),'selected window','↗'));
        cards.appendChild(metricCard('Server errors',formatNumber(metrics.api5xx,0),'HTTP 5xx','!'));
        cards.appendChild(metricCard('Average latency',formatNumber(metrics.apiLatencyMs,1),'milliseconds','◷'));
        cards.appendChild(metricCard('DB connections',formatNumber(metrics.auroraConnections,1),'Aurora','⌁'));
        runtime.appendChild(runtimeItem('Client errors',formatNumber(metrics.api4xx,0)));
        runtime.appendChild(runtimeItem('ECS CPU',formatNumber(metrics.ecsCpuUnits,1)+' units'));
        runtime.appendChild(runtimeItem('ECS memory',formatNumber(metrics.ecsMemoryMb,1)+' MB'));
        runtime.appendChild(runtimeItem('Unhealthy targets',formatNumber(metrics.unhealthyTargets,0)));
        runtime.appendChild(runtimeItem('Aurora capacity',formatNumber(metrics.auroraCapacity,1)+' ACU'));
        text('live-updated','Updated '+formatDate(data.generatedAt)+' · every 5 seconds');text('connection-state','Live');
      }).catch(function(error){if(generation!==liveRequest.requestGeneration)return;message(root,'Live metrics unavailable',error.message,loadLive);text('connection-state','Data source issue');});
      fetchJson(endpoints.api+'?windowMinutes='+windowMinutes+'&minStatus=500&limit=25',{signal:liveRequest.controller.signal}).then(function(data){
        if(generation!==liveRequest.requestGeneration) return;
        table(errorRoot,columns.api,Array.isArray(data.events)?data.events:[],'api');
      }).catch(function(error){if(generation!==liveRequest.requestGeneration)return;message(errorRoot,'Error stream unavailable',error.message,loadLive);});
    }
    var environmentLabels = {
      deploymentEnvironment:'Deployment environment',awsRegion:'AWS region',ecsCluster:'ECS cluster',ecsService:'ECS service',ecsTaskFamily:'Task family',databaseAuthMode:'Database auth mode',releaseIdentifier:'Release identifier',s3Configured:'Document storage',eventBridgeConfigured:'EventBridge',stepFunctionsConfigured:'Step Functions',bedrockSonnetModelConfigured:'Bedrock Sonnet',bedrockHaikuModelConfigured:'Bedrock Haiku'
    };
    function loadEnvironment(){
      if(environmentRequest.controller) environmentRequest.controller.abort();
      environmentRequest.controller=new AbortController();
      environmentRequest.requestGeneration+=1;
      var generation=environmentRequest.requestGeneration;
      var root=byId('environment-content');loading(root);
      fetchJson(endpoints.environment,{signal:environmentRequest.controller.signal}).then(function(data){
        if(generation!==environmentRequest.requestGeneration) return;
        environmentRequest.controller=null;
        clear(root);var grid=node('div','environment-grid');
        Object.keys(environmentLabels).forEach(function(key){
          var card=node('div','environment-card'),value=data[key];
          card.appendChild(node('span','',environmentLabels[key]));
          card.appendChild(node('strong','',typeof value==='boolean'?(value?'Configured':'Not configured'):value));
          grid.appendChild(card);
        });
        root.appendChild(grid);text('environment-updated','Updated '+formatDate(data.generatedAt));text('connection-state','Connected');
      }).catch(function(error){if(generation!==environmentRequest.requestGeneration)return;environmentRequest.controller=null;message(root,'Environment details unavailable',error.message,loadEnvironment);text('connection-state','Data source issue');});
    }
    function safeApiDetail(item,tab){
      var request={method:item.method,route:item.route,sourceIp:item.sourceIp,clientFamily:item.userAgent,protocol:item.protocol,requestId:item.requestId};
      var response={status:item.status,latencyMs:item.latencyMs,responseLength:item.responseLength,integrationStatus:item.integrationStatus,integrationCategory:item.integrationError};
      if(tab==='request') return request;if(tab==='response') return response;
      return {timestamp:item.timestamp,request:request,response:response};
    }
    function safeReference(value){
      if(!value||typeof value!=='object'||Array.isArray(value)) return null;
      var safe={};
      if(typeof value.type==='string') safe.type=value.type;
      if(typeof value.value==='string') safe.value=value.value;
      return safe;
    }
    function safeActivityDetail(kind,item){
      if(kind==='agents') return {agent:item.agent,status:item.status,modelProvider:item.modelProvider,durationMs:item.durationMs,inputTokens:item.inputTokens,outputTokens:item.outputTokens,errorCategory:item.error,reference:safeReference(item.reference),startedAt:item.startedAt,completedAt:item.completedAt,createdAt:item.createdAt};
      if(kind==='users') return {actor:item.actor,action:item.action,resource:safeReference(item.resource),category:item.category,timestamp:item.timestamp};
      return {event:item.event,maskedEmail:item.email,maskedIp:item.ip,clientFamily:item.userAgent,failureCategory:item.failureReason,timestamp:item.timestamp};
    }
    function renderDetail(){
      var value=detail.kind==='api'?safeApiDetail(detail.item,detail.tab):safeActivityDetail(detail.kind,detail.item);
      byId('detail-json').textContent = JSON.stringify(value,null,2);
      document.querySelectorAll('[data-detail-tab]').forEach(function(tab){tab.classList.toggle('active',tab.getAttribute('data-detail-tab')===detail.tab);tab.disabled=detail.kind!=='api'&&tab.getAttribute('data-detail-tab')!=='full';});
    }
    function openDrawer(kind,item){
      detail={kind:kind,item:item,tab:'full'};renderDetail();byId('detail-drawer').classList.add('open');byId('drawer-backdrop').classList.add('open');byId('detail-drawer').setAttribute('aria-hidden','false');
    }
    function closeDrawer(){byId('detail-drawer').classList.remove('open');byId('drawer-backdrop').classList.remove('open');byId('detail-drawer').setAttribute('aria-hidden','true');}
    function loadActive(){
      var key=views[activeView].key;
      if(key==='live') loadLive();else if(key==='environment') loadEnvironment();else loadList(key);
    }
    function navigate(view){
      if(!views[view]) return;
      activeView=view;
      document.querySelectorAll('[data-view]').forEach(function(button){button.classList.toggle('active',button.getAttribute('data-view')===view);});
      document.querySelectorAll('.view').forEach(function(section){section.classList.toggle('active',section.id==='view-'+view);});
      text('page-title',views[view].title);text('page-subtitle',views[view].subtitle);
      history.replaceState(null,'','#'+view);byId('sidebar').classList.remove('mobile-open');loadActive();
    }
    function resetApiTimer(){
      if(apiTimer) clearInterval(apiTimer);
      var delay=Number(byId('api-rate').value);
      if(delay>0) apiTimer=setInterval(function(){if(activeView==='api-general-logs')loadList('api');},delay);
    }
    document.querySelectorAll('[data-view]').forEach(function(button){button.addEventListener('click',function(){navigate(button.getAttribute('data-view'));});});
    document.querySelectorAll('[data-detail-tab]').forEach(function(tab){tab.addEventListener('click',function(){if(!tab.disabled){detail.tab=tab.getAttribute('data-detail-tab');renderDetail();}});});
    ['api','agents','users','logins'].forEach(function(key){
      byId(key+'-refresh').addEventListener('click',function(){loadList(key,true);});
      [key+'-window',key+'-limit',key+'-status'].forEach(function(id){byId(id).addEventListener('change',function(){loadList(key,true);});});
      byId(key+'-search').addEventListener('keydown',function(event){if(event.key==='Enter')loadList(key,true);});
    });
    byId('live-refresh').addEventListener('click',loadLive);byId('live-window').addEventListener('change',loadLive);
    byId('environment-refresh').addEventListener('click',loadEnvironment);
    byId('api-rate').addEventListener('change',resetApiTimer);
    byId('drawer-close').addEventListener('click',closeDrawer);byId('drawer-backdrop').addEventListener('click',closeDrawer);
    document.addEventListener('keydown',function(event){if(event.key==='Escape')closeDrawer();});
    byId('sidebar-collapse').addEventListener('click',function(){byId('sidebar').classList.toggle('collapsed');byId('app').classList.toggle('collapsed');});
    byId('mobile-menu').addEventListener('click',function(){byId('sidebar').classList.toggle('mobile-open');});
    byId('ops-logout').addEventListener('click',function(){
      var target=location.pathname+(location.search||'');
      var request=new XMLHttpRequest();
      request.open('GET',target,true,'logout','logout');
      request.onload=function(){location.replace(target);};
      request.onerror=function(){location.replace(target);};
      try{request.send();}catch(_error){location.replace(target);}
    });
    var initial=location.hash.slice(1);navigate(views[initial]?initial:'live-monitoring');
    liveTimer=setInterval(function(){if(activeView==='live-monitoring')loadLive();},5000);
    resetApiTimer();
  })();
  </script>
</body>
</html>`;
