import React, { useEffect, useRef } from 'react';
import { audioService } from '@/services/audio';
import { VisualizerMode } from '@/services/theme';

interface BackgroundVisualizerProps {
  mode: VisualizerMode;
  accentColor: string;
  isPlaying: boolean;
  artworkUrl?: string;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16) || 255,
      parseInt(clean[1] + clean[1], 16) || 85,
      parseInt(clean[2] + clean[2], 16) || 0,
    ];
  }
  if (clean.length >= 6) {
    return [
      parseInt(clean.slice(0, 2), 16) || 255,
      parseInt(clean.slice(2, 4), 16) || 85,
      parseInt(clean.slice(4, 6), 16) || 0,
    ];
  }
  return [255, 85, 0];
}

export const BackgroundVisualizer: React.FC<BackgroundVisualizerProps> = ({
  mode,
  accentColor,
  isPlaying,
  artworkUrl,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const auroraRef = useRef<HTMLDivElement>(null);
  const barsRef = useRef<Float32Array>(new Float32Array(56));
  const peaksRef = useRef<Float32Array>(new Float32Array(56));
  const peakVelRef = useRef<Float32Array>(new Float32Array(56));
  const particlesRef = useRef<Array<{ x: number; y: number; r: number; vx: number; vy: number; alpha: number }>>([]);

  useEffect(() => {
    if (mode === 'off') return;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) return;

    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const freqBuffer = new Uint8Array(64);
    const barCount = barsRef.current.length;
    let rafId = 0;
    let running = true;
    let phase = 0;

    if (particlesRef.current.length === 0) {
      particlesRef.current = Array.from({ length: 42 }, () => ({
        x: Math.random(),
        y: Math.random(),
        r: 1.5 + Math.random() * 3.5,
        vx: (Math.random() - 0.5) * 0.0004,
        vy: 0.0005 + Math.random() * 0.0014,
        alpha: 0.18 + Math.random() * 0.45,
      }));
    }

    const resize = () => {
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = window.innerWidth;
      const height = mode === 'particles'
        ? Math.max(300, window.innerHeight - 74)
        : Math.min(340, Math.round(window.innerHeight * 0.42));
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    window.addEventListener('resize', resize);

    const [r, g, b] = hexToRgb(accentColor);

    const renderFrame = () => {
      if (!running) return;

      if (document.visibilityState !== 'visible') {
        rafId = requestAnimationFrame(renderFrame);
        return;
      }

      phase += isPlaying ? 0.045 : 0.015;
      const hasLiveAudio = isPlaying && audioService.getFrequencyData(freqBuffer);

      let bassSum = 0;
      let activeEnergy = 0;
      const bars = barsRef.current;
      const peaks = peaksRef.current;
      const peakVel = peakVelRef.current;

      for (let i = 0; i < barCount; i++) {
        let target = 0;
        if (isPlaying) {
          if (hasLiveAudio) {
            // Focus on musical frequency range (bins 0..42 of 64) with gentle curve.
            const binIdx = Math.min(freqBuffer.length - 1, Math.floor((i / barCount) * 44));
            const nextBin = Math.min(freqBuffer.length - 1, binIdx + 1);
            const raw = (freqBuffer[binIdx] * 0.7 + freqBuffer[nextBin] * 0.3) / 255;
            target = Math.pow(raw, 1.15);
          } else {
            const norm = i / barCount;
            const wave1 = Math.sin(phase * 1.4 + norm * 6.5) * 0.5 + 0.5;
            const wave2 = Math.cos(phase * 2.1 - norm * 11.0) * 0.5 + 0.5;
            const bell = Math.sin(norm * Math.PI) * 0.65 + 0.35;
            target = (0.18 + wave1 * 0.38 + wave2 * 0.24) * bell;
          }
        }

        const lerpSpeed = target > bars[i] ? 0.32 : 0.12;
        bars[i] += (target - bars[i]) * lerpSpeed;
        if (bars[i] < 0.002) bars[i] = 0;

        if (bars[i] >= peaks[i]) {
          peaks[i] = bars[i];
          peakVel[i] = 0;
        } else {
          peakVel[i] += 0.0012;
          peaks[i] = Math.max(0, peaks[i] - peakVel[i]);
        }

        if (i < 10) bassSum += bars[i];
        activeEnergy += bars[i] + peaks[i];
      }

      if (auroraRef.current) {
        const bass = Math.min(1, bassSum / 7);
        auroraRef.current.style.setProperty('--sc-bass-scale', (1 + bass * 0.16).toFixed(3));
        auroraRef.current.style.setProperty('--sc-bass-opacity', (0.28 + bass * 0.34).toFixed(3));
      }

      if (canvas && ctx && mode !== 'aurora') {
        const width = canvas.clientWidth || window.innerWidth;
        const height = canvas.clientHeight || 280;
        ctx.clearRect(0, 0, width, height);

        if (mode === 'bars-aurora') {
          const gap = Math.max(3, Math.floor(width / (barCount * 3.4)));
          const barWidth = Math.max(3, (width - gap * (barCount + 1)) / barCount);
          const maxBarHeight = height * 0.72;

          for (let i = 0; i < barCount; i++) {
            const value = bars[i];
            const peak = peaks[i];
            if (value <= 0.002 && peak <= 0.002) continue;

            const x = gap + i * (barWidth + gap);
            const barH = Math.max(2, value * maxBarHeight);
            const y = height - barH;

            const grad = ctx.createLinearGradient(x, y, x, height);
            grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${0.42 + value * 0.25})`);
            grad.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, 0.18)`);
            grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0.02)`);

            ctx.fillStyle = grad;
            ctx.beginPath();
            const radius = Math.min(barWidth / 2, 4);
            ctx.roundRect(x, y, barWidth, barH, [radius, radius, 0, 0]);
            ctx.fill();

            if (peak > 0.03) {
              const peakY = Math.max(2, height - peak * maxBarHeight - 4);
              ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(0.65, peak * 0.75)})`;
              ctx.beginPath();
              ctx.roundRect(x, peakY, barWidth, 2.5, 1.5);
              ctx.fill();
            }
          }
        } else if (mode === 'mirror-bars') {
          const half = Math.floor(barCount / 2);
          const gap = Math.max(3, Math.floor(width / (barCount * 3.4)));
          const barWidth = Math.max(3, (width - gap * (barCount + 1)) / barCount);
          const maxBarHeight = height * 0.76;
          const centerX = width / 2;

          for (let i = 0; i < half; i++) {
            const value = bars[i];
            const peak = peaks[i];
            if (value <= 0.002 && peak <= 0.002) continue;
            const barH = Math.max(2, value * maxBarHeight);
            const y = height - barH;
            const offset = i * (barWidth + gap) + gap / 2;

            for (const dir of [-1, 1]) {
              const x = dir === 1 ? centerX + offset : centerX - offset - barWidth;
              const grad = ctx.createLinearGradient(x, y, x, height);
              grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${0.52 + value * 0.3})`);
              grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0.03)`);
              ctx.fillStyle = grad;
              ctx.beginPath();
              const radius = Math.min(barWidth / 2, 4);
              ctx.roundRect(x, y, barWidth, barH, [radius, radius, 0, 0]);
              ctx.fill();

              if (peak > 0.03) {
                const peakY = Math.max(2, height - peak * maxBarHeight - 4);
                ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(0.7, peak * 0.8)})`;
                ctx.beginPath();
                ctx.roundRect(x, peakY, barWidth, 2.5, 1.5);
                ctx.fill();
              }
            }
          }
        } else if (mode === 'particles') {
          const bassBoost = Math.min(1, bassSum / 7);
          const speedMult = isPlaying ? 1 + bassBoost * 3.2 : 0.35;
          for (const p of particlesRef.current) {
            p.x += p.vx;
            p.y -= p.vy * speedMult;
            if (p.y < -0.05) {
              p.y = 1.05;
              p.x = Math.random();
            }
            if (p.x < 0) p.x = 1;
            if (p.x > 1) p.x = 0;

            const px = p.x * width;
            const py = p.y * height;
            const radius = p.r * (1 + bassBoost * 0.85);
            const alpha = Math.min(0.85, p.alpha * (isPlaying ? 0.8 + bassBoost * 0.8 : 0.4));

            const glow = ctx.createRadialGradient(px, py, 0, px, py, radius * 3.2);
            glow.addColorStop(0, `rgba(255, 255, 255, ${alpha})`);
            glow.addColorStop(0.35, `rgba(${r}, ${g}, ${b}, ${alpha * 0.85})`);
            glow.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
            ctx.fillStyle = glow;
            ctx.beginPath();
            ctx.arc(px, py, radius * 3.2, 0, Math.PI * 2);
            ctx.fill();
          }
        } else if (mode === 'wave') {
          const layers = [
            { amp: 0.65, alpha: 0.24, speed: 1.0, offset: 0 },
            { amp: 0.48, alpha: 0.16, speed: 1.35, offset: 1.8 },
            { amp: 0.34, alpha: 0.11, speed: 0.75, offset: 3.4 },
          ];
          for (const layer of layers) {
            ctx.beginPath();
            ctx.moveTo(0, height);
            for (let i = 0; i <= barCount; i++) {
              const idx = Math.min(barCount - 1, i);
              const x = (i / barCount) * width;
              const energy = bars[idx] * layer.amp;
              const ripple = Math.sin(phase * layer.speed + i * 0.25 + layer.offset) * 10 * (isPlaying ? 1 : 0.2);
              const y = height - Math.max(8, energy * height * 0.78 + ripple + 14);
              if (i === 0) {
                ctx.lineTo(x, y);
              } else {
                const prevX = ((i - 1) / barCount) * width;
                const midX = (prevX + x) / 2;
                ctx.quadraticCurveTo(prevX, y, midX, y);
              }
            }
            ctx.lineTo(width, height);
            ctx.closePath();

            const grad = ctx.createLinearGradient(0, height * 0.2, 0, height);
            grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${layer.alpha})`);
            grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0.01)`);
            ctx.fillStyle = grad;
            ctx.fill();

            ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${layer.alpha + 0.14})`;
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
        }
      }

      if (isPlaying || activeEnergy > 0.05 || mode === 'aurora' || mode === 'particles') {
        rafId = requestAnimationFrame(renderFrame);
      } else {
        rafId = 0;
      }
    };

    rafId = requestAnimationFrame(renderFrame);

    return () => {
      running = false;
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [mode, accentColor, isPlaying]);

  if (mode === 'off') return null;

  return (
    <div className="sc-bg-layer" aria-hidden="true">
      {artworkUrl && (
        <div
          className={`absolute inset-0 bg-cover bg-center blur-[90px] scale-125 transition-all duration-1000 ${
            isPlaying ? 'opacity-[0.16]' : 'opacity-[0.07]'
          }`}
          style={{ backgroundImage: `url(${artworkUrl})` }}
        />
      )}

      {(mode === 'bars-aurora' || mode === 'mirror-bars' || mode === 'aurora' || mode === 'particles') && (
        <div
          ref={auroraRef}
          className={`sc-aurora-container ${isPlaying ? 'sc-aurora-active' : ''}`}
        >
          <div className="sc-aurora-orb sc-aurora-orb-1" />
          <div className="sc-aurora-orb sc-aurora-orb-2" />
          <div className="sc-aurora-orb sc-aurora-orb-3" />
        </div>
      )}

      {mode !== 'aurora' && (
        <canvas
          ref={canvasRef}
          className="absolute bottom-[74px] left-0 right-0 pointer-events-none opacity-85"
        />
      )}
    </div>
  );
};
