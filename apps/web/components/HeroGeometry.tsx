'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import styles from './HeroGeometry.module.css';

// Coordinates are in the original engraving's 498 × 528 drawing space.
const landmarks = [
  { x: 115, y: 139, label: [63, 131, 43, 14], color: 'green' },
  { x: 412, y: 92, label: [383, 68, 57, 14], color: 'orange' },
  { x: 417, y: 421, label: [428, 413, 49, 17], color: 'orange' },
  { x: 228, y: 494, label: [211, 504, 34, 14], color: 'purple' },
] as const;

function inkEngraving(source: HTMLImageElement, plate: HTMLCanvasElement, style: CSSStyleDeclaration) {
  plate.width = source.naturalWidth;
  plate.height = source.naturalHeight;
  const ink = plate.getContext('2d');
  if (!ink) return;

  const colors = {
    green: style.getPropertyValue('--green-deep').trim(),
    orange: style.getPropertyValue('--orange').trim(),
    purple: style.getPropertyValue('--purple').trim(),
  };

  ink.drawImage(source, 0, 0);
  // A second impression keeps the colored hairlines legible on light paper.
  ink.globalAlpha = 0.85;
  ink.drawImage(source, 0, 0);
  ink.globalAlpha = 1;
  for (const { label: [x, y, width, height] } of landmarks) ink.clearRect(x, y, width, height);

  const wash = ink.createLinearGradient(25, 140, 460, 280);
  wash.addColorStop(0, colors.green);
  wash.addColorStop(0.48, style.getPropertyValue('--purple-deep').trim());
  wash.addColorStop(0.65, colors.purple);
  wash.addColorStop(1, colors.orange);
  ink.globalCompositeOperation = 'source-in';
  ink.fillStyle = wash;
  ink.fillRect(0, 0, plate.width, plate.height);
  ink.globalCompositeOperation = 'source-over';

  for (const { x, y, color } of landmarks) {
    ink.fillStyle = colors[color];
    ink.beginPath();
    ink.arc(x, y, 2.6, 0, Math.PI * 2);
    ink.fill();
  }
}

function drawRosette(
  context: CanvasRenderingContext2D,
  artwork: HTMLCanvasElement,
  width: number,
  height: number,
  top: number,
  time: number,
) {
  if (!artwork.width) return;
  const room = height - top;
  const size = Math.min(660, width * 0.89, room * 0.92);
  if (size <= 0) return;
  const artWidth = size * artwork.width / artwork.height;
  const centerY = top + Math.min(room * 0.475, size * 0.6);
  const ratio = context.getTransform().a;
  const firstRow = Math.round((centerY - size / 2) * ratio);
  const rows = Math.max(1, Math.round(size * ratio));
  const left = (width - artWidth) / 2;

  if (time === 0) {
    context.drawImage(artwork, left, firstRow / ratio, artWidth, rows / ratio);
    return;
  }

  // Bend the upper and lower folds around the drawing's right-hand crossing.
  // Snap the strip boundaries to device pixels to keep the fine mesh continuous.
  const twist = Math.sin(time * 0.53);
  const pitch = Math.sin(time * 0.37);
  const step = Math.max(1, Math.round(2 * ratio));
  for (let row = 0; row < rows; row += step) {
    const count = Math.min(step, rows - row);
    const v = (row + count / 2) / rows;
    const depth = Math.sin((v - 0.41) * Math.PI * 2);
    const shift = artWidth * 0.018 * depth * twist;
    const stretch = 1 + 0.015 * depth * pitch;
    context.drawImage(
      artwork, 0, row / rows * artwork.height,
      artwork.width, count / rows * artwork.height,
      left + shift + 0.66 * artWidth * (1 - stretch), (firstRow + row) / ratio,
      artWidth * stretch, count / ratio,
    );
  }
}

const clamp = (n: number) => Math.max(0, Math.min(1, n));
const phase = (progress: number, start: number, end: number) => clamp((progress - start) / (end - start));
const ease = (n: number) => n * n * (3 - 2 * n);

const CELL_CLOSE = 0.54;
const CELL_OPEN = 0.64;
const OPEN_END = 0.96;

type Edge = readonly [column: number, row: number, outward: -1 | 1];

function drawTileEdges(context: CanvasRenderingContext2D, edges: Edge[], cell: number, band: number, strength: number) {
  // The wordmark's flat colors, so the dissolve reads as the logo breaking apart.
  const palette = ['#1bfb91', '#9a21fb', '#fe5f02', '#04e6fd', '#0a0a0a'];
  const columns = Math.ceil(band * (0.48 + strength * 0.52));

  for (const [column, row, outward] of edges) {
    for (let offset = -1; offset < columns; offset++) {
      const x = column + offset * outward;
      const seed = Math.sin(row * 17.12 + x * 29.17) * 19873;
      const variation = seed - Math.floor(seed);
      const falloff = 1 - Math.max(0, offset) / columns;
      if (offset > 0 && variation > 0.15 + falloff * 0.78) continue;

      context.fillStyle = palette[Math.floor(variation * palette.length)];
      context.globalAlpha = strength * falloff * (0.55 + variation * 0.45);
      context.fillRect(x * cell + 1, row * cell + 1, cell - 2, cell - 2);
    }
  }

  context.globalAlpha = 1;
}

function drawTiles(
  context: CanvasRenderingContext2D,
  artwork: HTMLCanvasElement,
  width: number,
  height: number,
  top: number,
  progress: number,
  time: number,
  paper: string,
) {
  context.clearRect(0, 0, width, height);
  if (progress >= OPEN_END) return;

  context.fillStyle = paper;
  context.fillRect(0, 0, width, height);
  if (progress < 0.18) {
    drawRosette(context, artwork, width, height, top, time);
    return;
  }

  const cell = Math.min(22, Math.max(12, Math.round(width / 67)));
  const centerX = Math.floor(width / 2 / cell);
  const centerY = Math.floor(height / 2 / cell);
  const rows = Math.ceil(height / cell);
  const halfWidth = centerX + 3;
  const opening = progress >= CELL_OPEN;
  const pinching = ease(phase(progress, 0.18, 0.43));
  const contraction = ease(phase(progress, 0.40, CELL_CLOSE));
  const chain = ease(phase(progress, CELL_OPEN, 0.75));
  const reveal = ease(phase(progress, 0.74, OPEN_END));
  const halfHeight = rows / 2 + 1;
  const range = halfHeight * (opening ? chain : 1 - contraction);
  const span = opening ? halfWidth * reveal : halfWidth * (1 - pinching);
  const edges: Edge[] = [];

  context.beginPath();
  for (let row = 0; row < rows; row++) {
    const distance = row - centerY;
    if (Math.abs(distance) > range) continue;
    const wave = Math.sin(distance * 0.24) * 2.6 + Math.sin(distance * 0.72 + 1.3) * 1.15;
    const center = centerX + Math.round(wave * (opening ? chain * (1 - reveal) : pinching * (1 - contraction)));
    const oval = Math.max(0, 1 - Math.abs(distance / halfHeight) ** 1.45);
    const openingShape = reveal + (1 - reveal) * oval;
    const roughness = Math.sin(row * 2.34 + 0.7) + Math.cos(row * 0.63 + 2.4);
    const trim = opening ? Math.sin(Math.PI * reveal) : Math.sin(Math.PI * pinching);
    const base = span * (opening ? openingShape : 1);
    const left = center - Math.max(0, Math.round(base + 1.65 * roughness * trim));
    const right = center + Math.max(0, Math.round(base - roughness * trim));
    const x = left * cell;
    const y = row * cell;
    const w = (right - left + 1) * cell;

    if (opening) context.clearRect(x, y, w, cell);
    else context.rect(x, y, w, cell);

    edges.push([left, row, -1], [right, row, 1]);
  }

  if (!opening && progress < CELL_CLOSE) {
    context.save();
    context.clip();
    drawRosette(context, artwork, width, height, top, time);
    context.restore();
  }

  const strength = opening ? Math.sqrt(1 - reveal) * Math.min(1, chain * 1.7) : Math.min(1, pinching * 1.45) * (1 - contraction);
  if (strength > 0) drawTileEdges(context, edges, cell, width < 600 ? 5 : 8, strength);
  if (contraction > 0.88 && chain < 0.64) {
    context.fillStyle = '#9a21fb';
    context.fillRect(centerX * cell + 1, centerY * cell + 1, cell - 2, cell - 2);
  }
}

export function HeroGeometry({ intro, chapter }: { intro: ReactNode; chapter: ReactNode }) {
  const sequenceRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLElement>(null);
  const copyRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const chapterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const sequence = sequenceRef.current;
    const stage = stageRef.current;
    const copy = copyRef.current;
    const canvas = canvasRef.current;
    const anchor = anchorRef.current;
    const chapter = chapterRef.current;
    const context = canvas?.getContext('2d');
    if (!sequence || !stage || !copy || !canvas || !anchor || !chapter || !context) return;

    const source = new Image();
    const artwork = document.createElement('canvas');
    artwork.width = 0;
    source.onload = () => {
      inkEngraving(source, artwork, getComputedStyle(sequence));
      schedule();
    };
    source.src = '/hero-wireframe.png';

    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const paper = getComputedStyle(sequence).getPropertyValue('--hero-paper').trim();
    let animated = false;
    let visible = true;
    let width = 0;
    let height = 0;
    let top = 0;
    let distance = 1;
    let stickyTop = 0;
    let progress = 0;
    let elapsed = 0;
    let lastFrame = 0;
    let animation = 0;

    const paint = (now: number) => {
      animation = 0;
      const rotating = artwork.width > 0 && animated && progress < CELL_CLOSE;
      if (rotating && lastFrame) elapsed += Math.min(50, now - lastFrame) / 1000;
      lastFrame = rotating ? now : 0;

      if (animated) {
        drawTiles(context, artwork, width, height, top, progress, elapsed, paper);
      } else {
        context.clearRect(0, 0, width, height);
        drawRosette(context, artwork, width, height, top, 0);
      }

      if (rotating) schedule();
    };

    function schedule() {
      if (!animation && visible && !document.hidden) animation = requestAnimationFrame(paint);
    }

    const updateScroll = () => {
      progress = animated ? clamp((stickyTop - sequence.getBoundingClientRect().top) / distance) : 0;
      const actionsExit = ease(phase(progress, 0.115, 0.23));
      copy.style.setProperty('--title-exit', String(ease(phase(progress, 0.035, 0.15))));
      copy.style.setProperty('--actions-exit', String(actionsExit));
      copy.inert = actionsExit >= 1;
      schedule();
    };

    const resize = () => {
      animated = !motion.matches && window.innerHeight >= 490;
      sequence.toggleAttribute('data-animated', animated);
      const bounds = stage.getBoundingClientRect();
      width = bounds.width;
      height = bounds.height;
      top = copy.offsetTop + copy.offsetHeight + Math.min(42, width * 0.067);
      distance = Math.round(height * 1.50);
      stickyTop = Number.parseFloat(getComputedStyle(stage).top) || 0;
      sequence.style.setProperty('--distance', distance + 'px');
      sequence.style.setProperty('--sequence-height', (distance + Math.max(height, chapter.offsetHeight)) + 'px');

      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const pixelWidth = Math.round(width * ratio);
      const pixelHeight = Math.round(height * ratio);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      updateScroll();
    };

    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (!visible) {
        cancelAnimationFrame(animation);
        animation = 0;
        lastFrame = 0;
      } else {
        updateScroll();
      }
    });
    const dimensions = new ResizeObserver(resize);

    resize();
    dimensions.observe(stage);
    dimensions.observe(copy);
    dimensions.observe(chapter);
    observer.observe(stage);
    window.addEventListener('scroll', updateScroll, { passive: true });
    window.addEventListener('resize', resize, { passive: true });
    motion.addEventListener('change', resize);
    document.addEventListener('visibilitychange', schedule);
    const deepLink = requestAnimationFrame(() => {
      if (location.hash === '#how') anchor.scrollIntoView();
    });

    return () => {
      source.onload = null;
      cancelAnimationFrame(animation);
      cancelAnimationFrame(deepLink);
      observer.disconnect();
      dimensions.disconnect();
      window.removeEventListener('scroll', updateScroll);
      window.removeEventListener('resize', resize);
      motion.removeEventListener('change', resize);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, []);

  return (
    <div ref={sequenceRef} className={styles.sequence}>
      <section ref={stageRef} className={styles.stage} aria-labelledby="hero-title">
        <div className={styles.copy} ref={copyRef}>{intro}</div>
        <canvas ref={canvasRef} className={styles.art} role="img" aria-label="One interwoven geometric wireframe" />
      </section>
      <div id="how" ref={anchorRef} className={styles.anchor} />
      <div className={styles.chapter} ref={chapterRef}>{chapter}</div>
    </div>
  );
}
