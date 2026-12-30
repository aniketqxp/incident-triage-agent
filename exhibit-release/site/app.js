// Browser-only Incident Room static replay.
// Reads window.INCIDENT_REPLAY_DATA (generated from src/{policy,local-agents,scenarios}.ts)
// and enforces the same approval-gate and elimination rules with zero network calls.

(function () {
  var DATA = window.INCIDENT_REPLAY_DATA;
  if (!DATA) {
    document.body.textContent = 'Missing replay-data.js.';
    return;
  }

  var COLORS = {
    CrowdMind: '#bc8cff',
    Probe: '#39c5cf',
    Traffic: '#58a6ff',
    Deploy: '#d29922',
    Code: '#3fb950',
    Coordinator: '#f6821f',
    Reviewer: '#e3b341',
    Policy: '#c9d1d9',
    Human: '#ff7b72',
    'On-call': '#ff7b72'
  };
  var GREEN = '#3fb950';
  var RED = '#f85149';

  var $ = function (id) { return document.getElementById(id); };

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

  function ago(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + 's ago';
    if (s < 3600) return Math.round(s / 60) + 'm ago';
    return Math.round(s / 3600) + 'h ago';
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  // Exact mirror of src/policy.ts#validateApproval
  function validateApproval(incident, deploys, chosen) {
    if (!incident || incident.status !== 'awaiting_approval' || incident.tier === 'escalate') {
      return { ok: false, error: 'No rollback is awaiting approval.' };
    }
    if (incident.confidence !== undefined && !Number.isFinite(incident.confidence)) return { ok: false, error: 'Incident confidence is invalid; rollback refused.' };
    if (incident.rollback_ineligible_reason) return { ok: false, error: 'Rollback ineligible: ' + incident.rollback_ineligible_reason };
    if (incident.reproduced === false) return { ok: false, error: 'Rollback ineligible: probe did not reproduce the failure.' };
    var allowed = incident.tier === 'review' ? (incident.candidates ?? []) : [incident.suspect_version];
    var version = chosen ?? incident.suspect_version;
    if (!version) {
      return { ok: false, error: 'That deploy is not a rollback candidate.' };
    }
    var deploy = null;
    for (var i = 0; i < deploys.length; i++) {
      if (deploys[i].version === version && !deploys[i].rolled_back) {
        deploy = deploys[i];
        break;
      }
    }
    if (!deploy || allowed.indexOf(version) === -1) {
      return { ok: false, error: 'That deploy is not a rollback candidate.' };
    }
    return { ok: true, deploy: deploy, version: version };
  }

  // Exact mirror of src/policy.ts#nextEliminationState
  function nextEliminationState(incident, deploys, rolledBackVersion) {
    var left = (incident.candidates || []).filter(function (v) {
      return deploys.some(function (d) { return d.version === v && !d.rolled_back; });
    });
    var nextSuspect = left[left.length - 1];
    var nextTier = left.length ? 'rollback' : 'escalate';
    var message = left.length
      ? rolledBackVersion + ' was not the cause. By elimination the next suspect is ' + nextSuspect + '.'
      : rolledBackVersion + ' was not the cause and no recent deploys are left. No further rollback is recommended: page the on-call engineer.';
    return { nextSuspect: nextSuspect, nextTier: nextTier, message: message };
  }

  function faultHitsUser(fault, user) {
    if (!fault) return false;
    if (fault.match.city && fault.match.city !== user.city) return false;
    if (fault.match.browser && fault.match.browser !== user.browser) return false;
    return true;
  }

  var state = {
    activeScenario: null,
    deploys: clone(DATA.baselineDeploys),
    fault: null,
    incident: null,
    stats: { users: DATA.users.length, visits: 0, failures: 0 },
    refusalAttemptText: ''
  };

  var svgDots = [];
  var svgFocusRing = null;
  var cityMap = {};
  DATA.cities.forEach(function (c) { cityMap[c.name] = c; });

  function buildOfflineMap() {
    var container = $('map');
    container.replaceChildren();
    var svg = svgEl('svg', {
      viewBox: '0 0 1000 500',
      class: 'offline-map',
      role: 'img',
      'aria-label': 'Synthetic user world map'
    });

    for (var gx = 50; gx < 1000; gx += 50) {
      svg.appendChild(svgEl('line', {
        x1: gx, y1: 0, x2: gx, y2: 500,
        stroke: gx % 100 === 0 ? '#1c232d' : '#131820',
        'stroke-width': 1
      }));
    }
    for (var gy = 50; gy < 500; gy += 50) {
      svg.appendChild(svgEl('line', {
        x1: 0, y1: gy, x2: 1000, y2: gy,
        stroke: gy % 100 === 0 ? '#1c232d' : '#131820',
        'stroke-width': 1
      }));
    }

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

    svgFocusRing = svgEl('circle', {
      cx: -50, cy: -50, r: 24,
      fill: 'rgba(248,81,73,.14)',
      stroke: RED,
      'stroke-width': 1.5,
      'stroke-dasharray': '4 3',
      visibility: 'hidden'
    });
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
    DATA.cities.forEach(function (c) {
      var pt = project(c.lat, c.lng);
      var off = labelOffsets[c.name] || [0, 15, 'middle'];
      var lbl = svgEl('text', {
        x: pt[0] + off[0],
        y: pt[1] + off[1],
        fill: '#8b949e',
        'font-size': 10,
        'text-anchor': off[2],
        'font-family': 'system-ui, sans-serif'
      });
      lbl.textContent = c.name;
      svg.appendChild(lbl);
    });

    DATA.users.forEach(function (u) {
      var pt = project(u.lat, u.lng);
      var dot = svgEl('circle', {
        cx: pt[0], cy: pt[1], r: 3.6,
        fill: GREEN, 'fill-opacity': 0.8,
        stroke: '#04130a', 'stroke-width': 0.6
      });
      var title = svgEl('title', {});
      title.textContent = 'User ' + (u.id + 1) + ' · ' + u.city + ' · ' + u.browser;
      dot.appendChild(title);
      svg.appendChild(dot);
      svgDots.push(dot);
    });

    container.appendChild(svg);
    container.appendChild(el('div', 'offline-badge', 'offline SVG map · no external tiles'));
  }

  function renderMapState() {
    var activeFault = state.incident && state.incident.status !== 'resolved' ? state.fault : null;
    for (var i = 0; i < DATA.users.length; i++) {
      var hit = faultHitsUser(activeFault, DATA.users[i]);
      svgDots[i].setAttribute('fill', hit ? RED : GREEN);
      svgDots[i].setAttribute('r', hit ? '5.4' : '3.6');
    }
    if (svgFocusRing) {
      var inc = state.incident;
      if (inc && inc.status !== 'resolved' && inc.signature && inc.signature.city && cityMap[inc.signature.city]) {
        var c = cityMap[inc.signature.city];
        var pt = project(c.lat, c.lng);
        svgFocusRing.setAttribute('cx', String(pt[0]));
        svgFocusRing.setAttribute('cy', String(pt[1]));
        svgFocusRing.setAttribute('visibility', 'visible');
      } else {
        svgFocusRing.setAttribute('visibility', 'hidden');
      }
    }
  }

  function sourceLabel(m) {
    if (m.source === 'mocked') return 'recorded mocked investigator · ' + (m.model || 'local-deterministic-mock');
    if (m.source === 'simulated') return 'simulated fixture or action · no real infrastructure';
    if (m.source === 'interactive-policy') return 'interactive policy mirror · plain code';
    if (m.source === 'exercised') return 'recorded policy/detector output · plain code, no model';
    return 'recorded deterministic replay';
  }

  function renderDeploys() {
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
      row.appendChild(el('span', 'meta', d.author + ' · ' + ago(DATA.anchorTs - d.ts)));
      box.appendChild(row);
    });
  }

  function renderIncident() {
    var inc = state.incident;
    var headline = $('headline');
    var timeline = $('timeline');
    var verdict = $('verdict');
    timeline.replaceChildren();
    verdict.replaceChildren();

    if (!inc) {
      headline.className = '';
      headline.textContent = '';
      timeline.appendChild(el(
        'div',
        'empty',
        'No incident loaded. Select one of the five synthetic scenarios and click "Replay scenario".'
      ));
      return;
    }

    headline.className = inc.status === 'resolved' ? 'resolved' : '';
    headline.textContent = (inc.status === 'resolved' ? 'Resolved: ' : 'Incident #' + inc.id + ': ') + inc.headline;

    inc.messages.forEach(function (m) {
      var row = el('div', 'msg');
      row.style.setProperty('--c', COLORS[m.agent] || '#8b949e');
      var whoText = m.agent === 'Human'
        ? 'Human'
        : m.agent === 'On-call'
          ? 'On-call engineer (simulated)'
          : m.agent === 'Policy'
            ? 'Policy'
            : m.agent + ' agent';
      var who = el('div', 'who', whoText);
      who.appendChild(el('span', 'when', '+' + Math.max(0, Math.round((m.ts - inc.opened_ts) / 1000)) + 's'));
      row.appendChild(who);
      row.appendChild(el('div', 'model', sourceLabel(m)));
      row.appendChild(el('div', 'text', m.text));
      timeline.appendChild(row);
    });
    timeline.scrollTop = timeline.scrollHeight;

    if (inc.status !== 'awaiting_approval') return;

    if (typeof inc.confidence === 'number') {
      var pct = Math.round(inc.confidence * 100);
      var tierName = {
        rollback: 'one-click rollback (pending human approval)',
        review: 'human review (one-click rollback refused)',
        escalate: 'escalate (rollback refused)'
      }[inc.tier];
      var box = el('div', 'conf ' + inc.tier);
      box.appendChild(el('div', 'conf-head', 'Policy score ' + pct + '/100 · ' + tierName));
      box.appendChild(el('div', 'conf-note', DATA.thresholds.disclosure));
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

    var summaries = {};
    state.deploys.forEach(function (d) { summaries[d.version] = d.summary; });

    if (inc.tier === 'rollback') {
      var approveBtn = el('button', 'approve', 'Approve rollback of ' + inc.suspect_version + ' (simulated)');
      approveBtn.addEventListener('click', function () { approveRollback(null); });
      verdict.appendChild(approveBtn);
    } else if (inc.tier === 'review') {
      verdict.appendChild(el(
        'div',
        'refusal-note',
        (inc.rollback_ineligible_reason ? 'Rollback refused: ' + inc.rollback_ineligible_reason : 'One-click rollback refused: evidence is below the 85-point policy threshold. Choose a candidate manually or page on-call.')
      ));
      (inc.candidates || []).forEach(function (v) {
        var live = state.deploys.some(function (d) { return d.version === v && !d.rolled_back; });
        if (!live) return;
        var label = 'Roll back ' + v + ': ' + summaries[v] + (v === inc.suspect_version ? ' (suspect)' : '');
        var btn = el('button', 'choice', label);
        btn.addEventListener('click', function () { approveRollback(v); });
        verdict.appendChild(btn);
      });
      var pageBtn = el('button', 'page', 'Page on-call engineer instead (simulated)');
      pageBtn.addEventListener('click', pageOnCall);
      verdict.appendChild(pageBtn);
    } else {
      verdict.appendChild(el(
        'div',
        'refusal-note',
        'Rollback refused: insufficient evidence (policy score ' + Math.round(inc.confidence * 100) + '/100) to blame any recent deploy.'
      ));
      var testRefuse = el('button', 'refuse-test', 'Verify gate: attempt blocked rollback');
      testRefuse.addEventListener('click', function () {
        var check = validateApproval(state.incident, state.deploys, 'v42');
        state.refusalAttemptText = 'Policy gate refused rollback: "' + check.error + '" (ok=' + check.ok + ')';
        render();
      });
      verdict.appendChild(testRefuse);
      if (state.refusalAttemptText) {
        verdict.appendChild(el('div', 'refusal-confirmed', state.refusalAttemptText));
      }
      var escBtn = el('button', 'page', 'Page on-call engineer (simulated)');
      escBtn.addEventListener('click', pageOnCall);
      verdict.appendChild(escBtn);
    }
  }

  function render() {
    var open = state.incident && state.incident.status !== 'resolved';
    $('pill').className = open ? 'red' : '';
    $('pill').textContent = open ? 'INCIDENT IN PROGRESS' : 'ALL SYSTEMS GREEN';
    $('s-users').textContent = String(state.stats.users);
    $('s-visits').textContent = String(state.stats.visits);
    $('s-failures').textContent = String(state.stats.failures);
    $('s-failures').style.color = open ? RED : '';
    renderMapState();
    renderDeploys();
    renderIncident();
  }

  function loadScenario(id) {
    var sc = DATA.scenarios[Number(id)] || DATA.scenarios[0];
    state.activeScenario = sc;
    state.deploys = clone(sc.deploys);
    state.fault = clone(sc.fault);
    state.incident = clone(sc.incident);
    state.stats = clone(sc.stats);
    state.refusalAttemptText = '';
    $('scenario-note').textContent = sc.note;
    render();
  }

  function resetAll() {
    state.activeScenario = null;
    state.deploys = clone(DATA.baselineDeploys);
    state.fault = null;
    state.incident = null;
    state.stats = { users: DATA.users.length, visits: 0, failures: 0 };
    state.refusalAttemptText = '';
    render();
  }

  function approveRollback(chosen) {
    var check = validateApproval(state.incident, state.deploys, chosen);
    if (!check.ok) {
      state.refusalAttemptText = 'Policy gate refused rollback: "' + check.error + '" (ok=' + check.ok + ')';
      render();
      return;
    }
    var inc = state.incident;
    check.deploy.rolled_back = true;
    var nowTs = Math.max(inc.opened_ts + 7500, inc.messages[inc.messages.length - 1].ts + 500);
    inc.messages.push({
      agent: 'Human',
      text: 'Approved simulated rollback of ' + check.version + ' (no real infrastructure touched).',
      ts: nowTs,
      source: 'simulated'
    });

    if (state.fault && state.fault.version === check.version) {
      state.fault = null;
      inc.status = 'resolved';
      inc.resolved_ts = nowTs + 1000;
      state.stats.failures = 0;
      inc.messages.push({
        agent: 'Probe',
        text: 'Retried ' + state.activeScenario.probeLabel + ': ' + DATA.thresholds.probeAttempts + '/' + DATA.thresholds.probeAttempts + ' succeeded (simulated static replay).',
        ts: nowTs + 1000,
        source: 'simulated'
      });
    } else {
      inc.messages.push({
        agent: 'Probe',
        text: 'Retried ' + state.activeScenario.probeLabel + ': still failing with ' + (state.fault ? state.fault.error : 'error') + '.',
        ts: nowTs + 1000,
        source: 'simulated'
      });
      var next = nextEliminationState(inc, state.deploys, check.version);
      inc.confidence = undefined;
      inc.evidence = undefined;
      inc.suspect_version = next.nextSuspect;
      inc.tier = next.nextTier;
      inc.messages.push({
        agent: 'Policy',
        text: next.message,
        ts: nowTs + 1500,
        source: 'interactive-policy'
      });
    }
    render();
  }

  function pageOnCall() {
    var inc = state.incident;
    if (!inc || inc.status !== 'awaiting_approval') return;
    var nowTs = Math.max(inc.opened_ts + 7500, inc.messages[inc.messages.length - 1].ts + 500);
    inc.messages.push({
      agent: 'Human',
      text: 'Paged the on-call engineer.',
      ts: nowTs,
      source: 'simulated'
    });
    var culprit = null;
    if (state.fault && state.fault.version) {
      for (var i = 0; i < state.deploys.length; i++) {
        if (state.deploys[i].version === state.fault.version) {
          culprit = state.deploys[i];
          break;
        }
      }
    }
    if (culprit) culprit.rolled_back = true;
    inc.messages.push({
      agent: 'On-call',
      text: culprit
        ? 'Traced the failure to ' + culprit.version + ' (' + culprit.summary + ') by hand and simulated rollback.'
        : (state.fault && state.fault.mitigation) || 'Investigated and mitigated the failure by hand (simulated).',
      ts: nowTs + 1000,
      source: 'simulated'
    });
    state.fault = null;
    inc.status = 'resolved';
    inc.resolved_ts = nowTs + 2000;
    state.stats.failures = 0;
    inc.messages.push({
      agent: 'Probe',
      text: 'Retried ' + state.activeScenario.probeLabel + ': ' + DATA.thresholds.probeAttempts + '/' + DATA.thresholds.probeAttempts + ' succeeded (simulated static replay).',
      ts: nowTs + 2000,
      source: 'simulated'
    });
    render();
  }

  function renderBoundaryInspector(activeIdx) {
    var grid = $('boundary-grid');
    var detail = $('boundary-detail');
    grid.replaceChildren();
    detail.replaceChildren();

    DATA.boundaryCases.forEach(function (bc, idx) {
      var btn = el('button', 'b-card' + (idx === activeIdx ? ' active' : ''));
      btn.appendChild(el('div', 'b-score ' + bc.tier, bc.percent + '/100'));
      btn.appendChild(el('div', 'b-tier', bc.tier));
      btn.addEventListener('click', function () { renderBoundaryInspector(idx); });
      grid.appendChild(btn);
    });

    var current = DATA.boundaryCases[activeIdx];
    detail.appendChild(el('div', 'conf-head', current.label));
    if (current.ineligibleReason) detail.appendChild(el('div', 'hint', current.ineligibleReason));
    current.evidence.forEach(function (e) {
      var line = el('div', 'ev ' + (e.points === e.max ? 'full' : e.points > 0 ? 'part' : 'zero'));
      line.appendChild(el('span', 'ev-label', e.label));
      line.appendChild(el('span', 'ev-pts', e.points + '/' + e.max));
      detail.appendChild(line);
    });
  }

  DATA.guardCases.forEach(function (fixture) {
    var box = el('div', 'prov-box');
    box.appendChild(el('strong', '', fixture.label + ': policy score ' + fixture.percent + '/100 · ' + fixture.tier));
    if (fixture.attributionText) box.appendChild(el('div', '', 'Code finding: ' + fixture.attributionText + ' Extracted: ' + fixture.codeNamed.join(', ')));
    if (fixture.attributionText) box.appendChild(el('div', '', fixture.evidence[4].label + ': ' + fixture.evidence[4].points + '/' + fixture.evidence[4].max));
    box.appendChild(el('div', '', fixture.ineligibleReason || (fixture.attributionText ? 'No eligibility guard applies.' : 'No eligibility guard applies.')));
    box.appendChild(el('div', '', 'Approval: ' + (fixture.approval.ok ? 'permitted' : fixture.approval.error)));
    $('guard-cases').appendChild(box);
  });

  // Initialize controls
  var select = $('scenario');
  DATA.scenarios.forEach(function (sc) {
    var opt = el('option', '', 'Scenario ' + sc.id + ': ' + sc.label + ' (policy score ' + sc.scorePercent + '/100 · ' + sc.tier + ')');
    opt.value = String(sc.id);
    select.appendChild(opt);
  });
  $('scenario-note').textContent = DATA.scenarios[0].note;
  select.addEventListener('change', function () {
    var sc = DATA.scenarios[Number(select.value)] || DATA.scenarios[0];
    $('scenario-note').textContent = sc.note;
  });
  $('play').addEventListener('click', function () { loadScenario(select.value); });
  $('reset').addEventListener('click', resetAll);

  // Narrow screens: scenario selector and decision flow come before diagnostics.
  // Moving the node (not CSS order) keeps reading and keyboard order in step.
  var narrow = window.matchMedia('(max-width: 980px)');
  function placeColumns() {
    var layout = document.querySelector('.layout');
    var left = layout.querySelector('.left');
    var right = layout.querySelector('.right');
    if (narrow.matches) layout.insertBefore(right, left);
    else layout.insertBefore(left, right);
  }
  narrow.addEventListener('change', placeColumns);
  placeColumns();

  buildOfflineMap();
  renderBoundaryInspector(2); // Default highlight: 84 -> review boundary
  render();
})();
