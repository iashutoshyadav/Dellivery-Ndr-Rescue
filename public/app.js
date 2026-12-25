// Ops console. Vanilla JS, live via Server-Sent Events.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = async (path, opts = {}) => {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), { body: j });
  return j;
};
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const STATUS = {
  queued: ['Queued', ''], awaiting_reply: ['Awaiting reply', 'info'], awaiting_details: ['Collecting details', 'info'], awaiting_confirmation: ['Awaiting confirm', 'info'],
  resolved: ['Resolved', 'ok'], handed_to_ops: ['Needs ops', 'warn'], closed: ['Closed', 'bad'], opted_out: ['Opted out', 'bad'],
};
const OUTCOME = {
  reattempt_scheduled: 'Re-attempt booked', address_updated: 'Address updated', prepaid: 'Prepaid link sent', rto: 'RTO confirmed', opt_out: 'Opted out',
  closed_abuse: 'Closed (abuse)', no_reply: 'No reply', stalled: 'Stalled', write_pending: 'TMS write pending',
};
const REASON = { CUSTOMER_NOT_REACHABLE: 'Not reachable', ADDRESS_ISSUE: 'Address issue', FUTURE_DELIVERY_REQUESTED: 'Come later', CUSTOMER_REFUSED: 'Refused', COD_NOT_READY: 'COD not ready' };
const LANG = { en: 'EN', hi: 'हिं', hinglish: 'Hinglish', ta: 'தமி' };

const state = { offset: 0, limit: 40, selected: null, total: 0 };

// ---------------- tabs ----------------
document.querySelectorAll('header nav button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('header nav button').forEach((x) => x.classList.toggle('active', x === b));
  for (const t of ['conversations', 'metrics', 'demo', 'brands']) $(`#tab-${t}`).classList.toggle('hidden', t !== b.dataset.tab);
  if (b.dataset.tab === 'brands') loadBrands();
  if (b.dataset.tab === 'metrics') loadMetrics();
}));

// ---------------- metrics ----------------
let lastMetrics = null;
async function loadMetrics() {
  const m = await api('/api/metrics');
  lastMetrics = m;
  const tiles = [
    ['NDRs ingested', m.ndrs_ingested, `${m.ndrs_queued} queued for desk`],
    ['Contacted', m.contacted, `${m.reply_rate}% replied`],
    ['Rescued', `${m.rescued_pct}%`, `${m.rescued} re-attempt / address / prepaid`],
    ['RTO confirmed', m.rto_confirmed, 'customer asked to return'],
    ['In progress', m.in_progress, 'awaiting customer'],
    ['Needs ops', m.handed_to_ops, `${m.opted_out} opted out · ${m.closed_abuse} abusive`],
    ['Median time to resolve', m.median_time_to_resolve_min == null ? '–' : `${m.median_time_to_resolve_min} min`, 'target: under 2 hours'],
    ['Cost / rescued', m.cost_per_rescued_inr == null ? '–' : `₹${m.cost_per_rescued_inr}`, `LLM ₹${m.llm_cost_inr} · channel ₹${m.channel_cost_inr}`],
  ];
  $('#tiles').innerHTML = tiles.map(([k, v, s]) => `<div class="tile"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div><div class="s">${esc(s)}</div></div>`).join('');
  const total = Math.max(1, Object.values(m.by_outcome).reduce((a, b) => a + b, 0));
  $('#outcomeBars').innerHTML = Object.entries(m.by_outcome).sort((a, b) => b[1] - a[1]).map(([k, v]) =>
    `<div class="bar"><span>${esc(OUTCOME[k] || STATUS[k]?.[0] || k)}</span><div class="track"><div class="fill" style="width:${(100 * v) / total}%"></div></div><span>${v}</span></div>`).join('') || '<p>No data yet.</p>';
  $('#reasonBars').innerHTML = Object.entries(m.by_reason).map(([k, v]) => {
    const p = v.contacted ? Math.round((100 * v.rescued) / v.contacted) : 0;
    return `<div class="bar"><span>${esc(REASON[k] || k)}</span><div class="track"><div class="fill" style="width:${p}%"></div></div><span>${p}% of ${v.contacted}</span></div>`;
  }).join('') || '<p>No data yet.</p>';
  $('#costBox').innerHTML = `<p>LLM calls: <b>${m.llm_calls}</b> (fallback only; rule engine handles known phrasings)</p>
    <p>LLM spend: <b>₹${m.llm_cost_inr}</b> · Channel spend: <b>₹${m.channel_cost_inr}</b></p>
    <p>Cost per rescued shipment: <b>${m.cost_per_rescued_inr == null ? '–' : '₹' + m.cost_per_rescued_inr}</b> (finance threshold ₹10)</p>
    <p>Poller: ${m.poller ? esc(JSON.stringify(m.poller)) : 'not run yet'}</p>`;
}

// ---------------- list ----------------
function filters() {
  const p = new URLSearchParams();
  const add = (k, v) => v && p.set(k, v);
  add('q', $('#fq').value.trim()); add('status', $('#fstatus').value); add('reason', $('#freason').value); add('outcome', $('#foutcome').value);
  add('language', $('#flang').value); add('brand', $('#fbrand').value); add('source', $('#fsource').value);
  if ($('#fops').checked) p.set('needs_ops', '1');
  p.set('limit', state.limit); p.set('offset', state.offset);
  return p.toString();
}

async function loadList() {
  const r = await api(`/api/conversations?${filters()}`);
  state.total = r.total;
  $('#total').textContent = r.total;
  $('#pageInfo').textContent = r.total ? `${state.offset + 1}–${Math.min(state.offset + state.limit, r.total)} of ${r.total}` : 'No shipments';
  $('#prev').disabled = state.offset === 0;
  $('#next').disabled = state.offset + state.limit >= r.total;
  $('#list').innerHTML = r.rows.map((c) => {
    const [sl, sc] = STATUS[c.status] || [c.status, ''];
    return `<div class="row ${c.id === state.selected ? 'sel' : ''}" data-id="${esc(c.id)}">
      <span class="awb">${esc(c.awb)}</span><span class="chip ${sc}">${esc(sl)}</span>
      <div class="meta"><span>${esc(c.brand)}</span><span class="chip">${esc(REASON[c.reason_code] || c.reason_code)}</span>
      <span class="chip">${esc(LANG[c.language] || c.language)}</span>${c.outcome ? `<span class="chip ${['reattempt_scheduled', 'address_updated', 'prepaid'].includes(c.outcome) ? 'ok' : ''}">${esc(OUTCOME[c.outcome] || c.outcome)}</span>` : ''}
      ${c.mode === 'human' ? '<span class="chip warn">Human</span>' : ''}${c.needs_ops ? '<span class="chip warn">Needs ops</span>' : ''}<span style="margin-left:auto">${fmtTime(c.updated_at)}</span></div></div>`;
  }).join('');
  document.querySelectorAll('.row').forEach((el) => el.addEventListener('click', () => select(el.dataset.id)));
}

['#fq', '#fstatus', '#freason', '#foutcome', '#flang', '#fbrand', '#fsource', '#fops'].forEach((s) =>
  $(s).addEventListener(s === '#fq' ? 'input' : 'change', () => { state.offset = 0; loadList(); }));
$('#prev').onclick = () => { state.offset = Math.max(0, state.offset - state.limit); loadList(); };
$('#next').onclick = () => { state.offset += state.limit; loadList(); };

// ---------------- detail ----------------
async function select(id) {
  state.selected = id;
  document.querySelectorAll('.row').forEach((el) => el.classList.toggle('sel', el.dataset.id === id));
  await renderDetail();
}

async function renderDetail() {
  if (!state.selected) return;
  const d = await api(`/api/conversations/${state.selected}`);
  const c = d.conversation;
  const [sl, sc] = STATUS[c.status] || [c.status, ''];
  const human = c.mode === 'human';
  const prevComposer = $('#opsText')?.value || '';
  const el = $('#detail');
  el.innerHTML = `
    <div class="dhead">
      <div><div class="t">${esc(c.awb)} <span class="chip ${sc}">${esc(sl)}</span> ${human ? '<span class="chip warn">Human in control</span>' : '<span class="chip">Bot in control</span>'}</div></div>
      <div class="actions">
        ${c.status === 'queued' ? '<button class="btn primary" id="aContact">Contact now</button>' : ''}
        ${human ? '<button class="btn" id="aRelease">Hand back to bot</button>' : '<button class="btn primary" id="aTake">Take over</button>'}
        <a class="btn" style="text-decoration:none;color:inherit;border:1px solid var(--line);border-radius:6px;padding:6px 10px" href="/chat.html?c=${esc(c.id)}" target="_blank">Customer view ↗</a>
        <button class="btn" id="aShip">Load TMS shipment</button>
      </div>
      <div class="facts">
        <span>${esc(c.customer_name)} · ${esc(c.phone)}</span><span>${esc(c.brand)}</span><span>${esc(REASON[c.reason_code])}: “${esc(c.courier_remark)}”</span>
        <span>${esc(c.items?.[0]?.name || '')} · COD ₹${esc(c.cod_amount)}</span><span>${esc(c.address?.line1 || '')}, ${esc(c.city)} ${esc(c.address?.pincode || '')}</span>
        <span>Lang: ${esc(LANG[c.language] || c.language)}</span><span>Reminders: ${c.reminders_sent}</span><span>Source: ${esc(c.source)}</span>
        ${c.outcome ? `<span>Outcome: <b>${esc(OUTCOME[c.outcome] || c.outcome)}</b> ${c.outcome_detail ? esc(JSON.stringify(c.outcome_detail)) : ''}</span>` : ''}
        ${c.pending ? `<span>Pending: ${esc(JSON.stringify(c.pending))}</span>` : ''}
      </div>
    </div>
    ${c.status === 'opted_out' ? '<div class="notice">Customer opted out (STOP). Messaging is blocked by the system.</div>' : ''}
    <div class="cols">
      <div>
        <div class="chat" id="chat">${d.messages.map(bubble).join('')}</div>
        <div class="composer">
          <textarea id="opsText" placeholder="${human ? 'Type a message to the customer…' : 'Take over to message the customer'}" ${human && c.status !== 'opted_out' ? '' : 'disabled'}></textarea>
          <button class="btn primary" id="opsSend" ${human && c.status !== 'opted_out' ? '' : 'disabled'}>Send</button>
        </div>
        <div id="opsErr" class="notice hidden"></div>
      </div>
      <div class="side">
        <h3>Ops write-back</h3>
        <div class="form">
          <div class="r"><input type="date" id="oDate"><select id="oSlot"><option>morning</option><option>afternoon</option><option>evening</option></select><button class="btn" id="oRe">Re-attempt</button></div>
          <div class="r"><input id="oLine" placeholder="House/flat, street"><input id="oLm" placeholder="Landmark"></div>
          <div class="r"><input id="oPin" placeholder="Pincode" maxlength="6"><button class="btn" id="oAddr">Update address</button></div>
          <div class="r"><button class="btn" id="oPre">Switch to prepaid</button><button class="btn danger" id="oRto">Confirm RTO</button></div>
          <div id="oOut" class="d"></div>
        </div>
        <h3>Shipment timeline</h3>
        <ul class="timeline">${d.timeline.map(tl).join('')}</ul>
        <h3>TMS shipment</h3>
        <pre class="ship" id="ship">Click “Load TMS shipment”.</pre>
      </div>
    </div>`;
  const chat = $('#chat');
  chat.scrollTop = chat.scrollHeight;
  if (prevComposer && $('#opsText')) $('#opsText').value = prevComposer;
  const on = (s, fn) => $(s) && ($(s).onclick = fn);
  on('#aTake', async () => { await api(`/api/conversations/${c.id}/takeover`, { method: 'POST', body: { who: 'ops' } }); renderDetail(); });
  on('#aRelease', async () => { await api(`/api/conversations/${c.id}/release`, { method: 'POST', body: { who: 'ops' } }); renderDetail(); });
  on('#aContact', async () => { await api(`/api/conversations/${c.id}/contact`, { method: 'POST' }); renderDetail(); });
  on('#aShip', async () => {
    $('#ship').textContent = 'Loading…';
    try { $('#ship').textContent = JSON.stringify(await api(`/api/conversations/${c.id}/shipment`), null, 2); } catch (e) { $('#ship').textContent = 'TMS error: ' + e.message; }
  });
  on('#opsSend', async () => {
    const text = $('#opsText').value.trim();
    if (!text) return;
    try {
      await api(`/api/conversations/${c.id}/messages`, { method: 'POST', body: { text, who: 'ops' } });
      $('#opsText').value = '';
      renderDetail();
    } catch (e) { $('#opsErr').textContent = e.message; $('#opsErr').classList.remove('hidden'); }
  });
  const act = async (body) => {
    $('#oOut').textContent = 'Writing to TMS…';
    try { await api(`/api/conversations/${c.id}/actions`, { method: 'POST', body: { ...body, who: 'ops' } }); renderDetail(); }
    catch (e) { $('#oOut').textContent = 'Error: ' + e.message; }
  };
  on('#oRe', () => act({ action: 'reattempt', date: $('#oDate').value, slot: $('#oSlot').value }));
  on('#oAddr', () => act({ action: 'address', line1: $('#oLine').value, landmark: $('#oLm').value, pincode: $('#oPin').value }));
  on('#oPre', () => act({ action: 'prepaid' }));
  on('#oRto', () => confirm('Confirm return to origin for this shipment?') && act({ action: 'rto', reason: 'Confirmed by ops desk' }));
}

function bubble(m) {
  const cls = m.direction === 'in' ? 'in' : m.sender === 'ops' ? 'ops' : 'bot';
  const who = m.direction === 'in' ? 'Customer' : m.sender === 'ops' ? 'Ops desk' : 'Bot';
  return `<div class="bubble ${cls}"><div class="who">${who}</div>${esc(m.text)}<div class="at">${fmtTime(m.created_at)}</div></div>`;
}

function tl(e) {
  const w = /tms_write_(succeeded|verified|reconciled|deduplicated)|resolved/.test(e.type);
  const bad = /rejected|ambiguous|blocked|handed_to_ops|double_booking/.test(e.type);
  const d = e.detail ? Object.entries(e.detail).filter(([k]) => k !== 'masked_prompt').map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' ') : '';
  return `<li class="${w ? 'w' : bad ? 'e' : ''}"><span class="ty">${esc(e.type)}</span> <span class="d">${fmtTime(e.created_at)}</span><div class="d">${esc(d)}</div></li>`;
}

// ---------------- demo ----------------
$('#dCreate').onclick = async () => {
  $('#dOut').textContent = 'Creating NDR in TMS sandbox…';
  try {
    const r = await api('/api/demo/ndr', { method: 'POST', body: { reason_code: $('#dReason').value, language: $('#dLang').value, customer_name: $('#dName').value } });
    $('#dOut').innerHTML = `AWB <b>${esc(r.awb)}</b> created. <a href="${esc(r.chat_url)}" target="_blank">Open customer chat ↗</a>`;
    window.open(r.chat_url, '_blank');
  } catch (e) { $('#dOut').textContent = 'Error: ' + e.message; }
};
$('#pollNow').onclick = async () => { try { await api('/api/ingest/poll', { method: 'POST' }); $('#ingestOut').textContent = 'Polling started; results appear in Metrics.'; } catch (e) { $('#ingestOut').textContent = 'Error: ' + e.message; } };
$('#contactQueued').onclick = async () => {
  try { const r = await api('/api/ingest/contact-queued', { method: 'POST', body: { limit: +$('#qLimit').value } }); $('#ingestOut').textContent = `Contacted ${r.started} queued NDRs.`; } catch (e) { $('#ingestOut').textContent = 'Error: ' + e.message; }
};

// ---------------- brands ----------------
async function loadBrands() {
  const b = await api('/api/brands');
  const names = Object.keys(b).filter((k) => k !== '_default');
  const def = b._default;
  const actions = ['reattempt', 'address', 'prepaid', 'rto'];
  const langs = ['en', 'hi', 'hinglish', 'ta'];
  $('#brandTable').innerHTML = `<tr><th>Brand</th><th>Tone</th><th>Allowed actions</th><th>Languages</th><th></th></tr>` + names.map((n) => {
    const c = { ...def, ...b[n] };
    return `<tr data-b="${esc(n)}"><td><b>${esc(n)}</b></td>
      <td><select class="bt"><option ${c.tone === 'friendly' ? 'selected' : ''}>friendly</option><option ${c.tone === 'formal' ? 'selected' : ''}>formal</option></select></td>
      <td>${actions.map((a) => `<label style="margin-right:8px"><input type="checkbox" class="ba" value="${a}" ${c.allowed_actions.includes(a) ? 'checked' : ''}> ${a}</label>`).join('')}</td>
      <td>${langs.map((l) => `<label style="margin-right:8px"><input type="checkbox" class="bl" value="${l}" ${c.languages.includes(l) ? 'checked' : ''}> ${l}</label>`).join('')}</td>
      <td><button class="btn bs">Save</button></td></tr>`;
  }).join('');
  document.querySelectorAll('.bs').forEach((btn) => btn.onclick = async () => {
    const tr = btn.closest('tr');
    await api(`/api/brands/${encodeURIComponent(tr.dataset.b)}`, { method: 'PUT', body: {
      tone: $('.bt', tr).value,
      allowed_actions: [...tr.querySelectorAll('.ba:checked')].map((x) => x.value),
      languages: [...tr.querySelectorAll('.bl:checked')].map((x) => x.value),
    } });
    btn.textContent = 'Saved'; setTimeout(() => (btn.textContent = 'Save'), 1200);
  });
  $('#fbrand').innerHTML = '<option value="">All brands</option>' + names.map((n) => `<option>${esc(n)}</option>`).join('');
}

// ---------------- live updates ----------------
let pending = null;
function scheduleRefresh(id) {
  clearTimeout(pending);
  pending = setTimeout(() => {
    loadList(); loadMetrics();
    if (id && id === state.selected) renderDetail();
  }, 400);
}
function connect() {
  const es = new EventSource('/api/stream');
  es.onopen = () => { $('#live').classList.remove('off'); $('#liveText').textContent = 'live'; };
  es.onerror = () => { $('#live').classList.add('off'); $('#liveText').textContent = 'reconnecting…'; };
  es.onmessage = (m) => { try { scheduleRefresh(JSON.parse(m.data).id); } catch { /* ignore */ } };
}

loadBrands().catch(() => {});
loadMetrics().catch(() => {});
loadList().catch(() => {});
connect();
