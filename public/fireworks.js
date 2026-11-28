// זיקוקים פשוטים על canvas
window.Fireworks = (() => {
  let raf = null, cv, ctx, parts = [], rockets = [], last = 0;
  const colors = ['#f2bd3d', '#ff6b6b', '#3fb8af', '#ffffff', '#b388ff', '#7ee081', '#ff9f43'];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function resize() { const r = devicePixelRatio || 1; cv.width = innerWidth * r; cv.height = innerHeight * r; ctx.setTransform(r, 0, 0, r, 0, 0); }
  function launch() {
    rockets.push({ x: innerWidth * (0.15 + Math.random() * 0.7), y: innerHeight, vy: -(innerHeight / 75) - Math.random() * 4,
      target: innerHeight * (0.15 + Math.random() * 0.35), c: colors[Math.random() * colors.length | 0] });
  }
  function burst(x, y, c) {
    const n = 70 + Math.random() * 40 | 0;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = 1.5 + Math.random() * 5;
      parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 1, c: Math.random() < .3 ? '#fff' : c });
    }
  }
  function tick(t) {
    raf = requestAnimationFrame(tick);
    if (t - last > (reduce ? 1400 : 450)) { last = t; launch(); }
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0,0,0,.22)'; ctx.fillRect(0, 0, innerWidth, innerHeight);
    ctx.globalCompositeOperation = 'lighter';
    rockets = rockets.filter(r => {
      r.y += r.vy; ctx.fillStyle = r.c; ctx.fillRect(r.x - 1.5, r.y, 3, 8);
      if (r.y <= r.target) { burst(r.x, r.y, r.c); return false; } return true;
    });
    parts = parts.filter(p => {
      p.x += p.vx; p.y += p.vy; p.vy += 0.07; p.vx *= 0.985; p.vy *= 0.985; p.life -= 0.012;
      ctx.globalAlpha = Math.max(p.life, 0); ctx.fillStyle = p.c;
      ctx.beginPath(); ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2); ctx.fill();
      return p.life > 0;
    });
    ctx.globalAlpha = 1;
  }
  return {
    start(canvas) { cv = canvas; ctx = cv.getContext('2d'); resize(); addEventListener('resize', resize); if (!raf) raf = requestAnimationFrame(tick); },
    stop() { cancelAnimationFrame(raf); raf = null; parts = []; rockets = []; if (ctx) ctx.clearRect(0, 0, innerWidth, innerHeight); },
  };
})();
