// ============================================================================
// effects.js — Apple Messages Audio Chimes + 60fps Full-Screen Canvas Effects
// ============================================================================

(function (global) {
  'use strict';

  class AppleSoundEngine {
    constructor() {
      this.ctx = null;
      this.enabled = true;
    }

    ensureCtx() {
      if (!this.enabled) return null;
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!this.ctx) this.ctx = new AudioCtx();
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    playSend() {
      const ctx = this.ensureCtx();
      if (!ctx) return;
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(520, t);
      osc.frequency.exponentialRampToValueAtTime(1120, t + 0.11);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.09, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.15);
    }

    playReceive() {
      const ctx = this.ensureCtx();
      if (!ctx) return;
      const t = ctx.currentTime;
      const notes = [880, 1174.66]; // crisp two-note chime
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        const start = t + idx * 0.085;
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(0.11, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.22);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.24);
      });
    }

    playTapback() {
      const ctx = this.ensureCtx();
      if (!ctx) return;
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, t);
      osc.frequency.exponentialRampToValueAtTime(980, t + 0.06);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.07, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.09);
    }

    playImpact() {
      const ctx = this.ensureCtx();
      if (!ctx) return;
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(160, t);
      osc.frequency.exponentialRampToValueAtTime(48, t + 0.18);
      gain.gain.setValueAtTime(0.18, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.21);
    }
  }

  // ---- Full-Screen Effects Engine (Balloons, Confetti, Fireworks, Lasers, Love, Celebration, Spotlight, Echo) ----
  class ScreenEffectsPlayer {
    constructor(canvasEl, echoOverlayEl) {
      this.canvas = canvasEl;
      this.ctx = canvasEl ? canvasEl.getContext('2d') : null;
      this.echoEl = echoOverlayEl;
      this.rafId = null;
      this.particles = [];
      this.mode = '';
      this.endTime = 0;
    }

    stop() {
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      this.particles = [];
      this.mode = '';
      if (this.canvas && this.ctx) {
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.canvas.classList.remove('active');
      }
      if (this.echoEl) {
        this.echoEl.innerHTML = '';
        this.echoEl.classList.remove('active', 'spotlight-mode');
      }
    }

    play(effectName, sampleText = 'iMessage') {
      if (!effectName) return;
      this.stop();

      if (effectName === 'echo') {
        this.playEcho(sampleText);
        return;
      }
      if (effectName === 'spotlight') {
        this.playSpotlight();
        return;
      }

      if (!this.canvas || !this.ctx) return;
      this.resize();
      this.canvas.classList.add('active');
      this.mode = effectName;
      const now = performance.now();
      this.endTime = now + (effectName === 'lasers' ? 3200 : 3800);

      const W = this.canvas.width;
      const H = this.canvas.height;
      const colors = ['#007AFF', '#34C759', '#FF2D55', '#FF9500', '#AF52DE', '#5AC8FA', '#FFCC00'];

      if (effectName === 'confetti') {
        for (let i = 0; i < 160; i++) {
          this.particles.push({
            x: Math.random() * W,
            y: -Math.random() * H * 0.7,
            vx: (Math.random() - 0.5) * 4,
            vy: 2.5 + Math.random() * 4.5,
            size: 6 + Math.random() * 8,
            rot: Math.random() * Math.PI * 2,
            vrot: (Math.random() - 0.5) * 0.2,
            color: colors[i % colors.length],
            wobble: Math.random() * 10
          });
        }
      } else if (effectName === 'balloons') {
        for (let i = 0; i < 24; i++) {
          this.particles.push({
            x: W * 0.08 + Math.random() * W * 0.84,
            y: H + 80 + Math.random() * 420,
            vx: (Math.random() - 0.5) * 0.9,
            vy: -(2.4 + Math.random() * 2.3),
            r: 26 + Math.random() * 22,
            sway: Math.random() * Math.PI * 2,
            color: colors[i % colors.length]
          });
        }
      } else if (effectName === 'love') {
        for (let i = 0; i < 28; i++) {
          this.particles.push({
            x: W * 0.1 + Math.random() * W * 0.8,
            y: H + 60 + Math.random() * 280,
            vy: -(2.5 + Math.random() * 3),
            vx: (Math.random() - 0.5) * 1.4,
            size: i === 0 ? 78 : 16 + Math.random() * 26,
            alpha: 1,
            color: i % 3 === 0 ? '#FF2D55' : i % 3 === 1 ? '#FF6B8B' : '#FF3B30'
          });
        }
      } else if (effectName === 'fireworks') {
        const bursts = [
          { bx: W * 0.28, by: H * 0.34, delay: 0 },
          { bx: W * 0.68, by: H * 0.28, delay: 320 },
          { bx: W * 0.48, by: H * 0.46, delay: 700 },
          { bx: W * 0.32, by: H * 0.54, delay: 1150 },
          { bx: W * 0.72, by: H * 0.48, delay: 1450 }
        ];
        bursts.forEach((b, idx) => {
          const col = colors[(idx * 2) % colors.length];
          for (let p = 0; p < 55; p++) {
            const ang = (Math.PI * 2 * p) / 55 + Math.random() * 0.1;
            const spd = 2 + Math.random() * 6.5;
            this.particles.push({
              x: b.bx,
              y: b.by,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd,
              life: 1,
              startAt: now + b.delay,
              color: p % 4 === 0 ? '#FFFFFF' : col
            });
          }
        });
      } else if (effectName === 'celebration') {
        for (let i = 0; i < 140; i++) {
          const ang = -Math.PI / 2 + (Math.random() - 0.5) * 1.4;
          const spd = 6 + Math.random() * 11;
          this.particles.push({
            x: i % 2 === 0 ? W * 0.15 : W * 0.85,
            y: H + 10,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd,
            size: 3 + Math.random() * 5,
            color: i % 3 === 0 ? '#FFD60A' : i % 3 === 1 ? '#FF9F0A' : '#FFFFFF',
            alpha: 1
          });
        }
      } else if (effectName === 'lasers') {
        for (let i = 0; i < 12; i++) {
          this.particles.push({
            originX: W * (0.1 + 0.08 * i),
            phase: i * 0.6,
            color: i % 3 === 0 ? '#00F5FF' : i % 3 === 1 ? '#FF2D55' : '#BF5AF2'
          });
        }
      }

      const tick = (t) => {
        if (t > this.endTime) {
          this.stop();
          return;
        }
        this.renderFrame(t);
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }

    resize() {
      if (!this.canvas) return;
      const dpr = Math.min(global.devicePixelRatio || 1, 2);
      const rect = this.canvas.parentElement ? this.canvas.parentElement.getBoundingClientRect() : { width: global.innerWidth, height: global.innerHeight };
      this.canvas.width = Math.max(320, Math.floor(rect.width * dpr));
      this.canvas.height = Math.max(320, Math.floor(rect.height * dpr));
    }

    drawHeart(ctx, x, y, size, color, alpha) {
      ctx.save();
      ctx.translate(x, y);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      const s = size / 2;
      ctx.moveTo(0, s * 0.35);
      ctx.bezierCurveTo(-s, -s * 0.45, -s * 1.1, s * 0.45, 0, s * 1.15);
      ctx.bezierCurveTo(s * 1.1, s * 0.45, s, -s * 0.45, 0, s * 0.35);
      ctx.fill();
      ctx.restore();
    }

    renderFrame(now) {
      const ctx = this.ctx;
      const W = this.canvas.width;
      const H = this.canvas.height;
      ctx.clearRect(0, 0, W, H);

      if (this.mode === 'confetti') {
        for (const p of this.particles) {
          p.x += p.vx + Math.sin(now * 0.004 + p.wobble) * 0.9;
          p.y += p.vy;
          p.rot += p.vrot;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size * 0.55);
          ctx.restore();
        }
      } else if (this.mode === 'balloons') {
        for (const b of this.particles) {
          b.y += b.vy;
          b.x += b.vx + Math.sin(now * 0.002 + b.sway) * 0.7;
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(b.x, b.y + b.r * 1.18);
          ctx.quadraticCurveTo(b.x + 8, b.y + b.r * 1.9, b.x - 4, b.y + b.r * 2.8);
          ctx.strokeStyle = 'rgba(255,255,255,0.45)';
          ctx.lineWidth = 2;
          ctx.stroke();

          const grad = ctx.createRadialGradient(b.x - b.r * 0.3, b.y - b.r * 0.3, b.r * 0.1, b.x, b.y, b.r * 1.2);
          grad.addColorStop(0, '#FFFFFF');
          grad.addColorStop(0.25, b.color);
          grad.addColorStop(1, b.color);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.ellipse(b.x, b.y, b.r * 0.88, b.r * 1.12, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      } else if (this.mode === 'love') {
        for (const h of this.particles) {
          h.y += h.vy;
          h.x += h.vx;
          h.alpha = Math.max(0, Math.min(1, (this.endTime - now) / 1400));
          this.drawHeart(ctx, h.x, h.y, h.size, h.color, h.alpha);
        }
      } else if (this.mode === 'fireworks') {
        ctx.fillStyle = 'rgba(0,0,0,0.18)';
        ctx.fillRect(0, 0, W, H);
        for (const f of this.particles) {
          if (now < f.startAt) continue;
          f.x += f.vx;
          f.y += f.vy;
          f.vy += 0.085;
          f.vx *= 0.985;
          f.life = Math.max(0, f.life - 0.015);
          if (f.life <= 0) continue;
          ctx.save();
          ctx.globalAlpha = f.life;
          ctx.fillStyle = f.color;
          ctx.beginPath();
          ctx.arc(f.x, f.y, 3.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      } else if (this.mode === 'celebration') {
        for (const s of this.particles) {
          s.x += s.vx;
          s.y += s.vy;
          s.vy += 0.18;
          s.alpha = Math.max(0, Math.min(1, (this.endTime - now) / 1500));
          ctx.save();
          ctx.globalAlpha = s.alpha;
          ctx.fillStyle = s.color;
          ctx.shadowBlur = 10;
          ctx.shadowColor = '#FFD60A';
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      } else if (this.mode === 'lasers') {
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.fillRect(0, 0, W, H);
        for (const l of this.particles) {
          const sweep = Math.sin(now * 0.005 + l.phase) * W * 0.45 + W * 0.5;
          ctx.save();
          ctx.strokeStyle = l.color;
          ctx.lineWidth = 5;
          ctx.shadowBlur = 22;
          ctx.shadowColor = l.color;
          ctx.beginPath();
          ctx.moveTo(l.originX, 0);
          ctx.lineTo(sweep, H);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    playEcho(sampleText) {
      if (!this.echoEl) return;
      this.echoEl.classList.add('active');
      const txt = String(sampleText || 'iMessage').slice(0, 42);
      const nodes = [];
      for (let i = 0; i < 16; i++) {
        const div = document.createElement('div');
        div.className = 'echo-clone';
        div.textContent = txt;
        div.style.left = `${8 + Math.random() * 72}%`;
        div.style.top = `${10 + Math.random() * 76}%`;
        div.style.animationDelay = `${i * 75}ms`;
        div.style.transform = `scale(${0.75 + Math.random() * 0.55}) rotate(${(Math.random() - 0.5) * 18}deg)`;
        this.echoEl.appendChild(div);
        nodes.push(div);
      }
      setTimeout(() => {
        if (this.echoEl) {
          this.echoEl.innerHTML = '';
          this.echoEl.classList.remove('active');
        }
      }, 2800);
    }

    playSpotlight() {
      if (!this.echoEl) return;
      this.echoEl.classList.add('active', 'spotlight-mode');
      setTimeout(() => {
        if (this.echoEl) {
          this.echoEl.classList.remove('active', 'spotlight-mode');
        }
      }, 2500);
    }
  }

  global.AppleEffects = {
    AppleSoundEngine,
    ScreenEffectsPlayer
  };
})(window);
