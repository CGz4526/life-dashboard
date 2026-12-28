/**
 * Aura Sanctuary — 自包含 React Bits 组件与着色器引擎 (Zero Dependencies)
 *
 * 对应 reactbits.dev 选型实现：
 *  - Backgrounds : Aurora (WebGL GLSL Shader), DotGrid (Interactive Canvas)
 *  - Text        : BlurText, ShinyText (CSS), GradientText (CSS), CountUp
 *  - Components  : GlassSurface, MagicBento, SpotlightCard, TiltedCard + GlareHover,
 *                  StarBorder, AnimatedList, Dock, PillNav, ClickSpark
 */
(function (global) {
  'use strict';

  const prefersReducedMotion = () =>
    Boolean(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // =========================================================================
  // 1. Aurora (WebGL GLSL 极光背景着色器 — 呼应方案 B 极光同心圆环配色)
  // =========================================================================
  function initAurora(canvas) {
    if (!canvas) return { destroy() {}, setActive() {} };
    let gl = null;
    try {
      gl = canvas.getContext('webgl', { alpha: true, antialias: false, powerPreference: 'low-power' });
    } catch (_) {
      gl = null;
    }
    if (!gl) return { destroy() {}, setActive() {} };

    const vsSource = `
      attribute vec2 a_pos;
      varying vec2 v_uv;
      void main() {
        v_uv = a_pos * 0.5 + 0.5;
        gl_Position = vec4(a_pos, 0.0, 1.0);
      }
    `;

    // 柔和极光流体着色器：翡翠青 (#10B981) × 天青蓝 (#0EA5E9) × 暖珊瑚金 (#F59E0B)
    const fsSource = `
      precision mediump float;
      varying vec2 v_uv;
      uniform float u_time;
      uniform vec2 u_res;
      uniform vec2 u_mouse;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
        for (int i = 0; i < 4; i++) {
          v += a * noise(p);
          p = rot * p * 2.02;
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec2 uv = v_uv;
        float aspect = u_res.x / max(u_res.y, 1.0);
        vec2 p = vec2((uv.x - 0.5) * aspect, uv.y);

        vec2 mOffset = (u_mouse - 0.5) * 0.14;
        float t = u_time * 0.16;

        float n1 = fbm(vec2(p.x * 1.45 + t + mOffset.x, p.y * 1.8 - t * 0.6));
        float n2 = fbm(vec2(p.x * 2.10 - t * 0.8, p.y * 2.3 + n1 * 0.65 + mOffset.y));

        // 顶部垂落的极光帷幕包络
        float curtain1 = smoothstep(0.18, 0.92, uv.y + n1 * 0.34 - 0.14);
        float band1 = exp(-pow((uv.y - (0.78 - n1 * 0.28 + mOffset.y * 0.3)) * 3.6, 2.0));
        float band2 = exp(-pow((uv.y - (0.68 - n2 * 0.24 - mOffset.x * 0.2)) * 4.2, 2.0));
        float cornerWarm = exp(-length(vec2(p.x - 0.42, uv.y - 0.82)) * 2.4) * (0.5 + 0.5 * n2);

        vec3 emerald = vec3(0.08, 0.74, 0.54);
        vec3 cyanSky = vec3(0.11, 0.62, 0.95);
        vec3 indigo  = vec3(0.32, 0.24, 0.78);
        vec3 amber   = vec3(0.96, 0.56, 0.22);

        vec3 col = vec3(0.0);
        col += emerald * band1 * (0.42 + 0.35 * n2);
        col += cyanSky * band2 * (0.40 + 0.30 * n1);
        col += indigo  * curtain1 * 0.20 * n2;
        col += amber   * cornerWarm * 0.24;

        float alpha = clamp((band1 * 0.42 + band2 * 0.38 + cornerWarm * 0.22), 0.0, 0.72);
        gl_FragColor = vec4(col, alpha);
      }
    `;

    function compile(type, src) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    }

    const vs = compile(gl.VERTEX_SHADER, vsSource);
    const fs = compile(gl.FRAGMENT_SHADER, fsSource);
    if (!vs || !fs) return { destroy() {}, setActive() {} };

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return { destroy() {}, setActive() {} };

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const aPos = gl.getAttribLocation(prog, 'a_pos');
    const uTime = gl.getUniformLocation(prog, 'u_time');
    const uRes = gl.getUniformLocation(prog, 'u_res');
    const uMouse = gl.getUniformLocation(prog, 'u_mouse');

    let rafId = 0;
    let active = true;
    let startTs = performance.now();
    let targetX = 0.5;
    let targetY = 0.5;
    let curX = 0.5;
    let curY = 0.5;

    function resize() {
      // 限制渲染分辨率 <= 1.25x，确保 2C4G / 移动端极致省电顺滑
      const dpr = Math.min(global.devicePixelRatio || 1, 1.25);
      const w = Math.max(1, Math.floor(global.innerWidth * dpr * 0.65));
      const h = Math.max(1, Math.floor(global.innerHeight * dpr * 0.65));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
    }

    function onPointerMove(e) {
      targetX = e.clientX / Math.max(1, global.innerWidth);
      targetY = 1.0 - e.clientY / Math.max(1, global.innerHeight);
    }

    function render(now) {
      if (!active || document.hidden || prefersReducedMotion()) {
        rafId = 0;
        return;
      }
      curX += (targetX - curX) * 0.04;
      curY += (targetY - curY) * 0.04;

      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

      gl.uniform1f(uTime, (now - startTs) * 0.001);
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform2f(uMouse, curX, curY);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      rafId = global.requestAnimationFrame(render);
    }

    function startLoop() {
      if (!rafId && active && !document.hidden && !prefersReducedMotion()) {
        resize();
        // 先画一帧静态或动态帧
        rafId = global.requestAnimationFrame(render);
      } else if (prefersReducedMotion() && active) {
        resize();
        gl.useProgram(prog);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
        gl.uniform1f(uTime, 12.0);
        gl.uniform2f(uRes, canvas.width, canvas.height);
        gl.uniform2f(uMouse, 0.5, 0.5);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    }

    function onVisibility() {
      if (document.hidden) {
        if (rafId) {
          global.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        startLoop();
      }
    }

    resize();
    global.addEventListener('resize', resize, { passive: true });
    global.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    startLoop();

    return {
      setActive(flag) {
        active = Boolean(flag);
        canvas.style.opacity = active ? '1' : '0';
        if (active) startLoop();
        else if (rafId) {
          global.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      },
      destroy() {
        if (rafId) global.cancelAnimationFrame(rafId);
        global.removeEventListener('resize', resize);
        global.removeEventListener('pointermove', onPointerMove);
        document.removeEventListener('visibilitychange', onVisibility);
      },
    };
  }

  // =========================================================================
  // 2. DotGrid (浅色模式交互微点阵背景 — React Bits DotGrid)
  // =========================================================================
  function initDotGrid(canvas) {
    if (!canvas) return { setActive() {} };
    const ctx = canvas.getContext('2d');
    if (!ctx) return { setActive() {} };

    let active = false;
    let rafId = 0;
    let mx = -9999;
    let my = -9999;
    const spacing = 28;

    function resize() {
      const dpr = Math.min(global.devicePixelRatio || 1, 1.5);
      canvas.width = Math.floor(global.innerWidth * dpr);
      canvas.height = Math.floor(global.innerHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawOnce();
    }

    function drawOnce() {
      if (!active) return;
      const w = global.innerWidth;
      const h = global.innerHeight;
      ctx.clearRect(0, 0, w, h);

      const radius = 140;
      for (let x = 18; x < w; x += spacing) {
        for (let y = 18; y < h; y += spacing) {
          const dx = x - mx;
          const dy = y - my;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < radius) {
            const k = 1 - dist / radius;
            const r = 1.25 + k * 1.9;
            ctx.fillStyle = `rgba(14, 165, 233, ${0.14 + k * 0.42})`;
            ctx.beginPath();
            ctx.arc(x + (dx / Math.max(dist, 1)) * k * 3.5, y + (dy / Math.max(dist, 1)) * k * 3.5, r, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.fillStyle = 'rgba(15, 23, 42, 0.085)';
            ctx.beginPath();
            ctx.arc(x, y, 1.15, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }

    function onMove(e) {
      if (!active || prefersReducedMotion()) return;
      mx = e.clientX;
      my = e.clientY;
      if (!rafId) {
        rafId = global.requestAnimationFrame(() => {
          rafId = 0;
          drawOnce();
        });
      }
    }

    global.addEventListener('resize', resize, { passive: true });
    global.addEventListener('pointermove', onMove, { passive: true });

    return {
      setActive(flag) {
        active = Boolean(flag);
        canvas.style.opacity = active ? '1' : '0';
        if (active) resize();
      },
    };
  }

  // =========================================================================
  // 3. BlurText (失焦聚焦分段入场标题 — React Bits BlurText)
  // =========================================================================
  function blurText(el, text, options = {}) {
    if (!el) return;
    const str = String(text || '');
    if (el.dataset.lastBlurText === str) return;
    el.dataset.lastBlurText = str;

    if (prefersReducedMotion()) {
      el.textContent = str;
      return;
    }

    const segments = options.by === 'words'
      ? str.split(/(\s+|·|，)/).filter(Boolean)
      : Array.from(str);
    const stepDelay = options.delay || (options.by === 'words' ? 65 : 26);

    el.innerHTML = '';
    segments.forEach((seg, idx) => {
      const span = document.createElement('span');
      span.className = 'rb-blur-unit';
      span.textContent = seg;
      span.style.animationDelay = `${idx * stepDelay}ms`;
      el.appendChild(span);
    });
  }

  // =========================================================================
  // 4. CountUp (等宽数字平滑滚动计数 — React Bits CountUp)
  // =========================================================================
  const countTimers = new WeakMap();

  function countUp(el, targetValue, options = {}) {
    if (!el) return;
    const end = Number(targetValue) || 0;
    const decimals = Number.isFinite(options.decimals) ? options.decimals : (Number.isInteger(end) ? 0 : 1);
    const prefix = options.prefix || '';
    const suffix = options.suffix || '';
    const duration = prefersReducedMotion() ? 0 : (options.duration || 820);

    const prevEnd = Number(el.dataset.rbTarget);
    if (prevEnd === end && el.textContent) return;
    const start = Number.isFinite(prevEnd) ? prevEnd : 0;
    el.dataset.rbTarget = String(end);

    const prevRaf = countTimers.get(el);
    if (prevRaf) global.cancelAnimationFrame(prevRaf);

    const formatVal = (v) => {
      const fixed = decimals > 0
        ? v.toLocaleString('zh-CN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
        : Math.round(v).toLocaleString('zh-CN');
      return `${prefix}${fixed}${suffix}`;
    };

    if (duration <= 0) {
      el.textContent = formatVal(end);
      return;
    }

    const t0 = performance.now();
    function tick(now) {
      const p = Math.min(1, (now - t0) / duration);
      // Quartic ease-out
      const eased = 1 - Math.pow(1 - p, 4);
      const val = start + (end - start) * eased;
      el.textContent = formatVal(val);
      if (p < 1) {
        countTimers.set(el, global.requestAnimationFrame(tick));
      } else {
        el.textContent = formatVal(end);
        countTimers.delete(el);
      }
    }
    countTimers.set(el, global.requestAnimationFrame(tick));
  }

  // =========================================================================
  // 5. MagicBento + SpotlightCard (边缘跨卡流光 + 鼠标聚光灯 + 点击波纹)
  // =========================================================================
  function initMagicBento(container) {
    const root = container || document;
    root.addEventListener(
      'pointermove',
      (e) => {
        if (prefersReducedMotion()) return;
        const cards = root.querySelectorAll('.rb-bento-card');
        for (const card of cards) {
          const rect = card.getBoundingClientRect();
          const x = e.clientX - rect.left;
          const y = e.clientY - rect.top;
          card.style.setProperty('--mx', `${x}px`);
          card.style.setProperty('--my', `${y}px`);
        }
      },
      { passive: true }
    );
  }

  // =========================================================================
  // 6. TiltedCard + GlareHover (2.5D 透视微倾 + 镜面斜扫高光)
  // =========================================================================
  function bindTiltedCards(root = document) {
    const cards = root.querySelectorAll('.rb-tilt-card');
    cards.forEach((card) => {
      if (card.dataset.tiltBound === '1') return;
      card.dataset.tiltBound = '1';

      card.addEventListener('pointermove', (e) => {
        if (prefersReducedMotion() || e.pointerType === 'touch') return;
        const rect = card.getBoundingClientRect();
        const px = (e.clientX - rect.left) / Math.max(1, rect.width);
        const py = (e.clientY - rect.top) / Math.max(1, rect.height);
        const rotY = (px - 0.5) * 11; // ±5.5deg
        const rotX = (0.5 - py) * 10; // ±5deg
        card.style.transform = `perspective(900px) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg) translateY(-3px)`;
        card.style.setProperty('--glare-x', `${(px * 100).toFixed(1)}%`);
        card.style.setProperty('--glare-y', `${(py * 100).toFixed(1)}%`);
        card.style.setProperty('--glare-opacity', '1');
      });

      card.addEventListener('pointerleave', () => {
        card.style.transform = '';
        card.style.setProperty('--glare-opacity', '0');
      });
    });
  }

  // =========================================================================
  // 7. Dock (macOS 高斯放大悬浮玻璃坞 — React Bits Dock)
  // =========================================================================
  function initDock(dockEl) {
    if (!dockEl) return;
    const items = () => Array.from(dockEl.querySelectorAll('.rb-dock-item'));

    dockEl.addEventListener('pointermove', (e) => {
      if (prefersReducedMotion() || e.pointerType === 'touch' || global.innerWidth < 768) return;
      for (const item of items()) {
        const rect = item.getBoundingClientRect();
        const center = rect.left + rect.width / 2;
        const dist = Math.abs(e.clientX - center);
        const sigma = 76;
        const boost = Math.exp(-(dist * dist) / (2 * sigma * sigma));
        const scale = 1 + boost * 0.28;
        const lift = boost * -7;
        item.style.transform = `translateY(${lift.toFixed(1)}px) scale(${scale.toFixed(3)})`;
      }
    });

    dockEl.addEventListener('pointerleave', () => {
      for (const item of items()) {
        item.style.transform = '';
      }
    });
  }

  // =========================================================================
  // 8. PillNav (丝滑弹簧药丸滑动指示器 — React Bits PillNav)
  // =========================================================================
  function syncPillNav(navEl) {
    if (!navEl) return;
    const indicator = navEl.querySelector('.rb-pill-indicator');
    const activeBtn = navEl.querySelector('.rb-pill-btn.active');
    if (!indicator || !activeBtn) return;
    indicator.style.width = `${activeBtn.offsetWidth}px`;
    indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
  }

  // =========================================================================
  // 9. ClickSpark (点击放射微火花 — React Bits ClickSpark)
  // =========================================================================
  function initClickSpark() {
    const canvas = document.createElement('canvas');
    canvas.className = 'rb-clickspark-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const sparks = [];
    let rafId = 0;

    function resize() {
      const dpr = Math.min(global.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(global.innerWidth * dpr);
      canvas.height = Math.floor(global.innerHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize();
    global.addEventListener('resize', resize, { passive: true });

    function loop(now) {
      ctx.clearRect(0, 0, global.innerWidth, global.innerHeight);
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        const p = (now - s.t0) / s.dur;
        if (p >= 1) {
          sparks.splice(i, 1);
          continue;
        }
        const eased = p * (2 - p);
        const r1 = eased * 22;
        const r2 = r1 + (1 - eased) * 10;
        ctx.strokeStyle = `rgba(${s.rgb}, ${(1 - p).toFixed(3)})`;
        ctx.lineWidth = 1.75;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(s.x + Math.cos(s.angle) * r1, s.y + Math.sin(s.angle) * r1);
        ctx.lineTo(s.x + Math.cos(s.angle) * r2, s.y + Math.sin(s.angle) * r2);
        ctx.stroke();
      }
      if (sparks.length > 0) {
        rafId = global.requestAnimationFrame(loop);
      } else {
        rafId = 0;
      }
    }

    document.addEventListener('pointerdown', (e) => {
      if (prefersReducedMotion()) return;
      const interactive = e.target.closest('button, a, .rb-spark-target');
      if (!interactive) return;
      const isLight = document.documentElement.classList.contains('light');
      const rgb = isLight ? '14, 165, 233' : '94, 234, 212';
      const now = performance.now();
      for (let k = 0; k < 8; k++) {
        sparks.push({
          x: e.clientX,
          y: e.clientY,
          angle: (Math.PI * 2 * k) / 8 + (Math.random() - 0.5) * 0.2,
          t0: now,
          dur: 380,
          rgb,
        });
      }
      if (!rafId) rafId = global.requestAnimationFrame(loop);
    });
  }

  global.ReactBits = {
    initAurora,
    initDotGrid,
    blurText,
    countUp,
    initMagicBento,
    bindTiltedCards,
    initDock,
    syncPillNav,
    initClickSpark,
  };
})(window);
