/* CNX1 Monitor dashboard. Plain JavaScript, no outside libraries. */
(() => {
  "use strict";

  const tokenEl = document.querySelector('meta[name="token"]');
  const TOKEN = tokenEl ? tokenEl.content : "";
  // On the phone page, vault.js sets window.CNX1_PHONE: data comes from the locked file, not the Mac.
  const PHONE = window.CNX1_PHONE || null;
  const $ = (id) => document.getElementById(id);
  const SVGNS = "http://www.w3.org/2000/svg";

  const app = { snap: null, range: 260, hover: null, charts: {}, status: null, timer: null };

  // ---------------------------------------------------------------- formatting
  const nf = (dp) => new Intl.NumberFormat("en-GB", { minimumFractionDigits: dp, maximumFractionDigits: dp });
  const gbp = (x, dp = 2) => (x == null ? "—" : (x < 0 ? "-" : "") + "£" + nf(dp).format(Math.abs(x)));
  const sgbp = (x, dp = 2) => (x == null ? "—" : (x >= 0 ? "+" : "-") + "£" + nf(dp).format(Math.abs(x)));
  const pct = (x, dp = 1, signed = true) => (x == null ? "—" : (signed && x >= 0 ? "+" : "") + nf(dp).format(x) + "%");
  const shares = (x) => (x == null ? "—" : new Intl.NumberFormat("en-GB", { maximumFractionDigits: 4 }).format(x));
  const time = (iso) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "—");
  const ago = (iso) => {
    if (!iso) return "";
    const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (m < 1) return "just now";
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 48) return `${h} h ago`;
    return `${Math.round(h / 24)} days ago`;
  };
  // The time, with the day added when it wasn't today (e.g. "Sat 22:02").
  const when = (iso) => {
    if (!iso) return "—";
    const d = new Date(iso), now = new Date();
    return d.toDateString() === now.toDateString() ? time(iso)
      : d.toLocaleDateString("en-GB", { weekday: "short" }) + " " + time(iso);
  };
  // The cloud's next scheduled check: minutes 3, 18, 33, 48 of 06:00-21:59 UTC, Monday to Friday.
  const nextCloudRun = (from = new Date()) => {
    const t = new Date(from.getTime());
    t.setUTCSeconds(0, 0);
    for (let i = 0; i < 7 * 24 * 60; i++) {
      t.setUTCMinutes(t.getUTCMinutes() + 1);
      const d = t.getUTCDay(), h = t.getUTCHours();
      if (d >= 1 && d <= 5 && h >= 6 && h <= 21 && t.getUTCMinutes() % 15 === 3) return t;
    }
    return null;
  };
  // On the phone page: is the data older than one missed check? Then say when the next one is due.
  const isStale = (iso) => !!PHONE && !!iso && Date.now() - new Date(iso).getTime() > 25 * 60000;
  const nextUpdateText = () => {
    const next = nextCloudRun();
    if (!next) return "";
    const mins = (next.getTime() - Date.now()) / 60000;
    if (mins <= 20) return "The next update should come in a few minutes.";
    const london = (opts) => next.toLocaleString("en-GB", { timeZone: "Europe/London", ...opts });
    const today = new Date().toLocaleDateString("en-GB", { timeZone: "Europe/London" });
    const tomorrow = new Date(Date.now() + 864e5).toLocaleDateString("en-GB", { timeZone: "Europe/London" });
    const day = london({ day: "numeric", month: "numeric", year: "numeric" });
    const weekday = london({ weekday: "long" });
    const dayName = day === today ? "today" : day === tomorrow ? `tomorrow (${weekday})` : weekday;
    const h = +london({ hour: "numeric", hourCycle: "h23" });
    const clock = h === 0 ? "midnight" : h < 12 ? `${h}am` : h === 12 ? "midday" : `${h - 12}pm`;
    const weekend = ["Sat", "Sun"].includes(new Date().toLocaleDateString("en-GB", { timeZone: "Europe/London", weekday: "short" }));
    return `${weekend ? "The market is shut at weekends. " : ""}Next update: ${dayName}, around ${clock}.`;
  };
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dayLabel = (d) => { const [y, m, dd] = d.split("-"); return `${+dd} ${MONTHS[+m - 1]}`; };
  const longDate = (d) => { const [y, m, dd] = d.split("-"); return `${+dd} ${MONTHS[+m - 1]} ${y}`; };

  // ---------------------------------------------------------------- DOM helpers
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "style") n.setAttribute("style", v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      n.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return n;
  }
  function svg(tag, attrs, text) {
    const n = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null) n.setAttribute(k, v);
    if (text != null) n.textContent = text;
    return n;
  }
  const arrow = (x) => el("span", { class: x >= 0 ? "arrow-up" : "arrow-down", "aria-hidden": "true" }, x >= 0 ? "▲ " : "▼ ");

  async function api(path, body) {
    const opts = body === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json", "X-Token": TOKEN }, body: JSON.stringify(body),
    };
    const r = await fetch(path, opts);
    const data = await r.json().catch(() => ({}));
    if (r.status === 403 && body !== undefined) throw new Error("This page is out of date. Press Cmd + R to refresh it, then try again.");
    if (!r.ok && body !== undefined) throw new Error(data.error || `Error ${r.status}`);
    return data;
  }

  // ---------------------------------------------------------------- loading
  async function load(fresh) {
    $("main").classList.add("loading");
    try {
      let snap;
      if (PHONE) {
        const payload = await PHONE.load();
        if (!payload) return;           // still waiting for the password
        app.payload = payload;
        snap = payload.snapshot;
      } else {
        snap = await api("/api/snapshot" + (fresh ? "?fresh=1" : ""));
      }
      app.snap = snap;
      render(snap);
      if (PHONE) { renderNews({ items: app.payload.news || [] }); renderAlerts(app.payload); }
    } catch (e) {
      showErrors([PHONE ? (e.message || "Couldn't load the latest data. Check your internet and try again.")
        : "Could not reach the dashboard program. Is its window still open?"]);
    } finally {
      $("main").classList.remove("loading");
      clearTimeout(app.timer);
      const open = app.snap && app.snap.price && app.snap.price.market_open;
      app.timer = setTimeout(() => load(false), PHONE ? 300000 : (open ? 60000 : 300000));
    }
  }

  async function loadNews() {
    try {
      const data = await api("/api/news");
      renderNews(data);
    } catch (e) { /* keep old list */ }
    setTimeout(loadNews, 600000);
  }

  async function loadCloud() {
    try {
      const c = await api("/api/cloud");
      const chip = $("cloud-state"), box = $("cloud-box");
      box.replaceChildren();
      if (!c.configured) {
        chip.replaceChildren(el("span", { class: "dot", style: "background:var(--axis)" }), "Not set up yet");
        box.append(el("p", { class: "meta" }, "Claude will help you set this up, one step at a time."));
      } else if (c.last_run) {
        const mins = Math.round((Date.now() - new Date(c.last_run.time).getTime()) / 60000);
        const fresh = mins < 40;
        chip.replaceChildren(el("span", { class: "dot", style: `background:${fresh ? "var(--good)" : "var(--axis)"}` }),
          fresh ? "Running" : "Resting (weekends and nights)");
        box.append(el("p", {}, `Last cloud check: ${c.last_run.local} (${ago(c.last_run.time)}). Alerts sent then: ${c.last_run.alerts_sent}.`));
        if (c.recent_alerts && c.recent_alerts.length) {
          box.append(el("p", { class: "meta", style: "margin-top:6px" }, "Latest alerts:"),
            el("ul", { style: "margin:4px 0 0;padding-left:20px" }, c.recent_alerts.map((a) => el("li", {}, `${a.local}: ${a.title}`))));
        }
      } else {
        chip.replaceChildren(el("span", { class: "dot", style: "background:var(--axis)" }), "Waiting");
        box.append(el("p", { class: "meta" }, c.error || "Waiting for the first cloud check."));
      }
    } catch (e) { /* ignore */ }
    setTimeout(loadCloud, 300000);
  }

  async function loadStatus() {
    try {
      app.status = await api("/api/status");
      renderSetup(app.status);
    } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------- render
  function showErrors(errors) {
    const box = $("errors");
    box.replaceChildren();
    if (!errors || !errors.length) { box.hidden = true; return; }
    box.append(el("strong", {}, "Heads up"));
    errors.slice(0, 4).forEach((e) => box.append(el("div", { class: "meta" }, e)));
    box.hidden = false;
  }

  function render(s) {
    showErrors(s.errors);
    if (!s.ok) return;
    renderTop(s);
    renderHero(s);
    renderSignal(s.verdict);
    renderKpis(s);
    renderCharts();
    renderIndicators(s);
    renderMarkets(s);
    renderSim(s, false);
    renderAccuracy(s);
    const st = $("t212-state");
    if (st) st.replaceChildren(el("span", { class: "dot", style: `background:${s.t212_status === "connected" ? "var(--good)" : "var(--axis)"}` }),
      s.t212_status === "connected" ? "Connected" : s.t212_status === "error" ? "Problem — see the note at the top" : "Not connected");
  }

  function renderTop(s) {
    const open = s.price.market_open;
    $("chip-market").replaceChildren(
      el("span", { class: "dot", style: `background:${open ? "var(--good)" : "var(--axis)"}` }),
      open ? "London market open" : "London market closed");
  }

  function renderHero(s) {
    const p = s.price, h = s.holding;
    const hasShares = h && h.shares > 0;
    const delta = $("hero-delta");
    delta.replaceChildren();
    if (hasShares) {
      $("hero-label").textContent = "Your CNX1 is worth";
      $("hero-value").textContent = gbp(h.value);
      if (p.day_change_gbp_per_share != null) {
        const d = p.day_change_gbp_per_share * h.shares;
        delta.append(arrow(d), `${sgbp(d)} (${pct(p.day_change_pct, 2)}) ${p.market_open ? "today" : "last trading day"}`);
      }
    } else {
      $("hero-label").textContent = "CNX1 price (one share)";
      $("hero-value").textContent = gbp(p.value);
      if (p.day_change_pct != null) {
        delta.append(arrow(p.day_change_pct), `${sgbp(p.day_change_gbp_per_share)} (${pct(p.day_change_pct, 2)}) ${p.market_open ? "today" : "last trading day"}`);
      }
    }
    const stale = isStale(s.generated_at);
    const source = stale ? (p.source || "").replace("live, ", "") : p.source;
    $("hero-meta").textContent = `Price ${gbp(p.value)} from ${source}. Updated ${when(s.generated_at)} (${ago(s.generated_at)}).`
      + (stale ? " " + nextUpdateText() : "");
  }

  const ZONES = [
    ["strong_buy", "Strong buy"], ["buy", "Buy"], ["lean_buy", "A bit cheap"], ["neutral", "No clear sign"],
    ["lean_sell", "A bit pricey"], ["sell", "Pricey"], ["strong_sell", "Take profit"],
  ];
  function renderSignal(v) {
    const g = $("gauge");
    g.replaceChildren();
    const labels = el("div", { class: "gauge-labels", "aria-hidden": "true" });
    const tints = ["100%", "66%", "33%", null, "33%", "66%", "100%"];
    ZONES.forEach(([key, label], i) => {
      let bg = "var(--mid)";
      if (i < 3) bg = `color-mix(in srgb, var(--buy) ${tints[i]}, var(--surface-1))`;
      if (i > 3) bg = `color-mix(in srgb, var(--sell) ${tints[i]}, var(--surface-1))`;
      const on = v && v.zone === key;
      g.append(el("div", { class: "step" + (on ? " on" : ""), style: `background:${bg}` }));
      labels.append(el("div", { class: on ? "on" : "" }, label));
    });
    g.parentNode.querySelectorAll(".gauge-labels").forEach((x) => x.remove());
    g.insertAdjacentElement("afterend", labels);
    g.setAttribute("aria-label", v ? `Signal: ${v.label}. Scale from strong buy to take profit.` : "No signal");
    const adv = $("signal-advice");
    adv.replaceChildren();
    if (v) adv.append(el("strong", {}, v.label + ". "), v.advice);
    const ul = $("signal-reasons");
    ul.replaceChildren(...(v ? v.reasons.map((r) => el("li", {}, r)) : []));
  }

  function tile(label, value, deltaNode, explain) {
    return el("div", { class: "card tile" },
      el("p", { class: "label" }, label),
      el("p", { class: "value" }, value),
      deltaNode ? el("p", { class: "delta" }, deltaNode) : null,
      explain ? el("p", { class: "explain" }, explain) : null);
  }
  function deltaSpan(x, text) { return el("span", {}, arrow(x), text); }

  function renderKpis(s) {
    const p = s.price, h = s.holding, c = s.cash;
    const k = $("kpis");
    k.replaceChildren(
      tile("Price today", gbp(p.value),
        p.day_change_pct != null ? deltaSpan(p.day_change_pct, `${pct(p.day_change_pct, 2)} (${sgbp(p.day_change_gbp_per_share)})`) : null,
        `Last close ${gbp(p.prev_close)}`),
      h.shares > 0
        ? tile("Profit or loss", sgbp(h.profit), deltaSpan(h.profit, `${pct(h.profit_pct, 2)} overall`),
          `You paid ${gbp(h.cost)} in total`)
        : tile("Profit or loss", "—", null, "Add your shares in Setup below"),
      tile("Free cash", gbp(c.free_cash), null, `Source: ${c.source}`),
      h.shares > 0
        ? tile("Your shares", shares(h.shares), null, `Average price paid ${gbp(h.average_price)}. Source: ${h.source}`)
        : tile("Your shares", "0", null, `Source: ${h.source}`),
    );
  }

  function indTile(label, value, explain) {
    return el("div", { class: "tile" }, el("p", { class: "label" }, label), el("p", { class: "value" }, value),
      el("p", { class: "explain" }, explain));
  }
  function renderIndicators(s) {
    const i = s.indicators || {};
    const rsiWord = i.rsi14 == null ? "" : i.rsi14 <= 30 ? "Oversold: fell a lot, fast." : i.rsi14 <= 40 ? "On the cheap side." :
      i.rsi14 >= 70 ? "Overbought: rose a lot, fast." : i.rsi14 >= 60 ? "On the pricey side." : "Normal middle range.";
    $("indicators").replaceChildren(
      indTile("RSI (14 days)", i.rsi14 == null ? "—" : nf(0).format(i.rsi14), rsiWord + " Under 30 = buy sign, over 70 = sell sign."),
      indTile("Below 1-year high", i.below_high_pct == null ? "—" : pct(i.below_high_pct, 1, false),
        `High was ${gbp(i.high_52w)}, ${i.days_since_high} trading days ago.`),
      indTile("Vs 50-day average", pct(i.pct_vs_sma50), `Average ${gbp(i.sma50)}. Below zero = cheaper than lately.`),
      indTile("Vs 200-day average", pct(i.pct_vs_sma200), `Average ${gbp(i.sma200)}. ${i.pct_vs_sma200 >= 0 ? "Long-term trend is up." : "Long-term trend is down."}`),
      indTile("Last month", pct(i.change_1m), "Change over about 21 trading days."),
      indTile("Last 3 months", pct(i.change_3m), "Change over about 63 trading days."),
      indTile("Last year", pct(i.change_1y), `Lowest in the year: ${gbp(i.low_52w)}.`),
    );
  }

  function renderMarkets(s) {
    const m = s.markets || {};
    const nq = m.nasdaq_futures || {}, fx = m.gbpusd || {}, ndx = m.nasdaq100 || {};
    const open = s.price.market_open;
    const tiles = [
      indTile("Nasdaq 100 futures", pct(nq.change_pct, 2),
        `Today's change. ${nq.since_cnx1_pct != null && !open ? `Since London closed: ${pct(nq.since_cnx1_pct, 2)}.` : ""}`),
      indTile("Nasdaq 100 index", ndx.price != null ? nf(0).format(ndx.price) : "—", `${pct(ndx.change_pct, 2)} at its last close.`),
      indTile("Pound vs dollar", fx.price != null ? `$${nf(4).format(fx.price)}` : "—",
        `${pct(fx.change_pct, 2)} today. A stronger pound pulls CNX1's £ price down a little.`),
    ];
    if (!open && m.expected_cnx1_move_pct != null) {
      tiles.push(indTile("CNX1 may open around", pct(m.expected_cnx1_move_pct, 1),
        `About ${gbp(s.price.value * (1 + m.expected_cnx1_move_pct / 100))}, if US prices stay where they are. A guide, not a promise.`));
    } else if (open) {
      tiles.push(indTile("CNX1 right now", "Trading", "London is open, so CNX1 is already moving with the US."));
    }
    $("markets").replaceChildren(...tiles);
  }

  // ---------------------------------------------------------------- simulator
  function renderSim(s, keep) {
    const cash = s.cash.free_cash || 0;
    const amount = $("sim-amount"), slider = $("sim-slider"), price = $("sim-price");
    const max = Math.max(Math.ceil(cash), 2000);
    slider.max = String(max);
    if (!keep && !amount.dataset.touched) {
      const start = cash > 0 ? Math.round(cash / 2) : 100;
      amount.value = String(start);
      slider.value = String(start);
    }
    if (!price.dataset.touched) price.value = s.price.value.toFixed(2);
    simCalc();
  }
  function simCalc() {
    const s = app.snap;
    if (!s || !s.ok) return;
    const spend = Math.max(0, parseFloat($("sim-amount").value) || 0);
    const price = Math.max(0, parseFloat($("sim-price").value) || 0);
    const h = s.holding, cash = s.cash.free_cash || 0;
    const out = $("sim-out");
    out.replaceChildren();
    if (!price || !spend) { out.append(el("p", { class: "meta" }, "Type an amount and a price to see the result.")); return; }
    const bought = spend / price;
    const total = (h.shares || 0) + bought;
    const newAvg = ((h.shares || 0) * (h.average_price || 0) + spend) / total;
    out.append(el("p", {}, "You'd get ", el("span", { class: "big" }, shares(bought)), " more shares."));
    if (h.shares > 0) {
      out.append(el("p", {}, `Your average price: ${gbp(h.average_price)} → `, el("strong", {}, gbp(newAvg)),
        " ", el("span", { class: "nowrap" }, `(${sgbp(newAvg - h.average_price)})`)));
      out.append(el("p", {}, `You'd own ${shares(total)} shares in total.`));
    } else {
      out.append(el("p", {}, `Your average price would be ${gbp(newAvg)}.`));
    }
    if (cash > 0) {
      out.append(el("p", { class: spend > cash ? "" : "meta" },
        spend > cash ? `That's more than your free cash (${gbp(cash)}).` : `Cash left after: ${gbp(cash - spend)}.`));
    }
  }

  // ---------------------------------------------------------------- accuracy
  function accRow(icon, text) {
    return el("div", { class: "acc-row" }, el("span", { class: "acc-icon", "aria-hidden": "true" }, icon), el("p", {}, text));
  }
  function renderAccuracy(s) {
    const p = s.price, box = $("accuracy");
    box.replaceChildren();
    if (p.source.startsWith("Trading 212")) {
      box.append(accRow("✅", "Your price comes straight from Trading 212, so it matches your app."));
      if (p.yahoo_value != null) {
        const d = p.yahoo_diff_pct;
        if (p.market_open) {
          box.append(Math.abs(d) <= 0.25
            ? accRow("✅", `Yahoo agrees: ${gbp(p.yahoo_value)} (${pct(d, 2)} different).`)
            : accRow("⚠️", `Yahoo shows ${gbp(p.yahoo_value)} (${pct(d, 2)} different). Yahoo can be up to 15 minutes behind, so the chart may lag a little. Your price above is still live.`));
        } else {
          box.append(accRow("ℹ️", `London is closed. Last prices: Trading 212 ${gbp(p.value)}, Yahoo ${gbp(p.yahoo_value)}.`));
        }
      }
    } else {
      box.append(accRow("⚠️", "This price comes from Yahoo and can be up to 15 minutes behind Trading 212. Connect Trading 212 in Setup to get live prices that match your app."));
      box.append(accRow("ℹ️", `Last trade: ${time(p.time)} (${ago(p.time)}).`));
    }
    box.append(accRow("ℹ️", "Charts and signals use daily closing prices, so a few minutes' delay doesn't change them."));
    box.append(accRow("🔄", PHONE
      ? `Updated ${when(s.generated_at)} (${ago(s.generated_at)}). The cloud updates this every 15 minutes on weekdays, 6am to 10pm.`
      : `Updated ${time(s.generated_at)}. Refreshes every minute while London is open, every 5 minutes when it's closed.`));
  }

  // ---------------------------------------------------------------- news
  function renderNews(data) {
    const ul = $("news");
    ul.replaceChildren();
    const items = (data.items || []).slice(0, 15);
    if (!items.length) { ul.append(el("li", { class: "meta" }, "No big news in the last few hours.")); return; }
    for (const it of items) {
      const title = it.title.replace(/\s+-\s+[^-]{2,60}$/, "");
      const safeLink = /^https?:\/\//i.test(it.link) ? it.link : null;
      ul.append(el("li", {},
        it.score >= 8 ? el("span", { class: "tag" }, "Big") : null,
        safeLink ? el("a", { href: safeLink, target: "_blank", rel: "noopener noreferrer" }, title) : el("span", {}, title),
        el("div", { class: "why-it" }, `${it.source} · ${ago(it.time)}${it.why ? " · " + it.why : ""}`)));
    }
  }

  // ---------------------------------------------------------------- charts
  function niceTicks(min, max, count) {
    const span = max - min || Math.abs(max) || 1;
    const raw = span / count;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
    const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(6));
    return { lo, hi, ticks, step };
  }

  function visible() {
    const h = app.snap && app.snap.history;
    if (!h) return null;
    const n = Math.min(app.range, h.dates.length);
    const sl = (a) => a.slice(a.length - n);
    return { n, dates: sl(h.dates), closes: sl(h.closes), sma50: sl(h.sma50), sma200: sl(h.sma200), rsi: sl(h.rsi) };
  }

  function xLabels(dates, xOf, minGap) {
    const out = [];
    const n = dates.length;
    let lastX = -1e9;
    if (n > 100) {
      for (let i = 1; i < n; i++) {
        if (dates[i].slice(5, 7) !== dates[i - 1].slice(5, 7)) {
          const m = +dates[i].slice(5, 7);
          const text = m === 1 ? `Jan ${dates[i].slice(0, 4)}` : MONTHS[m - 1];
          if (xOf(i) - lastX >= minGap) { out.push({ i, text }); lastX = xOf(i); }
        }
      }
    } else {
      const k = Math.max(1, Math.ceil(n / 6));
      for (let i = n - 1; i >= 0; i -= k) out.unshift({ i, text: dayLabel(dates[i]) });
    }
    return out;
  }

  // A line chart with crosshair. cfg: series[], yDomain, yTicks, yFmt, refs[], zones[], height
  function lineChart(container, v, cfg) {
    container.replaceChildren();
    const W = Math.max(300, container.clientWidth);
    const narrow = W < 560;
    const M = { top: 12, right: narrow ? 64 : 118, bottom: 28, left: narrow ? 48 : 62 };
    const H = cfg.height + M.top + M.bottom;
    const pw = W - M.left - M.right, ph = cfg.height;
    const [lo, hi] = cfg.yDomain;
    const xOf = (i) => M.left + (v.n <= 1 ? pw : (i / (v.n - 1)) * pw);
    const yOf = (val) => M.top + ph - ((val - lo) / (hi - lo)) * ph;
    const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img", "aria-label": cfg.aria });

    // zones (soft washes)
    for (const z of cfg.zones || []) {
      const y1 = yOf(z.to), y2 = yOf(z.from);
      root.append(svg("rect", { x: M.left, y: y1, width: pw, height: y2 - y1, fill: z.fill }));
      root.append(svg("text", { x: M.left + 6, y: z.labelAtTop ? y1 + 14 : y2 - 6, class: "zone-label halo" }, z.label));
    }
    // gridlines + y ticks
    for (const t of cfg.yTicks) {
      const y = yOf(t);
      root.append(svg("line", { x1: M.left, x2: M.left + pw, y1: y, y2: y, stroke: "var(--grid)", "stroke-width": 1, "shape-rendering": "crispEdges" }));
      root.append(svg("text", { x: M.left - 8, y: y + 4, "text-anchor": "end" }, cfg.yFmt(t)));
    }
    // baseline
    root.append(svg("line", { x1: M.left, x2: M.left + pw, y1: M.top + ph, y2: M.top + ph, stroke: "var(--axis)", "stroke-width": 1, "shape-rendering": "crispEdges" }));
    // x labels
    for (const l of xLabels(v.dates, xOf, 44)) {
      root.append(svg("text", { x: xOf(l.i), y: M.top + ph + 18, "text-anchor": "middle" }, l.text));
    }
    // reference lines (your average price)
    for (const r of cfg.refs || []) {
      const y = yOf(r.value);
      root.append(svg("line", { x1: M.left, x2: M.left + pw, y1: y, y2: y, stroke: "var(--text-secondary)", "stroke-width": 1, "shape-rendering": "crispEdges" }));
      // Try a few spots (left / middle / right, above / below the line) and use the one
      // that crosses the fewest data points, so the label never sits on top of a line.
      const w = r.label.length * 6.6 + 8;
      if (narrow || w > pw - 8) continue;   // no room: the legend still names this line
      let best = null;
      for (const fx of [0.01, 0.35, 0.68, 0.99]) {
        const x0 = Math.min(M.left + pw - w, Math.max(M.left + 4, M.left + fx * pw - (fx > 0.5 ? w : 0)));
        for (const ly of [y - 7, y + 16]) {
          let hits = 0;
          for (const s2 of cfg.series) {
            s2.values.forEach((val, i) => {
              if (val == null) return;
              const px = xOf(i), py = yOf(val);
              if (px >= x0 - 2 && px <= x0 + w + 2 && py >= ly - 13 && py <= ly + 4) hits++;
            });
          }
          if (!best || hits < best.hits) best = { hits, x0, ly };
        }
      }
      root.append(svg("text", { x: best.x0, y: best.ly, class: "halo" }, r.label));
    }
    // series lines
    for (const s of cfg.series) {
      let d = "", pen = false;
      s.values.forEach((val, i) => {
        if (val == null) { pen = false; return; }
        d += (pen ? "L" : "M") + xOf(i).toFixed(1) + " " + yOf(val).toFixed(1);
        pen = true;
      });
      root.append(svg("path", { d, fill: "none", stroke: s.color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    }
    // end labels with leader lines when they would collide
    const ends = [];
    for (const s of cfg.series) {
      const last = s.values[s.values.length - 1];
      if (last == null) continue;
      ends.push({ s, y: yOf(last), ly: yOf(last), text: narrow && s.shortLabel ? s.shortLabel(last) : s.endLabel(last) });
    }
    ends.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].ly - ends[i - 1].ly < 16) ends[i].ly = ends[i - 1].ly + 16;
    const over = ends.length ? ends[ends.length - 1].ly - (M.top + ph) : 0;
    if (over > 0) ends.forEach((e) => (e.ly -= over));
    const xe = xOf(v.n - 1);
    for (const e of ends) {
      if (Math.abs(e.ly - e.y) > 3) {
        root.append(svg("line", { x1: xe + 6, y1: e.y, x2: xe + 14, y2: e.ly, stroke: "var(--axis)", "stroke-width": 1 }));
      }
      root.append(svg("text", { x: xe + 18, y: e.ly + 4, class: "end-label" }, e.text));
      if (e.s.dot) {
        root.append(svg("circle", { cx: xe, cy: e.y, r: 4, fill: e.s.color, stroke: "var(--surface-1)", "stroke-width": 2 }));
      }
    }
    // crosshair layer
    const cross = svg("g", { visibility: "hidden", "pointer-events": "none" });
    const vline = svg("line", { y1: M.top, y2: M.top + ph, stroke: "var(--text-secondary)", "stroke-width": 1, "shape-rendering": "crispEdges" });
    cross.append(vline);
    const dots = cfg.series.map((s) => {
      const c = svg("circle", { r: 4, fill: s.color, stroke: "var(--surface-1)", "stroke-width": 2 });
      cross.append(c);
      return c;
    });
    root.append(cross);
    const hit = svg("rect", { x: M.left, y: M.top, width: pw, height: ph, fill: "transparent", "pointer-events": "all" });
    root.append(hit);
    container.append(root);

    const idxFromEvent = (ev) => {
      const rect = root.getBoundingClientRect();
      const x = (ev.clientX - rect.left) * (W / rect.width);
      return Math.max(0, Math.min(v.n - 1, Math.round(((x - M.left) / pw) * (v.n - 1))));
    };
    hit.style.touchAction = "pan-y";   // on a phone: slide sideways to move the crosshair, up/down to scroll
    hit.addEventListener("pointermove", (ev) => setHover(idxFromEvent(ev), ev));
    hit.addEventListener("pointerdown", (ev) => setHover(idxFromEvent(ev), ev));
    hit.addEventListener("pointerleave", (ev) => { if (ev.pointerType !== "touch") setHover(null); });

    const chart = {
      show(i) {
        if (i == null) { cross.setAttribute("visibility", "hidden"); return; }
        const x = xOf(i);
        vline.setAttribute("x1", x); vline.setAttribute("x2", x);
        cfg.series.forEach((s, k) => {
          const val = s.values[i];
          if (val == null) { dots[k].setAttribute("visibility", "hidden"); return; }
          dots[k].setAttribute("visibility", "visible");
          dots[k].setAttribute("cx", x); dots[k].setAttribute("cy", yOf(val));
        });
        cross.setAttribute("visibility", "visible");
      },
      anchor(i) {
        const rect = root.getBoundingClientRect();
        return { x: rect.left + xOf(i) * (rect.width / W), y: rect.top + M.top * (rect.height / H) + 20 };
      },
    };
    return chart;
  }

  function setHover(i, ev, fromChart) {
    app.hover = i;
    Object.values(app.charts).forEach((c) => c && c.show(i));
    const tt = $("tooltip");
    const v = visible();
    if (i == null || !v) { tt.hidden = true; return; }
    tt.replaceChildren(el("div", { class: "tt-date" }, longDate(v.dates[i])));
    const row = (color, value, name) => el("div", { class: "tt-row" },
      color ? el("span", { class: "line-key", style: `background:${color}` }) : el("span", { class: "line-key" }),
      el("strong", {}, value), el("span", {}, name));
    tt.append(row("var(--series-1)", gbp(v.closes[i]), "CNX1 price"));
    if (v.sma50[i] != null) tt.append(row("var(--series-2)", gbp(v.sma50[i]), "50-day average"));
    if (v.sma200[i] != null) tt.append(row("var(--series-3)", gbp(v.sma200[i]), "200-day average"));
    if (v.rsi[i] != null) tt.append(row(null, nf(0).format(v.rsi[i]), "RSI"));
    tt.hidden = false;
    let x, y;
    if (ev) { x = ev.clientX; y = ev.clientY; } else {
      const a = (fromChart || app.charts.price).anchor(i); x = a.x; y = a.y;
    }
    const w = tt.offsetWidth, h = tt.offsetHeight;
    let left = x + 16, top = y + 16;
    if (left + w > window.innerWidth - 8) left = x - w - 16;
    if (top + h > window.innerHeight - 8) top = y - h - 16;
    tt.style.left = Math.max(8, left) + "px";
    tt.style.top = Math.max(8, top) + "px";
  }

  function renderCharts() {
    const v = visible();
    if (!v) return;
    const h = app.snap.holding;
    const vals = [...v.closes, ...v.sma50, ...v.sma200].filter((x) => x != null);
    let min = Math.min(...vals), max = Math.max(...vals);
    const refs = [];
    if (h && h.shares > 0 && h.average_price > 0) {
      const a = h.average_price;
      if (a >= min * 0.85 && a <= max * 1.15) {
        min = Math.min(min, a); max = Math.max(max, a);
        refs.push({ value: a, label: `Your average price ${gbp(a, 0)}` });
      }
    }
    const t = niceTicks(min, max, 5);
    const series = [
      { key: "price", color: "var(--series-1)", values: v.closes, dot: true, endLabel: (x) => `CNX1 ${gbp(x, 0)}`, shortLabel: (x) => gbp(x, 0) },
      { key: "sma50", color: "var(--series-2)", values: v.sma50, endLabel: (x) => `50-day ${gbp(x, 0)}`, shortLabel: (x) => gbp(x, 0) },
      { key: "sma200", color: "var(--series-3)", values: v.sma200, endLabel: (x) => `200-day ${gbp(x, 0)}`, shortLabel: (x) => gbp(x, 0) },
    ];
    const legend = $("price-legend");
    legend.replaceChildren(
      ...[["var(--series-1)", "CNX1 price"], ["var(--series-2)", "50-day average"], ["var(--series-3)", "200-day average"]]
        .map(([c, n]) => el("span", { class: "key" }, el("span", { class: "line-key", style: `background:${c}` }), n)),
      refs.length ? el("span", { class: "key" }, el("span", { class: "line-key", style: "background:var(--text-secondary);height:1px" }), "Your average price") : null,
    );
    app.charts.price = lineChart($("price-chart"), v, {
      height: 280, yDomain: [t.lo, t.hi], yTicks: t.ticks, series, refs,
      yFmt: (x) => gbp(x, t.step < 1 ? 2 : 0),
      aria: `CNX1 price over the last ${v.n} trading days, from ${gbp(v.closes[0])} to ${gbp(v.closes[v.n - 1])}.`,
    });
    app.charts.rsi = lineChart($("rsi-chart"), v, {
      height: 130, yDomain: [0, 100], yTicks: [30, 50, 70],
      series: [{ key: "rsi", color: "var(--series-1)", values: v.rsi, dot: true, endLabel: (x) => `RSI ${nf(0).format(x)}` }],
      zones: [
        { from: 70, to: 100, fill: "color-mix(in srgb, var(--sell) 10%, transparent)", label: "Over 70: rose fast (pricey)", labelAtTop: true },
        { from: 0, to: 30, fill: "color-mix(in srgb, var(--buy) 10%, transparent)", label: "Under 30: fell fast (cheap)" },
      ],
      yFmt: (x) => String(x),
      aria: `RSI over the last ${v.n} trading days. Latest ${v.rsi[v.n - 1]}.`,
    });
    if (!$("price-table").hidden) renderTable();
  }

  function renderTable() {
    const v = visible();
    const wrap = $("price-table");
    if (!v) return;
    const rows = [];
    for (let i = v.n - 1; i >= 0; i--) {
      rows.push(el("tr", {}, el("td", {}, longDate(v.dates[i])), el("td", {}, gbp(v.closes[i])),
        el("td", {}, gbp(v.sma50[i])), el("td", {}, gbp(v.sma200[i])), el("td", {}, v.rsi[i] == null ? "—" : nf(0).format(v.rsi[i]))));
    }
    wrap.replaceChildren(el("table", {},
      el("thead", {}, el("tr", {}, ...["Date", "Price", "50-day avg", "200-day avg", "RSI"].map((h) => el("th", { scope: "col" }, h)))),
      el("tbody", {}, rows)));
  }

  // ---------------------------------------------------------------- setup
  function renderSetup(st) {
    const m = st.manual || {};
    const f = $("form-manual");
    f.shares.value = m.shares || "";
    f.average_price.value = m.average_price || "";
    f.cash.value = m.cash || "";
    f.use_manual.checked = !!m.use_manual;
    const s = $("form-settings");
    s.querySelectorAll('input[name="style"]').forEach((r) => (r.checked = r.value === st.style));
    s.querySelectorAll('input[name="alert_level"]').forEach((r) => (r.checked = r.value === st.alert_level));
    const box = $("topic-box");
    box.replaceChildren();
    if (st.ntfy_topic) {
      box.append(el("span", { class: "meta", style: "display:block" }, "Your private alert channel:"),
        el("span", { class: "topic-name" }, st.ntfy_topic));
      $("btn-topic-new").textContent = "Make a new channel";
    } else {
      box.append(el("span", { class: "meta" }, "No alert channel yet. Click the button below to make one."));
    }
    const keys = $("form-keys");
    keys.api_key.placeholder = st.t212_key ? "Saved (paste a new one to replace it)" : "Paste your key here";
    keys.api_secret.placeholder = st.t212_secret ? "Saved" : "Paste your secret here";
  }

  function flash(id, text, bad) {
    const n = $(id);
    n.textContent = (bad ? "⚠️ " : "✅ ") + text;
  }

  function wire() {
    $("btn-refresh").addEventListener("click", () => load(true));
    document.querySelectorAll(".seg").forEach((b) => b.addEventListener("click", () => {
      document.querySelectorAll(".seg").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      app.range = +b.dataset.range;
      renderCharts();
    }));
    document.querySelector('[data-table-for="price"]').addEventListener("click", (ev) => {
      const wrap = $("price-table");
      wrap.hidden = !wrap.hidden;
      ev.currentTarget.textContent = wrap.hidden ? "Show as table" : "Hide table";
      if (!wrap.hidden) renderTable();
    });
    const amount = $("sim-amount"), slider = $("sim-slider"), price = $("sim-price");
    amount.addEventListener("input", () => { amount.dataset.touched = "1"; slider.value = amount.value; simCalc(); });
    slider.addEventListener("input", () => { amount.dataset.touched = "1"; amount.value = slider.value; simCalc(); });
    price.addEventListener("input", () => { price.dataset.touched = "1"; simCalc(); });

    if ($("form-keys")) wireSetup();
    wireCharts();
  }

  function wireSetup() {
    $("form-keys").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const f = ev.currentTarget;
      try {
        await api("/api/keys", { api_key: f.api_key.value, api_secret: f.api_secret.value });
        f.reset();
        flash("msg-keys", "Saved. Checking the connection…");
        await load(true);
        await loadStatus();
        const ok = app.snap && app.snap.t212_status === "connected";
        flash("msg-keys", ok ? "Connected to Trading 212!" : "Saved, but Trading 212 didn't accept it. See the note at the top.", !ok);
      } catch (e) { flash("msg-keys", e.message, true); }
    });
    $("btn-keys-delete").addEventListener("click", async () => {
      if (!confirm("Remove the Trading 212 key from this Mac?")) return;
      try { await api("/api/keys/delete", {}); flash("msg-keys", "Key removed."); await loadStatus(); load(true); }
      catch (e) { flash("msg-keys", e.message, true); }
    });
    $("form-manual").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const f = ev.currentTarget;
      try {
        const r = await api("/api/manual", { shares: f.shares.value || 0, average_price: f.average_price.value || 0,
          cash: f.cash.value || 0, use_manual: f.use_manual.checked });
        flash("msg-manual", r.message || "Saved.", r.synced === false && /couldn't/i.test(r.message || ""));
        await loadStatus();
        load(true);
      } catch (e) { flash("msg-manual", e.message, true); }
    });
    $("form-settings").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const f = ev.currentTarget;
      const style = (f.querySelector('input[name="style"]:checked') || {}).value;
      const level = (f.querySelector('input[name="alert_level"]:checked') || {}).value;
      try {
        const r = await api("/api/settings", { style, alert_level: level });
        flash("msg-settings", r.message || "Saved.", r.synced === false && /couldn't/i.test(r.message || ""));
        await loadStatus();
        load(true);
      } catch (e) { flash("msg-settings", e.message, true); }
    });
    $("btn-topic-new").addEventListener("click", async () => {
      if (app.status && app.status.ntfy_topic &&
        !confirm("Make a new channel? Your phone would need to subscribe to the new name.")) return;
      try {
        const r = await api("/api/ntfy/new", {});
        flash("msg-ntfy", "Made. Now subscribe to it in the ntfy app on your phone.");
        await loadStatus();
      } catch (e) { flash("msg-ntfy", e.message, true); }
    });
    $("btn-test").addEventListener("click", async () => {
      try { await api("/api/ntfy/test", {}); flash("msg-ntfy", "Test alert sent. Check your phone!"); }
      catch (e) { flash("msg-ntfy", e.message, true); }
    });
  }

  function wireCharts() {
    // Keyboard: arrow keys move the crosshair (same details as hovering).
    [["price-chart", "price"], ["rsi-chart", "rsi"]].forEach(([id, key]) => {
      const box = $(id);
      box.addEventListener("keydown", (ev) => {
        const v = visible();
        if (!v || !["ArrowLeft", "ArrowRight", "Escape", "Home", "End"].includes(ev.key)) return;
        ev.preventDefault();
        if (ev.key === "Escape") return setHover(null);
        let i = app.hover == null ? v.n - 1 : app.hover;
        if (ev.key === "ArrowLeft") i = Math.max(0, i - 1);
        if (ev.key === "ArrowRight") i = Math.min(v.n - 1, i + 1);
        if (ev.key === "Home") i = 0;
        if (ev.key === "End") i = v.n - 1;
        setHover(i, null, app.charts[key]);
      });
      box.addEventListener("blur", () => setHover(null));
    });
    let rt;
    window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(renderCharts, 150); });
  }

  // Phone only: the cloud's latest check and alerts.
  function renderAlerts(payload) {
    const box = $("alerts");
    if (!box) return;
    box.replaceChildren();
    const lr = payload.last_run;
    if (lr) box.append(el("p", { class: "meta", style: "margin-bottom:8px" }, `Last cloud check: ${lr.local} (${ago(lr.time)}).`));
    const items = payload.recent_alerts || [];
    if (!items.length) { box.append(el("p", { class: "meta" }, "No alerts yet.")); return; }
    box.append(el("ul", { class: "news" }, items.map((a) => el("li", {}, el("span", {}, a.title), el("div", { class: "why-it" }, a.local)))));
  }

  // Tapping outside a chart hides the crosshair (on a phone there's no "mouse leave").
  document.addEventListener("pointerdown", (ev) => { if (!ev.target.closest(".chart")) setHover(null); });

  app.reload = () => load(true);
  window.CNX1_APP = app;
  wire();
  load(false);
  if (!PHONE) { loadNews(); loadStatus(); loadCloud(); }
})();
