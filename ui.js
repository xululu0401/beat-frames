(function () {
  'use strict';
  var Core = window.AppCore;
  var STORAGE_KEY = 'beat_frames_v1';
  var FIELDS = ['label', 'bpm', 'fps', 'offsetMs', 'beatsPerBar', 'bars', 'step', 'rounding'];

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    label: $('f-label'), bpm: $('f-bpm'), fps: $('f-fps'), offsetMs: $('f-offset'),
    beatsPerBar: $('f-bpb'), bars: $('f-bars'), step: $('f-step'), rounding: $('f-round'),
    errBanner: $('err-banner'), noteBanner: $('note-banner'), resultArea: $('result-area'),
    verdict: $('verdict'), vTitle: $('v-title'), vSub: $('v-sub'), kpis: $('kpis'), ruler: $('ruler'),
    gaps: $('gaps'), sugs: $('sugs'), tbody: $('tbody'), tableNote: $('table-note'), btnUndo: $('btn-undo'),
    btnSave: $('btn-save'), btnReset: $('btn-reset'), btnImport: $('btn-import'), fileImport: $('file-import'),
    btnCsv: $('btn-csv'), btnMd: $('btn-md'), btnPng: $('btn-png'), btnJson: $('btn-json')
  };

  var state = loadSaved() || Core.defaultState();
  var undoSnapshot = null;
  var lastResult = null;

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmt(n, d) { return Core.fmt(n, d); }
  function signed(n, d) { var s = fmt(n, d); return n > 0 ? '+' + s : s; }

  function normalize(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    var def = Core.defaultState();
    var out = {};
    var known = 0;
    FIELDS.forEach(function (k) {
      if (obj[k] === undefined || obj[k] === null) { out[k] = def[k]; return; }
      if (typeof obj[k] !== 'string' && typeof obj[k] !== 'number') { out[k] = def[k]; return; }
      out[k] = typeof obj[k] === 'number' ? obj[k] : String(obj[k]);
      known++;
    });
    if (known === 0) return null;
    if (!Core.FPS[out.fps]) out.fps = def.fps;
    if (!Core.STEPS[out.step]) out.step = def.step;
    if (out.rounding !== 'nearest' && out.rounding !== 'floor') out.rounding = def.rounding;
    return out;
  }

  function loadSaved() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      return raw ? normalize(JSON.parse(raw)) : null;
    } catch (e) { return null; }
  }
  function persist() {
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); return true; } catch (e) { return false; }
  }
  function note(msg) {
    els.noteBanner.textContent = msg || '';
    els.noteBanner.classList.toggle('hidden', !msg);
  }

  function buildSelects() {
    els.fps.innerHTML = Core.FPS_KEYS.map(function (k) {
      return '<option value="' + esc(k) + '">' + esc(Core.FPS[k].label) + '</option>';
    }).join('');
    els.step.innerHTML = Core.STEP_KEYS.map(function (k) {
      return '<option value="' + esc(k) + '">' + esc(Core.STEPS[k].label) + '</option>';
    }).join('');
  }
  function syncInputs() {
    FIELDS.forEach(function (k) { els[k].value = state[k] === undefined ? '' : String(state[k]); });
  }

  function setExports(on) {
    [els.btnCsv, els.btnMd, els.btnPng, els.btnJson].forEach(function (b) { b.disabled = !on; });
  }

  function markBad(errors) {
    var map = { bpm: /速度/, offsetMs: /第一拍/, beatsPerBar: /每小节/, bars: /小节数|切点太多/, label: /片段名称/ };
    Object.keys(map).forEach(function (k) {
      var bad = errors.some(function (e) { return map[k].test(e); });
      els[k].classList.toggle('bad', bad);
    });
  }

  function render() {
    var r = Core.compute(state);
    if (!r.ok) {
      lastResult = null;
      els.errBanner.innerHTML = '<strong>先改一下这几处，结果暂停更新、导出已禁用：</strong><ul>' +
        r.errors.map(function (e) { return '<li>' + esc(e) + '</li>'; }).join('') + '</ul>';
      els.errBanner.classList.remove('hidden');
      els.resultArea.classList.add('stale');
      markBad(r.errors);
      setExports(false);
      return;
    }
    markBad([]);
    lastResult = r;
    els.errBanner.classList.add('hidden');
    els.resultArea.classList.remove('stale');
    setExports(true);

    els.verdict.className = 'verdict' + (r.verdict.level === 'ok' ? '' : ' warn');
    els.vTitle.textContent = r.verdict.title;
    els.vSub.textContent = r.verdict.sub;

    var kp = [
      { l: '每个间隔理论', v: Core.fmtExact(r.framesPerStep, 4) + ' 帧', n: r.stepLabel + ' = ' + fmt(r.beatMs * r.stepBeats, 3) + ' 毫秒' },
      { l: '不在拍上的切点', v: r.offFrameCount + ' / ' + r.markCount, n: '偏差 ≥ 0.001 毫秒才算' },
      { l: '最大偏差', v: Core.fmtExact(r.maxAbsErrMs, 2) + ' ms', n: '1 帧 = ' + fmt(r.frameMs, 3) + ' 毫秒' },
      { l: '最后一刀', v: r.endTimecode, n: '第 ' + r.marks[r.markCount - 1].frame + ' 帧 · 时码基数 ' + r.timecodeBase }
    ];
    els.kpis.innerHTML = kp.map(function (k) {
      return '<div class="kpi"><div class="kpi-l">' + esc(k.l) + '</div><div class="kpi-v">' + esc(k.v) + '</div><div class="kpi-n">' + esc(k.n) + '</div></div>';
    }).join('');

    els.ruler.innerHTML = rulerSvg(r);
    renderGaps(r);
    renderSugs(r);
    renderTable(r);
  }

  function rulerWindow(r) {
    var m = r.marks;
    var start = Math.floor(Math.min(m[0].exactFrame, m[0].frame)) - 1;
    if (start < 0) start = 0;
    var last = 0;
    for (var i = 1; i < m.length && i < 9; i++) {
      if (Math.max(m[i].exactFrame, m[i].frame) - start > 64) break;
      last = i;
    }
    if (last === 0 && m.length > 1) last = 1;
    var end = Math.ceil(Math.max(m[last].exactFrame, m[last].frame)) + 1;
    return { start: start, end: Math.max(end, start + 4), last: last };
  }

  function rulerSvg(r) {
    var w = rulerWindow(r);
    var W = 960, H = 120, padL = 14, padR = 14;
    var span = w.end - w.start;
    var px = function (f) { return padL + (f - w.start) / span * (W - padL - padR); };
    var tickEvery = span <= 120 ? 1 : 5;
    var parts = ['<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="前几刀的帧格放大图">'];
    for (var f = w.start; f <= w.end; f++) {
      if ((f - w.start) % tickEvery !== 0 && f % 5 !== 0) continue;
      var major = f % 5 === 0;
      parts.push('<line x1="' + px(f).toFixed(1) + '" y1="' + (major ? 52 : 60) + '" x2="' + px(f).toFixed(1) + '" y2="86" stroke="#d6d3d1" stroke-width="' + (major ? 1.6 : 1) + '"/>');
      if (major) parts.push('<text x="' + px(f).toFixed(1) + '" y="104" font-size="13" text-anchor="middle" fill="#78716c" font-family="Menlo,monospace">' + f + '</text>');
    }
    parts.push('<line x1="' + padL + '" y1="86" x2="' + (W - padR) + '" y2="86" stroke="#a8a29e" stroke-width="1.2"/>');
    for (var i = 0; i <= w.last; i++) {
      var mk = r.marks[i];
      var xe = px(mk.exactFrame), xf = px(mk.frame);
      parts.push('<line x1="' + xf.toFixed(1) + '" y1="40" x2="' + xf.toFixed(1) + '" y2="86" stroke="#1d4ed8" stroke-width="4" stroke-linecap="round"/>');
      parts.push('<line x1="' + xe.toFixed(1) + '" y1="22" x2="' + xe.toFixed(1) + '" y2="86" stroke="#c2410c" stroke-width="2" stroke-dasharray="4 3"/>');
      parts.push('<text x="' + xe.toFixed(1) + '" y="16" font-size="13" text-anchor="middle" fill="#c2410c" font-family="Menlo,monospace">' + esc(mk.pos) + '</text>');
    }
    parts.push('<text x="' + padL + '" y="118" font-size="12" fill="#78716c">前 ' + (w.last + 1) + ' 刀放大（第 ' + w.start + '–' + w.end + ' 帧），虚线是理论拍点，蓝线是实际落刀的帧</text>');
    parts.push('</svg>');
    return parts.join('');
  }

  function renderGaps(r) {
    if (r.markCount < 2) { els.gaps.innerHTML = '<span class="empty">只有 1 个切点，没有间隔。</span>'; return; }
    var first = r.marks[1].gap;
    var LIMIT = 64;
    var html = [];
    for (var i = 1; i < r.marks.length && i <= LIMIT; i++) {
      var g = r.marks[i].gap;
      html.push('<span class="gap' + (g !== first ? ' alt' : '') + '">' + g + '</span>');
    }
    if (r.marks.length - 1 > LIMIT) html.push('<span class="gap more">… 其余 ' + (r.marks.length - 1 - LIMIT) + ' 个见下表</span>');
    els.gaps.innerHTML = html.join('');
  }

  function renderSugs(r) {
    if (!r.suggestions.length) {
      els.sugs.innerHTML = '<p class="empty">不用改：每一刀都正好压在整帧上。</p>';
      return;
    }
    els.sugs.innerHTML = r.suggestions.map(function (s, i) {
      return '<div class="sug"><div class="sug-b"><div class="sug-t">' + esc(s.title) + '</div><div class="sug-d">' + esc(s.detail) + '</div></div>' +
        '<button type="button" class="btn btn-p" data-sug="' + i + '">照这个改</button></div>';
    }).join('');
  }

  function renderTable(r) {
    var first = r.markCount > 1 ? r.marks[1].gap : null;
    els.tableNote.textContent = '共 ' + r.markCount + ' 刀 · 时码为非丢帧写法';
    els.tbody.innerHTML = r.marks.map(function (m) {
      var off = m.errMs !== 0;
      var alt = m.gap !== null && m.gap !== first;
      return '<tr' + (alt ? ' class="alt"' : '') + '><td class="mono">' + m.index + '</td><td class="mono">' + esc(m.pos) + '</td><td class="mono">' + m.clock +
        '</td><td class="mono">' + m.exactFrame.toFixed(3) + '</td><td class="mono">' + m.frame + '</td><td class="mono">' + m.timecode +
        '</td><td class="mono ' + (off ? 'off' : 'zero') + '">' + (off ? signed(m.errMs, 2) + ' ms' : '0') +
        '</td><td class="mono gapc">' + (m.gap === null ? '—' : m.gap + ' 帧') + '</td></tr>';
    }).join('');
  }

  function download(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 1500);
  }

  function wrapLines(ctx, text, maxW, maxLines) {
    var chars = Array.from(String(text || ''));
    var lines = [], cur = '';
    for (var i = 0; i < chars.length; i++) {
      var next = cur + chars[i];
      if (ctx.measureText(next).width > maxW && cur) {
        lines.push(cur); cur = chars[i];
        if (lines.length >= maxLines) { cur = ''; break; }
      } else cur = next;
    }
    if (cur && lines.length < maxLines) lines.push(cur);
    if (lines.join('').length < chars.length && lines.length) {
      var lastL = lines[lines.length - 1];
      lines[lines.length - 1] = lastL.slice(0, Math.max(0, lastL.length - 1)) + '…';
    }
    return lines;
  }

  function exportPng() {
    var r = lastResult;
    if (!r) return;
    var W = 1080, H = 1350, F = '-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif', M = 'Menlo, monospace';
    var c = document.createElement('canvas');
    c.width = W; c.height = H;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#f7f5f0'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#ffffff'; ctx.fillRect(48, 48, W - 96, H - 96);
    ctx.strokeStyle = '#e7e5e4'; ctx.lineWidth = 2; ctx.strokeRect(48, 48, W - 96, H - 96);
    ctx.fillStyle = '#1c1917'; ctx.fillRect(48, 48, W - 96, 10);
    var x = 88, maxW = W - 176, y;

    ctx.fillStyle = '#1c1917'; ctx.font = 'bold 46px ' + F; ctx.fillText('剪片时踩的那一拍', x, 124);
    ctx.fillStyle = '#57534e'; ctx.font = '24px ' + F;
    var sub = wrapLines(ctx, (r.label || '未命名片段') + ' · ' + fmt(r.bpm, 3) + ' BPM · ' + r.fpsKey + ' fps · ' + r.stepLabel, maxW, 1);
    ctx.fillText(sub[0] || '', x, 166);

    y = 196;
    ctx.fillStyle = r.verdict.level === 'ok' ? '#ecfdf5' : '#fffbeb'; ctx.fillRect(x, y, maxW, 170);
    ctx.strokeStyle = r.verdict.level === 'ok' ? '#a7f3d0' : '#fde68a'; ctx.strokeRect(x, y, maxW, 170);
    ctx.fillStyle = '#1c1917'; ctx.font = 'bold 30px ' + F;
    var tLines = wrapLines(ctx, r.verdict.title, maxW - 44, 2);
    tLines.forEach(function (l, i) { ctx.fillText(l, x + 22, y + 48 + i * 40); });
    ctx.fillStyle = '#57534e'; ctx.font = '21px ' + F;
    var subY = y + 48 + (tLines.length - 1) * 40 + 44;
    wrapLines(ctx, r.verdict.sub, maxW - 44, 3).forEach(function (l, i) { ctx.fillText(l, x + 22, subY + i * 28); });

    y = 396;
    var kp = [['每个间隔理论', Core.fmtExact(r.framesPerStep, 4) + ' 帧'], ['不在拍上', r.offFrameCount + ' / ' + r.markCount], ['最大偏差', Core.fmtExact(r.maxAbsErrMs, 2) + ' ms'], ['最后一刀', r.endTimecode]];
    var kw = (maxW - 3 * 14) / 4;
    kp.forEach(function (k, i) {
      var kx = x + i * (kw + 14);
      ctx.fillStyle = '#fafaf9'; ctx.fillRect(kx, y, kw, 104);
      ctx.strokeStyle = '#e7e5e4'; ctx.strokeRect(kx, y, kw, 104);
      ctx.fillStyle = '#57534e'; ctx.font = '19px ' + F; ctx.fillText(k[0], kx + 16, y + 36);
      ctx.fillStyle = '#1c1917'; ctx.font = 'bold 27px ' + M;
      ctx.fillText(wrapLines(ctx, k[1], kw - 28, 1)[0] || '', kx + 16, y + 80);
    });

    // 帧格放大
    y = 540;
    var w = rulerWindow(r), span = w.end - w.start;
    var px = function (f) { return x + 10 + (f - w.start) / span * (maxW - 20); };
    ctx.fillStyle = '#fafaf9'; ctx.fillRect(x, y, maxW, 190);
    ctx.strokeStyle = '#e7e5e4'; ctx.strokeRect(x, y, maxW, 190);
    for (var f = w.start; f <= w.end; f++) {
      if (span > 120 && f % 5 !== 0) continue;
      var major = f % 5 === 0;
      ctx.strokeStyle = '#d6d3d1'; ctx.lineWidth = major ? 2 : 1;
      ctx.beginPath(); ctx.moveTo(px(f), y + (major ? 92 : 104)); ctx.lineTo(px(f), y + 140); ctx.stroke();
      if (major) { ctx.fillStyle = '#78716c'; ctx.font = '17px ' + M; ctx.textAlign = 'center'; ctx.fillText(String(f), px(f), y + 166); ctx.textAlign = 'left'; }
    }
    ctx.strokeStyle = '#a8a29e'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x + 10, y + 140); ctx.lineTo(x + maxW - 10, y + 140); ctx.stroke();
    for (var i = 0; i <= w.last; i++) {
      var mk = r.marks[i];
      ctx.strokeStyle = '#1d4ed8'; ctx.lineWidth = 6;
      ctx.beginPath(); ctx.moveTo(px(mk.frame), y + 74); ctx.lineTo(px(mk.frame), y + 140); ctx.stroke();
      ctx.strokeStyle = '#c2410c'; ctx.lineWidth = 3; ctx.setLineDash([6, 5]);
      ctx.beginPath(); ctx.moveTo(px(mk.exactFrame), y + 48); ctx.lineTo(px(mk.exactFrame), y + 140); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#c2410c'; ctx.font = '18px ' + M; ctx.textAlign = 'center'; ctx.fillText(mk.pos, px(mk.exactFrame), y + 38); ctx.textAlign = 'left';
    }

    // 逐刀前 12 行
    y = 768;
    ctx.fillStyle = '#1c1917'; ctx.font = 'bold 24px ' + F; ctx.fillText('逐刀时间线（前 ' + Math.min(12, r.markCount) + ' 刀，共 ' + r.markCount + ' 刀）', x, y);
    var cols = [['小节.拍', 0], ['理论时间', 150], ['落在第几帧', 330], ['时码', 510], ['偏差', 700], ['间隔', 840]];
    y += 40;
    ctx.fillStyle = '#78716c'; ctx.font = '19px ' + F;
    cols.forEach(function (cc) { ctx.fillText(cc[0], x + cc[1], y); });
    ctx.fillStyle = '#e7e5e4'; ctx.fillRect(x, y + 12, maxW, 2);
    var first = r.markCount > 1 ? r.marks[1].gap : null;
    for (var j = 0; j < Math.min(12, r.markCount); j++) {
      var m = r.marks[j];
      var ry = y + 44 + j * 30;
      ctx.font = '20px ' + M;
      ctx.fillStyle = '#1c1917';
      ctx.fillText(m.pos, x + cols[0][1], ry);
      ctx.fillText(m.clock, x + cols[1][1], ry);
      ctx.fillText(String(m.frame), x + cols[2][1], ry);
      ctx.fillText(m.timecode, x + cols[3][1], ry);
      ctx.fillStyle = m.errMs === 0 ? '#047857' : '#c2410c';
      ctx.fillText(m.errMs === 0 ? '0' : signed(m.errMs, 2) + ' ms', x + cols[4][1], ry);
      ctx.fillStyle = (m.gap !== null && m.gap !== first) ? '#c2410c' : '#1c1917';
      ctx.fillText(m.gap === null ? '—' : m.gap + ' 帧', x + cols[5][1], ry);
    }

    ctx.fillStyle = '#e7e5e4'; ctx.fillRect(x, H - 140, maxW, 2);
    ctx.fillStyle = '#78716c'; ctx.font = '19px ' + F;
    ctx.fillText('帧 = 时间 × 帧率后' + (r.rounding === 'floor' ? '取拍点前一帧' : '取最近一帧') + '；时码为非丢帧写法；按恒定速度推算，不检测音频', x, H - 102);
    ctx.fillText('剪片时踩的那一拍 · 默认数据为虚构示例 · 本机计算', x, H - 70);

    c.toBlob(function (blob) { if (blob) download(blob, 'beat-frames-card.png'); }, 'image/png');
  }

  // 事件
  FIELDS.forEach(function (k) {
    var ev = els[k].tagName === 'SELECT' ? 'change' : 'input';
    els[k].addEventListener(ev, function () {
      state[k] = els[k].value;
      undoSnapshot = null;
      els.btnUndo.classList.add('hidden');
      note('');
      render();
    });
  });

  els.sugs.addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-sug]');
    if (!b || !lastResult) return;
    var s = lastResult.suggestions[Number(b.getAttribute('data-sug'))];
    if (!s) return;
    undoSnapshot = JSON.parse(JSON.stringify(state));
    Object.keys(s.patch).forEach(function (k) { state[k] = s.patch[k]; });
    syncInputs();
    els.btnUndo.classList.remove('hidden');
    note('已采用：' + s.title + '。不合适可以点「撤销上一步建议」。');
    render();
  });

  els.btnUndo.addEventListener('click', function () {
    if (!undoSnapshot) return;
    state = undoSnapshot; undoSnapshot = null;
    els.btnUndo.classList.add('hidden');
    syncInputs();
    note('已撤销上一步建议。');
    render();
  });

  els.btnSave.addEventListener('click', function () {
    note(persist() ? '已保存到本机浏览器，刷新或下次打开会自动恢复。' : '保存失败：浏览器不允许写入本机存储。');
  });
  els.btnReset.addEventListener('click', function () {
    state = Core.defaultState(); undoSnapshot = null;
    els.btnUndo.classList.add('hidden');
    try { window.localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
    syncInputs();
    note('已恢复虚构示例，并清除本机保存。');
    render();
  });
  els.btnImport.addEventListener('click', function () { els.fileImport.value = ''; els.fileImport.click(); });
  els.fileImport.addEventListener('change', function () {
    var file = els.fileImport.files && els.fileImport.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      var parsed;
      try { parsed = JSON.parse(String(reader.result || '')); } catch (e) { note('导入失败：不是有效的 JSON 文件，当前内容未改动。'); return; }
      var v = normalize(parsed && parsed.state ? parsed.state : parsed);
      if (!v) { note('导入失败：文件里没有可识别的字段，当前内容未改动。'); return; }
      state = v; undoSnapshot = null;
      els.btnUndo.classList.add('hidden');
      syncInputs(); persist();
      note('已导入 JSON 备份并保存到本机。');
      render();
    };
    reader.readAsText(file, 'utf-8');
  });

  els.btnCsv.addEventListener('click', function () {
    if (!lastResult) return;
    download(new Blob(['\uFEFF' + Core.exportCsv(lastResult)], { type: 'text/csv;charset=utf-8' }), 'beat-frames.csv');
  });
  els.btnMd.addEventListener('click', function () {
    if (!lastResult) return;
    download(new Blob([Core.exportMarkdown(lastResult)], { type: 'text/markdown;charset=utf-8' }), 'beat-frames.md');
  });
  els.btnJson.addEventListener('click', function () {
    if (!lastResult) return;
    var payload = JSON.stringify({ app: 'beat-frames', version: 1, state: state }, null, 2);
    download(new Blob([payload], { type: 'application/json;charset=utf-8' }), 'beat-frames-backup.json');
  });
  els.btnPng.addEventListener('click', exportPng);

  buildSelects();
  syncInputs();
  render();
})();
