"use strict";

/* =========================================================
   당구 물리 v2 — 화면(game.js)과 서버(shared/physics.js)가 함께 쓰는 단 하나의 원본.

   좌표: x·y = 당구대 평면(화면의 x·z), z = 위쪽. 단위 1 ≈ 실제 23.5cm.
   공 상태: 위치(x, y), 속도(vx, vy), 각속도(wx, wy, wz)
     - wx·wy: 앞뒤로 구르는 회전 (밀어치기·끌어치기)
     - wz   : 옆으로 도는 회전 (좌우 당점)

   공은 처음에 천 위를 미끄러지다가(SLIDE) 마찰로 회전과 속도가 맞으면 구른다(ROLL).
   밀림·끌림·쿠션 뒤 휘어짐은 따로 넣은 효과가 아니라 이 계산에서 저절로 나온다.

   재현성: 계산 중에는 + - * / 와 sqrt 만 쓴다 (sin·cos·hypot 는 언어마다 끝자리가 다름).
   Godot(GDScript)으로 옮길 때 Vector2 는 32비트라 결과가 달라지므로 float 변수로 풀어 쓸 것.

   공끼리의 마찰(던짐 현상)은 일부러 뺐다: 조준선이 보여 준 방향과 실제 방향을 같게 하기 위함.
   ========================================================= */
const Physics = (() => {
  const BALL_R = 0.18;
  const CONST = {
    contactTime: 0.02,      // 큐-공 접촉시간: 속도 = 힘 × 접촉시간
    bounds: { left: -5.2, right: 5.2, top: -2.6, bottom: 2.6 },
    PSTEP: 1 / 120,
    gravity: 41.7,          // 9.81 m/s² 를 게임 단위로 환산
    slide: 0.17,            // 천과의 미끄럼 마찰계수
    roll: 0.012,            // 굴림 저항계수
    spinDecay: 10,          // 옆 회전이 줄어드는 정도 (rad/s²)
    ballRest: 0.96,         // 공-공 반발계수
    cushionRest: 0.85,      // 쿠션 반발계수
    cushionFriction: 0.2,   // 쿠션 고무 마찰계수
    cushionSin: 0.2,        // 쿠션이 공 중심보다 높게 닿는 정도 (sin)
    tipOffset: 2 / 3        // 당점 값 0.75 → 공 반지름의 절반 지점 (그 이상은 큐미스)
  };
  const CUSHION_COS = Math.sqrt(1 - CONST.cushionSin * CONST.cushionSin);
  const MAX_EVENTS = 64;    // 한 스텝에서 처리할 충돌 수 상한 (안전장치)
  const TOUCH = 1e-9;

  function makeBall(x, y) {
    return { x, y, vx: 0, vy: 0, wx: 0, wy: 0, wz: 0, mass: 1, radius: BALL_R };
  }

  // 4구 초구 배치: [0] 흰 수구, [1] 노란 공, [2]·[3] 빨간 공
  function initialBalls() {
    return [makeBall(-2.6, 0.5), makeBall(-2.6, 0), makeBall(0, 0), makeBall(2.6, 0)];
  }

  // 어느 언어에서나 같은 값이 나오는 sin·cos (사칙연산만 사용)
  function sinCos(angle) {
    const q = Math.floor(angle / (Math.PI / 2) + 0.5);
    const r = angle - q * (Math.PI / 2), r2 = r * r;
    let s = 0, c = 0;
    for (let k = 9; k >= 1; k--) {
      s = (1 + s) * (-r2 / ((2 * k) * (2 * k + 1)));
      c = (1 + c) * (-r2 / ((2 * k - 1) * (2 * k)));
    }
    s = r * (1 + s);
    c = 1 + c;
    const quad = ((q % 4) + 4) % 4;
    if (quad === 0) return [s, c];
    if (quad === 1) return [c, -s];
    if (quad === 2) return [-s, -c];
    return [-c, s];
  }

  // 큐로 치기. p = { angle, force, spinX(좌우 당점), spinY(상하 당점) }
  function strike(ball, p) {
    const [s, c] = sinCos(p.angle);
    const speed = p.force * CONST.contactTime;
    const k = 2.5 * speed * CONST.tipOffset / ball.radius;
    ball.vx = speed * c;
    ball.vy = speed * s;
    ball.wx = -s * k * p.spinY;
    ball.wy = c * k * p.spinY;
    ball.wz = -k * p.spinX;
  }

  // 충돌 없이 h초 동안의 속도·회전 변화를 적용하고 이동량을 move 에 담는다
  function evolve(b, h, move) {
    const R = b.radius, left = h;
    let dx = 0, dy = 0;
    // 1) 미끄러짐: 바닥에 닿은 점의 속도 반대쪽으로 마찰을 받는다
    const ux = b.vx - b.wy * R, uy = b.vy + b.wx * R;
    const slip = Math.sqrt(ux * ux + uy * uy);
    if (slip > TOUCH) {
      const acc = CONST.slide * CONST.gravity;
      const tRoll = slip / (3.5 * acc);
      const t = tRoll < h ? tRoll : h;
      const ax = acc * ux / slip, ay = acc * uy / slip;
      dx += b.vx * t - 0.5 * ax * t * t;
      dy += b.vy * t - 0.5 * ay * t * t;
      b.vx -= ax * t;
      b.vy -= ay * t;
      b.wx -= 2.5 * ay * t / R;
      b.wy += 2.5 * ax * t / R;
      h -= t;
    }
    // 2) 구름: 일정하게 느려진다
    if (h > 0) {
      const sp = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
      if (sp > 0) {
        const dec = CONST.roll * CONST.gravity;
        const tStop = sp / dec;
        const t = tStop < h ? tStop : h;
        const dist = sp * t - 0.5 * dec * t * t;
        const k = tStop <= h ? 0 : (sp - dec * t) / sp;
        dx += b.vx / sp * dist;
        dy += b.vy / sp * dist;
        b.vx *= k;
        b.vy *= k;
      }
      b.wx = -b.vy / R;
      b.wy = b.vx / R;
    }
    // 3) 옆 회전은 천천히 줄고, 공이 완전히 멈추면 같이 사라진다
    const dw = CONST.spinDecay * left;
    b.wz = b.wz > dw ? b.wz - dw : b.wz < -dw ? b.wz + dw : 0;
    if (!isMoving(b)) b.wz = 0;
    move[0] = dx;
    move[1] = dy;
  }

  function isMoving(b) {
    return b.vx !== 0 || b.vy !== 0 || b.wx !== 0 || b.wy !== 0;
  }

  function allStopped(balls) {
    return !balls.some(isMoving);
  }

  // 공-공 충돌. 접근 속도(충격 세기)를 돌려준다
  function hitBalls(a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const nx = dx / dist, ny = dy / dist;
    const vn = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
    const j = (1 + CONST.ballRest) * vn / (1 / a.mass + 1 / b.mass);
    a.vx -= j / a.mass * nx;
    a.vy -= j / a.mass * ny;
    b.vx += j / b.mass * nx;
    b.vy += j / b.mass * ny;
    const gap = (a.radius + b.radius - dist) / 2;
    if (gap > 0) {
      a.x -= nx * gap; a.y -= ny * gap;
      b.x += nx * gap; b.y += ny * gap;
    }
    return vn;
  }

  // 쿠션 충돌. (mx, my) = 쿠션을 향하는 방향. 공 중심보다 조금 높은 점에서 부딪히고,
  // 그 점의 미끄러짐만큼 마찰을 받아 회전에 따라 반사각이 달라진다
  function hitCushion(b, mx, my) {
    const R = b.radius, S = CONST.cushionSin, C = CUSHION_COS;
    const into = b.vx * mx + b.vy * my;
    const rx = C * mx, ry = C * my, rz = S;          // 공 중심 → 접촉점 (단위벡터)
    const c = into * C;                              // 접촉점 방향 접근 속도
    // 접촉점에서 미끄러지는 속도
    const sx = b.vx - c * rx + (b.wy * rz - b.wz * ry) * R;
    const sy = b.vy - c * ry + (b.wz * rx - b.wx * rz) * R;
    const sz = -c * rz + (b.wx * ry - b.wy * rx) * R;
    const slip = Math.sqrt(sx * sx + sy * sy + sz * sz);
    const jn = (1 + CONST.cushionRest) * c;
    b.vx -= jn * rx;
    b.vy -= jn * ry;
    if (slip > TOUCH) {
      const grip = slip * 2 / 7, limit = CONST.cushionFriction * jn;
      const j = (grip < limit ? grip : limit) / slip;
      const fx = -j * sx, fy = -j * sy, fz = -j * sz;
      b.vx += fx;
      b.vy += fy;
      const k = 2.5 / R;
      b.wx += k * (ry * fz - rz * fy);
      b.wy += k * (rz * fx - rx * fz);
      b.wz += k * (rx * fy - ry * fx);
    }
    return into;
  }

  // 이 구간에서 두 공이 처음 닿는 시점(0~1). 닿지 않으면 2
  function ballTime(a, b, ma, mb) {
    const rx = b.x - a.x, ry = b.y - a.y;
    const D = a.radius + b.radius;
    const gap = rx * rx + ry * ry - D * D;
    if (gap <= TOUCH) {
      return (a.vx - b.vx) * rx + (a.vy - b.vy) * ry > TOUCH ? 0 : 2;
    }
    const wx = mb[0] - ma[0], wy = mb[1] - ma[1];
    const B = rx * wx + ry * wy;
    if (B >= 0) return 2;
    const A = wx * wx + wy * wy;
    const disc = B * B - A * gap;
    if (disc < 0) return 2;
    const t = gap / (-B + Math.sqrt(disc));
    return t <= 1 ? t : 2;
  }

  // 한 축에서 쿠션에 닿는 시점(0~1). 닿지 않으면 2
  function wallTime(pos, move, vel, lo, hi) {
    if (pos >= hi - TOUCH && vel > TOUCH) return 0;
    if (pos <= lo + TOUCH && vel < -TOUCH) return 0;
    if (move > 0 && pos < hi - TOUCH && pos + move > hi) return (hi - pos) / move;
    if (move < 0 && pos > lo + TOUCH && pos + move < lo) return (lo - pos) / move;
    return 2;
  }

  // 물리를 dt초 진행. 충돌마다 onEvent({ type, a, b | side, impact }) 호출
  //   type "ball": a·b = 부딪힌 두 공의 번호 / type "cushion": a = 공 번호, side = 쿠션 이름
  // 충돌 시점을 정확히 계산해 처리하므로 빠른 공도 뚫거나 비껴가지 않는다
  function physicsStep(balls, dt, onEvent) {
    const { left, right, top, bottom } = CONST.bounds;
    const n = balls.length;
    const moves = balls.map(() => [0, 0]);
    let remain = dt;

    for (let guard = 0; remain > 0; guard++) {
      const saved = balls.map(b => [b.vx, b.vy, b.wx, b.wy, b.wz]);
      balls.forEach((b, i) => evolve(b, remain, moves[i]));
      const after = balls.map(b => [b.vx, b.vy, b.wx, b.wy, b.wz]);
      balls.forEach((b, i) => { [b.vx, b.vy, b.wx, b.wy, b.wz] = saved[i]; });

      let first = 2, hit = null;
      if (guard < MAX_EVENTS) {
        for (let i = 0; i < n; i++) {
          const b = balls[i], m = moves[i], R = b.radius;
          const tx = wallTime(b.x, m[0], b.vx, left + R, right - R);
          if (tx < first) { first = tx; hit = { a: i, side: (tx === 0 ? b.vx : m[0]) > 0 ? "right" : "left" }; }
          const ty = wallTime(b.y, m[1], b.vy, top + R, bottom - R);
          if (ty < first) { first = ty; hit = { a: i, side: (ty === 0 ? b.vy : m[1]) > 0 ? "bottom" : "top" }; }
          for (let j = i + 1; j < n; j++) {
            const t = ballTime(b, balls[j], m, moves[j]);
            if (t < first) { first = t; hit = { a: i, b: j }; }
          }
        }
      }

      const part = hit ? first : 1;
      balls.forEach((b, i) => {
        const R = b.radius;
        b.x = Math.min(right - R, Math.max(left + R, b.x + moves[i][0] * part));
        b.y = Math.min(bottom - R, Math.max(top + R, b.y + moves[i][1] * part));
        if (!hit) [b.vx, b.vy, b.wx, b.wy, b.wz] = after[i];
        else if (part > 0) evolve(b, remain * part, moves[i]);
      });
      if (!hit) break;
      remain *= 1 - part;

      const a = balls[hit.a];
      let impact;
      if (hit.side === undefined) impact = hitBalls(a, balls[hit.b]);
      else {
        const mx = hit.side === "right" ? 1 : hit.side === "left" ? -1 : 0;
        const my = hit.side === "bottom" ? 1 : hit.side === "top" ? -1 : 0;
        impact = hitCushion(a, mx, my);
      }
      if (onEvent) {
        onEvent(hit.side === undefined
          ? { type: "ball", a: hit.a, b: hit.b, impact }
          : { type: "cushion", a: hit.a, side: hit.side, impact });
      }
    }
  }

  // 수구가 직접 맞힌 공이면 그 번호, 아니면 -1
  function cueHit(ev, cueIndex) {
    if (ev.type !== "ball") return -1;
    return ev.a === cueIndex ? ev.b : ev.b === cueIndex ? ev.a : -1;
  }

  // 샷 하나를 멈출 때까지 계산.
  // hits = 수구가 맞힌 공 번호, events = 시간순 충돌 기록 (3쿠션·미션 판정용)
  function simulateShot(balls, cueIndex, p) {
    strike(balls[cueIndex], p);
    const hits = new Set(), events = [];
    const MAX_STEPS = 120 * 60; // 안전장치: 60초 분량
    let steps = 0;
    const onEvent = ev => {
      ev.t = steps * CONST.PSTEP;
      events.push(ev);
      const other = cueHit(ev, cueIndex);
      if (other >= 0) hits.add(other);
    };
    while (!allStopped(balls) && steps < MAX_STEPS) {
      physicsStep(balls, CONST.PSTEP, onEvent);
      steps++;
    }
    return { hits, events, steps };
  }

  return { BALL_R, CONST, makeBall, initialBalls, strike, physicsStep, cueHit, allStopped, simulateShot };
})();

if (typeof module !== "undefined") module.exports = Physics;
