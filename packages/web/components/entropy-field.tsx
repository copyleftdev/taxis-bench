"use client";

import { useEffect, useRef } from "react";
import { hashSeed } from "@/lib/entropy";

interface EntropyFieldProps {
  seed: string;
  intensity: number;
}

export function EntropyField({ seed, intensity }: EntropyFieldProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const context = canvas.getContext("2d");
    if (!context) return;

    const seedNumber = hashSeed(seed);
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let width = 0;
    let height = 0;
    let deviceScale = 1;
    let frame = 0;
    let currentX = 0;
    let currentY = 0;
    let targetX = 0;
    let targetY = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      deviceScale = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      canvas.width = Math.floor(width * deviceScale);
      canvas.height = Math.floor(height * deviceScale);
      context.setTransform(deviceScale, 0, 0, deviceScale, 0, 0);
      draw();
    };

    const draw = () => {
      context.clearRect(0, 0, width, height);
      const lineCount = 22 + Math.floor(intensity / 7);
      const phaseA = (seedNumber % 997) / 997;
      const phaseB = ((seedNumber >>> 9) % 991) / 991;

      for (let line = 0; line < lineCount; line += 1) {
        const progress = line / Math.max(1, lineCount - 1);
        const baseY = progress * (height + 90) - 45;
        context.beginPath();
        for (let x = -30; x <= width + 30; x += 7) {
          const waveA = Math.sin(x * 0.013 + phaseA * 9 + line * 0.43) * (12 + intensity * 0.08);
          const waveB = Math.cos(x * 0.027 + phaseB * 13 - line * 0.29) * 7;
          const attractorX = width * (0.68 + (phaseB - 0.5) * 0.22);
          const distance = Math.abs(x - attractorX);
          const basin = Math.max(0, 1 - distance / Math.max(220, width * 0.45));
          const y = baseY + waveA + waveB - basin * Math.sin(progress * Math.PI) * 74;
          const px = x + currentX * (line % 3 === 0 ? 1.8 : 0.7);
          const py = y + currentY * (line % 2 === 0 ? 1.2 : 0.45);
          if (x === -30) context.moveTo(px, py);
          else context.lineTo(px, py);
        }
        context.strokeStyle =
          line % 7 === 0 ? "oklch(58% 0.19 29 / 0.25)" : "oklch(39% 0.035 154 / 0.16)";
        context.lineWidth = line % 7 === 0 ? 1.35 : 0.7;
        context.stroke();
      }

      const nodeCount = 7;
      for (let node = 0; node < nodeCount; node += 1) {
        const x = ((seedNumber >>> (node * 3)) % 1000) / 1000;
        const y = ((seedNumber >>> (node * 2 + 1)) % 997) / 997;
        context.beginPath();
        context.arc(x * width, y * height, node === 0 ? 4 : 2, 0, Math.PI * 2);
        context.fillStyle = node === 0 ? "oklch(72% 0.18 122 / 0.72)" : "oklch(37% 0.07 30 / 0.28)";
        context.fill();
      }
    };

    const settle = () => {
      currentX += (targetX - currentX) * 0.075;
      currentY += (targetY - currentY) * 0.075;
      draw();
      if (Math.abs(targetX - currentX) + Math.abs(targetY - currentY) > 0.08) {
        frame = requestAnimationFrame(settle);
      }
    };

    const handlePointer = (event: PointerEvent) => {
      if (reduceMotion) return;
      targetX = (event.clientX / Math.max(1, window.innerWidth) - 0.5) * 9;
      targetY = (event.clientY / Math.max(1, window.innerHeight) - 0.5) * 7;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(settle);
    };

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);
    window.addEventListener("pointermove", handlePointer, { passive: true });
    resize();

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      window.removeEventListener("pointermove", handlePointer);
    };
  }, [seed, intensity]);

  return <canvas ref={canvasRef} className="entropy-field" aria-hidden="true" />;
}
