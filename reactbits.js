/**
 * Aura Sanctuary — 轻量纯色版 React Bits 交互与动效模块 (iOS Safari Mobile-First)
 *
 * 包含组件：
 *  - Text        : BlurText (自然换行无溢出), ShinyText, CountUp (tabular-nums)
 *  - Components  : MagicBento + SpotlightCard, TiltedCard + GlareHover,
 *                  AnimatedList, Dock, PillNav, ClickSpark
 */
(function (global) {
  'use strict';

  const prefersReducedMotion = () =>
    Boolean(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // 1. BlurText (使用 display: inline，确保在任意窄屏 iOS Safari 上自然折行不撑破卡片)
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
    const stepDelay = options.delay || 55;

    el.innerHTML = '';
    segments.forEach((seg, idx) => {
      const span = document.createElement('span');
      span.className = 'rb-blur-unit';
      span.textContent = seg;
      span.style.animationDelay = `${idx * stepDelay}ms`;
      el.appendChild(span);
    });
  }

  // 2. CountUp (平滑四次方缓出滚动计数)
  const countTimers = new WeakMap();

  function countUp(el, targetValue, options = {}) {
    if (!el) return;
    const end = Number(targetValue) || 0;
    const decimals = Number.isFinite(options.decimals)
      ? options.decimals
      : Number.isInteger(end)
        ? 0
        : 1;
    const prefix = options.prefix || '';
    const suffix = options.suffix || '';
    const duration = prefersReducedMotion() ? 0 : options.duration || 760;

    const prevEnd = Number(el.dataset.rbTarget);
    if (prevEnd === end && el.textContent) return;
    const start = Number.isFinite(prevEnd) ? prevEnd : 0;
    el.dataset.rbTarget = String(end);

    const prevRaf = countTimers.get(el);
    if (prevRaf) global.cancelAnimationFrame(prevRaf);

    const formatVal = (v) => {
      const fixed =
        decimals > 0
          ? v.toLocaleString('zh-CN', {
              minimumFractionDigits: decimals,
              maximumFractionDigits: decimals,
            })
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

  // 3. MagicBento + SpotlightCard (仅桌面鼠标悬停激活，触屏零干扰)
  function initMagicBento(container) {
    const root = container || document;
    root.addEventListener(
      'pointermove',
      (e) => {
        if (prefersReducedMotion() || e.pointerType === 'touch') return;
        const cards = root.querySelectorAll('.rb-bento-card');
        for (const card of cards) {
          const rect = card.getBoundingClientRect();
          card.style.setProperty('--mx', `${e.clientX - rect.left}px`);
          card.style.setProperty('--my', `${e.clientY - rect.top}px`);
        }
      },
      { passive: true }
    );
  }

  // 4. TiltedCard + GlareHover (仅桌面鼠标透视微倾)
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
        const rotY = (px - 0.5) * 9;
        const rotX = (0.5 - py) * 8;
        card.style.transform = `perspective(900px) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg) translateY(-2px)`;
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

  // 5. Dock (桌面端 macOS 高斯放大，手机端自动退化为原生 6 栏 TabBar)
  function initDock(dockEl) {
    if (!dockEl) return;
    const items = () => Array.from(dockEl.querySelectorAll('.rb-dock-item'));

    dockEl.addEventListener('pointermove', (e) => {
      if (prefersReducedMotion() || e.pointerType === 'touch' || global.innerWidth <= 720) return;
      for (const item of items()) {
        const rect = item.getBoundingClientRect();
        const center = rect.left + rect.width / 2;
        const dist = Math.abs(e.clientX - center);
        const sigma = 72;
        const boost = Math.exp(-(dist * dist) / (2 * sigma * sigma));
        const scale = 1 + boost * 0.22;
        const lift = boost * -5;
        item.style.transform = `translateY(${lift.toFixed(1)}px) scale(${scale.toFixed(3)})`;
      }
    });

    dockEl.addEventListener('pointerleave', () => {
      for (const item of items()) {
        item.style.transform = '';
      }
    });
  }

  // 6. PillNav (丝滑药丸滑动指示器)
  function syncPillNav(navEl) {
    if (!navEl || navEl.classList.contains('hidden')) return;
    const indicator = navEl.querySelector('.rb-pill-indicator');
    const activeBtn = navEl.querySelector('.rb-pill-btn.active');
    if (!indicator || !activeBtn) return;
    indicator.style.width = `${activeBtn.offsetWidth}px`;
    indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
  }

  // 7. ClickSpark (克制的点击微火花反馈)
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
        const r1 = eased * 18;
        const r2 = r1 + (1 - eased) * 8;
        ctx.strokeStyle = `rgba(${s.rgb}, ${((1 - p) * 0.75).toFixed(3)})`;
        ctx.lineWidth = 1.6;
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
      const interactive = e.target.closest('button, a, .clickable');
      if (!interactive) return;
      const isLight = document.documentElement.classList.contains('light');
      const rgb = isLight ? '37, 99, 235' : '52, 211, 153';
      const now = performance.now();
      for (let k = 0; k < 8; k++) {
        sparks.push({
          x: e.clientX,
          y: e.clientY,
          angle: (Math.PI * 2 * k) / 8,
          t0: now,
          dur: 320,
          rgb,
        });
      }
      if (!rafId) rafId = global.requestAnimationFrame(loop);
    });
  }

  global.ReactBits = {
    blurText,
    countUp,
    initMagicBento,
    bindTiltedCards,
    initDock,
    syncPillNav,
    initClickSpark,
  };
})(window);
