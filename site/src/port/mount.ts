// Replaces each scene's still picture with a live canvas. Without this script, or under reduced motion, the picture stays.
import { sceneSize } from "./scene.js";

const reduced = matchMedia("(prefers-reduced-motion: reduce)");
let started = false;

function start(): void {
  if (started || reduced.matches) return;
  const canvases = [...document.querySelectorAll<HTMLCanvasElement>("canvas[data-scene]")];
  if (!canvases.length || !("transferControlToOffscreen" in HTMLCanvasElement.prototype)) return;
  started = true;
  const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });

  worker.addEventListener("message", ({ data }: MessageEvent<{ id: number; width: number }>) => {
    const canvas = canvases[data.id];
    if (!canvas) return;
    const { scale, w, h } = sceneSize(canvas.dataset.scene, data.width);
    canvas.style.width = w * scale + "px";
    canvas.style.height = h * scale + "px";
    canvas.classList.add("is-drawn");
  });

  canvases.forEach((canvas, id) => {
    const kind = canvas.dataset.scene;
    const box = canvas.parentElement;
    if (!box) return;
    let sent = false;
    let width = 0;
    let visible = false;
    // Pause on the replay window stops the port behind it too.
    const replay = kind === "port" ? document.querySelector<HTMLElement>(".sg-replay") : null;
    const run = () =>
      worker.postMessage({
        id,
        running: visible && !document.hidden && !reduced.matches && !replay?.classList.contains("is-paused"),
        still: reduced.matches,
      });
    const draw = () => {
      const now = box.clientWidth;
      if (!visible || !now || now === width) return;
      width = now;
      if (sent) return worker.postMessage({ id, width });
      sent = true;
      const offscreen = canvas.transferControlToOffscreen();
      worker.postMessage({ id, kind, width, canvas: offscreen }, [offscreen]);
    };
    // A scene is first drawn when it comes near the screen, and only moves while it is on it.
    new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false;
      draw();
      run();
    }, { rootMargin: "400px 0px" }).observe(box);
    new ResizeObserver(draw).observe(box);
    document.addEventListener("visibilitychange", run);
    reduced.addEventListener("change", run);
    if (replay) {
      new MutationObserver(run).observe(replay, { attributes: true, attributeFilter: ["class"] });
      replay.addEventListener("shipgang:replay", event => {
        worker.postMessage({ id, asks: (event as CustomEvent<{ asks: number }>).detail.asks });
      });
    }
  });
}

export function mountScenes(): void {
  start();
  reduced.addEventListener("change", start);
}
