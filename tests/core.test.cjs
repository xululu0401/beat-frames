'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../core.js');

function st(patch) { return Object.assign(C.defaultState(), patch || {}); }

test('1. 默认虚构场景：120 BPM / 25 fps / 第一拍 350ms 每拍 12.5 帧，12/13 帧交替', () => {
  const r = C.compute(st());
  assert.equal(r.ok, true);
  assert.equal(r.markCount, 33);
  assert.equal(r.framesPerStep, 12.5);
  assert.equal(r.stepIsWholeFrames, false);
  assert.deepEqual(r.gaps, [{ frames: 12, count: 16 }, { frames: 13, count: 16 }]);
  assert.equal(r.offFrameCount, 33);
  assert.ok(Math.abs(r.maxAbsErrMs - 10) < 1e-6);
  assert.equal(r.frameMs, 40);
  assert.equal(r.marks[0].frame, 9);
  assert.equal(r.marks[0].timecode, '00:00:00:09');
  assert.equal(r.marks[1].frame, 21);
  assert.equal(r.marks[32].pos, '9.1');
  assert.equal(r.marks[32].frame, 409);
  assert.equal(r.endTimecode, '00:00:16:09');
  assert.match(r.verdict.title, /12 \/ 13 帧/);
});

test('2. 建议可代回：挪第一拍、每 2 拍、换速度、换帧率都按承诺生效', () => {
  const base = st();
  const r = C.compute(base);
  const byId = Object.fromEntries(r.suggestions.map(s => [s.id, s]));
  assert.ok(byId.offset);
  assert.equal(byId.offset.patch.offsetMs, 360);
  const r1 = C.compute(st(byId.offset.patch));
  assert.equal(r1.firstFrameErrMs, 0);
  const r2 = C.compute(st(byId['step-two'].patch));
  assert.equal(r2.framesPerStep, 25);
  assert.equal(r2.uniform, true);
  const r3 = C.compute(st(Object.assign({}, byId['step-two'].patch, { offsetMs: 360 })));
  assert.equal(r3.offFrameCount, 0);
  for (const s of r.suggestions) {
    const rr = C.compute(st(s.patch));
    assert.equal(rr.ok, true, s.id);
    if (s.id.startsWith('bpm-') || s.id.startsWith('fps-') || s.id.startsWith('step-')) {
      assert.equal(rr.stepIsWholeFrames, true, s.id);
    }
  }
  assert.ok(byId['bpm-100'] && byId['bpm-125']);
  assert.ok(r.suggestions.filter(s => s.id.startsWith('fps-')).length <= 2);
});

test('3. 整帧情形：120 BPM / 24 fps / 第一拍 0 全部切点 0 偏差且无建议', () => {
  const r = C.compute(st({ fps: '24', offsetMs: 0 }));
  assert.equal(r.framesPerStep, 12);
  assert.equal(r.offFrameCount, 0);
  assert.equal(r.maxAbsErrMs, 0);
  assert.equal(r.uniform, true);
  assert.equal(r.suggestions.length, 0);
  assert.equal(r.verdict.level, 'ok');
});

test('4. 23.976 / 29.97 分数帧率：非丢帧时码基数与长片段累计', () => {
  const r = C.compute(st({ fps: '29.97', offsetMs: 0, bpm: 120, bars: 100 }));
  assert.equal(r.timecodeBase, 30);
  // 120 BPM = 0.5 s/拍 → 0.5×30000/1001 = 15000/1001 ≈ 14.985015 帧/拍，不是整帧
  assert.ok(Math.abs(r.framesPerStep - 15000 / 1001) < 1e-9);
  assert.equal(r.stepIsWholeFrames, false);
  // 400 拍 = 200 秒 → 5994 帧（30000/1001 × 200 = 5994.0059…）
  assert.equal(r.marks[400].frame, 5994);
  assert.equal(r.marks[400].timecode, C.frameToTimecode(5994, 30));
  assert.equal(C.frameToTimecode(5994, 30), '00:03:19:24');
  // 23.976 实为 24000/1001：119.88 BPM 每拍 = 60×24000/1001/119.88 = 12.000012 帧，不是整帧；
  // 真正整 12 帧的速度是 119.880119…，无法用 3 位小数写出，所以不应给出「换速度」建议
  const r24 = C.compute(st({ fps: '23.976', offsetMs: 0, bpm: 119.88 }));
  assert.ok(Math.abs(r24.framesPerStep - 12.000012000012) < 1e-9);
  assert.equal(r24.stepIsWholeFrames, false);
  assert.deepEqual(r24.gaps, [{ frames: 12, count: 32 }]);
  assert.ok(r24.maxAbsErrMs < 0.02, '33 拍内累计漂移不到 0.02 毫秒');
  assert.equal(r24.suggestions.filter(s => s.id.startsWith('bpm-')).length, 0);
  // 文案不得自相矛盾：非整帧不能显示成「12 帧」，非零偏差不能显示成「0 毫秒」
  assert.match(r24.verdict.sub, /12\.00001 帧，不是整帧/);
  assert.doesNotMatch(r24.verdict.sub, /最大偏 0 毫秒/);
  assert.equal(C.fmtExact(12.5, 4), '12.5');
  assert.equal(C.fmtExact(25, 4), '25');
  assert.equal(C.fmtExact(0.016, 1), '0.02');
  const nb = C.nearbyWholeFrameBpms(119.88, '23.976', 1);
  assert.equal(nb.below, null);
  assert.equal(nb.above, null);
  // 间隔统一但不是整帧（29.97 默认 8 小节）：结论不能说「挪动第一拍即可归零」，而要说拍点在漂移
  const rd = C.compute(st({ fps: '29.97' }));
  assert.deepEqual(rd.gaps, [{ frames: 15, count: 32 }]);
  assert.equal(rd.stepIsWholeFrames, false);
  assert.match(rd.verdict.title, /慢慢漂移/);
  assert.doesNotMatch(rd.verdict.sub, /即可归零/);
  // 间隔是整帧、只差起点（24 fps、第一拍 350）：才说挪第一拍即可归零，且照做后确实归零
  const ru = C.compute(st({ fps: '24' }));
  assert.equal(ru.stepIsWholeFrames, true);
  assert.match(ru.verdict.sub, /即可归零/);
  const off = ru.suggestions.find(s => s.id === 'offset');
  assert.equal(C.compute(st(Object.assign({ fps: '24' }, off.patch))).offFrameCount, 0);
});

test('5. 取帧方式：取最近一帧误差 ≤ 半帧；取前一帧误差在 (-1 帧, 0]', () => {
  for (const mode of ['nearest', 'floor']) {
    for (const fps of C.FPS_KEYS) {
      const r = C.compute(st({ fps, rounding: mode, bpm: 97.3, offsetMs: 123.456, bars: 20 }));
      assert.equal(r.ok, true);
      const half = r.frameMs / 2;
      for (const m of r.marks) {
        if (mode === 'nearest') assert.ok(Math.abs(m.errMs) <= half + 1e-6, fps + ' ' + m.errMs);
        else assert.ok(m.errMs <= 1e-6 && m.errMs > -r.frameMs - 1e-6, fps + ' ' + m.errMs);
      }
    }
  }
});

test('6. 300 组固定种子随机对拍：独立整数/分数重算帧号、间隔守恒与单调', () => {
  let seed = 225;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < 300; i++) {
    const fps = C.FPS_KEYS[Math.floor(rnd() * C.FPS_KEYS.length)];
    const bpm = Math.round((40 + rnd() * 200) * 10) / 10;
    const offsetMs = Math.round(rnd() * 5000);
    const step = C.STEP_KEYS[Math.floor(rnd() * 4)];
    const bpb = 1 + Math.floor(rnd() * 7);
    const bars = 1 + Math.floor(rnd() * 30);
    const r = C.compute(st({ fps, bpm, offsetMs, step, beatsPerBar: bpb, bars }));
    assert.equal(r.ok, true);
    const f = C.FPS[fps];
    // 独立实现：t = offset/1000 + k*stepBeats*60/bpm；帧 = round(t*num/den)
    const stepBeats = C.STEPS[step].beats(bpb);
    let sumGap = 0;
    r.marks.forEach((m, k) => {
      const t = offsetMs / 1000 + k * stepBeats * 60 / bpm;
      const ref = Math.round(t * f.num / f.den + 1e-9);
      assert.equal(m.frame, ref, `${i} ${fps} ${bpm} k=${k}`);
      if (k > 0) { assert.ok(m.gap >= 0); sumGap += m.gap; }
    });
    assert.equal(sumGap, r.marks[r.marks.length - 1].frame - r.marks[0].frame);
    const gapTotal = r.gaps.reduce((a, g) => a + g.count, 0);
    assert.equal(gapTotal, r.markCount - 1);
    if (r.gaps.length > 0) {
      assert.ok(r.gaps[r.gaps.length - 1].frames - r.gaps[0].frames <= 1, '间隔最多相差 1 帧');
      // 等差序列取整后，每个间隔只能是理论帧数的下取整或上取整
      assert.ok(r.gaps[0].frames >= Math.floor(r.framesPerStep + 1e-9) - 1e-9, '最小间隔不低于下取整');
      assert.ok(r.gaps[r.gaps.length - 1].frames <= Math.ceil(r.framesPerStep - 1e-9) + 1e-9, '最大间隔不超过上取整');
    }
  }
});

test('7. 非法输入结构化报错不抛异常；阈值两侧', () => {
  const bad = [
    { bpm: 29.999 }, { bpm: 300.001 }, { bpm: 'abc' }, { bpm: 120.0001 },
    { fps: '48' }, { offsetMs: -1 }, { offsetMs: 600001 }, { beatsPerBar: 0 }, { beatsPerBar: 2.5 }, { beatsPerBar: 13 },
    { bars: 0 }, { bars: 501 }, { step: 'x' }, { rounding: 'ceil' }, { label: 'x'.repeat(41) },
    { bars: 500, beatsPerBar: 12, step: 'half' }
  ];
  for (const b of bad) {
    const r = C.compute(st(b));
    assert.equal(r.ok, false, JSON.stringify(b));
    assert.ok(r.errors.length >= 1);
  }
  for (const okp of [{ bpm: 30 }, { bpm: 300 }, { bpm: '128.5' }, { offsetMs: 0 }, { offsetMs: 600000 }, { beatsPerBar: 1 }, { beatsPerBar: 12 }, { bars: 1 }, { label: '长'.repeat(40) }, { bars: 500, step: 'beat', beatsPerBar: 3 }]) {
    assert.equal(C.compute(st(okp)).ok, true, JSON.stringify(okp));
  }
  const over = C.compute(st({ bars: 500, beatsPerBar: 4, step: 'half' }));
  assert.equal(over.ok, false);
  assert.match(over.errors.join(''), /4001/);
  assert.equal(C.compute(st({ bars: 250, beatsPerBar: 4, step: 'half' })).ok, false);
  assert.equal(C.compute(st({ bars: 249, beatsPerBar: 4, step: 'half' })).markCount, 1993);
});

test('8. 导出：CSV 行数、公式注入防护与 Markdown 关键读数', () => {
  const r = C.compute(st({ label: '=SUM(A1)' }));
  const csv = C.exportCsv(r);
  // 负数偏差保持数字，不被公式防护加引号
  const csvDef = C.exportCsv(C.compute(st()));
  assert.ok(csvDef.split('\n')[2].includes(',-10.00,'), csvDef.split('\n')[2]);
  assert.ok(!csvDef.includes("'-"));
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, 34);
  assert.match(lines[1], /^1,1\.1,0\.3500,8\.7500,9,00:00:00:09,10\.00,$/);
  const md = C.exportMarkdown(r);
  assert.match(md, /# 剪片时踩的那一拍 · =SUM\(A1\)/);
  assert.match(md, /12 \/ 13 帧/);
  assert.match(md, /把第一拍从 350 毫秒挪到 360 毫秒/);
  assert.match(md, /虚构示例/);
});
