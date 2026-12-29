// Dashboard served on GET /. Plain HTML + vanilla JS + Leaflet from a CDN,
// with a clean inline SVG dark-map fallback when offline/sandboxed. The client
// script avoids template literals and backslashes because this whole page lives
// inside a template literal.

export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Incident Room</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<style>
  :root {
    --bg: #0d1117; --panel: #161b22; --border: #2a313c; --text: #e6edf3; --muted: #8b949e;
    --accent: #f6821f; --bad: #f85149; --ok: #3fb950; --warn: #d29922;
    color-scheme: dark;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 1360px; margin: 0 auto; padding: 20px 16px 48px; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; }
  h1 { font-size: 22px; margin: 0; }
  h1 span { color: var(--accent); }
  .sub { color: var(--muted); font-size: 13px; }
  .tag { display: inline-block; border: 1px solid var(--warn); color: var(--warn); border-radius: 4px; font-size: 11px; padding: 0 6px; margin-left: 8px; vertical-align: middle; font-weight: 600; letter-spacing: .04em; }
  .exhibit-bar { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; background: var(--panel); border: 1px solid var(--border); border-radius: 6px; padding: 7px 12px; margin-bottom: 14px; font-size: 12px; color: var(--muted); }
  .exhibit-bar b { color: var(--text); font-weight: 600; }
  .exhibit-pill { color: var(--accent); font-weight: 700; letter-spacing: .04em; font-size: 11px; border: 1px solid rgba(246,130,31,.45); border-radius: 4px; padding: 1px 6px; }
  #pill { font-weight: 700; font-size: 15px; letter-spacing: .05em; border-radius: 999px; padding: 6px 16px; background: var(--ok); color: #04130a; }
  #pill.red { background: var(--bad); color: #fff; animation: blink 1.2s ease-in-out infinite; }
  @keyframes blink { 50% { opacity: .6; } }
  .layout { display: grid; grid-template-columns: minmax(0, 1fr) 430px; gap: 16px; align-items: start; }
  .left { display: grid; gap: 12px; }
  #map { height: 520px; border: 1px solid var(--border); border-radius: 8px; background: #0b0e13; position: relative; overflow: hidden; }
  .leaflet-container { font: inherit; background: #0b0e13; }
  /* OpenStreetMap tiles are light; invert them into a dark basemap. */
  .leaflet-tile-pane { filter: invert(1) hue-rotate(180deg) brightness(.85) contrast(.9) saturate(.35); }
  .leaflet-tooltip { background: var(--panel); color: var(--text); border: 1px solid var(--border); }
  .leaflet-tooltip:before { display: none; }
  .offline-map { width: 100%; height: 100%; display: block; background: #0b0e13; }
  .offline-badge { position: absolute; right: 10px; bottom: 8px; font-size: 11px; color: var(--muted); background: rgba(13,17,23,.85); border: 1px solid var(--border); border-radius: 4px; padding: 2px 6px; pointer-events: none; }
  .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
  .stat { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 8px 12px; }
  .stat b { display: block; font-size: 22px; line-height: 1.2; }
  .stat small { color: var(--muted); }
  .right { display: grid; gap: 12px; }
  .panel { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 14px; }
  h2 { font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 0 0 10px; }
  button, select { font: inherit; color: var(--text); background: #21262d; border: 1px solid var(--border); border-radius: 6px; padding: 8px 12px; cursor: pointer; }
  select { width: 100%; margin-top: 8px; font-size: 13px; }
  button:hover:not(:disabled), select:hover:not(:disabled) { border-color: var(--accent); }
  button:disabled, select:disabled { opacity: .45; cursor: not-allowed; }
  .danger { background: var(--bad); border-color: var(--bad); color: #fff; font-weight: 600; flex: 1; }
  .approve { background: var(--ok); border-color: var(--ok); color: #04130a; font-weight: 700; width: 100%; margin-top: 12px; padding: 10px; }
  .choice, .page { width: 100%; margin-top: 8px; text-align: left; }
  .choice { border-color: var(--warn); }
  .page { border-color: var(--bad); }
  .refusal-note { margin-top: 10px; padding: 8px 10px; border-radius: 6px; font-size: 12px; background: rgba(248,81,73,.12); border: 1px solid rgba(248,81,73,.4); color: #ffb3ad; }
  .conf { margin-top: 12px; border: 1px solid var(--border); border-radius: 6px; padding: 10px; --t: var(--ok); }
  .conf.review { --t: var(--warn); }
  .conf.escalate { --t: var(--bad); }
  .conf-head { font-weight: 700; color: var(--t); }
  .conf-note { font-size: 11px; color: var(--muted); margin: 4px 0 6px; }
  .bar { height: 6px; background: #30363d; border-radius: 3px; margin: 6px 0 8px; overflow: hidden; }
  .fill { height: 100%; background: var(--t); }
  .ev { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--muted); }
  .ev.full .ev-pts { color: var(--ok); }
  .ev.part .ev-pts { color: var(--warn); }
  .ev.zero .ev-pts { color: var(--bad); }
  .ev-pts { font-family: ui-monospace, Consolas, monospace; white-space: nowrap; }
  .row { display: flex; gap: 8px; }
  .hint { color: var(--muted); font-size: 12px; margin: 8px 0 0; }
  #headline { font-weight: 600; margin-bottom: 10px; }
  #headline.resolved { color: var(--ok); }
  #timeline { display: grid; gap: 10px; max-height: 340px; overflow-y: auto; }
  .msg { border-left: 3px solid var(--c); padding-left: 10px; }
  .msg .who { color: var(--c); font-weight: 700; font-size: 12px; text-transform: uppercase; letter-spacing: .05em; }
  .msg .when { color: var(--muted); font-size: 11px; margin-left: 6px; font-weight: 400; }
  .msg .model { font: 11px ui-monospace, Consolas, monospace; color: var(--muted); }
  .msg .text { font-size: 14px; overflow-wrap: anywhere; }
  .pending { color: var(--muted); font-size: 13px; font-style: italic; }
  .pending:after { content: ''; animation: dots 1.4s steps(4, end) infinite; }
  @keyframes dots { 0% { content: ''; } 25% { content: '.'; } 50% { content: '..'; } 75% { content: '...'; } }
  .empty { color: var(--muted); font-size: 14px; }
  .deploy { display: flex; gap: 8px; align-items: baseline; font-size: 13px; padding: 5px 0; border-top: 1px solid var(--border); }
  .deploy:first-child { border-top: none; }
  .deploy .v { font: 12px ui-monospace, Consolas, monospace; color: var(--accent); min-width: 30px; }
  .deploy .what { flex: 1; overflow-wrap: anywhere; }
  .deploy .meta { color: var(--muted); font-size: 12px; white-space: nowrap; }
  .deploy.rolled .what { text-decoration: line-through; color: var(--muted); }
  .chip { font-size: 10px; font-weight: 700; border-radius: 3px; padding: 1px 5px; margin-left: 6px; letter-spacing: .04em; }
  .chip.suspect { background: var(--bad); color: #fff; }
  .chip.rolled { background: #30363d; color: var(--muted); }
  @media (prefers-reduced-motion: reduce) { #pill.red, .pending:after { animation: none; } }
  @media (max-width: 980px) { .layout { grid-template-columns: 1fr; } #map { height: 340px; } }
</style>
</head>
<body>
<main>
  <header>
    <div>
      <h1><span>Incident</span> Room <span class="tag">SYNTHETIC USERS</span></h1>
      <div class="sub">A crowd of simulated users notices the outage. Agents investigate, score evidence, and wait for human approval.</div>
    </div>
    <div id="pill">ALL SYSTEMS GREEN</div>
  </header>

  <div class="exhibit-bar" id="exhibit-bar">
    <span class="exhibit-pill">LOCAL EXHIBIT</span>
    <span><b>Exercised:</b> World DO, CrowdMind, Probe, Evidence Policy, Approval Gate</span>
    <span><b>Mocked:</b> AI investigators (deterministic replay), synthetic traffic, simulated rollback</span>
    <span><b>Policy:</b> 85-point hand-weighted threshold, not calibrated accuracy</span>
  </div>

  <div class="layout">
    <div class="left">
      <div id="map"></div>
      <div class="stats">
        <div class="stat"><b id="s-users">0</b><small>synthetic users</small></div>
        <div class="stat"><b id="s-visits">0</b><small>visits, last 60s</small></div>
        <div class="stat"><b id="s-failures">0</b><small>failures, last 60s</small></div>
      </div>
    </div>

    <div class="right">
      <div class="panel">
        <div class="row">
          <button id="break" class="danger">Deploy a bad change</button>
          <button id="reset">Reset demo</button>
        </div>
        <select id="scenario" aria-label="Synthetic scenario">
          <option value="">Scenario: Random</option>
        </select>
        <p class="hint">Ships two synthetic deploys and injects a hidden fault. Nothing touches real infrastructure, APIs, or deployments.</p>
      </div>

      <div class="panel">
        <h2>Incident room</h2>
        <div id="headline"></div>
        <div id="timeline"></div>
        <div id="verdict"></div>
      </div>

      <div class="panel">
        <h2>Deploy log</h2>
        <div id="deploys"></div>
      </div>
    </div>
  </div>
</main>

<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
(function () {
  var COLORS = {
    CrowdMind: '#bc8cff', Probe: '#39c5cf', Traffic: '#58a6ff', Deploy: '#d29922',
    Code: '#3fb950', Coordinator: '#f6821f', Reviewer: '#e3b341', Policy: '#c9d1d9', Human: '#ff7b72', 'On-call': '#ff7b72'
  };
  var GREEN = '#3fb950', RED = '#f85149';
  var WORLD_VIEW = { center: [22, 10], zoom: 2 };

  var $ = function (id) { return document.getElementById(id); };
  var hasLeaflet = typeof L !== 'undefined' && typeof L.map === 'function';
  var map = null;
  var svgDots = [];
  var svgFocusRing = null;

  if (hasLeaflet) {
    map = L.map('map', { worldCopyJump: true, zoomSnap: 0.5 }).setView(WORLD_VIEW.center, WORLD_VIEW.zoom);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors', maxZoom: 8
    }).addTo(map);
  }

  var cities = {};
  var markers = [];
  var markerRed = [];
  var timelineKey = '';
  var focusKey = '';
  var busy = false;

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function svgEl(tag, attrs) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, String(attrs[k])); });
    return node;
  }

  function project(lat, lng) {
    return [((lng + 180) / 360) * 1000, ((90 - lat) / 180) * 500];
  }

  function buildOfflineMap(config) {
    var container = $('map');
    container.replaceChildren();
    var svg = svgEl('svg', { viewBox: '0 0 1000 500', class: 'offline-map', role: 'img', 'aria-label': 'Synthetic user world map' });

    // Subtle equirectangular graticule (latitude / longitude).
    for (var gx = 50; gx < 1000; gx += 50) {
      svg.appendChild(svgEl('line', { x1: gx, y1: 0, x2: gx, y2: 500, stroke: gx % 100 === 0 ? '#1c232d' : '#131820', 'stroke-width': 1 }));
    }
    for (var gy = 50; gy < 500; gy += 50) {
      svg.appendChild(svgEl('line', { x1: 0, y1: gy, x2: 1000, y2: gy, stroke: gy % 100 === 0 ? '#1c232d' : '#131820', 'stroke-width': 1 }));
    }

    // Subtle equirectangular landmass contours matching the dark basemap palette.
    var continents = [
      'M65,78 Q125,52 215,62 Q288,82 308,132 Q280,170 250,196 Q216,225 190,224 Q170,210 156,192 Q122,188 98,158 Q70,122 65,78 Z',
      'M262,238 Q305,232 340,262 Q368,298 352,340 Q328,386 300,418 Q284,415 278,376 Q268,325 256,282 Q248,252 262,238 Z',
      'M452,118 Q480,76 540,72 Q590,78 602,115 Q588,148 548,162 Q502,168 468,152 Q445,138 452,118 Z',
      'M462,180 Q512,172 560,188 Q592,212 608,248 Q588,302 560,356 Q528,368 508,332 Q492,280 462,240 Q446,204 462,180 Z',
      'M592,98 Q670,66 775,78 Q845,98 880,145 Q862,190 818,225 Q765,248 725,242 Q688,224 648,215 Q604,195 588,156 Q576,120 592,98 Z',
      'M796,308 Q845,294 892,316 Q918,348 902,382 Q862,396 818,382 Q782,354 796,308 Z'
    ];
    continents.forEach(function (d) {
      svg.appendChild(svgEl('path', { d: d, fill: '#151c26', stroke: '#232d3b', 'stroke-width': 1.2 }));
    });

    svgFocusRing = svgEl('circle', { cx: -50, cy: -50, r: 24, fill: 'rgba(248,81,73,.14)', stroke: RED, 'stroke-width': 1.5, 'stroke-dasharray': '4 3', visibility: 'hidden' });
    svg.appendChild(svgFocusRing);

    var labelOffsets = {
      Toronto: [-12, -11, 'end'],
      'New York': [12, 13, 'start'],
      London: [-10, -10, 'end'],
      Frankfurt: [12, 13, 'start'],
      'San Francisco': [0, 15, 'middle'],
      'Sao Paulo': [0, 15, 'middle'],
      Lagos: [0, 15, 'middle'],
      Mumbai: [0, 15, 'middle'],
      Singapore: [0, 15, 'middle'],
      Tokyo: [0, 15, 'middle'],
      Sydney: [0, 16, 'middle']
    };
    config.cities.forEach(function (c) {
      var pt = project(c.lat, c.lng);
      var off = labelOffsets[c.name] || [0, 15, 'middle'];
      var lbl = svgEl('text', { x: pt[0] + off[0], y: pt[1] + off[1], fill: '#8b949e', 'font-size': 10, 'text-anchor': off[2], 'font-family': 'system-ui, sans-serif' });
      lbl.textContent = c.name;
      svg.appendChild(lbl);
    });

    config.users.forEach(function (u) {
      var pt = project(u.lat, u.lng);
      var dot = svgEl('circle', { cx: pt[0], cy: pt[1], r: 3.6, fill: GREEN, 'fill-opacity': 0.8, stroke: '#04130a', 'stroke-width': 0.6 });
      var title = svgEl('title', {});
      title.textContent = 'User ' + (u.id + 1) + ' · ' + u.city + ' · ' + u.browser;
      dot.appendChild(title);
      svg.appendChild(dot);
      svgDots.push(dot);
      markerRed.push(false);
    });

    container.appendChild(svg);
    container.appendChild(el('div', 'offline-badge', 'offline SVG map · no external tiles'));
  }

  function ago(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + 's ago';
    if (s < 3600) return Math.round(s / 60) + 'm ago';
    return Math.round(s / 3600) + 'h ago';
  }

  function api(method, path) {
    return fetch(path, { method: method }).then(function (res) { return res.json(); });
  }

  function renderUsers(flags) {
    var count = hasLeaflet ? markers.length : svgDots.length;
    for (var i = 0; i < count; i++) {
      var red = flags.charAt(i) === '1';
      if (red === markerRed[i]) continue;
      markerRed[i] = red;
      if (hasLeaflet) {
        markers[i].setStyle({ color: red ? RED : GREEN, fillColor: red ? RED : GREEN, radius: red ? 6 : 4 });
        if (red) markers[i].bringToFront();
      } else {
        svgDots[i].setAttribute('fill', red ? RED : GREEN);
        svgDots[i].setAttribute('r', red ? '5.4' : '3.6');
      }
    }
  }

  function renderExhibitBar(exhibit) {
    if (!exhibit) return;
    var bar = $('exhibit-bar');
    bar.replaceChildren();
    bar.appendChild(el('span', 'exhibit-pill', exhibit.mode === 'local' ? 'LOCAL EXHIBIT' : 'WORKERS AI'));
    var ex = el('span', '');
    ex.appendChild(el('b', '', 'Exercised: '));
    ex.appendChild(document.createTextNode(exhibit.exercised.join(', ')));
    bar.appendChild(ex);
    var mk = el('span', '');
    mk.appendChild(el('b', '', 'Mocked: '));
    mk.appendChild(document.createTextNode(exhibit.mocked.join(', ')));
    bar.appendChild(mk);
    var pol = el('span', '');
    pol.appendChild(el('b', '', 'Policy: '));
    pol.appendChild(document.createTextNode(exhibit.threshold_note));
    bar.appendChild(pol);
  }

  function renderDeploys(state) {
    var box = $('deploys');
    box.replaceChildren();
    var suspect = state.incident && state.incident.status === 'awaiting_approval' ? state.incident.suspect_version : null;
    state.deploys.forEach(function (d) {
      var row = el('div', 'deploy' + (d.rolled_back ? ' rolled' : ''));
      row.appendChild(el('span', 'v', d.version));
      var what = el('span', 'what', d.summary);
      if (d.rolled_back) what.appendChild(el('span', 'chip rolled', 'ROLLED BACK'));
      else if (d.version === suspect) what.appendChild(el('span', 'chip suspect', 'SUSPECT'));
      row.appendChild(what);
      row.appendChild(el('span', 'meta', d.author + ' · ' + ago(state.now - d.ts)));
      box.appendChild(row);
    });
  }

  function sourceLabel(m) {
    if (m.source === 'mocked') return 'mocked · ' + (m.model || 'local deterministic replay');
    if (m.source === 'simulated') return 'simulated actor · no real infrastructure';
    if (m.source === 'exercised') return m.model ? 'exercised · ' + m.model.split('/').pop() : 'exercised · plain code, no model';
    if (m.model) return m.model.split('/').pop();
    if (m.agent === 'Human' || m.agent === 'On-call') return 'simulated actor';
    return 'plain code, no model';
  }

  function renderIncident(state) {
    var inc = state.incident;
    var key = inc ? [inc.id, inc.status, inc.messages.length, inc.pending.join(','), inc.suspect_version, inc.tier].join('|') : 'none';
    if (key === timelineKey) return;
    timelineKey = key;

    var headline = $('headline'), timeline = $('timeline'), verdict = $('verdict');
    timeline.replaceChildren();
    verdict.replaceChildren();

    if (!inc) {
      headline.textContent = '';
      timeline.appendChild(el('div', 'empty', state.can_break
        ? 'No incident. Every user is healthy. Deploy a bad change to start the exhibit.'
        : 'A bad change is live. Waiting for enough users to report failures...'));
      return;
    }

    headline.className = inc.status === 'resolved' ? 'resolved' : '';
    headline.textContent = (inc.status === 'resolved' ? 'Resolved: ' : 'Incident #' + inc.id + ': ') + inc.headline;

    inc.messages.forEach(function (m) {
      var row = el('div', 'msg');
      row.style.setProperty('--c', COLORS[m.agent] || '#8b949e');
      var who = el('div', 'who', m.agent === 'Human' ? 'Human' : m.agent === 'On-call' ? 'On-call engineer (simulated)' : m.agent === 'Policy' ? 'Policy' : m.agent + ' agent');
      who.appendChild(el('span', 'when', '+' + Math.max(0, Math.round((m.ts - inc.opened_ts) / 1000)) + 's'));
      row.appendChild(who);
      row.appendChild(el('div', 'model', sourceLabel(m)));
      row.appendChild(el('div', 'text', m.text));
      timeline.appendChild(row);
    });
    if (inc.pending.length) {
      timeline.appendChild(el('div', 'pending', inc.pending.join(', ') + (inc.pending.length > 1 ? ' agents investigating in parallel' : ' agent deciding')));
    }
    timeline.scrollTop = timeline.scrollHeight;

    if (inc.status !== 'awaiting_approval') return;

    // Confidence meter and the evidence behind it.
    if (typeof inc.confidence === 'number') {
      var pct = Math.round(inc.confidence * 100);
      var tierName = { rollback: 'one-click rollback', review: 'human review (auto-rollback refused)', escalate: 'escalate (rollback refused)' }[inc.tier];
      var box = el('div', 'conf ' + inc.tier);
      box.appendChild(el('div', 'conf-head', 'Confidence ' + pct + '% · ' + tierName));
      box.appendChild(el('div', 'conf-note', '85-point threshold is hand-weighted policy, not calibrated accuracy.'));
      var bar = el('div', 'bar');
      var fill = el('div', 'fill');
      fill.style.width = pct + '%';
      bar.appendChild(fill);
      box.appendChild(bar);
      (inc.evidence || []).forEach(function (e) {
        var line = el('div', 'ev ' + (e.points === e.max ? 'full' : e.points > 0 ? 'part' : 'zero'));
        line.appendChild(el('span', 'ev-label', e.label));
        line.appendChild(el('span', 'ev-pts', e.points + '/' + e.max));
        box.appendChild(line);
      });
      verdict.appendChild(box);
    }

    // Actions depend on the tier.
    var summaries = {};
    state.deploys.forEach(function (d) { summaries[d.version] = d.summary; });
    var button = function (cls, label, path) {
      var b = el('button', cls, label);
      b.addEventListener('click', function () { act(path); });
      verdict.appendChild(b);
    };
    if (inc.tier === 'rollback') {
      button('approve', 'Approve rollback of ' + inc.suspect_version + ' (simulated)', '/api/approve');
    } else if (inc.tier === 'review') {
      verdict.appendChild(el('div', 'refusal-note', 'One-click rollback refused: evidence is below the 85-point policy threshold. Pick a candidate manually or page on-call.'));
      (inc.candidates || []).forEach(function (v) {
        var live = state.deploys.some(function (d) { return d.version === v && !d.rolled_back; });
        if (live) button('choice', 'Roll back ' + v + ': ' + summaries[v] + (v === inc.suspect_version ? ' (suspect)' : ''), '/api/approve?version=' + v);
      });
      button('page', 'Page on-call engineer instead (simulated)', '/api/page');
    } else {
      verdict.appendChild(el('div', 'refusal-note', 'Rollback refused: insufficient evidence to blame any recent deploy.'));
      button('page', 'Page on-call engineer (simulated)', '/api/page');
    }
  }

  function focusMap(state) {
    var inc = state.incident;
    var key = inc ? inc.id + ':' + inc.status : 'none';
    var wasOpen = focusKey.indexOf('resolved') === -1 && focusKey !== 'none' && focusKey !== '';
    if (key === focusKey) return;
    focusKey = key;
    if (inc && inc.status !== 'resolved' && inc.signature.city && cities[inc.signature.city]) {
      var c = cities[inc.signature.city];
      if (hasLeaflet) {
        map.flyTo([c.lat, c.lng], 5, { duration: 1.2 });
      } else if (svgFocusRing) {
        var pt = project(c.lat, c.lng);
        svgFocusRing.setAttribute('cx', String(pt[0]));
        svgFocusRing.setAttribute('cy', String(pt[1]));
        svgFocusRing.setAttribute('visibility', 'visible');
      }
    } else if (wasOpen || !inc) {
      if (hasLeaflet) {
        map.flyTo(WORLD_VIEW.center, WORLD_VIEW.zoom, { duration: 1.2 });
      } else if (svgFocusRing) {
        svgFocusRing.setAttribute('visibility', 'hidden');
      }
    }
  }

  function render(state) {
    if (!state || !state.stats) return;
    var red = state.status === 'red';
    $('pill').className = red ? 'red' : '';
    $('pill').textContent = red ? 'INCIDENT IN PROGRESS' : 'ALL SYSTEMS GREEN';
    $('s-users').textContent = state.stats.users;
    $('s-visits').textContent = state.stats.visits;
    $('s-failures').textContent = state.stats.failures;
    $('s-failures').style.color = state.stats.failures > 2 ? RED : '';
    $('break').disabled = !state.can_break;
    $('scenario').disabled = !state.can_break;
    renderExhibitBar(state.exhibit);
    renderUsers(state.users);
    renderDeploys(state);
    renderIncident(state);
    focusMap(state);
  }

  function act(path) {
    if (busy) return;
    busy = true;
    api('POST', path).then(function (state) { timelineKey = ''; render(state); })
      .catch(function () {})
      .then(function () { busy = false; });
  }

  $('break').addEventListener('click', function () {
    var chosen = $('scenario').value;
    act(chosen === '' ? '/api/break' : '/api/break?scenario=' + encodeURIComponent(chosen));
  });
  $('reset').addEventListener('click', function () { act('/api/reset'); });

  api('GET', '/api/config').then(function (config) {
    config.cities.forEach(function (c) { cities[c.name] = c; });
    if (Array.isArray(config.scenarios)) {
      var select = $('scenario');
      config.scenarios.forEach(function (s) {
        var opt = document.createElement('option');
        opt.value = String(s.id);
        opt.textContent = 'Scenario ' + s.id + ': ' + s.label;
        select.appendChild(opt);
      });
    }
    if (hasLeaflet) {
      config.users.forEach(function (u) {
        var marker = L.circleMarker([u.lat, u.lng], {
          radius: 4, weight: 1, color: GREEN, fillColor: GREEN, fillOpacity: 0.75
        }).addTo(map);
        marker.bindTooltip('User ' + (u.id + 1) + ' · ' + u.city + ' · ' + u.browser);
        markers.push(marker);
        markerRed.push(false);
      });
    } else {
      buildOfflineMap(config);
    }
    // Each tick asks the Worker to run one second of simulated traffic.
    var tick = function () { api('POST', '/api/tick').then(render).catch(function () {}); };
    tick();
    setInterval(tick, 1000);
  });
})();
</script>
</body>
</html>`;
