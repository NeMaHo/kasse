/*
 Mannschaftskasse SV Eintracht Dorstfeld: statische Dashboards.
 Liest window.KASSE_DATEN (daten.js, von seite_erzeugen.py erzeugt), entschluesselt sie bei Bedarf
 und zeichnet die Dashboards nach derselben Definition wie in Redash (Raster, Kennzahlen,
 Diagramme, Tabellen). Diagramme mit Apache ECharts.
*/
(function () {
  "use strict";

  var PALETTE = ["#008854", "#C50E1F", "#00573A", "#9FCDB4", "#545454", "#E8A78E", "#4FA97F", "#8A1520", "#B7BDB9", "#2E7D5B"];
  var SPEICHER_SCHLUESSEL = "mannschaftskasse_schluessel";
  var SPRUNGZIELE = {
    Mitglied: ["mitglied_detail", "mitglied"],
    Strafe: ["strafe_detail", "strafe"],
    Kategorie: ["kategorie_detail", "kategorie"]
  };

  var D = null;              // entschluesselte Nutzlast
  var gewaehlt = {};         // vom Nutzer gewaehlte Filterwerte (gelten dashboarduebergreifend)
  var diagramme = [];        // aktive ECharts-Instanzen
  var $ = function (id) { return document.getElementById(id); };

  // ------------------------------------------------------------ Start und Passwort

  function b64zuBytes(s) {
    var bin = atob(s), a = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    return a;
  }
  function bytesZuB64(buf) {
    var a = new Uint8Array(buf), s = "";
    for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
    return btoa(s);
  }

  function mitSchluesselEntschluesseln(h, schluessel) {
    return crypto.subtle.decrypt({ name: "AES-GCM", iv: b64zuBytes(h.iv) }, schluessel, b64zuBytes(h.daten))
      .then(function (klar) { return JSON.parse(new TextDecoder().decode(klar)); });
  }

  function schluesselAusPasswort(h, passwort) {
    return crypto.subtle.importKey("raw", new TextEncoder().encode(passwort), "PBKDF2", false, ["deriveKey"])
      .then(function (basis) {
        return crypto.subtle.deriveKey(
          { name: "PBKDF2", salt: b64zuBytes(h.salz), iterations: h.runden, hash: "SHA-256" },
          basis, { name: "AES-GCM", length: 256 }, true, ["decrypt"]);
      });
  }

  function gespeicherterSchluessel(h) {
    try {
      var s = JSON.parse(localStorage.getItem(SPEICHER_SCHLUESSEL) || "null");
      if (!s || s.salz !== h.salz) return Promise.resolve(null);
      return crypto.subtle.importKey("raw", b64zuBytes(s.schluessel), { name: "AES-GCM" }, true, ["decrypt"]);
    } catch (e) { return Promise.resolve(null); }
  }

  function start() {
    var h = window.KASSE_DATEN;
    if (!h) { zeigeHinweis("Die Daten (daten.js) fehlen."); return; }
    if (!h.verschluesselt) { D = h.daten; los(); return; }
    if (!window.crypto || !crypto.subtle) {
      zeigeHinweis("Dieser Browser kann die verschlüsselten Daten nicht öffnen (nur über https möglich).");
      return;
    }
    gespeicherterSchluessel(h).then(function (k) {
      if (!k) return null;
      return mitSchluesselEntschluesseln(h, k).catch(function () { return null; });
    }).then(function (daten) {
      if (daten) { D = daten; $("abmelden").hidden = false; los(); }
      else zeigeSperre(h);
    });
  }

  function zeigeSperre(h) {
    $("sperre").hidden = false;
    var form = $("sperre-form"), knopf = form.querySelector("button");
    $("sperre-passwort").focus();
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      knopf.disabled = true; $("sperre-fehler").hidden = true;
      var schluessel;
      schluesselAusPasswort(h, $("sperre-passwort").value).then(function (k) {
        schluessel = k;
        return mitSchluesselEntschluesseln(h, k);
      }).then(function (daten) {
        D = daten;
        if ($("sperre-merken").checked) {
          crypto.subtle.exportKey("raw", schluessel).then(function (roh) {
            try { localStorage.setItem(SPEICHER_SCHLUESSEL, JSON.stringify({ salz: h.salz, schluessel: bytesZuB64(roh) })); }
            catch (e) { /* privater Modus: nicht speicherbar */ }
          });
          $("abmelden").hidden = false;
        }
        $("sperre").hidden = true;
        los();
      }).catch(function () {
        $("sperre-fehler").hidden = false; knopf.disabled = false;
        $("sperre-passwort").select();
      });
    });
  }

  $("abmelden").addEventListener("click", function () {
    try { localStorage.removeItem(SPEICHER_SCHLUESSEL); } catch (e) { /* egal */ }
    location.hash = ""; location.reload();
  });

  function zeigeHinweis(text) { var p = $("hinweis"); p.textContent = text; p.hidden = false; }

  function los() {
    $("kopf").hidden = false; $("raster").hidden = false;
    $("stand").textContent = "Datenstand " + D.stand + (D.erzeugt ? " · aktualisiert " + D.erzeugt : "");
    zeigeHinweis("Datenstand ist das letzte Buchungsdatum. Neue Buchungen erscheinen, sobald der Rechner mit der Kassendatenbank wieder läuft.");
    window.addEventListener("hashchange", zeichnen);
    window.addEventListener("resize", function () { diagramme.forEach(function (c) { c.resize(); }); });
    zeichnen();
  }

  // ------------------------------------------------------------ Adresse und Filter

  function adresseLesen() {
    var h = location.hash.replace(/^#\/?/, ""), teile = h.split("?");
    var werte = {};
    if (teile[1]) teile[1].split("&").forEach(function (paar) {
      var kv = paar.split("="); if (kv[0].indexOf("p_") === 0 && kv.length > 1)
        werte[decodeURIComponent(kv[0].slice(2))] = decodeURIComponent(kv[1].replace(/\+/g, " "));
    });
    return { dashboard: decodeURIComponent(teile[0] || ""), werte: werte };
  }

  function adresse(dashboard, werte) {
    var q = Object.keys(werte || {}).map(function (k) {
      return "p_" + encodeURIComponent(k) + "=" + encodeURIComponent(werte[k]);
    }).join("&");
    return "#/" + dashboard + (q ? "?" + q : "");
  }

  function dashboardParameter(db) {
    var liste = [], gesehen = {};
    db.widgets.forEach(function (w) {
      var a = w.abfrage && D.abfragen[w.abfrage];
      if (!a) return;
      a.parameter.forEach(function (p) {
        if (!gesehen[p.name]) { gesehen[p.name] = true; liste.push(p); }
      });
    });
    return liste;
  }

  function aktuellerWert(p) {
    var w = gewaehlt[p.name];
    return (w !== undefined && p.optionen.indexOf(w) >= 0) ? w : p.standard;
  }

  function optionenFuer(name) {
    var ks = Object.keys(D.abfragen);
    for (var i = 0; i < ks.length; i++) {
      var ps = D.abfragen[ks[i]].parameter;
      for (var j = 0; j < ps.length; j++) if (ps[j].name === name) return ps[j].optionen;
    }
    return [];
  }

  function sprungAdresse(spalte, wert) {
    var z = SPRUNGZIELE[spalte];
    if (!z || wert === null || wert === undefined) return null;
    if (optionenFuer(z[1]).indexOf(String(wert)) < 0) return null;
    var werte = {}; werte[z[1]] = String(wert);
    if (gewaehlt.saison) werte.saison = gewaehlt.saison;
    return adresse(z[0], werte);
  }

  // ------------------------------------------------------------ Zeichnen

  function zeichnen() {
    var a = adresseLesen();
    var db = D.dashboards.filter(function (d) { return d.schluessel === a.dashboard; })[0] || D.dashboards[0];
    Object.keys(a.werte).forEach(function (k) { gewaehlt[k] = a.werte[k]; });
    document.title = db.name;

    var nav = $("navigation"); nav.innerHTML = "";
    D.dashboards.forEach(function (d) {
      var link = document.createElement("a");
      link.href = adresse(d.schluessel, {}); link.textContent = d.navigation_titel;
      if (d === db) link.className = "aktiv";
      nav.appendChild(link);
    });

    var parameter = dashboardParameter(db), filter = $("filter"); filter.innerHTML = "";
    parameter.forEach(function (p) {
      var label = document.createElement("label"), sel = document.createElement("select");
      label.appendChild(document.createTextNode(p.title));
      p.optionen.forEach(function (o) { var op = document.createElement("option"); op.value = o; op.textContent = o; sel.appendChild(op); });
      sel.value = aktuellerWert(p);
      sel.addEventListener("change", function () {
        gewaehlt[p.name] = sel.value;
        var werte = {}; parameter.forEach(function (q) { werte[q.name] = aktuellerWert(q); });
        location.hash = adresse(db.schluessel, werte);
      });
      label.appendChild(sel); filter.appendChild(label);
    });

    diagramme.forEach(function (c) { c.dispose(); }); diagramme = [];
    var raster = $("raster"); raster.innerHTML = "";
    layoutAnpassen(db.widgets).sort(function (x, y) {
      return x.position.row - y.position.row || x.position.col - y.position.col;
    }).forEach(function (w) { raster.appendChild(widgetBauen(w)); });
    diagramme.forEach(function (c) { c.resize(); });
  }

  function ergebnisFuer(a) {
    var schluessel = a.parameter.map(function (p) { return p.name; }).sort().map(function (n) {
      var p = a.parameter.filter(function (q) { return q.name === n; })[0];
      return n + "=" + aktuellerWert(p);
    }).join("|");
    return a.ergebnisse[schluessel] || { c: [], r: [] };
  }

  // Redash-Standardnamen ("Chart", "Table" ...) durch den Abfragenamen ohne Dashboard-Praefix ersetzen
  var STANDARDNAMEN = ["Chart", "Table", "Tabelle", "Sunburst Sequence", "Details", "Funnel", "Counter", "Pivot Table"];
  function widgetTitel(vis, a) {
    if (STANDARDNAMEN.indexOf(vis.name) < 0) return vis.name;
    var n = a.name || vis.name, i = n.indexOf(" - ");
    return i >= 0 ? n.slice(i + 3) : n;
  }

  // Der Kopfbereich braucht ohne die Redash-Navigation weniger Hoehe: Text-Widget oben kuerzen
  // und alle Widgets darunter entsprechend nach oben ruecken.
  function layoutAnpassen(widgets) {
    var kopf = widgets.filter(function (w) { return w.typ === "text" && w.position.row === 0 && w.position.sizeX === 6; })[0];
    if (!kopf || kopf.position.sizeY <= 3) return widgets;
    var weniger = kopf.position.sizeY - 3;
    return widgets.map(function (w) {
      var p = Object.assign({}, w.position);
      if (w === kopf) p.sizeY -= weniger;
      else if (p.row >= kopf.position.sizeY) p.row -= weniger;
      return Object.assign({}, w, { position: p });
    });
  }

  function widgetBauen(w) {
    var pos = w.position, el = document.createElement("section");
    el.className = "widget";
    el.style.gridColumn = (pos.col + 1) + " / span " + pos.sizeX;
    el.style.gridRow = (pos.row + 1) + " / span " + pos.sizeY;
    el.style.setProperty("--hoehe", pos.sizeY);
    if (w.typ === "text") {
      el.classList.add("text");
      el.innerHTML = '<div class="text-inhalt">' + markdown(w.text) + "</div>";
      return el;
    }
    var a = D.abfragen[w.abfrage];
    var vis = a && (w.visualisierung === "TABELLE" ? { type: "TABLE", name: "Tabelle", options: {} } : a.visualisierungen[w.visualisierung]);
    if (!vis) { el.textContent = "Visualisierung fehlt: " + w.abfrage + "/" + w.visualisierung; return el; }
    if (vis.type === "COUNTER" && pos.sizeX <= 2) el.classList.add("klein");

    var kopf = document.createElement("div"); kopf.className = "widget-kopf";
    var titel = document.createElement("h3"); titel.className = "widget-titel"; titel.textContent = widgetTitel(vis, a);
    kopf.appendChild(titel);
    if (a.beschreibung && vis.type !== "COUNTER") {
      var b = document.createElement("p"); b.className = "widget-beschreibung"; b.textContent = a.beschreibung; kopf.appendChild(b);
    }
    el.appendChild(kopf);
    var inhalt = document.createElement("div"); inhalt.className = "widget-inhalt"; el.appendChild(inhalt);

    var res = ergebnisFuer(a);
    var zeilen = res.r.map(function (r) { var o = {}; res.c.forEach(function (c, i) { o[c] = r[i]; }); return o; });
    try {
      if (vis.type === "COUNTER") zaehler(inhalt, vis.options, zeilen, pos);
      else if (!zeilen.length) inhalt.innerHTML = '<div class="leer">Keine Daten</div>';
      else if (vis.type === "CHART") diagramm(inhalt, vis.options, zeilen);
      else if (vis.type === "TABLE") tabelle(inhalt, vis.options, zeilen, res.c);
      else if (vis.type === "SUNBURST_SEQUENCE") sonne(inhalt, zeilen, res.c);
      else if (vis.type === "DETAILS") details(inhalt, vis.options, zeilen, res.c);
      else if (vis.type === "FUNNEL") trichter(inhalt, vis.options, zeilen);
      else inhalt.textContent = "Typ " + vis.type + " wird nicht unterstützt.";
    } catch (e) {
      inhalt.textContent = "Fehler beim Zeichnen: " + e.message;
      if (window.console) console.error(e);
    }
    return el;
  }

  // ------------------------------------------------------------ Formatierung

  var formatCache = {};
  function zahlFormat(muster) {
    muster = muster || "0,0.00";
    if (formatCache[muster]) return formatCache[muster];
    var prozent = muster.indexOf("%") >= 0, m = muster.replace("%", "");
    var gruppe = m.indexOf(",") >= 0, min = 0, max = 0, i = m.search(/\[?\./);
    if (i >= 0) {
      var optional = m.charAt(i) === "[", rest = m.slice(i).replace(/[\[\]\.]/g, "");
      max = (rest.match(/0/g) || []).length; min = optional ? 0 : max;
    }
    var nf = new Intl.NumberFormat("de-DE", { minimumFractionDigits: min, maximumFractionDigits: max, useGrouping: gruppe });
    // Wie in Redash: Prozentmuster haengen nur das Zeichen an (Werte kommen bereits mal 100)
    formatCache[muster] = function (v) {
      if (v === null || v === undefined || v === "") return "";
      if (typeof v !== "number") return String(v);
      return nf.format(v) + (prozent ? " %" : "");
    };
    return formatCache[muster];
  }

  function datumDe(v) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
    return m ? m[3] + "." + m[2] + "." + m[1] : String(v);
  }

  function schablone(text, zeile, extra, zahl) {
    return text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, function (_, name) {
      if (extra && name in extra) return extra[name];
      var v = zeile ? zeile[name] : undefined;
      if (typeof v === "number") return zahl(v);
      return v === null || v === undefined ? "" : String(v);
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function markdown(text) {
    text = text.replace(/\{\{NAVIGATION\}\}/g, "").replace(/\{\{URL:([a-z0-9_]+)\}\}/g, function (_, k) { return "#/" + k; });
    return text.split(/\n\s*\n/).map(function (block) {
      block = block.trim(); if (!block) return "";
      var inline = escapeHtml(block)
        .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img src="$2" alt="$1">')
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/\*([^*]+)\*/g, "<em>$1</em>")
        .replace(/\n/g, "<br>");
      var h = /^(#{1,6})\s+(.*)$/.exec(inline);
      if (h) return "<h2>" + h[2] + "</h2>";
      if (/^<img [^>]+>$/.test(inline)) return inline;
      return "<p>" + inline + "</p>";
    }).join("");
  }

  // ------------------------------------------------------------ Kennzahl

  function zaehler(el, o, zeilen, pos) {
    var zeile = zeilen[(o.rowNumber || 1) - 1] || {};
    var v = zeile[o.counterColName];
    var dez = o.stringDecimal || 0;
    var nf = new Intl.NumberFormat("de-DE", { minimumFractionDigits: dez, maximumFractionDigits: dez });
    var fmt = function (x) {
      if (x === null || x === undefined) return "–";
      if (typeof x === "number") return (o.stringPrefix || "") + nf.format(x) + (o.stringSuffix || "");
      return (o.stringPrefix || "") + (/^\d{4}-\d{2}-\d{2}/.test(x) ? datumDe(x) : x) + (o.stringSuffix || "");
    };
    var box = document.createElement("div"); box.className = "zaehler";
    var wert = document.createElement("div"); wert.className = "zaehler-wert"; wert.textContent = fmt(v);
    var groesse = Math.max(18, Math.min(44, pos.sizeY * 9, (el.clientWidth || pos.sizeX * 200) / 7));
    wert.style.fontSize = (pos.sizeX <= 1 ? Math.min(groesse, 30) : groesse) + "px";
    box.appendChild(wert);
    if (o.targetColName) {
      var ziel = (zeilen[(o.targetRowNumber || 1) - 1] || {})[o.targetColName];
      if (typeof v === "number" && typeof ziel === "number") wert.classList.add(v >= ziel ? "besser" : "schlechter");
      var z = document.createElement("div"); z.className = "zaehler-ziel";
      z.textContent = "(" + (o.formatTargetValue ? fmt(ziel) : (typeof ziel === "number" ? nf.format(ziel) + (o.stringSuffix || "") : (ziel || "–"))) + ")";
      box.appendChild(z);
    }
    if (o.counterLabel && o.counterLabel.trim()) {
      var l = document.createElement("div"); l.className = "zaehler-label"; l.textContent = o.counterLabel; box.appendChild(l);
    }
    el.appendChild(box);
  }

  // ------------------------------------------------------------ Diagramme

  var UNSICHTBAR = /^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$|^transparent$/i;

  function kompakt(v) {
    if (typeof v !== "number") return v;
    var a = Math.abs(v);
    if (a >= 1000) return new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 }).format(v / 1000) + " T";
    return new Intl.NumberFormat("de-DE", { maximumFractionDigits: 2 }).format(v);
  }

  function neuesDiagramm(el) {
    // ECharts setzt am Container position: relative; deshalb ein inneres Element mit 100 % Groesse
    var box = document.createElement("div"); box.className = "diagramm"; el.appendChild(box);
    var innen = document.createElement("div"); innen.style.width = "100%"; innen.style.height = "100%";
    box.appendChild(innen);
    var c = echarts.init(innen, null, { renderer: "canvas" });
    diagramme.push(c);
    return c;
  }

  function spalteMit(cm, rolle) {
    return Object.keys(cm).filter(function (k) { return cm[k] === rolle; });
  }

  function diagramm(el, o, zeilen) {
    var cm = o.columnMapping || {}, typ = o.globalSeriesType || "column";
    if (typ === "heatmap") return heatmap(el, o, zeilen);
    var xs = spalteMit(cm, "x")[0], ys = spalteMit(cm, "y"), ss = spalteMit(cm, "series")[0];
    var zahl = zahlFormat(o.numberFormat), so = o.seriesOptions || {};
    var gestapelt = o.series && o.series.stacking === "stack";
    var quer = !!o.swappedAxes, numerischX = o.xAxis && o.xAxis.type === "linear";
    var nullAlsNull = !!o.missingValuesAsZero;

    // Kategorien der x-Achse in Zeilenreihenfolge
    var kategorien = [], zeileZu = {};
    zeilen.forEach(function (z) {
      var k = String(z[xs]);
      if (!(k in zeileZu)) { zeileZu[k] = {}; kategorien.push(k); }
    });
    if (o.sortX && !numerischX) kategorien.sort(function (a, b) { return a.localeCompare(b, "de"); });

    // Serien aufbauen: entweder je y-Spalte oder je Wert der Serienspalte
    var serien = [];
    if (ss) {
      var namen = [];
      zeilen.forEach(function (z) { var n = String(z[ss]); if (namen.indexOf(n) < 0) namen.push(n); });
      namen.forEach(function (n) {
        var teil = zeilen.filter(function (z) { return String(z[ss]) === n; });
        serien.push({ schluessel: n, y: ys[0], zeilen: teil });
      });
    } else {
      ys.forEach(function (y) { serien.push({ schluessel: y, y: y, zeilen: zeilen }); });
    }
    serien.forEach(function (s, i) { s.opt = so[s.schluessel] || {}; s.reihenfolge = s.opt.index !== undefined ? s.opt.index : i; });
    serien.sort(function (a, b) { return a.reihenfolge - b.reihenfolge; });

    var zweiteAchse = serien.some(function (s) { return s.opt.yAxis === 1; });
    var esSerien = serien.map(function (s, i) {
      var styp = s.opt.type || typ, farbe = s.opt.color || PALETTE[i % PALETTE.length];
      var unsichtbar = UNSICHTBAR.test(farbe);
      var daten;
      if (numerischX) {
        daten = s.zeilen.map(function (z) { return { value: [z[xs], z[s.y]], zeile: z }; });
      } else {
        var je = {}; s.zeilen.forEach(function (z) { je[String(z[xs])] = z; });
        daten = kategorien.map(function (k) {
          var z = je[k], v = z ? z[s.y] : null;
          if ((v === null || v === undefined) && (nullAlsNull || gestapelt)) v = 0;
          return { value: v, zeile: z || null };
        });
      }
      var serie = {
        name: s.opt.name || s.schluessel, type: styp === "column" ? "bar" : (styp === "scatter" ? "scatter" : "line"),
        data: daten, itemStyle: { color: farbe }, lineStyle: { color: farbe, width: 2 },
        yAxisIndex: (!quer && s.opt.yAxis === 1) ? 1 : 0, z: 2 + (s.opt.zIndex || 0), symbolSize: styp === "scatter" ? 10 : 4,
        showSymbol: styp === "scatter" || daten.length < 30, emphasis: { focus: "none" }
      };
      if (quer && s.opt.yAxis === 1) serie.xAxisIndex = 0;
      if (styp === "area") { serie.areaStyle = { color: farbe, opacity: gestapelt ? 0.85 : 0.35 }; }
      if (gestapelt && styp !== "scatter") serie.stack = "gesamt";
      if (serie.type === "bar") { serie.barMaxWidth = 48; }
      if (unsichtbar) {
        serie.itemStyle = { color: "rgba(0,0,0,0)", borderColor: "rgba(0,0,0,0)" };
        serie.silent = true; serie.tooltip = { show: false }; serie.unsichtbar = true;
      }
      if (o.showDataLabels && !unsichtbar) {
        serie.label = {
          show: true, position: quer ? "right" : "top", fontSize: 11, color: "#3C3C3B",
          formatter: function (p) {
            var wert = Array.isArray(p.value) ? p.value[1] : p.value;
            if (wert === null || wert === undefined || wert === 0 && gestapelt) return "";
            if (o.textFormat) return schablone(o.textFormat, p.data.zeile, { "@@y": zahl(wert), "@@x": p.name, "@@name": p.seriesName }, zahl);
            return zahl(wert);
          }
        };
      }
      return serie;
    });

    var wertAchse = function (idx) {
      var y = (o.yAxis || [])[idx] || {};
      return {
        type: "value", name: (y.title && y.title.text) || "", nameLocation: "middle", nameGap: 52,
        nameTextStyle: { color: "#545454" }, axisLabel: { formatter: kompakt, color: "#545454" },
        splitLine: { show: idx === 0, lineStyle: { color: "#EEF0EF" } }, position: idx === 1 ? "right" : undefined
      };
    };
    var katAchse = {
      type: numerischX ? "value" : "category", data: numerischX ? undefined : kategorien,
      name: (o.xAxis && o.xAxis.title && o.xAxis.title.text) || "", nameLocation: "middle", nameGap: 30,
      axisLabel: { color: "#545454", hideOverlap: true, formatter: numerischX ? kompakt : function (v) { return v.length > 22 ? v.slice(0, 21) + "…" : v; } },
      axisTick: { alignWithLabel: true }
    };
    var sichtbar = esSerien.filter(function (s) { return !s.unsichtbar; });
    var legende = o.legend && o.legend.enabled !== false && sichtbar.length > 1;

    var option = {
      color: PALETTE, animation: false,
      grid: { left: 12, right: (quer && o.showDataLabels) ? 96 : (zweiteAchse ? 12 : 18), top: legende ? 34 : 14, bottom: 8, containLabel: true },
      legend: legende ? { top: 0, type: "scroll", data: uniqueNamen(sichtbar), textStyle: { color: "#3C3C3B" } } : { show: false },
      tooltip: tooltipFuer(o, zahl, numerischX, quer, xs),
      series: esSerien
    };
    if (quer) {
      // Wie in Redash (Plotly): erste Kategorie unten
      option.yAxis = katAchse;
      option.xAxis = wertAchse(0); option.xAxis.nameGap = 28;
    } else {
      option.xAxis = katAchse;
      option.yAxis = zweiteAchse ? [wertAchse(0), wertAchse(1)] : wertAchse(0);
    }
    if (numerischX) option.yAxis = Object.assign(wertAchse(0), { scale: false });
    var c = neuesDiagramm(el);
    c.setOption(option);
    klickSprung(c, quer ? null : xs, xs);
  }

  function uniqueNamen(serien) {
    var n = []; serien.forEach(function (s) { if (n.indexOf(s.name) < 0) n.push(s.name); }); return n;
  }

  function tooltipFuer(o, zahl, numerischX, quer, xs) {
    if (o.textFormat && !/@@/.test(o.textFormat)) {
      return {
        trigger: "item", confine: true,
        formatter: function (p) { return escapeHtml(schablone(o.textFormat, p.data && p.data.zeile, null, zahl)); }
      };
    }
    if (numerischX) {
      return { trigger: "item", confine: true, formatter: function (p) {
        return escapeHtml(p.seriesName) + "<br>" + zahl(p.value[0]) + " / " + zahl(p.value[1]);
      } };
    }
    return {
      trigger: "axis", confine: true, axisPointer: { type: "shadow" },
      formatter: function (ps) {
        if (!ps.length) return "";
        var zeilen = ps.filter(function (p) { return p.value !== null && p.value !== undefined && p.color !== "rgba(0,0,0,0)"; })
          .map(function (p) { return p.marker + escapeHtml(p.seriesName) + ": <b>" + zahl(p.value) + "</b>"; });
        return "<b>" + escapeHtml(ps[0].name) + "</b><br>" + zeilen.join("<br>");
      }
    };
  }

  function klickSprung(c, kategorieSpalte, xs) {
    if (!SPRUNGZIELE[xs]) return;
    c.on("click", function (p) {
      var ziel = sprungAdresse(xs, p.name);
      if (ziel) location.hash = ziel;
    });
  }

  function heatmap(el, o, zeilen) {
    var cm = o.columnMapping, xs = spalteMit(cm, "x")[0], ys = spalteMit(cm, "y")[0], zs = spalteMit(cm, "zVal")[0];
    var zahl = zahlFormat(o.numberFormat);
    var xk = [], yk = [];
    zeilen.forEach(function (z) {
      if (xk.indexOf(String(z[xs])) < 0) xk.push(String(z[xs]));
      if (yk.indexOf(String(z[ys])) < 0) yk.push(String(z[ys]));
    });
    var vgl = function (a, b) { return a.localeCompare(b, "de"); };
    if (o.sortX) xk.sort(vgl);
    if (o.sortY) yk.sort(vgl);
    var max = 0, daten = zeilen.map(function (z) {
      var v = z[zs]; if (v === null && o.missingValuesAsZero) v = 0; if (v > max) max = v;
      return [xk.indexOf(String(z[xs])), yk.indexOf(String(z[ys])), v];
    });
    var c = neuesDiagramm(el);
    c.setOption({
      animation: false,
      grid: { left: 8, right: 12, top: 8, bottom: 8, containLabel: true },
      tooltip: { confine: true, formatter: function (p) {
        return escapeHtml(yk[p.value[1]]) + "<br>" + escapeHtml(xk[p.value[0]]) + ": <b>" + zahl(p.value[2]) + "</b>";
      } },
      xAxis: { type: "category", data: xk, axisLabel: { rotate: 45, color: "#545454", interval: 0, fontSize: 10,
        formatter: function (v) { return v.length > 18 ? v.slice(0, 17) + "…" : v; } }, splitArea: { show: true } },
      yAxis: { type: "category", data: yk, inverse: !!o.reverseY, axisLabel: { color: "#545454", interval: 0, fontSize: 10 } },
      visualMap: { show: false, min: 0, max: Math.max(1, max), inRange: { color: [o.heatMinColor || "#FFFFFF", o.heatMaxColor || "#008854"] } },
      series: [{ type: "heatmap", data: daten, label: { show: xk.length * yk.length < 900, fontSize: 9,
        formatter: function (p) { return p.value[2] ? zahl(p.value[2]) : ""; } },
        itemStyle: { borderColor: "#fff", borderWidth: 1 } }]
    });
    c.on("click", function (p) {
      var ziel = sprungAdresse(ys, yk[p.value[1]]); if (ziel) location.hash = ziel;
    });
  }

  function sonne(el, zeilen, spalten) {
    var stufen = spalten.filter(function (c) { return /^stage\d+$/.test(c); }).sort();
    var wert = spalten.indexOf("value") >= 0 ? "value" : spalten[spalten.length - 1];
    var wurzel = { children: [] };
    zeilen.forEach(function (z) {
      var knoten = wurzel;
      stufen.forEach(function (s, i) {
        var name = z[s]; if (name === null || name === undefined || name === "") return;
        var kind = knoten.children.filter(function (k) { return k.name === String(name); })[0];
        if (!kind) { kind = { name: String(name), children: [] }; knoten.children.push(kind); }
        knoten = kind;
      });
      knoten.value = (knoten.value || 0) + (z[wert] || 0);
    });
    (function aufraeumen(k) { k.children.forEach(aufraeumen); if (!k.children.length) delete k.children; else delete k.value; })(wurzel);
    wurzel.children.forEach(function (k, i) { k.itemStyle = { color: PALETTE[i % PALETTE.length] }; });
    var zahl = zahlFormat("0,0");
    var c = neuesDiagramm(el);
    c.setOption({
      animation: false,
      tooltip: { confine: true, formatter: function (p) {
        return escapeHtml((p.treePathInfo || []).slice(1).map(function (t) { return t.name; }).join(" › ")) + ": <b>" + zahl(p.value) + " €</b>";
      } },
      series: [{
        type: "sunburst", data: wurzel.children, radius: ["12%", "95%"], sort: null, nodeClick: "rootToNode",
        itemStyle: { borderColor: "#fff", borderWidth: 1 },
        label: { rotate: "radial", fontSize: 10, color: "#fff", minAngle: 8,
          formatter: function (p) { return p.name.length > 16 ? p.name.slice(0, 15) + "…" : p.name; } },
        levels: [{}, { itemStyle: { opacity: 1 } }, { itemStyle: { opacity: 0.8 } }, { itemStyle: { opacity: 0.6 }, label: { color: "#3C3C3B" } }]
      }]
    });
  }

  // ------------------------------------------------------------ Tabellen, Details, Trichter

  function zellFormat(spalte, v) {
    if (v === null || v === undefined) return "";
    if (spalte.displayAs === "number" && typeof v === "number") return zahlFormat(spalte.numberFormat || "0,0.00")(v);
    if (spalte.displayAs === "datetime" || spalte.displayAs === "date" || /^\d{4}-\d{2}-\d{2}$/.test(String(v))) return datumDe(v);
    if (typeof v === "boolean") return v ? "ja" : "nein";
    if (typeof v === "number") return zahlFormat("0,0.[00]")(v);
    return String(v);
  }

  function tabelle(el, o, zeilen, alleSpalten) {
    var spalten = (o.columns && o.columns.length ? o.columns.slice() : alleSpalten.map(function (c, i) {
      return { name: c, title: c, visible: true, order: i };
    })).filter(function (s) { return s.visible !== false && alleSpalten.indexOf(s.name) >= 0; });
    spalten.sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
    var proSeite = o.itemsPerPage || 25, seite = 0, sortierung = null, absteigend = false;
    var huelle = document.createElement("div"); huelle.className = "tabelle-huelle";
    var scroll = document.createElement("div"); scroll.className = "tabelle-scroll";
    var seiten = document.createElement("div"); seiten.className = "seiten";
    huelle.appendChild(scroll); huelle.appendChild(seiten); el.appendChild(huelle);

    function rechts(s) { return s.alignContent === "right" || (s.alignContent !== "left" && s.displayAs === "number"); }

    function aufbauen() {
      var daten = zeilen.slice();
      if (sortierung) daten.sort(function (a, b) {
        var x = a[sortierung], y = b[sortierung];
        if (x === y) return 0; if (x === null || x === undefined) return 1; if (y === null || y === undefined) return -1;
        var e = (typeof x === "number" && typeof y === "number") ? x - y : String(x).localeCompare(String(y), "de");
        return absteigend ? -e : e;
      });
      var seitenzahl = Math.max(1, Math.ceil(daten.length / proSeite));
      seite = Math.min(seite, seitenzahl - 1);
      var html = "<table><thead><tr>" + spalten.map(function (s) {
        var pfeil = sortierung === s.name ? (absteigend ? " ▼" : " ▲") : "";
        return '<th data-spalte="' + escapeHtml(s.name) + '"' + (rechts(s) ? ' class="rechts"' : "") + ">" + escapeHtml(s.title || s.name) + pfeil + "</th>";
      }).join("") + "</tr></thead><tbody>";
      daten.slice(seite * proSeite, (seite + 1) * proSeite).forEach(function (z) {
        html += "<tr>" + spalten.map(function (s) {
          var v = z[s.name], klassen = [];
          if (rechts(s)) klassen.push("rechts");
          if (typeof v === "number" && v < 0 && s.displayAs === "number") klassen.push("negativ");
          var text = escapeHtml(zellFormat(s, v)), ziel = sprungAdresse(s.name, v);
          if (ziel) text = '<a class="sprung" href="' + ziel + '" title="Details öffnen">' + text + "</a>";
          return "<td" + (klassen.length ? ' class="' + klassen.join(" ") + '"' : "") + ">" + text + "</td>";
        }).join("") + "</tr>";
      });
      scroll.innerHTML = html + "</tbody></table>";
      scroll.querySelectorAll("th").forEach(function (th) {
        th.addEventListener("click", function () {
          var s = th.getAttribute("data-spalte");
          if (sortierung === s) absteigend = !absteigend; else { sortierung = s; absteigend = false; }
          aufbauen();
        });
      });
      seiten.innerHTML = "";
      if (seitenzahl > 1) {
        var zurueck = document.createElement("button"), vor = document.createElement("button"), info = document.createElement("span");
        zurueck.textContent = "‹"; vor.textContent = "›";
        info.textContent = "Seite " + (seite + 1) + " von " + seitenzahl + " (" + daten.length + " Zeilen)";
        zurueck.disabled = seite === 0; vor.disabled = seite >= seitenzahl - 1;
        zurueck.onclick = function () { seite--; aufbauen(); }; vor.onclick = function () { seite++; aufbauen(); };
        seiten.appendChild(zurueck); seiten.appendChild(info); seiten.appendChild(vor);
      }
    }
    aufbauen();
  }

  function details(el, o, zeilen, alleSpalten) {
    var spalten = (o.columns && o.columns.length) ? o.columns : alleSpalten.map(function (c) { return { name: c, title: c }; });
    var z = zeilen[0], dl = document.createElement("dl"); dl.className = "details";
    spalten.forEach(function (s) {
      var dt = document.createElement("dt"), dd = document.createElement("dd");
      dt.textContent = s.title || s.name; dd.textContent = zellFormat(s, z[s.name]) || "–";
      dl.appendChild(dt); dl.appendChild(dd);
    });
    el.appendChild(dl);
  }

  function trichter(el, o, zeilen) {
    var schritt = o.stepCol.colName, wert = o.valueCol.colName, zahl = zahlFormat(o.numberFormat || "0,0");
    var daten = zeilen.slice();
    if (o.autoSort !== false) {
      var key = (o.sortKeyCol && o.sortKeyCol.colName) || wert, rev = !o.sortKeyCol || o.sortKeyCol.reverse !== false;
      daten.sort(function (a, b) { return rev ? (b[key] || 0) - (a[key] || 0) : (a[key] || 0) - (b[key] || 0); });
    }
    daten = daten.slice(0, o.itemsLimit || 100);
    var max = Math.max.apply(null, daten.map(function (z) { return z[wert] || 0; }).concat([1]));
    var box = document.createElement("div"); box.className = "trichter";
    daten.forEach(function (z) {
      var zeile = document.createElement("div"); zeile.className = "trichter-zeile";
      var ziel = sprungAdresse(schritt, z[schritt]), name = escapeHtml(z[schritt]);
      zeile.innerHTML = '<span class="trichter-name" title="' + name + '">' + (ziel ? '<a class="sprung" href="' + ziel + '">' + name + "</a>" : name) + "</span>" +
        '<span><div class="trichter-balken" style="width:' + (100 * (z[wert] || 0) / max).toFixed(1) + '%"></div></span>' +
        '<span class="trichter-wert">' + zahl(z[wert]) + "</span>" +
        '<span class="trichter-anteil">' + zahlFormat("0[.]0%")(100 * (z[wert] || 0) / max) + "</span>";
      box.appendChild(zeile);
    });
    el.appendChild(box);
  }

  start();
})();
