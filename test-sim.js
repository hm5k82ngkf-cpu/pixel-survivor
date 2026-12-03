/* 无头稳定性压测：模拟 8 分钟对局 + 死亡重开，检查异常与数值合法性 */
'use strict';
const fs = require('fs');
const path = require('path');

/* 兼容两种目录布局：仓库根目录 或 项目根目录下的 pixel-survivor/ */
const htmlPath = fs.existsSync(path.join(__dirname, 'index.html'))
  ? path.join(__dirname, 'index.html')
  : path.join(__dirname, 'pixel-survivor', 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const m = html.match(/<script>([\s\S]*)<\/script>/);
if (!m) { console.error('未找到 <script>'); process.exit(1); }
const src = m[1];

/* 1. 语法检查 */
try {
  new Function(src);
  console.log('[1] 语法检查通过');
} catch (e) {
  console.error('[1] 语法错误:', e.message);
  process.exit(1);
}

/* 2. 精灵地图行宽一致性 */
const SPRITE_MAP_SRC = src.match(/var SPRITE_MAP = \{([\s\S]*?)\n\};/);
if (!SPRITE_MAP_SRC) { console.error('未找到 SPRITE_MAP'); process.exit(1); }
let spriteOk = true;
const maps = SPRITE_MAP_SRC[1].split(/^\s{2}\w+?:\s*\[/m).slice(1);
for (const chunk of maps) {
  const rows = chunk.match(/"[^"]*"/g);
  if (!rows) continue;
  const name = chunk.trim().split(':')[0];
  const widths = rows.map(r => r.replace(/"/g, '').length);
  const w0 = widths[0];
  if (widths.some(w => w !== w0)) { console.error(`[2] 精灵 "${name}" 行宽不一致: ${widths}`); spriteOk = false; }
  const pal = 'k h s c b e g y w p r l';
  for (const r of rows) {
    for (const ch of r.replace(/"/g, '')) {
      if (ch !== '.' && !pal.includes(ch)) { console.error(`[2] 精灵 "${name}" 含未知调色字符 "${ch}"`); spriteOk = false; }
    }
  }
}
console.log(spriteOk ? '[2] 精灵数据检查通过' : '[2] 精灵数据有误');
if (!spriteOk) process.exit(1);

/* 3. 无头运行核心 */
function makeFakeCtx() {
  const t = {};
  const handler = {
    get(target, p) {
      if (p === 'measureText') return () => ({ width: 8 });
      if (p === 'createLinearGradient' || p === 'createRadialGradient' || p === 'createPattern') {
        return () => ({ addColorStop() {} });
      }
      if (p === 'canvas') return { width: 512, height: 288 };
      if (p in target) return target[p];
      return (...a) => undefined;
    },
    set(target, p, v) { target[p] = v; return true; }
  };
  return new Proxy(t, handler);
}

let GameCoreCtor = new Function(
  'performance',
  'Math', 'Map', 'Set', 'console', 'isFinite', 'parseFloat', 'String', 'Number', 'Object', 'Array', 'JSON',
  'window', 'document', 'requestAnimationFrame', 'localStorage', 'AudioContext',
  src + '\n;return GameCore;'
)(
  performance,
  Math, Map, Set, console, global.isFinite, parseFloat, String, Number, Object, Array, JSON,
  globalThis, undefined, undefined, undefined, undefined
);
GameCoreCtor = (typeof GameCoreCtor === 'function') ? GameCoreCtor : null;
if (!GameCoreCtor) { console.error('[3] GameCore 未导出'); process.exit(1); }
console.log('[3] GameCore 加载成功');

const core = new GameCoreCtor();
const fakeCtx = makeFakeCtx();

/* 运行一局 */
const sfxLog = {};
core.hook.sfx = n => { sfxLog[n] = (sfxLog[n] || 0) + 1; };
let levelUps = 0;
core.hook.onLevelUp = () => { levelUps++; };
core.hook.onDeath = st => { console.log(`    死亡结算: 时间=${st.time.toFixed(1)}s 击杀=${st.kills} 等级=${st.level} BOSS=${st.bossKills}`); };

core.start();
let frames = 0, err = null;
const STEP = 1 / 60;
const MAX_FRAMES = 60 * 60 * 15 + 60 * 60; // 最长 15 分钟 + 死亡后观察
let diedAt = -1;

function assert(cond, msg) {
  if (!cond) { err = new Error(msg); throw err; }
}

/* 累计耗时统计（性能余量） */
let updMs = 0, rndMs = 0, rndCount = 0;

/* 风筝 AI：附近有敌人就远离，否则绕圈 */
function aiInput(core, t) {
  const p = core.player;
  let near = null, nearD = 90 * 90;
  for (let i = 0; i < core.enemies.length; i++) {
    const e = core.enemies[i];
    const dx = e.x - p.x, dy = e.y - p.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < nearD) { nearD = d2; near = e; }
  }
  if (near) {
    let dx = p.x - near.x, dy = p.y - near.y;
    const l = Math.sqrt(dx * dx + dy * dy) || 1;
    return { dx: dx / l, dy: dy / l };
  }
  return { dx: Math.cos(t * 0.7), dy: Math.sin(t * 0.53) };
}

for (frames = 0; frames < MAX_FRAMES; frames++) {
  if (err) break;
  const t = frames * STEP;
  const t0 = performance.now();
  core.update(STEP, aiInput(core, t));
  updMs += performance.now() - t0;

  /* 自动选升级 */
  while (core.pendingLevels > 0) {
    const choices = core.getChoices();
    assert(choices.length >= 1, '升级无选项');
    core.applyUpgrade(choices[0].id);
    assert(core.pendingLevels >= 0, '升级点变负');
  }

  /* 数值合法性 */
  const p = core.player;
  assert(isFinite(p.x) && isFinite(p.y), `玩家坐标 NaN @${frames}`);
  assert(p.x >= 0 && p.x <= core.W && p.y >= 0 && p.y <= core.H, `玩家越界 @${frames}: ${p.x},${p.y}`);
  assert(core.stats.hp >= 0 && core.stats.hp <= core.stats.maxHp, 'HP 越界');
  assert(core.enemies.length <= core.enemyCap() + 1, `敌人数超上限: ${core.enemies.length} > ${core.enemyCap()}`);
  assert(core.bullets.length <= 300, `弹道过多: ${core.bullets.length}`);
  assert(core.gems.length <= 330, `宝石过多: ${core.gems.length}`);
  assert(core.parts.length <= 400 && core.texts.length <= 120, '特效超上限');
  for (let i = 0; i < core.enemies.length; i++) {
    const e = core.enemies[i];
    assert(isFinite(e.x) && isFinite(e.y) && isFinite(e.hp), `敌人数据 NaN @${frames}`);
  }

  if (frames % 10 === 0) {
    const r0 = performance.now();
    core.render(fakeCtx, frames * STEP * 1000);
    rndMs += performance.now() - r0;
    rndCount++;
  }

  if (core.state === 'DEAD') {
    if (diedAt < 0) {
      diedAt = frames;
      console.log(`    第 ${(frames * STEP).toFixed(0)}s 死亡，验证重开...`);
      /* 重开验证 */
      core.start();
      assert(core.state === 'PLAYING', '重开失败');
      assert(core.enemies.length === 0 && core.level === 1 && core.stats.hp === core.stats.maxHp, '重开状态残留');
    } else if (frames - diedAt > 60 * 120) {
      break;
    }
  }
}

if (err) { console.error('[3] 模拟异常:', err.message); process.exit(1); }
console.log(`[3] 无头模拟完成: ${frames} 帧 ≈ ${(frames * STEP / 60).toFixed(1)} 分钟游戏时间`);
console.log(`    最终: 状态=${core.state} 等级=${core.level} 击杀=${core.kills} BOSS=${core.bossKills} 敌人数=${core.enemies.length} 升级次数=${levelUps}`);
console.log(`    性能(无头参考): update 均值 ${(updMs / frames).toFixed(3)}ms/帧, render 均值 ${(rndMs / rndCount).toFixed(3)}ms/帧`);
console.log(`    SFX 调用分布: ${JSON.stringify(sfxLog)}`);

/* 3.5 长局压测：无敌模式跑满 12 分钟，覆盖 BOSS 波次 / 骷髅潮 / 武器解锁 / 实体上限 */
console.log('[3.5] 长局压测（12 分钟无敌模式）');
const c4 = new GameCoreCtor();
let lgErrs = [];
c4.hook.onLevelUp = () => {};
c4.hook.onDeath = st => { lgErrs.push('不应死亡: ' + JSON.stringify(st)); };
c4.start();
c4.hurtPlayer = function(dmg){
  /* 无敌：仅保留受击反馈逻辑，不掉血 */
  const p = this.player;
  p.inv = 0.5;
  if (Math.random() < 0.2) this.addText(p.x, p.y - 14, '-' + Math.max(1, dmg), '#ff5d5d', 10);
};
let maxEnemies = 0, unlockOrbit = 0, unlockAura = 0, bossCount = 0, skeleCount = 0;
let maxBossAlive = 0;
const lgFrames = 60 * 60 * 12;
for (let f = 0; f < lgFrames; f++) {
  const t = f * STEP;
  c4.update(STEP, aiInput(c4, t));
  while (c4.pendingLevels > 0) {
    const choices = c4.getChoices();
    if (choices.length === 0){ c4.pendingLevels = 0; break; }  /* 全满级，与游戏 UI 一致 */
    let pick = choices[0];
    for (const ch of choices) {
      if (ch.id === 'unlockOrbit' || ch.id === 'unlockAura') { pick = ch; break; }
    }
    c4.applyUpgrade(pick.id);
    if (pick.id === 'unlockOrbit') unlockOrbit++;
    if (pick.id === 'unlockAura') unlockAura++;
  }
  maxEnemies = Math.max(maxEnemies, c4.enemies.length);
  bossCount = Math.max(bossCount, c4.bossKills);
  let aliveBoss = 0;
  for (const e of c4.enemies) {
    if (e.type === 'skele') skeleCount++;
    if (e.type === 'boss') aliveBoss++;
    if (!isFinite(e.x) || !isFinite(e.y) || !isFinite(e.hp)) lgErrs.push(`敌人 NaN @${f}`);
    if (lgErrs.length > 5) break;
  }
  maxBossAlive = Math.max(maxBossAlive, aliveBoss);
  if (c4.state !== 'PLAYING') { lgErrs.push('状态异常: ' + c4.state); break; }
  if (f % 20 === 0) c4.render(fakeCtx, f * STEP * 1000);
  if (lgErrs.length > 5) break;
}
if (lgErrs.length) { console.error('[3.5] 长局异常:', lgErrs.slice(0, 5)); process.exit(1); }
console.log(`    12 分钟无崩溃 · 等级=${c4.level} 击杀=${c4.kills} BOSS 出生累计=${maxBossAlive + bossCount}（击破 ${bossCount}） 峰值敌数=${maxEnemies}/${c4.enemyCap()} 解锁飞刀=${unlockOrbit} 解锁光环=${unlockAura}`);
if (maxBossAlive + bossCount < 3) { console.error('[3.5] BOSS 出生不足（应 ≥3，实际 ' + (maxBossAlive + bossCount) + '）'); process.exit(1); }
if (unlockOrbit < 1 || unlockAura < 1) { console.error('[3.5] 武器解锁未触发'); process.exit(1); }
if (maxEnemies < 100) { console.error('[3.5] 峰值敌人数过低: ' + maxEnemies); process.exit(1); }

/* 4. 边界条件 */
console.log('[4] 边界测试');
const c2 = new GameCoreCtor();
c2.start();
/* 满级后 getChoices 不应死循环 */
c2.level = 99;
for (const u of ['dmg','rate','speed','maxhp','armor','magnet','bullets','bSpeed','orbCount','orbSpeed','auraR','auraPow','heal','regen']) {
  c2.upLv[u] = 99;
}
c2.weapons.orbit.owned = true; c2.weapons.aura.owned = true;
c2.upLv.unlockOrbit = 1; c2.upLv.unlockAura = 1;
const c = c2.getChoices();
if (c.length > 3) { console.error('选项超 3 个'); process.exit(1); }
console.log(`    满级选项数=${c.length}（0-3 均合法）`);

/* 0 敌时武器逻辑 */
const c3 = new GameCoreCtor();
c3.start();
c3.weapons.orbit.owned = true; c3.weapons.aura.owned = true;
for (let i = 0; i < 600; i++) c3.update(1 / 60, { dx: 1, dy: 0 });
if (!isFinite(c3.player.x)) { console.error('空场运行 NaN'); process.exit(1); }
console.log('    空场运行 10s 正常');

/* 4.5 竖屏/移动端适配测试 */
console.log('[4.5] 竖屏移动端测试');
const cm = new GameCoreCtor({ mobile: true });
cm.resize(320, 640);
if (cm.VW !== 320 || cm.VH !== 640) { console.error('resize 未生效: ' + cm.VW + 'x' + cm.VH); process.exit(1); }
if (cm.spawnDist < Math.sqrt(320 * 320 + 640 * 640) / 2 + 60) { console.error('竖屏出生距离过近: ' + cm.spawnDist); process.exit(1); }
if (cm.boltRange < 460) { console.error('射程异常: ' + cm.boltRange); process.exit(1); }
if (cm.enemyCap() !== Math.min(110, cm.capEnemies)) { console.error('移动端敌上限异常'); process.exit(1); }
cm.start();
for (let f = 0; f < 60 * 180; f++){
  const t = f * STEP;
  cm.update(STEP, aiInput(cm, t));
  while (cm.pendingLevels > 0){
    const chs = cm.getChoices();
    if (chs.length === 0){ cm.pendingLevels = 0; break; }
    cm.applyUpgrade(chs[0].id);
  }
  if (cm.enemies.length > cm.capEnemies + 1){ console.error('移动端敌数超上限: ' + cm.enemies.length); process.exit(1); }
  if (cm.parts.length > cm.capParts || cm.texts.length > cm.capTexts || cm.gems.length > cm.capGems){ console.error('移动端特效/宝石超上限'); process.exit(1); }
  if (f % 20 === 0) cm.render(fakeCtx, f * STEP * 1000);
  if (cm.state !== 'PLAYING') break;
}
console.log(`    竖屏 3 分钟无崩溃 · 视口=${cm.VW}×${cm.VH} 击杀=${cm.kills} 敌上限=${cm.capEnemies}`);

/* 横屏 resize 切换（旋转屏幕）不应出错 */
cm.resize(832, 320);
cm._vign = null;
for (let f = 0; f < 600; f++){
  cm.update(STEP, aiInput(cm, f * STEP));
  if (f % 10 === 0) cm.render(fakeCtx, f * STEP * 1000);
}
console.log('    旋转至横屏 832×320 运行 10s 正常，射程=' + cm.boltRange.toFixed(0) + ' 出生距离=' + cm.spawnDist.toFixed(0));

/* 5. 竖屏 / 移动端视口 */
console.log('[5] 竖屏与移动端视口');
const c5 = new GameCoreCtor({ mobile: true });
c5.resize(320, 693);   /* 模拟 390×844 手机竖屏 */
if (c5.VW !== 320 || c5.VH !== 693) { console.error('[5] resize 未生效'); process.exit(1); }
if (c5.capEnemies !== 320 || c5.capGems !== 260 || c5.capParts !== 240 || c5.capTexts !== 80) {
  console.error('[5] 移动端实体上限未生效'); process.exit(1);
}
c5.start();
c5.weapons.orbit.owned = true; c5.weapons.aura.owned = true;
for (let f = 0; f < 60 * 90; f++) {
  c5.update(1 / 60, aiInput(c5, f / 60));
  while (c5.pendingLevels > 0) {
    const ch = c5.getChoices();
    if (ch.length === 0) { c5.pendingLevels = 0; break; }
    c5.applyUpgrade(ch[0].id);
  }
  if (c5.enemies.length > c5.enemyCap() + 1) { console.error('[5] 移动端敌数超上限'); process.exit(1); }
  if (f % 15 === 0) c5.render(fakeCtx, f * 1000 / 60);
}
/* 相机钳制必须适配新视口 */
const camOkX = c5.cam.x >= 0 && c5.cam.x <= c5.W - c5.VW;
const camOkY = c5.cam.y >= 0 && c5.cam.y <= c5.H - c5.VH;
if (!camOkX || !camOkY) { console.error(`[5] 相机越界: ${c5.cam.x},${c5.cam.y}`); process.exit(1); }
console.log(`    竖屏 90s 正常 · 视口 ${c5.VW}×${c5.VH} · 击杀=${c5.kills} · 相机在界内`);

/* 极端比例钳制 */
const c6 = new GameCoreCtor();
c6.resize(320, 832);   /* 极端竖长 */
if (c6.VW !== 320 || c6.VH !== 832) { console.error('[5] 极端竖屏 resize 异常'); process.exit(1); }
c6.resize(832, 320);   /* 极端横宽 */
if (c6.VW !== 832 || c6.VH !== 320) { console.error('[5] 极端横屏 resize 异常'); process.exit(1); }
console.log('    极端比例 resize 正常');

console.log('\n✅ 全部稳定性测试通过');
