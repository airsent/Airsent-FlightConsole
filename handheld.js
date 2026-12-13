/* Handheld console (ROG Ally): the same pages and the same telemetry feed as
   the desktop console, laid out around a 7-inch touch screen instead of
   shrunk from it. One /telem socket feeds every view, so switching pages is
   instant and the link never drops between pages.
   Read-only by design for now: the handheld login carries no presence token,
   demo-isolation.js blocks the command socket for this role, and flight
   controls arrive with the Ally's physical buttons in a later change. */
(() => {
  'use strict';
  const role = (localStorage.getItem('airsentMode') || '').toLowerCase();
  if (!role) { location.replace('index.html'); return; }

  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const finite = n => typeof n === 'number' && Number.isFinite(n);
  const fmt = (n, digits = 1) => finite(n) ? n.toFixed(digits) : '--';

  /* ── pages ─────────────────────────────────────────────────────────────── */
  const icon = path => `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
  const PAGES = [
    ['dashboard', 'Dash', icon('<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/>')],
    ['pilot', 'Pilot', icon('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3v4M12 17v4"/>')],
    ['mission', 'Mission', icon('<path d="M4 19c4-1 4-6 8-7s4-5 8-6"/><circle cx="4" cy="19" r="2"/><circle cx="20" cy="6" r="2"/>')],
    ['health', 'Health', icon('<path d="M3 12h4l2.5-6 4 12L16 12h5"/>')],
    ['failsafe', 'Failsafe', icon('<path d="M12 3l8 3v6c0 4.5-3.5 7.5-8 9-4.5-1.5-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/>')],
    ['preflight', 'Preflight', icon('<path d="M5 4h14v17H5z"/><path d="M9 12l2 2 4-4"/>')],
    ['logs', 'Logs', icon('<path d="M5 4h14v17H5z"/><path d="M8.5 9h7M8.5 13h7M8.5 17h4"/>')],
    ['parameters', 'Params', icon('<path d="M4 7h10M18 7h2M4 12h4M12 12h8M4 17h12M20 17h0"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="17" r="2"/>')],
    ['sensors', 'Sensors', icon('<circle cx="12" cy="12" r="2.5"/><path d="M7.5 7.5a6.4 6.4 0 000 9M16.5 7.5a6.4 6.4 0 010 9M5 5a10 10 0 000 14M19 5a10 10 0 010 14"/>')],
  ];
  let active = 'dashboard';
  const nav = $('bottomNav');
  nav.innerHTML = PAGES.map(([id, label, svg]) =>
    `<button type="button" data-page="${id}" aria-label="${label}">${svg}<span>${label}</span></button>`).join('');
  nav.addEventListener('click', e => {
    const btn = e.target.closest('button[data-page]');
    if (btn) show(btn.dataset.page);
  });
  function show(page) {
    if (!PAGES.some(([id]) => id === page)) page = 'dashboard';
    active = page;
    if (location.hash !== '#/' + page) history.replaceState(null, '', '#/' + page);
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + page));
    nav.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.page === page));
    $('views').scrollTop = 0;
    render();
    if (page === 'dashboard' || page === 'mission' || page === 'pilot') ensureMap(page);
  }
  addEventListener('hashchange', () => show(location.hash.replace('#/', '') || 'dashboard'));

  $('signOut').onclick = () => {
    localStorage.removeItem('airsentMode');
    localStorage.removeItem('airsentPresenceToken');
    location.replace('index.html');
  };

  /* ── telemetry: same relay, same freshness rules as telemetry.js ──────── */
  let frame = {}, receivedAt = 0, socket = null, connecting = false, reconnectTimer = null;
  let firstFix = null;               // session start point, for distance readout
  const trail = [];
  const sessionLog = [];
  let lastArmed = null, lastMode = null, lastPx = null, lastLink = null;
  let followMap = true, widgetPanelOpen = false;
  const hiddenWidgets = new Set(JSON.parse(localStorage.getItem('airsent-handheld-widgets') || '[]'));

  function log(text) {
    sessionLog.unshift({ at: new Date(), text });
    if (sessionLog.length > 200) sessionLog.pop();
    if (active === 'logs') render();
  }
  const feedFresh = () => finite(frame.telemetry_age) && frame.telemetry_age >= 0 && frame.telemetry_age < 2
    && receivedAt && (Date.now() - receivedAt) < 4000;
  const pxOk = () => feedFresh() && frame.pixhawk_connected === true;

  function connect() {
    if (connecting || (socket && socket.readyState <= 1)) return;
    connecting = true;
    const ws = new WebSocket(window.airsentApiUrl('/telem', true));
    socket = ws;
    ws.onopen = () => { connecting = false; if (lastLink !== true) { lastLink = true; log('Telemetry link connected'); } render(); };
    ws.onmessage = event => {
      if (socket !== ws) return;
      try { onFrame(JSON.parse(event.data)); } catch (e) { /* bad frame: keep the last good one */ }
    };
    const drop = () => {
      if (socket !== ws) return;
      socket = null; connecting = false;
      if (lastLink !== false) { lastLink = false; log('Telemetry link lost — reconnecting'); }
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connect, 1000);
      render();
    };
    ws.onclose = drop;
    ws.onerror = drop;
  }

  function onFrame(data) {
    frame = data || {};
    receivedAt = Date.now();
    if (pxOk()) {
      if (lastPx !== true) { lastPx = true; log('Pixhawk connected'); }
      if (finite(data.armed) || typeof data.armed === 'boolean') {
        if (lastArmed !== null && lastArmed !== !!data.armed) log(data.armed ? 'Aircraft ARMED' : 'Aircraft disarmed');
        lastArmed = !!data.armed;
      }
      if (data.flight_mode && lastMode !== null && lastMode !== data.flight_mode) log('Flight mode → ' + data.flight_mode);
      if (data.flight_mode) lastMode = data.flight_mode;
      if (finite(data.lat) && finite(data.lon) && !(data.lat === 0 && data.lon === 0)) {
        if (!firstFix) firstFix = [data.lat, data.lon];
        const last = trail[trail.length - 1];
        if (!last || Math.abs(last[0] - data.lat) > 1e-6 || Math.abs(last[1] - data.lon) > 1e-6) {
          trail.push([data.lat, data.lon]);
          if (trail.length > 600) trail.shift();
        }
      }
    } else if (feedFresh() && lastPx !== false) {
      lastPx = false; log('Pixhawk offline');
    }
    scheduleRender();
  }

  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    setTimeout(() => { renderQueued = false; render(); }, 200);
  }
  setInterval(render, 1000);   // staleness must show even when frames stop

  /* ── shared bits ───────────────────────────────────────────────────────── */
  function alerts() {
    const out = [];
    if (!feedFresh()) out.push(['bad', receivedAt ? 'Telemetry feed stale — showing last frame' : 'Waiting for telemetry…']);
    else if (!pxOk()) out.push(['bad', 'Pixhawk offline — no flight controller connection']);
    if (pxOk() && finite(frame.battery) && frame.battery < 20) out.push(['warn', `Low battery — ${Math.round(frame.battery)}% remaining`]);
    if (pxOk() && frame.ekf_healthy === false) out.push(['warn', 'EKF degraded']);
    if (pxOk() && frame.fix_type === 'NO FIX') out.push(['warn', 'GPS has no fix']);
    return out;
  }
  const alertHtml = () => alerts().map(([level, text]) =>
    `<div class="alert ${level === 'bad' ? 'bad' : ''}" role="alert">${esc(text)}</div>`).join('');
  const card = (label, value, note = '', cls = '') =>
    `<div class="card ${cls}"><div class="label">${label}</div><div class="value">${value}</div>${note ? `<div class="note">${note}</div>` : ''}</div>`;
  const row = (name, detail, state, stateCls) =>
    `<div class="row"><div class="name">${esc(name)}</div><div class="detail">${esc(detail)}</div><div class="state ${stateCls}">${esc(state)}</div></div>`;
  const sensorState = ok => ok ? ['NOMINAL', 'ok'] : ['OFFLINE', 'bad'];

  function distanceFromStart() {
    if (!firstFix || !finite(frame.lat) || !finite(frame.lon)) return null;
    const rad = Math.PI / 180, R = 6371000;
    const dLat = (frame.lat - firstFix[0]) * rad, dLon = (frame.lon - firstFix[1]) * rad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(firstFix[0] * rad) * Math.cos(frame.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  /* ── maps (dashboard + mission share the vendored Leaflet) ────────────── */
  const maps = {};
  function ensureMap(page) {
    const el = $(page + 'Map');
    if (!el || typeof L === 'undefined') return;
    if (!maps[page]) {
      const map = L.map(el, { zoomControl: true, attributionControl: true }).setView([33.4242, -111.9281], 16);
      window.airsentMapLayer(map);
      maps[page] = {
        map,
        marker: L.circleMarker([33.4242, -111.9281], { radius: 10, color: '#35e59b', weight: 3, fillColor: '#35e59b', fillOpacity: .35 }).addTo(map),
        line: L.polyline([], { color: '#35e59b', weight: 3, opacity: .7 }).addTo(map),
        centred: false,
      };
      window.airsentObserveMap(map);
    }
    updateMap(page);
  }
  function updateMap(page) {
    const m = maps[page];
    if (!m) return;
    if (finite(frame.lat) && finite(frame.lon) && !(frame.lat === 0 && frame.lon === 0)) {
      m.marker.setLatLng([frame.lat, frame.lon]);
      m.line.setLatLngs(trail);
      if (!m.centred) { m.map.setView([frame.lat, frame.lon], 17); m.centred = true; }
      else if (followMap) m.map.panTo([frame.lat, frame.lon], { animate: false });
    }
  }

  /* ── views ─────────────────────────────────────────────────────────────── */
  function motorRows() {
    const escT = frame.esc_telemetry;
    const linkFresh = escT?.connected === true && finite(escT.age) && escT.age >= 0 && escT.age < 2;
    const range = frame.mot_pwm || {};
    const lo = finite(range.min) ? range.min : 1100, hi = finite(range.max) && range.max > lo ? range.max : 1940;
    let html = '';
    for (let id = 1; id <= 4; id++) {
      const pwm = pxOk() && finite(frame['m' + id]) ? Math.floor(frame['m' + id]) : null;
      const ch = escT?.channels?.find(c => c.channel === id);
      const rpm = linkFresh && ch?.connected === true && finite(ch.age) && ch.age < 2 && finite(ch.rpm)
        ? Math.round(ch.rpm).toLocaleString('en-US') + ' rpm' : '-- rpm';
      const pct = pwm === null || pwm <= 0 ? 0 : Math.max(0, Math.min(100, (pwm - lo) / (hi - lo) * 100));
      html += `<div class="motor"><div class="name">Motor ${id}</div>
        <div class="track"><div class="fill" style="width:${pct.toFixed(0)}%"></div></div>
        <div class="nums">${pwm === null ? '--' : pwm} · ${rpm}</div></div>`;
    }
    return html;
  }


  const mapTools = () => `<div class="map-tools">
      <button type="button" class="chip ${followMap ? 'on' : ''}" data-follow>${followMap ? 'Following aircraft' : 'Follow aircraft'}</button>
    </div>`;

  function extraWidgets() {
    const d = frame, px = pxOk();
    const m = window.AirsentHealthModel ? window.AirsentHealthModel.model(frame) : null;
    const vib = px && ['vib_x', 'vib_y', 'vib_z'].every(k => finite(d[k])) ? Math.max(d.vib_x, d.vib_y, d.vib_z) : null;
    const power = px && finite(d.voltage) && finite(d.current) ? d.voltage * d.current : null;
    const dist = distanceFromStart();
    return [
      ['vibration', 'Vibration', vib === null ? '--' : `${fmt(vib, 2)}<small> m/s²</small>`, 'Max of X/Y/Z'],
      ['wind', 'Wind', px && d.wind && finite(d.wind.speed) ? `${fmt(d.wind.speed)}<small> m/s</small>` : '--',
        px && d.wind && finite(d.wind.direction) ? `From ${Math.round(d.wind.direction)}°` : 'No wind measurement'],
      ['power', 'Power draw', power === null ? '--' : `${Math.round(power)}<small> W</small>`,
        px ? `${fmt(d.voltage)} V · ${fmt(d.current)} A` : ''],
      ['datalink', 'Data link', m ? esc(m.type) : '--',
        m && m.network ? `${esc(m.strength)}${m.percent === null ? '' : ' · ' + Math.round(m.percent) + '%'}${m.rsrp === null ? '' : ' · ' + Math.round(m.rsrp) + ' dBm'}` : 'No network link reported'],
      ['rc', 'RC link', m && m.rcConnected ? '<span class="value ok" style="font-size:inherit">LINKED</span>' : '<span class="value bad" style="font-size:inherit">NO RC</span>',
        m && m.rcPercent !== null ? `Signal ${Math.round(m.rcPercent)}%` : ''],
      ['esc', 'ESC telemetry', m ? `${m.escCount}<small> / 4</small>` : '--', m && m.escError ? esc(m.escError) : 'Channels reporting'],
      ['optflow', 'Optical flow', px && finite(d.of_quality) ? `${d.of_quality}<small>%</small>` : '--', 'Quality'],
      ['cameras', 'Cameras', feedFresh() ? `${(d.front_cam_active ? 1 : 0) + (d.down_cam_active ? 1 : 0)}<small> / 2</small>` : '--',
        `Front ${d.front_cam_active ? 'OK' : '—'} · Down ${d.down_cam_active ? 'OK' : '—'}`],
      ['cpu', 'Jetson CPU', feedFresh() && finite(d.cpu) ? `${Math.round(d.cpu)}<small>%</small>` : '--',
        feedFresh() && finite(d.telemetry_age) ? `Feed age ${Math.round(d.telemetry_age * 1000)} ms` : ''],
      ['position', 'Position', px && finite(d.lat) ? d.lat.toFixed(5) : '--',
        px && finite(d.lon) ? d.lon.toFixed(5) : ''],
      ['distance', 'From start', dist === null ? '--' : dist < 1000 ? `${Math.round(dist)}<small> m</small>` : `${fmt(dist / 1000, 2)}<small> km</small>`,
        'First fix this session'],
      ['rtk', 'RTK corrections', m && m.rtkLink.online ? '<span class="value ok" style="font-size:inherit">RECEIVING</span>' : '<span class="value warn" style="font-size:inherit">NONE</span>',
        m && m.rtkLink.fix ? 'Fix: ' + esc(m.rtkLink.fix) : ''],
    ];
  }

  const views = {
    dashboard() {
      const d = frame, px = pxOk();
      const battCls = px && finite(d.battery) ? (d.battery < 20 ? 'bad' : d.battery < 35 ? 'warn' : 'ok') : '';
      const battPct = px && finite(d.battery) ? Math.max(0, Math.min(100, d.battery)) : 0;
      const extras = extraWidgets();
      const shown = extras.filter(([id]) => !hiddenWidgets.has(id));
      return `<div class="dash-head"><h2>Dashboard</h2>
          <button type="button" class="chip ${widgetPanelOpen ? 'on' : ''}" data-widget-panel>Widgets ${shown.length}/${extras.length}</button></div>
        <div class="rows" style="margin-bottom:12px">${alertHtml()}</div>
        ${widgetPanelOpen ? `<div class="widget-panel">${extras.map(([id, label]) =>
          `<button type="button" class="chip ${hiddenWidgets.has(id) ? '' : 'on'}" data-widget-toggle="${id}">${label}</button>`).join('')}</div>` : ''}
        <div class="dash-layout">
          <div class="mapwrap"><div class="mapbox dashmap" id="dashboardMap"></div>${mapTools()}</div>
          <div class="rail">
            <div class="card compact"><div class="label">Battery</div>
              <div class="value ${battCls}">${px && finite(d.battery) ? Math.round(d.battery) + '<small>%</small>' : '--'}</div>
              <div class="battbar"><div class="fill ${battCls}" style="width:${battPct.toFixed(0)}%"></div></div>
              <div class="note">${px ? `${fmt(d.voltage)} V · ${fmt(d.current)} A` : ''}</div></div>
            ${card('Mode', px ? esc(d.flight_mode || '--') : '--', px ? (d.armed ? 'ARMED' : 'Disarmed') : '', 'compact')}
            ${card('GPS', px && finite(d.sats) ? `${d.sats}<small> sats</small>` : '--', px ? `${esc(d.fix_type || '—')} · HDOP ${fmt(d.hdop, 2)}` : '', 'compact')}
            ${card('EKF', px ? (d.ekf_healthy ? '<span class="value ok" style="font-size:inherit">HEALTHY</span>' : '<span class="value warn" style="font-size:inherit">DEGRADED</span>') : '--', '', 'compact')}
          </div>
        </div>
        <div class="section"><div class="grid cols-6">
          ${card('Altitude', px ? `${fmt(d.alt)}<small> m</small>` : '--', '', 'compact')}
          ${card('Speed', px ? `${fmt(d.spd)}<small> m/s</small>` : '--', '', 'compact')}
          ${card('Climb', px && finite(d.vspd) ? `${d.vspd >= 0 ? '+' : ''}${fmt(d.vspd)}<small> m/s</small>` : '--', '', 'compact')}
          ${card('Heading', px && finite(d.yaw) ? `${Math.round(((d.yaw % 360) + 360) % 360)}<small>°</small>` : '--', px ? `R ${fmt(d.roll)}° · P ${fmt(d.pitch)}°` : '', 'compact')}
          ${card('Lidar AGL', px && finite(d.rangefinder) ? `${fmt(d.rangefinder_agl ?? d.rangefinder, 2)}<small> m</small>` : '--', '', 'compact')}
          ${card('Jetson CPU', feedFresh() && finite(d.cpu) ? `${Math.round(d.cpu)}<small>%</small>` : '--', feedFresh() && finite(d.telemetry_age) ? `Feed ${Math.round(d.telemetry_age * 1000)} ms` : '', 'compact')}
        </div></div>
        ${shown.length ? `<div class="section"><h3>Widgets</h3><div class="grid cols-4">
          ${shown.map(([, label, value, note]) => card(label, value, note, 'compact')).join('')}
        </div></div>` : ''}
        <div class="section"><h3>Motors</h3><div class="card">${motorRows()}</div></div>`;
    },

    pilot() {
      const d = frame, px = pxOk();
      const vib = px && ['vib_x', 'vib_y', 'vib_z'].every(k => finite(d[k]))
        ? Math.max(d.vib_x, d.vib_y, d.vib_z) : null;
      const roll = px && finite(d.roll) ? d.roll : 0, pitch = px && finite(d.pitch) ? d.pitch : 0;
      const pitchPx = Math.max(-60, Math.min(60, pitch * 2));
      return `<h2>Pilot</h2>
        <p class="sub">Read-only on the handheld for now. Stick and button control comes with the Ally controls change; until then the desktop console and RC remain the control path.</p>
        <div class="rows" style="margin-bottom:14px">${alertHtml()}</div>
        <div class="grid cols-2">
          <div class="card"><div class="label">Attitude</div>
            <div class="horizon-wrap"><div class="horizon">
              <div class="disc" style="transform:rotate(${(-roll).toFixed(1)}deg) translateY(${pitchPx.toFixed(0)}px)"></div>
              <div class="wings"></div>
            </div></div>
            <div class="note" style="text-align:center;font-size:20px">Roll ${px ? fmt(d.roll) : '--'}° · Pitch ${px ? fmt(d.pitch) : '--'}° · Hdg ${px && finite(d.yaw) ? Math.round(((d.yaw % 360) + 360) % 360) + '°' : '--'}</div>
          </div>
          <div class="grid" style="align-content:start">
            ${card('Altitude', px ? `${fmt(d.alt)}<small> m</small>` : '--', px && finite(d.rangefinder) ? `AGL ${fmt(d.rangefinder_agl ?? d.rangefinder, 2)} m` : '', 'hero')}
            ${card('Speed', px ? `${fmt(d.spd)}<small> m/s</small>` : '--', px && finite(d.vspd) ? `Climb ${d.vspd >= 0 ? '+' : ''}${fmt(d.vspd)} m/s` : '')}
            ${card('Battery', px && finite(d.battery) ? `${Math.round(d.battery)}<small>%</small>` : '--', px ? `${fmt(d.voltage)} V · ${fmt(d.current)} A` : '')}
          </div>
        </div>
        <div class="section"><div class="grid cols-4">
          ${card('Mode', px ? esc(d.flight_mode || '--') : '--', px ? (d.armed ? 'ARMED' : 'Disarmed') : '')}
          ${card('GPS', px && finite(d.sats) ? `${d.sats}<small> sats</small>` : '--', px ? `${esc(d.fix_type || '—')} · HDOP ${fmt(d.hdop, 2)}` : '')}
          ${card('Vibration', vib === null ? '--' : `${fmt(vib, 2)}<small> m/s²</small>`, 'Max of X/Y/Z')}
          ${card('Wind', px && d.wind && finite(d.wind.speed) ? `${fmt(d.wind.speed)}<small> m/s</small>` : '--', px && d.wind && finite(d.wind.direction) ? `From ${Math.round(d.wind.direction)}°` : 'No wind measurement reported')}
        </div></div>
        <div class="section"><h3>Position</h3>
          <div class="mapwrap"><div class="mapbox" id="pilotMap"></div>${mapTools()}</div></div>`;
    },

    mission() {
      const d = frame, px = pxOk(), dist = distanceFromStart();
      return `<h2>Mission</h2>
        <p class="sub">Live position and track. Planning, upload and mission commands stay on the desktop console — the handheld has no command channel.</p>
        <div class="rows" style="margin-bottom:14px">${alertHtml()}</div>
        <div class="mapwrap"><div class="mapbox tall" id="missionMap"></div>${mapTools()}</div>
        <div class="section"><div class="grid cols-4">
          ${card('Mode', px ? esc(d.flight_mode || '--') : '--', px ? (d.armed ? 'ARMED' : 'Disarmed') : '')}
          ${card('Altitude', px ? `${fmt(d.alt)}<small> m</small>` : '--', '')}
          ${card('Speed', px ? `${fmt(d.spd)}<small> m/s</small>` : '--', '')}
          ${card('From start', dist === null ? '--' : dist < 1000 ? `${Math.round(dist)}<small> m</small>` : `${fmt(dist / 1000, 2)}<small> km</small>`, 'Distance from first fix this session')}
        </div></div>
        <div class="section"><div class="rows">
          ${row('Latitude', '', px && finite(d.lat) ? d.lat.toFixed(6) : '--', 'dim')}
          ${row('Longitude', '', px && finite(d.lon) ? d.lon.toFixed(6) : '--', 'dim')}
        </div></div>`;
    },

    health() {
      const m = window.AirsentHealthModel ? window.AirsentHealthModel.model(frame) : null;
      if (!m) return '<h2>Health</h2><div class="empty">Health model unavailable.</div>';
      const sensorRow = (name, key) => {
        const [state, cls] = !m.reported(key) ? ['NO DATA', 'dim'] : m.state(key) === 'ok' ? ['OK', 'ok'] : ['FAULT', 'bad'];
        return row(name, '', state, cls);
      };
      return `<h2>Health</h2>
        <div class="rows" style="margin-bottom:14px">${alertHtml()}</div>
        <div class="grid cols-4">
          ${card('Battery', m.battery === null ? '--' : `${Math.round(m.battery)}<small>%</small>`, m.voltage === null ? '' : `${fmt(m.voltage)} V · ${fmt(m.current)} A`)}
          ${card('Data link', esc(m.type), m.network ? `${esc(m.strength)}${m.percent === null ? '' : ' · ' + Math.round(m.percent) + '%'}${m.rsrp === null ? '' : ' · ' + Math.round(m.rsrp) + ' dBm'}` : 'No network link reported')}
          ${card('RC link', m.rcConnected ? '<span class="value ok" style="font-size:inherit">LINKED</span>' : '<span class="value bad" style="font-size:inherit">NO RC</span>', m.rcPercent === null ? '' : `Signal ${Math.round(m.rcPercent)}%`)}
          ${card('ESC telemetry', `${m.escCount}<small> / 4</small>`, m.escError ? esc(m.escError) : 'Channels reporting')}
        </div>
        <div class="section"><h3>Sensors</h3><div class="rows">
          ${sensorRow('GPS', 'gps')}${sensorRow('Compass', 'compass')}${sensorRow('IMU', 'imu')}
          ${sensorRow('Barometer', 'barometer')}${sensorRow('Rangefinder', 'rangefinder')}${sensorRow('Optical flow', 'optical_flow')}
        </div></div>
        <div class="section"><h3>Ground side</h3><div class="rows">
          ${row('Ground computer', '', m.ground ? 'ONLINE' : 'OFFLINE', m.ground ? 'ok' : 'bad')}
          ${row('RTK base', '', m.rtkBase ? 'ONLINE' : 'OFFLINE', m.rtkBase ? 'ok' : 'bad')}
          ${row('RTK corrections', m.rtkLink.fix ? 'Fix: ' + m.rtkLink.fix : '', m.rtkLink.online ? 'RECEIVING' : m.rtkLink.ever ? 'LOST' : 'NONE', m.rtkLink.online ? 'ok' : 'warn')}
          ${row('Rangefinder AGL', '', m.agl === null ? '--' : fmt(m.agl, 2) + ' m', 'dim')}
          ${row('Optical flow quality', '', m.flow === null ? '--' : m.flow + '%', 'dim')}
        </div></div>`;
    },

    failsafe() {
      const rules = typeof FAILSAFE_RULES !== 'undefined' ? FAILSAFE_RULES : [];
      const live = [
        ['Telemetry link', feedFresh() ? 'Feed fresh' : 'Feed stale / no frame', feedFresh() ? 'OK' : 'FAULT', feedFresh() ? 'ok' : 'bad'],
        ['Pixhawk', pxOk() ? 'Connected' : 'Offline', pxOk() ? 'OK' : 'FAULT', pxOk() ? 'ok' : 'bad'],
        ['Battery', finite(frame.battery) ? Math.round(frame.battery) + '%' : 'No reading',
          finite(frame.battery) && frame.battery >= 20 ? 'OK' : 'CHECK', finite(frame.battery) && frame.battery >= 20 ? 'ok' : 'warn'],
        ['GPS / EKF', `${frame.fix_type || '—'} · EKF ${frame.ekf_healthy ? 'healthy' : 'degraded'}`,
          frame.fix_type !== 'NO FIX' && frame.ekf_healthy ? 'OK' : 'CHECK',
          frame.fix_type !== 'NO FIX' && frame.ekf_healthy ? 'ok' : 'warn'],
      ];
      return `<h2>Failsafe</h2>
        <p class="sub">Live state first, then the policy catalogue from the desktop page. Policies are review material, not flight-controller configuration, and nothing here issues commands.</p>
        <div class="rows">${live.map(([n, d, s, c]) => row(n, d, s, c)).join('')}</div>
        <div class="section"><h3>Policy catalogue</h3><div class="rows">
          ${rules.map(r => row(r[0], r[3], r[6] || '', r[6] ? 'warn' : 'dim')).join('') || '<div class="empty">Catalogue unavailable.</div>'}
        </div></div>`;
    },

    preflight() {
      const d = frame, px = pxOk();
      const auto = [
        ['Telemetry link active', feedFresh(), feedFresh() ? 'Feed fresh' : 'No fresh frame'],
        ['Pixhawk connected', px, px ? 'Connected' : 'Offline'],
        ['Battery charge ≥ 50%', px && finite(d.battery) && d.battery >= 50, finite(d.battery) ? Math.round(d.battery) + '%' : 'No reading'],
        ['GPS fix acquired', px && d.fix_type && d.fix_type !== 'NO FIX', d.fix_type || '—'],
        ['Satellite count ≥ 10', px && finite(d.sats) && d.sats >= 10, finite(d.sats) ? d.sats + ' sats' : '—'],
        ['HDOP ≤ 2.0', px && finite(d.hdop) && d.hdop <= 2.0, finite(d.hdop) ? fmt(d.hdop, 2) : '—'],
        ['EKF healthy', px && d.ekf_healthy === true, d.ekf_healthy ? 'Healthy' : 'Degraded'],
        ['Lidar rangefinder active', px && finite(d.rangefinder) && d.rangefinder > 0, finite(d.rangefinder) ? fmt(d.rangefinder_agl ?? d.rangefinder, 2) + ' m' : '—'],
        ['Optical flow active', px && finite(d.of_quality) && d.of_quality > 0, finite(d.of_quality) ? 'Quality ' + d.of_quality : '—'],
        ['Front camera active', feedFresh() && !!d.front_cam_active, d.front_cam_active ? 'Streaming source OK' : 'Not detected'],
        ['Downward camera active', feedFresh() && !!d.down_cam_active, d.down_cam_active ? 'Streaming source OK' : 'Not detected'],
      ];
      const manual = ['Frame & props inspected', 'Props tight & correct direction', 'Battery secured',
        'Motors free & undamaged', 'Payload secured', 'Home position set', 'Geofence set',
        'Failsafe verified', 'NOTAM / airspace checked'];
      const done = JSON.parse(localStorage.getItem('airsent-handheld-preflight') || '{}');
      const passed = auto.filter(([, ok]) => ok).length + manual.filter(m => done[m]).length;
      const total = auto.length + manual.length;
      return `<h2>Preflight</h2>
        <p class="sub">${passed} of ${total} checks passing. Auto checks read live telemetry; manual checks are tapped here and kept on this device only.</p>
        <div class="section" style="margin-top:0"><h3>Auto-checked</h3><div class="rows">
          ${auto.map(([name, ok, detail]) => row(name, detail, ok ? 'PASS' : 'CHECK', ok ? 'ok' : 'warn')).join('')}
        </div></div>
        <div class="section"><h3>Manual — tap to confirm</h3><div class="rows">
          ${manual.map(name => `<button type="button" class="row ${done[name] ? 'done' : ''}" data-check="${esc(name)}">
            <span class="check">✓</span><span class="name">${esc(name)}</span>
            <span class="state ${done[name] ? 'ok' : 'dim'}">${done[name] ? 'DONE' : 'TAP'}</span></button>`).join('')}
        </div></div>`;
    },

    logs() {
      const lines = sessionLog.map(e =>
        `<div class="logline"><time>${e.at.toLocaleTimeString('en-GB')}</time><span>${esc(e.text)}</span></div>`).join('');
      return `<h2>Logs</h2>
        <p class="sub">This handheld session only — link, arming, mode and fault changes as they happen. The full shared flight history and onboard log review stay on the desktop Logs page.</p>
        ${lines || '<div class="empty">Nothing yet this session.</div>'}`;
    },

    parameters() {
      const range = frame.mot_pwm || {};
      return `<h2>Parameters</h2>
        <p class="sub">Parameter read/write runs over the authenticated command channel, which the handheld login does not carry — by design, so a lost Ally cannot change the aircraft. Use the desktop Parameters page to view or change values.</p>
        <div class="rows">
          ${row('Motor PWM range (from telemetry)', '', finite(range.min) && finite(range.max) ? `${range.min} – ${range.max}` : '--', 'dim')}
          ${row('Flight mode', '', frame.flight_mode || '--', 'dim')}
          ${row('Armed state', '', pxOk() ? (frame.armed ? 'ARMED' : 'Disarmed') : '--', frame.armed ? 'bad' : 'dim')}
        </div>`;
    },

    sensors() {
      const d = frame, px = pxOk();
      const items = [
        ['GPS', px && d.fix_type && d.fix_type !== 'NO FIX', px ? `${d.fix_type || '—'} · ${finite(d.sats) ? d.sats + ' sats' : ''} · HDOP ${fmt(d.hdop, 2)}` : ''],
        ['Battery', px && finite(d.voltage) && d.voltage > 0, px ? `${fmt(d.voltage)} V · ${fmt(d.current)} A · ${finite(d.battery) ? Math.round(d.battery) + '%' : ''}` : ''],
        ['Lidar rangefinder', px && finite(d.rangefinder) && d.rangefinder > 0, px && finite(d.rangefinder) ? fmt(d.rangefinder_agl ?? d.rangefinder, 2) + ' m AGL' : ''],
        ['Compass', px && finite(d.yaw), px && finite(d.yaw) ? Math.round(((d.yaw % 360) + 360) % 360) + '°' : ''],
        ['IMU', px && finite(d.roll) && finite(d.pitch), px ? `Roll ${fmt(d.roll)}° · Pitch ${fmt(d.pitch)}°` : ''],
        ['Barometer', px && finite(d.alt), px ? fmt(d.alt) + ' m' : ''],
        ['Optical flow', px && finite(d.of_quality) && d.of_quality > 0, px && finite(d.of_quality) ? 'Quality ' + d.of_quality : ''],
        ['EKF', px && d.ekf_healthy === true, px ? (d.ekf_healthy ? 'Healthy' : 'Degraded') : ''],
        ['Front camera', feedFresh() && !!d.front_cam_active, ''],
        ['Downward camera', feedFresh() && !!d.down_cam_active, ''],
        ['Jetson CPU', feedFresh() && finite(d.cpu), feedFresh() && finite(d.cpu) ? Math.round(d.cpu) + '%' : ''],
      ];
      return `<h2>Sensors</h2>
        <div class="rows" style="margin-bottom:14px">${alertHtml()}</div>
        <div class="rows">${items.map(([name, ok, detail]) => {
          const [state, cls] = sensorState(!!ok);
          return row(name, detail, state, cls);
        }).join('')}</div>
        <div class="section"><h3>Motors</h3><div class="card">${motorRows()}</div></div>`;
    },
  };

  /* ── render ────────────────────────────────────────────────────────────── */
  function renderTopbar() {
    const link = $('linkPill'), arm = $('armPill'), mode = $('modePill'), batt = $('battPill');
    const fresh = feedFresh(), px = pxOk();
    link.className = 'pill ' + (px ? 'ok' : fresh ? 'warn' : 'bad');
    $('linkText').textContent = px ? 'LINK LIVE' : fresh ? 'PIXHAWK OFFLINE' : receivedAt ? 'FEED STALE' : 'LINK —';
    arm.className = 'pill' + (px && frame.armed ? ' armed' : '');
    arm.textContent = px ? (frame.armed ? 'ARMED' : 'DISARMED') : '—';
    mode.textContent = 'MODE ' + (px && frame.flight_mode ? frame.flight_mode : '—');
    batt.className = 'pill' + (px && finite(frame.battery) ? (frame.battery < 20 ? ' bad' : frame.battery < 35 ? ' warn' : ' ok') : '');
    batt.textContent = px && finite(frame.battery)
      ? `BAT ${Math.round(frame.battery)}% · ${fmt(frame.voltage)}V` : 'BAT —';
  }

  function render() {
    renderTopbar();
    const el = $('view-' + active);
    if (!el) return;
    // Rebuilding the view would destroy a live Leaflet map; keep the map node.
    const mapEl = el.querySelector('.mapbox');
    el.innerHTML = views[active]();
    if (mapEl) {
      const fresh = el.querySelector('.mapbox');
      if (fresh) fresh.replaceWith(mapEl);
      updateMap(active);
    }
    el.querySelectorAll('[data-follow]').forEach(btn => {
      btn.onclick = () => { followMap = !followMap; render(); };
    });
    el.querySelectorAll('[data-widget-panel]').forEach(btn => {
      btn.onclick = () => { widgetPanelOpen = !widgetPanelOpen; render(); };
    });
    el.querySelectorAll('[data-widget-toggle]').forEach(btn => {
      btn.onclick = () => {
        const id = btn.dataset.widgetToggle;
        if (hiddenWidgets.has(id)) hiddenWidgets.delete(id); else hiddenWidgets.add(id);
        localStorage.setItem('airsent-handheld-widgets', JSON.stringify([...hiddenWidgets]));
        render();
      };
    });
    el.querySelectorAll('[data-check]').forEach(btn => {
      btn.onclick = () => {
        const done = JSON.parse(localStorage.getItem('airsent-handheld-preflight') || '{}');
        done[btn.dataset.check] = !done[btn.dataset.check];
        localStorage.setItem('airsent-handheld-preflight', JSON.stringify(done));
        render();
      };
    });
  }

  show(location.hash.replace('#/', '') || 'dashboard');
  connect();
  log('Handheld console opened (' + role + ')');
})();
