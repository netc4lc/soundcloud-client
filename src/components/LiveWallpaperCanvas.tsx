import React, { useEffect, useRef } from 'react';

interface LiveWallpaperCanvasProps {
  presetUrl: string;
  blur?: number;
  className?: string;
  preview?: boolean;
  animate?: boolean;
}

type PresetId =
  | 'aurora-horizon'
  | 'cyber-rain'
  | 'neon-grid'
  | 'obsidian-waves'
  | 'cosmic-warp'
  | 'lofi-bokeh';

function parsePresetId(url: string): PresetId {
  const id = url.replace(/^live-preset:\/\//i, '').trim().toLowerCase();
  if (
    id === 'aurora-horizon' ||
    id === 'cyber-rain' ||
    id === 'neon-grid' ||
    id === 'obsidian-waves' ||
    id === 'cosmic-warp' ||
    id === 'lofi-bokeh'
  ) {
    return id;
  }
  return 'aurora-horizon';
}

export const LiveWallpaperCanvas: React.FC<LiveWallpaperCanvasProps> = ({
  presetUrl,
  blur = 0,
  className = 'w-full h-full',
  preview = false,
  animate = true,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const preset = parsePresetId(presetUrl);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let width = 0;
    let height = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = preview ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
      width = Math.max(120, Math.floor(rect.width * dpr));
      height = Math.max(80, Math.floor(rect.height * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
    };

    resize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);

    const stars = Array.from({ length: preview ? 36 : 95 }, (_, i) => ({
      x: ((i * 73) % 100) / 100,
      y: ((i * 37) % 100) / 100,
      z: 0.2 + ((i * 19) % 100) / 100,
      size: 0.7 + ((i * 11) % 10) / 5,
    }));

    const drops = Array.from({ length: preview ? 24 : 70 }, (_, i) => ({
      x: ((i * 53) % 100) / 100,
      y: ((i * 29) % 100) / 100,
      len: 0.04 + ((i * 17) % 10) * 0.012,
      speed: 0.25 + ((i * 23) % 10) * 0.045,
      hue: i % 3 === 0 ? '#22d3ee' : i % 3 === 1 ? '#f43f5e' : '#a855f7',
    }));

    const orbs = Array.from({ length: preview ? 12 : 24 }, (_, i) => ({
      x: ((i * 61) % 100) / 100,
      y: ((i * 43) % 100) / 100,
      r: 0.03 + ((i * 13) % 10) * 0.008,
      speed: 0.04 + ((i * 7) % 10) * 0.008,
      phase: i * 1.1,
      color: i % 3 === 0 ? 'rgba(255, 119, 51, 0.35)' : i % 3 === 1 ? 'rgba(139, 92, 246, 0.32)' : 'rgba(56, 189, 248, 0.28)',
    }));

    const start = performance.now();

    const draw = (now: number) => {
      const t = reducedMotion ? 2.5 : (now - start) / 1000;
      ctx.clearRect(0, 0, width, height);

      if (preset === 'aurora-horizon') {
        const bg = ctx.createLinearGradient(0, 0, 0, height);
        bg.addColorStop(0, '#090910');
        bg.addColorStop(0.55, '#120f24');
        bg.addColorStop(1, '#07070c');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, width, height);

        for (let band = 0; band < 4; band++) {
          ctx.beginPath();
          const baseY = height * (0.34 + band * 0.11);
          ctx.moveTo(0, height);
          for (let x = 0; x <= width; x += Math.max(12, Math.floor(width / 28))) {
            const wave =
              Math.sin(x * 0.0045 + t * (0.45 + band * 0.12) + band) * height * 0.075 +
              Math.cos(x * 0.009 - t * 0.35 + band * 2) * height * 0.035;
            ctx.lineTo(x, baseY + wave);
          }
          ctx.lineTo(width, height);
          ctx.closePath();
          const g = ctx.createLinearGradient(0, baseY - height * 0.14, 0, height);
          const hues = ['rgba(255, 85, 0, 0.24)', 'rgba(168, 85, 247, 0.22)', 'rgba(14, 165, 233, 0.18)', 'rgba(16, 185, 129, 0.16)'];
          g.addColorStop(0, hues[band]);
          g.addColorStop(0.45, 'rgba(15, 15, 24, 0.06)');
          g.addColorStop(1, 'rgba(8, 8, 12, 0.92)');
          ctx.fillStyle = g;
          ctx.fill();
        }
      } else if (preset === 'cyber-rain') {
        const bg = ctx.createLinearGradient(0, 0, 0, height);
        bg.addColorStop(0, '#08070f');
        bg.addColorStop(0.5, '#130b20');
        bg.addColorStop(1, '#060812');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, width, height);

        const glow = ctx.createRadialGradient(width * 0.5, height * 0.85, 10, width * 0.5, height * 0.85, width * 0.65);
        glow.addColorStop(0, 'rgba(244, 63, 94, 0.22)');
        glow.addColorStop(0.5, 'rgba(34, 211, 238, 0.12)');
        glow.addColorStop(1, 'transparent');
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, width, height);

        ctx.lineCap = 'round';
        for (const d of drops) {
          const yPos = ((d.y + t * d.speed) % 1.2) - 0.1;
          const x = d.x * width;
          const y1 = yPos * height;
          const y2 = (yPos + d.len) * height;
          const grad = ctx.createLinearGradient(x, y1, x, y2);
          grad.addColorStop(0, 'transparent');
          grad.addColorStop(1, d.hue);
          ctx.strokeStyle = grad;
          ctx.lineWidth = preview ? 1.5 : 2;
          ctx.beginPath();
          ctx.moveTo(x, y1);
          ctx.lineTo(x, y2);
          ctx.stroke();
        }
      } else if (preset === 'neon-grid') {
        const bg = ctx.createLinearGradient(0, 0, 0, height);
        bg.addColorStop(0, '#090612');
        bg.addColorStop(0.48, '#230c33');
        bg.addColorStop(0.52, '#0d0718');
        bg.addColorStop(1, '#06050c');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, width, height);

        const horizon = height * 0.48;
        const sunR = Math.min(width, height) * 0.18;
        const sunGrad = ctx.createLinearGradient(0, horizon - sunR, 0, horizon);
        sunGrad.addColorStop(0, '#ff8a00');
        sunGrad.addColorStop(1, '#f43f5e');
        ctx.fillStyle = sunGrad;
        ctx.beginPath();
        ctx.arc(width * 0.5, horizon, sunR, Math.PI, 0);
        ctx.fill();

        ctx.strokeStyle = 'rgba(236, 72, 153, 0.38)';
        ctx.lineWidth = 1;
        for (let i = -8; i <= 8; i++) {
          ctx.beginPath();
          ctx.moveTo(width * 0.5 + i * (width * 0.025), horizon);
          ctx.lineTo(width * 0.5 + i * (width * 0.16), height);
          ctx.stroke();
        }
        const rows = 10;
        for (let r = 0; r < rows; r++) {
          const p = ((r / rows) + (t * 0.25) % (1 / rows));
          const y = horizon + Math.pow(p, 1.9) * (height - horizon);
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(width, y);
          ctx.stroke();
        }
      } else if (preset === 'obsidian-waves') {
        ctx.fillStyle = '#0a0a0e';
        ctx.fillRect(0, 0, width, height);
        for (let layer = 0; layer < 5; layer++) {
          ctx.beginPath();
          const y0 = height * (0.28 + layer * 0.14);
          ctx.moveTo(0, height);
          for (let x = 0; x <= width; x += Math.max(14, Math.floor(width / 26))) {
            const offset =
              Math.sin(x * 0.004 + t * 0.32 + layer * 0.9) * height * 0.06 +
              Math.cos(x * 0.007 - t * 0.22 + layer) * height * 0.025;
            ctx.lineTo(x, y0 + offset);
          }
          ctx.lineTo(width, height);
          ctx.closePath();
          const shade = 14 + layer * 6;
          ctx.fillStyle = `rgb(${shade}, ${shade}, ${shade + 7})`;
          ctx.fill();
          ctx.strokeStyle = `rgba(255, 255, 255, ${0.03 + layer * 0.015})`;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      } else if (preset === 'cosmic-warp') {
        const bg = ctx.createRadialGradient(width * 0.5, height * 0.5, 0, width * 0.5, height * 0.5, width * 0.75);
        bg.addColorStop(0, '#16112b');
        bg.addColorStop(0.55, '#0b0a14');
        bg.addColorStop(1, '#050508');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, width, height);

        for (const s of stars) {
          const drift = ((s.z - (t * 0.14) % 1) + 1) % 1 || 0.01;
          const px = width * 0.5 + ((s.x - 0.5) / drift) * width * 0.45;
          const py = height * 0.5 + ((s.y - 0.5) / drift) * height * 0.45;
          if (px < -10 || px > width + 10 || py < -10 || py > height + 10) continue;
          const alpha = Math.min(0.95, (1 - drift) * 1.15);
          ctx.fillStyle = `rgba(226, 232, 240, ${alpha})`;
          ctx.beginPath();
          ctx.arc(px, py, s.size * (1.3 - drift), 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        const bg = ctx.createLinearGradient(0, 0, width, height);
        bg.addColorStop(0, '#0b0a12');
        bg.addColorStop(0.5, '#171122');
        bg.addColorStop(1, '#09090d');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, width, height);

        for (const orb of orbs) {
          const ox = ((orb.x + Math.sin(t * 0.25 + orb.phase) * 0.06) % 1) * width;
          const oy = ((1 - ((orb.y + t * orb.speed) % 1.2) + 0.1)) * height;
          const radius = orb.r * Math.min(width, height) * 1.4;
          const grad = ctx.createRadialGradient(ox, oy, 0, ox, oy, radius);
          grad.addColorStop(0, orb.color);
          grad.addColorStop(1, 'transparent');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(ox, oy, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (!reducedMotion && animate) {
        rafId = requestAnimationFrame(draw);
      }
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [preset, preview, animate]);

  return (
    <canvas
      ref={canvasRef}
      className={className}
      style={blur > 0 ? { filter: `blur(${blur}px)` } : undefined}
    />
  );
};
