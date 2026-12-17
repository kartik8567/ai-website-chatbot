// Team view: sign in, then browse leads (and set their status), conversations, ratings and site events.
(function () {
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  };
  var when = function (iso) {
    return new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  };
  var TYPE = { chat_lead: "Chat lead", callback: "Callback request", contact: "New chat contact", student_support: "Student support" };
  var STATUSES = ["new", "contacted", "qualified", "enrolled", "closed"];

  function api(path, opts) {
    opts = opts || {};
    return fetch("/api/admin" + path, {
      method: opts.method || "GET",
      headers: opts.body ? { "content-type": "application/json" } : {},
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: "same-origin",
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401 && path !== "/login") { showLogin(); throw new Error("signed out"); }
        if (!r.ok) throw new Error(j.error || "Request failed");
        return j;
      });
    });
  }

  function showLogin() { $("#app").hidden = true; $("#login").hidden = false; }
  function showApp(user) {
    $("#login").hidden = true;
    $("#app").hidden = false;
    $("#who").textContent = user.name ? user.name + " · " + user.email : user.email;
    openTab(location.hash.slice(1) || "overview");
  }

  $("#login-form").onsubmit = function (e) {
    e.preventDefault();
    var f = e.target;
    $("#login-error").textContent = "";
    api("/login", { method: "POST", body: { email: f.email.value, password: f.password.value } })
      .then(function (j) { f.password.value = ""; showApp(j.user); })
      .catch(function (err) { $("#login-error").textContent = err.message; });
  };
  $("#logout").onclick = function () {
    api("/logout", { method: "POST", body: {} }).finally(showLogin);
  };

  // ---------- tabs ----------
  var loaded = {};
  function openTab(name) {
    if (!document.querySelector('[data-panel="' + name + '"]')) name = "overview";
    document.querySelectorAll(".tabs button").forEach(function (b) { b.classList.toggle("on", b.dataset.tab === name); });
    document.querySelectorAll("[data-panel]").forEach(function (p) { p.hidden = p.dataset.panel !== name; });
    history.replaceState(null, "", "#" + name);
    if (!loaded[name] || name === "overview") { loaded[name] = true; LOADERS[name](); }
  }
  document.querySelectorAll(".tabs button").forEach(function (b) { b.onclick = function () { openTab(b.dataset.tab); }; });

  // A paged list: fetch(cursor) appends rows; "Load more" follows nextCursor.
  function pager(cfg) {
    var cursor = null;
    function load(reset) {
      if (reset) { cursor = null; $(cfg.rows).innerHTML = ""; }
      var qs = cfg.query();
      qs.limit = 25;
      if (cursor) qs.before = cursor;
      var params = Object.keys(qs).filter(function (k) { return qs[k] !== "" && qs[k] != null; })
        .map(function (k) { return k + "=" + encodeURIComponent(qs[k]); }).join("&");
      return api(cfg.path + "?" + params).then(function (page) {
        page.items.forEach(function (item) { $(cfg.rows).insertAdjacentHTML("beforeend", cfg.row(item)); });
        if (cfg.after) cfg.after();
        if (!page.items.length && reset) $(cfg.rows).innerHTML = cfg.empty;
        cursor = page.nextCursor;
        $(cfg.more).hidden = !cursor;
      });
    }
    $(cfg.more).onclick = function () { load(false); };
    return load;
  }

  function debounce(fn, ms) {
    var t;
    return function () { clearTimeout(t); t = setTimeout(fn, ms); };
  }

  // ---------- overview ----------
  function loadOverview() {
    api("/overview").then(function (o) {
      var thumbs = o.thumbs_up + o.thumbs_down;
      var tiles = [
        [o.new_leads, "new leads to call"], [o.leads_7d, "leads in the last 7 days"], [o.leads, "leads in total"],
        [o.conversations_7d, "conversations in 7 days"], [o.conversations, "conversations in total"],
        [thumbs ? Math.round((o.thumbs_up / thumbs) * 100) + "%" : "–", "answers rated helpful (" + thumbs + " ratings)"],
        [o.avg_latency_ms + " ms", "average reply time (7 days)"], [o.events_7d, "site events in 7 days"],
        [o.jobs_queued + " / " + o.jobs_dead, "jobs queued / failed"],
      ];
      $("#stats").innerHTML = tiles.map(function (t) { return '<div class="stat"><b>' + esc(t[0]) + "</b><span>" + esc(t[1]) + "</span></div>"; }).join("");
      var kb = o.kb || {};
      var types = kb.stats && kb.stats.byType ? Object.keys(kb.stats.byType).map(function (k) { return kb.stats.byType[k] + " " + k; }).join(", ") : "";
      $("#kb").innerHTML = "<h2>Knowledge base</h2><p class=\"muted\">" +
        (kb.buildId ? "Build #" + esc(kb.buildId) + " · " + esc(kb.chunks) + " passages loaded (" + esc(types) + ")" + (kb.embeddingModel ? " · vectors: " + esc(kb.embeddingModel) : " · BM25 only") + " · built " + esc(when(kb.builtAt)) : "No build yet: run npm run kb:build.") + "</p>";
    });
  }

  // ---------- leads ----------
  var loadLeads = pager({
    path: "/leads", rows: "#leads-rows", more: "#leads-more", empty: '<tr><td colspan="7" class="muted">No leads match.</td></tr>',
    query: function () { return { q: $("#leads-q").value.trim(), status: $("#leads-status").value, type: $("#leads-type").value }; },
    row: function (l) {
      var digits = String(l.phone).replace(/\D/g, "");
      return "<tr><td>" + esc(when(l.created_at)) + '</td><td><span class="pill ' + esc(l.type) + '">' + esc(TYPE[l.type]) + "</span></td>" +
        "<td><b>" + esc(l.name) + "</b>" + (l.email ? "<br><span class=\"muted\">" + esc(l.email) + "</span>" : "") + "</td>" +
        "<td>" + (digits.length >= 10 ? '<a target="_blank" rel="noopener" href="https://wa.me/' + digits + '">' + esc(l.phone) + "</a>" : esc(l.phone)) +
        (l.best_time ? "<br><span class=\"muted\">Best time: " + esc(l.best_time) + "</span>" : "") + "</td>" +
        "<td>" + esc(l.interest || "–") + (l.conversation_id ? '<br><a href="#conversations" data-conv="' + l.conversation_id + '">Open chat</a>' : "") + "</td>" +
        '<td class="notes">' + esc(l.notes).slice(0, 400) + "</td>" +
        '<td><select data-lead="' + l.id + '">' + STATUSES.map(function (s) { return "<option" + (s === l.status ? " selected" : "") + ">" + s + "</option>"; }).join("") + "</select></td></tr>";
    },
  });
  $("#leads-rows").addEventListener("change", function (e) {
    var id = e.target.dataset.lead;
    if (!id) return;
    e.target.disabled = true;
    api("/leads/" + id, { method: "PATCH", body: { status: e.target.value } }).finally(function () { e.target.disabled = false; });
  });
  $("#leads-rows").addEventListener("click", function (e) {
    var id = e.target.dataset && e.target.dataset.conv;
    if (!id) return;
    e.preventDefault();
    openTab("conversations");
    openConversation(id);
  });
  $("#leads-q").oninput = debounce(function () { loadLeads(true); }, 300);
  $("#leads-status").onchange = $("#leads-type").onchange = function () { loadLeads(true); };

  // ---------- conversations ----------
  var current = null;
  var loadConversations = pager({
    path: "/conversations", rows: "#conv-list", more: "#conv-more", empty: '<li class="muted">No conversations match.</li>',
    query: function () { return { q: $("#conv-q").value.trim() }; },
    row: function (c) {
      return '<li data-id="' + c.id + '"' + (String(c.id) === String(current) ? ' class="on"' : "") + "><b>" + esc(c.visitor_name || "Anonymous visitor") + "</b> " +
        '<span class="muted">· ' + esc(when(c.updated_at)) + " · " + esc(c.message_count) + " messages" + (c.lead_saved ? " · lead" : "") + "</span>" +
        "<p>" + esc(c.preview) + "</p></li>";
    },
  });
  $("#conv-list").addEventListener("click", function (e) {
    var li = e.target.closest("li[data-id]");
    if (li) openConversation(li.dataset.id);
  });
  $("#conv-q").oninput = debounce(function () { loadConversations(true); }, 300);

  function openConversation(id) {
    current = id;
    document.querySelectorAll("#conv-list li").forEach(function (li) { li.classList.toggle("on", li.dataset.id === String(id)); });
    api("/conversations/" + id).then(function (c) {
      var bubbles = c.transcript.split(/\n\n(?=Visitor: |Bot: |\[)/).map(function (part) {
        if (part.indexOf("Visitor: ") === 0) return '<div class="bubble visitor">' + esc(part.slice(9)) + "</div>";
        if (part.indexOf("Bot: ") === 0) return '<div class="bubble bot">' + esc(part.slice(5)) + "</div>";
        return '<div class="bubble note">' + esc(part) + "</div>";
      }).join("");
      var turns = c.turns.map(function (t) {
        var tools = (t.tools || []).map(function (x) { return x.name; }).join(", ");
        var cites = (t.citations || []).map(function (x) {
          return '<a href="' + esc(x.url) + '" target="_blank" rel="noopener" title="chunk #' + esc(x.id) + '">' + esc([x.title, x.section].filter(Boolean).join(" › ")) + "</a>";
        }).join("; ");
        return "<li>" + esc(when(t.created_at)) + " · " + esc(t.latency_ms) + " ms · " + esc(t.input_tokens) + " in / " + esc(t.output_tokens) +
          " out tokens" + (tools ? " · tools: " + esc(tools) : "") + (t.error ? " · error: " + esc(t.error) : "") +
          (cites ? '<br><span class="muted">sources: ' + cites + "</span>" : "") + "</li>";
      }).join("");
      var leads = c.leads.map(function (l) { return '<span class="pill ' + esc(l.type) + '">' + esc(TYPE[l.type]) + "</span>"; }).join(" ");
      $("#conv-detail").innerHTML = "<h2>" + esc(c.visitor_name || "Anonymous visitor") + "</h2>" +
        '<p class="muted">' + esc(c.visitor_phone || "no number") + " · started " + esc(when(c.created_at)) + " on " + esc(c.first_page) +
        " · last page " + esc(c.last_page) + "</p>" + (leads ? "<p>" + leads + "</p>" : "") +
        '<div class="bubbles">' + bubbles + "</div>" + (turns ? '<ul class="turns">' + turns + "</ul>" : "");
    });
  }

  // ---------- feedback ----------
  var loadFeedback = pager({
    path: "/feedback", rows: "#fb-rows", more: "#fb-more", empty: '<tr><td colspan="5" class="muted">No ratings yet.</td></tr>',
    query: function () { return { rating: $("#fb-rating").value }; },
    row: function (f) {
      return "<tr><td>" + esc(when(f.created_at)) + "</td><td>" + (f.rating === "up" ? "👍" : "👎") + "</td><td>" + esc(f.question) +
        '</td><td class="notes">' + esc(f.answer) + "</td><td>" + esc(f.page) + "</td></tr>";
    },
  });
  $("#fb-rating").onchange = function () { loadFeedback(true); };

  // ---------- events ----------
  var loadEvents = pager({
    path: "/events", rows: "#ev-rows", more: "#ev-more", empty: '<tr><td colspan="6" class="muted">No events yet.</td></tr>',
    query: function () { return { event: $("#ev-type").value }; },
    row: function (e) {
      var p = e.person || {};
      var d = e.detail || {};
      return "<tr><td>" + esc(when(e.created_at)) + '</td><td><span class="pill">' + esc(e.event) + "</span></td><td>" + esc(e.visitor_id) + "</td>" +
        "<td>" + esc([p.name, p.email, p.phone].filter(Boolean).join(" · ") || "–") + "</td><td>" + esc(d.course || d.page || "") + "</td><td>" + esc(e.device || "") + "</td></tr>";
    },
  });
  $("#ev-type").onchange = function () { loadEvents(true); };

  var LOADERS = {
    overview: loadOverview,
    leads: function () { loadLeads(true); },
    conversations: function () { loadConversations(true); },
    feedback: function () { loadFeedback(true); },
    events: function () { loadEvents(true); },
  };

  api("/me").then(function (j) { showApp(j.user); }).catch(function () { showLogin(); });
})();
