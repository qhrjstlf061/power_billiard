"use strict";

/* 물리 v2 검증 — 서버 없이 물리만 확인한다 (node test/physics.js) */
const assert = require("assert");
const P = require("../shared/physics");

const { BALL_R: R, CONST: C } = P;
const H = C.PSTEP;
const deg = r => r * 180 / Math.PI;
const speed = b => Math.hypot(b.vx, b.vy);
const energy = balls => balls.reduce((s, b) =>
  s + b.mass * (speed(b) ** 2 / 2 + 0.2 * R * R * (b.wx ** 2 + b.wy ** 2 + b.wz ** 2)), 0);
const log = m => console.log(m);

// 매번 같은 값이 나오는 난수 (실패를 다시 재현할 수 있게)
let seed = 12345;
const rnd = (lo, hi) => { seed = seed * 16807 % 2147483647; return lo + (hi - lo) * seed / 2147483647; };
const randomShot = () => ({ angle: rnd(-Math.PI, Math.PI), force: rnd(100, 800), spinX: rnd(-0.75, 0.75), spinY: rnd(-0.75, 0.75) });
function randomBalls() {
  const balls = [];
  while (balls.length < 4) {
    const b = P.makeBall(rnd(C.bounds.left + R, C.bounds.right - R), rnd(C.bounds.top + R, C.bounds.bottom - R));
    if (balls.every(o => Math.hypot(o.x - b.x, o.y - b.y) > 2 * R)) balls.push(b);
  }
  return balls;
}

/* 1. 아무렇게나 쳐도 에너지가 늘지 않고, 겹치거나 밖으로 나가지 않고, 반드시 멈춘다 */
{
  let events = 0;
  for (let k = 0; k < 1500; k++) {
    const balls = randomBalls(), shot = randomShot();
    P.strike(balls[0], shot);
    let e = energy(balls), n = 0;
    while (!P.allStopped(balls)) {
      P.physicsStep(balls, H, () => events++);
      const e2 = energy(balls), where = `샷 ${k} ${JSON.stringify(shot)} 스텝 ${n}`;
      assert(e2 <= e * (1 + 1e-9), `에너지 증가: ${where} (${e} → ${e2})`);
      e = e2;
      for (let i = 0; i < 4; i++) {
        const b = balls[i];
        assert(b.x >= C.bounds.left + R - 1e-9 && b.x <= C.bounds.right - R + 1e-9
          && b.y >= C.bounds.top + R - 1e-9 && b.y <= C.bounds.bottom - R + 1e-9, "당구대 밖: " + where);
        for (let j = i + 1; j < 4; j++) {
          assert(Math.hypot(balls[j].x - b.x, balls[j].y - b.y) > 2 * R - 2e-3, `공 겹침 ${i}-${j}: ` + where);
        }
      }
      assert(++n < 120 * 30, "30초 안에 멈추지 않음: " + where);
    }
  }
  log(`P1. 무작위 1500샷 OK — 충돌 ${events}번, 에너지 증가·겹침·이탈 없음`);
}

/* 2. 조준선이 예고한 방향 = 빨간 공이 실제로 가는 방향 */
{
  let worst = 0;
  for (const force of [150, 300, 500, 800]) for (const cut of [0, 10, 30, 50, 65, 75, 85]) for (let k = 0; k < 20; k++) {
    const a = cut * Math.PI / 180;
    const cue = P.makeBall(-2, 0), red = P.makeBall(-0.5 + k * 0.02, 2 * R * Math.sin(a));
    // 약한 힘에 끌어치기를 주면 닿기 전에 멈추므로(정상) 그때는 당점을 0 이상으로 둔다
    P.strike(cue, { angle: 0, force, spinX: 0, spinY: rnd(force < 300 ? 0 : -0.75, 0.75) });
    let hit = false;
    for (let i = 0; i < 400 && !hit; i++) P.physicsStep([cue, red], H, () => { hit = true; });
    assert(hit, `조준선은 맞는데 빗나감: 힘 ${force}, 두께각 ${cut}`);
    worst = Math.max(worst, Math.abs(deg(Math.atan2(red.vy, red.vx)) - cut));
  }
  assert(worst < 0.1, `조준선 오차 ${worst}도`);
  log(`P2. 조준선 정확도 OK — 최대 오차 ${worst.toFixed(4)}도`);
}

/* 3. 밀어치기는 따라가고, 끌어치기는 돌아온다 */
{
  const after = spinY => {
    const cue = P.makeBall(-1.5, 0), red = P.makeBall(0, 0);
    let at = null;
    P.strike(cue, { angle: 0, force: 450, spinX: 0, spinY });
    for (let i = 0; i < 90; i++) P.physicsStep([cue, red], H, ev => { if (ev.type === "ball" && at === null) at = cue.x; });
    return cue.x - at;
  };
  const follow = after(0.75), stun = after(0), draw = after(-0.75);
  assert(follow > stun && stun > draw && follow > 0.3 && draw < -0.3, `밀기 ${follow}, 무회전 ${stun}, 끌기 ${draw}`);
  log(`P3. 당점 상하 OK — 0.75초 동안 밀기 +${follow.toFixed(2)}, 끌기 ${draw.toFixed(2)}`);
}

/* 4. 굴러온 공이 반 두께로 맞으면 약 30도대로 꺾인다 (당구의 30도 법칙) */
{
  const cue = P.makeBall(-1, 0), red = P.makeBall(0, R);
  cue.vx = 4; cue.wy = 4 / R;
  for (let i = 0; i < 110; i++) P.physicsStep([cue, red], H);
  const bend = Math.abs(deg(Math.atan2(cue.vy, cue.vx)));
  assert(bend > 28 && bend < 38, `꺾임 ${bend}도`);
  log(`P4. 30도 법칙 OK — ${bend.toFixed(1)}도`);
}

/* 5. 오른쪽 당점은 쿠션 뒤 오른쪽으로, 왼쪽 당점은 정확히 대칭으로 */
{
  const bounce = spinX => {
    const b = P.makeBall(3, 0);
    let hit = false;
    P.strike(b, { angle: 0, force: 300, spinX, spinY: 0 });
    while (!hit) P.physicsStep([b], H, () => { hit = true; });
    for (let i = 0; i < 20; i++) P.physicsStep([b], H);
    return b;
  };
  const r = bounce(0.75), l = bounce(-0.75), z = bounce(0);
  assert(r.vx < 0 && r.vy > 0.3, "오른쪽 당점은 치는 사람 기준 오른쪽(+y)으로 꺾여야 함");
  assert(Math.abs(r.vy + l.vy) < 1e-9 && Math.abs(r.x - l.x) < 1e-9 && z.vy === 0, "좌우 대칭이어야 함");
  log("P5. 당점 좌우 OK — 쿠션에서 꺾임, 좌우 대칭");
}

/* 6. 같은 샷은 항상 같은 결과. 언어마다 다른 함수(sin·cos·hypot)를 쓰지 않는다 */
{
  const run = shot => { const b = P.initialBalls(); P.simulateShot(b, 0, shot); return b.map(q => [q.x, q.y]); };
  const shots = Array.from({ length: 200 }, randomShot);
  const base = shots.map(run);
  const keep = {};
  for (const f of ["sin", "cos", "tan", "atan2", "hypot", "pow", "exp", "random"]) {
    keep[f] = Math[f];
    Math[f] = () => { throw new Error("물리 계산에서 Math." + f + " 사용"); };
  }
  let again;
  try { again = shots.map(run); } finally { Object.assign(Math, keep); }
  assert.deepStrictEqual(again, base);
  const cue = P.makeBall(0, 0);
  for (let a = -10; a <= 10; a += 0.01) {
    P.strike(cue, { angle: a, force: 50, spinX: 0, spinY: 0 });
    assert(Math.abs(cue.vx - Math.cos(a)) < 1e-14 && Math.abs(cue.vy - Math.sin(a)) < 1e-14, "각도 계산 오차: " + a);
  }
  log("P6. 재현성 OK — 200샷 좌표 완전 일치, 사칙연산과 sqrt만 사용");
}

/* 7. 충돌 기록: 3쿠션 판정에 필요한 순서와 쿠션 이름이 남는다 */
{
  const balls = [P.makeBall(3, 0), P.makeBall(-4, 2)];
  const { events, hits, steps } = P.simulateShot(balls, 0, { angle: 0, force: 600, spinX: 0, spinY: 0 });
  assert(events[0].type === "cushion" && events[0].a === 0 && events[0].side === "right", "첫 기록은 오른쪽 쿠션");
  assert(events[1].side === "left" && hits.size === 0 && steps > 0, "두 번째는 왼쪽 쿠션");
  assert(events.every((e, i) => i === 0 || e.t >= events[i - 1].t), "시간순이어야 함");
  log("P7. 충돌 기록 OK — 시간순, 쿠션 이름 포함");
}

/* 8. 붙어 있는 공: 맞은 힘이 끝 공까지 전달되고 멈추지 않는 계산에 빠지지 않는다 */
{
  const balls = [P.makeBall(-2, 0), P.makeBall(0, 0), P.makeBall(2 * R, 0), P.makeBall(4 * R, 0)];
  P.strike(balls[0], { angle: 0, force: 400, spinX: 0, spinY: 0.75 });
  for (let i = 0; i < 60; i++) P.physicsStep(balls, H);
  assert(balls[3].vx > balls[2].vx && balls[3].x > 1.5, "맨 끝 공이 가장 멀리 가야 함");
  log("P8. 붙은 공 OK — 힘이 끝 공까지 전달");
}

log("PHYSICS PASS");
