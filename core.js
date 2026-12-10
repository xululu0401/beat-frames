(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AppCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var EPS = 1e-9;
  var MAX_MARKS = 2000;
  var MAX_LABEL_LEN = 40;
  var ZERO_ERR_MS = 0.001;

  // 帧率：用分数表示，避免 29.97 之类被当成近似小数
  var FPS = {
    '23.976': { num: 24000, den: 1001, base: 24, label: '23.976（24000/1001）' },
    '24': { num: 24, den: 1, base: 24, label: '24' },
    '25': { num: 25, den: 1, base: 25, label: '25' },
    '29.97': { num: 30000, den: 1001, base: 30, label: '29.97（30000/1001，非丢帧时码）' },
    '30': { num: 30, den: 1, base: 30, label: '30' },
    '50': { num: 50, den: 1, base: 50, label: '50' },
    '59.94': { num: 60000, den: 1001, base: 60, label: '59.94（60000/1001，非丢帧时码）' },
    '60': { num: 60, den: 1, base: 60, label: '60' }
  };
  var FPS_KEYS = ['23.976', '24', '25', '29.97', '30', '50', '59.94', '60'];
  var STEPS = {
    half: { label: '每半拍', beats: function () { return 0.5; } },
    beat: { label: '每拍', beats: function () { return 1; } },
    two: { label: '每 2 拍', beats: function () { return 2; } },
    bar: { label: '每小节', beats: function (bpb) { return bpb; } }
  };
  var STEP_KEYS = ['half', 'beat', 'two', 'bar'];

  function defaultState() {
    return {
      label: '虚构示例：新品短片开头 8 小节',
      bpm: 120,
      fps: '25',
      offsetMs: 350,
      beatsPerBar: 4,
      step: 'beat',
      bars: 8,
      rounding: 'nearest'
    };
  }

  function toNum(v) {
    if (typeof v === 'number') return v;
    if (typeof v !== 'string') return NaN;
    var s = v.trim();
    if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
    return Number(s);
  }

  function decimals(n) {
    var s = String(n);
    var i = s.indexOf('.');
    return i < 0 ? 0 : s.length - i - 1;
  }

  function fpsValue(key) {
    var f = FPS[key];
    return f.num / f.den;
  }

  function roundFrame(x, mode) {
    return mode === 'floor' ? Math.floor(x + EPS) : Math.floor(x + 0.5 + EPS);
  }

  function pad(n, w) {
    var s = String(n);
    while (s.length < w) s = '0' + s;
    return s;
  }

  // 非丢帧时码：帧号按名义整数帧率换成 HH:MM:SS:FF
  function frameToTimecode(frame, base) {
    var ff = frame % base;
    var totalSec = Math.floor(frame / base);
    var ss = totalSec % 60;
    var mm = Math.floor(totalSec / 60) % 60;
    var hh = Math.floor(totalSec / 3600);
    return pad(hh, 2) + ':' + pad(mm, 2) + ':' + pad(ss, 2) + ':' + pad(ff, String(base - 1).length);
  }

  function secToClock(sec) {
    var ms = Math.round(sec * 1000);
    var m = Math.floor(ms / 60000);
    var s = Math.floor((ms % 60000) / 1000);
    var r = ms % 1000;
    return pad(m, 2) + ':' + pad(s, 2) + '.' + pad(r, 3);
  }

  function validate(st) {
    var errors = [];
    var bpm = toNum(st.bpm);
    var offsetMs = toNum(st.offsetMs);
    var bpb = toNum(st.beatsPerBar);
    var bars = toNum(st.bars);
    var label = typeof st.label === 'string' ? st.label : '';
    if (!isFinite(bpm) || bpm < 30 || bpm > 300) errors.push('速度（BPM）需在 30 到 300 之间。');
    else if (decimals(bpm) > 3) errors.push('速度（BPM）最多保留 3 位小数。');
    if (!FPS[st.fps]) errors.push('帧率不在支持列表里。');
    if (!isFinite(offsetMs) || offsetMs < 0 || offsetMs > 600000) errors.push('第一拍位置需在 0 到 600000 毫秒（10 分钟）之间。');
    else if (decimals(offsetMs) > 3) errors.push('第一拍位置最多保留 3 位小数（毫秒）。');
    if (!isFinite(bpb) || Math.floor(bpb) !== bpb || bpb < 1 || bpb > 12) errors.push('每小节拍数需为 1 到 12 的整数。');
    if (!isFinite(bars) || Math.floor(bars) !== bars || bars < 1 || bars > 500) errors.push('小节数需为 1 到 500 的整数。');
    if (!STEPS[st.step]) errors.push('切点间隔选项无效。');
    if (st.rounding !== 'nearest' && st.rounding !== 'floor') errors.push('取帧方式无效。');
    if (Array.from(label).length > MAX_LABEL_LEN) errors.push('片段名称最多 ' + MAX_LABEL_LEN + ' 个字。');
    if (!errors.length) {
      var stepBeats = STEPS[st.step].beats(bpb);
      var marks = Math.floor(bars * bpb / stepBeats + EPS) + 1;
      if (marks > MAX_MARKS) errors.push('切点太多（' + marks + ' 个），最多 ' + MAX_MARKS + ' 个；请减少小节数或放大间隔。');
    }
    return { errors: errors, bpm: bpm, offsetMs: offsetMs, bpb: bpb, bars: bars, label: label };
  }

  function framesPerStepOf(bpm, fpsKey, stepBeats) {
    return 60 * fpsValue(fpsKey) * stepBeats / bpm;
  }

  function isIntegerish(x) {
    return Math.abs(x - Math.round(x)) < 1e-6;
  }

  function beatLabel(beatIndex, bpb) {
    var whole = Math.floor(beatIndex + EPS);
    var bar = Math.floor(whole / bpb) + 1;
    var beat = (whole % bpb) + 1;
    var half = beatIndex - whole > 0.25;
    return bar + '.' + beat + (half ? '+' : '');
  }

  function compute(st) {
    var v = validate(st);
    if (v.errors.length) return { ok: false, errors: v.errors };
    var f = FPS[st.fps];
    var fps = f.num / f.den;
    var stepBeats = STEPS[st.step].beats(v.bpb);
    var totalBeats = v.bars * v.bpb;
    var nMarks = Math.floor(totalBeats / stepBeats + EPS) + 1;
    var beatSec = 60 / v.bpm;
    var marks = [];
    var gapCounts = {};
    var maxAbsErr = 0;
    var sumAbsErr = 0;
    var offFrameCount = 0;
    for (var k = 0; k < nMarks; k++) {
      var beatIndex = k * stepBeats;
      var t = v.offsetMs / 1000 + beatIndex * beatSec;
      var exact = t * fps;
      var frame = roundFrame(exact, st.rounding);
      var errMs = (frame / fps - t) * 1000;
      if (Math.abs(errMs) < ZERO_ERR_MS) errMs = 0;
      var gap = k === 0 ? null : frame - marks[k - 1].frame;
      if (gap !== null) gapCounts[gap] = (gapCounts[gap] || 0) + 1;
      var absErr = Math.abs(errMs);
      if (absErr > maxAbsErr) maxAbsErr = absErr;
      sumAbsErr += absErr;
      if (errMs !== 0) offFrameCount++;
      marks.push({
        index: k + 1,
        beatIndex: beatIndex,
        pos: beatLabel(beatIndex, v.bpb),
        timeSec: t,
        clock: secToClock(t),
        exactFrame: exact,
        frame: frame,
        timecode: frameToTimecode(frame, f.base),
        errMs: errMs,
        gap: gap
      });
    }
    var fpsStep = framesPerStepOf(v.bpm, st.fps, stepBeats);
    var gaps = Object.keys(gapCounts).map(Number).sort(function (a, b) { return a - b; })
      .map(function (g) { return { frames: g, count: gapCounts[g] }; });
    var frameMs = 1000 / fps;
    var res = {
      ok: true,
      label: v.label,
      bpm: v.bpm,
      fpsKey: st.fps,
      fps: fps,
      fpsLabel: f.label,
      fractionalFps: f.den !== 1,
      timecodeBase: f.base,
      offsetMs: v.offsetMs,
      beatsPerBar: v.bpb,
      bars: v.bars,
      step: st.step,
      stepLabel: STEPS[st.step].label,
      stepBeats: stepBeats,
      rounding: st.rounding,
      frameMs: frameMs,
      beatMs: beatSec * 1000,
      framesPerStep: fpsStep,
      stepIsWholeFrames: isIntegerish(fpsStep),
      marks: marks,
      markCount: nMarks,
      gaps: gaps,
      uniform: gaps.length <= 1,
      maxAbsErrMs: maxAbsErr,
      meanAbsErrMs: sumAbsErr / nMarks,
      offFrameCount: offFrameCount,
      firstFrameErrMs: marks[0].errMs,
      endSec: marks[nMarks - 1].timeSec,
      endTimecode: marks[nMarks - 1].timecode
    };
    res.verdict = verdictOf(res);
    res.suggestions = suggest(st, res);
    return res;
  }

  function fmt(n, d) {
    var s = n.toFixed(d);
    return s.indexOf('.') >= 0 ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
  }

  // 非整数但按 d 位四舍五入后看起来像整数/零时，自动多给几位，避免「12 帧，不是整帧」「偏 0 毫秒」这类自相矛盾
  function fmtExact(n, d) {
    var out = fmt(n, d);
    if (n === 0) return out;
    for (var dd = d; dd <= 9; dd++) {
      out = fmt(n, dd);
      var back = Number(out);
      if (back !== 0 && Math.abs(back - Math.round(back)) > 0 === Math.abs(n - Math.round(n)) > 1e-12) return out;
    }
    return out;
  }

  function verdictOf(r) {
    var title, sub, level;
    var gapText = r.gaps.map(function (g) { return g.frames + ' 帧×' + g.count; }).join('、');
    if (r.offFrameCount === 0) {
      level = 'ok';
      title = '全部 ' + r.markCount + ' 个切点都正好压在整帧上';
      sub = r.stepLabel + '间隔恒为 ' + fmtExact(r.framesPerStep, 4) + ' 帧，剪辑软件里按帧吸附不会有偏差。';
    } else if (r.uniform && r.stepIsWholeFrames) {
      level = 'warn';
      title = '间隔整齐，但切点最多偏 ' + fmtExact(r.maxAbsErrMs, 1) + ' 毫秒';
      sub = r.stepLabel + '恰好 ' + fmtExact(r.framesPerStep, 4) + ' 帧，问题出在第一拍没对在整帧上；挪动第一拍即可归零。';
    } else if (r.uniform) {
      level = 'warn';
      title = '这段里间隔都是 ' + r.gaps[0].frames + ' 帧，但拍点在慢慢漂移';
      sub = r.stepLabel + '理论上是 ' + fmtExact(r.framesPerStep, 4) + ' 帧，不是整帧；' + r.markCount + ' 个切点里 ' + r.offFrameCount +
        ' 个不在拍上，最大偏 ' + fmtExact(r.maxAbsErrMs, 1) + ' 毫秒（1 帧 = ' + fmt(r.frameMs, 2) + ' 毫秒）。片段再长，就会出现差 1 帧的间隔。';
    } else {
      level = 'warn';
      title = '拍点落在帧缝里：间隔在 ' + r.gaps.map(function (g) { return g.frames; }).join(' / ') + ' 帧之间来回';
      sub = r.stepLabel + '理论上是 ' + fmtExact(r.framesPerStep, 4) + ' 帧，取整后为 ' + gapText + '；' +
        r.markCount + ' 个切点里 ' + r.offFrameCount + ' 个不在拍上，最大偏 ' + fmtExact(r.maxAbsErrMs, 1) +
        ' 毫秒（1 帧 = ' + fmt(r.frameMs, 2) + ' 毫秒）。';
    }
    return { level: level, title: title, sub: sub };
  }

  // 找出让每个间隔都是整帧、且能用 3 位小数精确写出的最近 BPM
  function nearbyWholeFrameBpms(bpm, fpsKey, stepBeats) {
    var fps = fpsValue(fpsKey);
    var below = null, above = null;
    for (var n = 1; n <= 2000; n++) {
      var cand = 60 * fps * stepBeats / n;
      if (cand < 30 - EPS || cand > 300 + EPS) continue;
      var r3 = Math.round(cand * 1000) / 1000;
      if (Math.abs(r3 - cand) > 1e-9) continue;
      if (!isIntegerish(framesPerStepOf(r3, fpsKey, stepBeats))) continue;
      if (Math.abs(r3 - bpm) < 1e-9) continue;
      if (r3 < bpm && (below === null || r3 > below.bpm)) below = { bpm: r3, frames: n };
      if (r3 > bpm && (above === null || r3 < above.bpm)) above = { bpm: r3, frames: n };
    }
    return { below: below, above: above };
  }

  function suggest(st, r) {
    var out = [];
    if (r.offFrameCount === 0) return out;
    // 1. 第一拍挪到最近整帧
    var firstExact = r.marks[0].exactFrame;
    var target = Math.floor(firstExact + 0.5 + EPS);
    var newOffset = Math.round(target * 1000 / r.fps * 1000) / 1000;
    if (Math.abs(newOffset - r.offsetMs) > ZERO_ERR_MS && newOffset <= 600000) {
      out.push({
        id: 'offset',
        title: '把第一拍从 ' + fmt(r.offsetMs, 3) + ' 毫秒挪到 ' + fmt(newOffset, 3) + ' 毫秒（第 ' + target + ' 帧）',
        detail: '只改起点，不改速度；' + (r.stepIsWholeFrames ? '间隔本来就是整帧，挪完全部切点归零。' : '间隔仍不是整帧，第一刀会正好压拍，但后面切点的最大偏差可能变大（最多半帧）；建议和下面的整帧间隔一起用。'),
        patch: { offsetMs: newOffset }
      });
    }
    // 2. 换切点间隔
    STEP_KEYS.forEach(function (k) {
      if (k === st.step) return;
      var sb = STEPS[k].beats(r.beatsPerBar);
      var fpsStep = framesPerStepOf(r.bpm, st.fps, sb);
      if (isIntegerish(fpsStep) && !r.stepIsWholeFrames) {
        out.push({
          id: 'step-' + k,
          title: '改成' + STEPS[k].label + '切一刀：恰好 ' + Math.round(fpsStep) + ' 帧',
          detail: '速度和帧率都不动；间隔变成整帧，再配合第一拍对齐就不会来回跳。',
          patch: { step: k }
        });
      }
    });
    // 3. 换速度（自己做配乐 / 可以变速时）
    if (!r.stepIsWholeFrames) {
      var nb = nearbyWholeFrameBpms(r.bpm, st.fps, r.stepBeats);
      [nb.below, nb.above].forEach(function (c) {
        if (!c) return;
        out.push({
          id: 'bpm-' + c.bpm,
          title: '速度改 ' + fmt(c.bpm, 3) + ' BPM：' + r.stepLabel + '恰好 ' + c.frames + ' 帧',
          detail: '适合配乐自己做或允许变速；比现在' + (c.bpm > r.bpm ? '快 ' : '慢 ') + fmt(Math.abs(c.bpm - r.bpm) / r.bpm * 100, 2) + '%。',
          patch: { bpm: c.bpm }
        });
      });
    }
    // 4. 换帧率（只在还能改导出设置时有用）
    if (!r.stepIsWholeFrames) {
      var fpsAdded = 0;
      FPS_KEYS.slice().sort(function (x, y) { return Math.abs(fpsValue(x) - r.fps) - Math.abs(fpsValue(y) - r.fps); }).forEach(function (k) {
        if (fpsAdded >= 2) return;
        if (k === st.fps) return;
        var fpsStep = framesPerStepOf(r.bpm, k, r.stepBeats);
        if (isIntegerish(fpsStep)) {
          fpsAdded++;
          out.push({
            id: 'fps-' + k,
            title: '工程帧率改 ' + k + ' fps：' + r.stepLabel + '恰好 ' + Math.round(fpsStep) + ' 帧',
            detail: '适合素材还没定帧率、或导出时可以选帧率的情况；已经按某个帧率拍好的素材改帧率会变速或抽帧。',
            patch: { fps: k }
          });
        }
      });
    }
    return out;
  }

  function csvCell(v) {
    var s = String(v === null || v === undefined ? '' : v);
    if (/^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function exportCsv(r) {
    var rows = [['序号', '小节.拍', '理论时间(秒)', '理论帧(小数)', '落在第几帧', '时码(非丢帧)', '偏差(毫秒)', '距上一刀(帧)']];
    r.marks.forEach(function (m) {
      rows.push([m.index, m.pos, m.timeSec.toFixed(4), m.exactFrame.toFixed(4), m.frame, m.timecode, m.errMs.toFixed(2), m.gap === null ? '' : m.gap]);
    });
    return rows.map(function (row) { return row.map(csvCell).join(','); }).join('\n') + '\n';
  }

  function exportMarkdown(r) {
    var out = [];
    out.push('# 剪片时踩的那一拍 · ' + (r.label || '未命名片段'));
    out.push('');
    out.push('- 速度：' + fmt(r.bpm, 3) + ' BPM，' + r.beatsPerBar + ' 拍一小节，共 ' + r.bars + ' 小节');
    out.push('- 帧率：' + r.fpsLabel + ' fps；第一拍：' + fmt(r.offsetMs, 3) + ' 毫秒；切点：' + r.stepLabel + '；取帧：' + (r.rounding === 'floor' ? '取拍点前一帧' : '取最近一帧'));
    out.push('- 每个间隔理论 ' + fmtExact(r.framesPerStep, 4) + ' 帧，1 帧 = ' + fmt(r.frameMs, 3) + ' 毫秒');
    out.push('');
    out.push('**结论：' + r.verdict.title + '**');
    out.push('');
    out.push(r.verdict.sub);
    out.push('');
    out.push('| 序号 | 小节.拍 | 理论时间 | 帧 | 时码 | 偏差(ms) | 间隔(帧) |');
    out.push('|---|---|---|---|---|---|---|');
    r.marks.forEach(function (m) {
      out.push('| ' + m.index + ' | ' + m.pos + ' | ' + m.clock + ' | ' + m.frame + ' | ' + m.timecode + ' | ' + m.errMs.toFixed(2) + ' | ' + (m.gap === null ? '—' : m.gap) + ' |');
    });
    if (r.suggestions.length) {
      out.push('');
      out.push('## 可以怎么改');
      r.suggestions.forEach(function (s) { out.push('- ' + s.title + '：' + s.detail); });
    }
    out.push('');
    out.push('> 说明：默认数据为虚构示例；按恒定速度推算，不检测音频、不处理变速曲线与丢帧时码。');
    return out.join('\n') + '\n';
  }

  return {
    FPS: FPS,
    FPS_KEYS: FPS_KEYS,
    STEPS: STEPS,
    STEP_KEYS: STEP_KEYS,
    MAX_MARKS: MAX_MARKS,
    MAX_LABEL_LEN: MAX_LABEL_LEN,
    defaultState: defaultState,
    validate: validate,
    compute: compute,
    frameToTimecode: frameToTimecode,
    framesPerStepOf: framesPerStepOf,
    nearbyWholeFrameBpms: nearbyWholeFrameBpms,
    exportCsv: exportCsv,
    exportMarkdown: exportMarkdown,
    fmt: fmt,
    fmtExact: fmtExact
  };
});
