// Draws the scenes off the main thread; drawing one takes long enough to hold up the page on a phone.
import { drawScene } from "./scene.js";

// scene.js was written for a page: it asks the document for a spare canvas and sets a CSS size on the one it draws.
globalThis.document = { createElement: () => new OffscreenCanvas(1, 1) };

const FRAME = 85;
const scenes = new Map();

function tick(scene, time) {
  if (time - scene.last >= FRAME) {
    scene.last = time;
    scene.level += (scene.asks - scene.level) * 0.19;
    scene.paint(time, scene.level);
  }
  scene.frame = requestAnimationFrame(next => tick(scene, next));
}

onmessage = ({ data }) => {
  if (data.canvas) {
    data.canvas.style = {};
    scenes.set(data.id, { canvas: data.canvas, kind: data.kind, asks: 2, level: 2, last: 0, frame: 0, running: false });
  }
  const scene = scenes.get(data.id);
  if (!scene) return;
  if (data.asks !== undefined) scene.asks = data.asks;
  if (data.running !== undefined) scene.running = data.running;
  if (data.width) {
    scene.paint = drawScene(scene.canvas, scene.kind, data.width);
    scene.paint?.(0, scene.level);
    postMessage({ id: data.id, width: data.width });
  }
  cancelAnimationFrame(scene.frame);
  // Reduced motion turned on after the start: back to the frame the still picture shows.
  if (data.still && scene.paint) {
    scene.asks = scene.level = 2;
    scene.paint(0, 2);
  }
  if (scene.paint && scene.running) scene.frame = requestAnimationFrame(next => tick(scene, next));
};
