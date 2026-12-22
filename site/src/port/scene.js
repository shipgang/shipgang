export function sceneSize(kind, width) {
  const scale =
    kind === "strip"
      ? Math.max(1, Math.round(width / 860))
      : width < 900
        ? 1
        : Math.max(2, Math.round(width / 745));
  const h =
    kind === "strip"
      ? width <= 760
        ? 70
        : Math.min(106, Math.max(75, width * 0.07))
      : kind === "lighthouse"
        ? width <= 760
          ? 546
          : Math.min(870, Math.max(640, width * 0.49))
        : width <= 760
          ? 810
          : Math.min(1300, Math.max(880, width * 0.71));
  return { scale, w: Math.ceil(width / scale), h: Math.ceil(Math.round(h) / scale) };
}
export function drawScene(canvas, kind = "port", width = canvas.parentElement.clientWidth) {
  const { scale, w: W, h: H } = sceneSize(kind, width);
  canvas.width = W;
  canvas.height = H;
  canvas.style.width = W * scale + "px";
  canvas.style.height = H * scale + "px";
  const c = canvas.getContext("2d"),
    mobile = kind !== "strip" && width <= 760;
  let seed = kind === "port" ? 4235 : kind === "strip" ? 543 : 11423;
  const Y = Math.round(H * (kind === "strip" ? 0.74 : kind === "lighthouse" ? 0.784 : mobile ? 0.573 : 0.505));
  const lights = [],
    ripples = [];
  let beacons = [],
    bounds = [];
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const R = (a, b) => Math.floor(a + rand() * (b - a));
  const mix = (a, b, t) => a + (b - a) * t;
  const sat = (x) => Math.max(0, Math.min(1, x));
  const blend = (a, b, t) => a.map((v, i) => mix(v, b[i], t));
  const box = (x, y, w, h, color) => {
    c.fillStyle = color;
    c.fillRect(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  };
  function line(x, y, u, v, color, t = 1) {
    let n = Math.ceil(Math.max(Math.abs(x - u), Math.abs(y - v))) || 1;
    for (let i = 0; i <= n; i++) box(mix(x, u, i / n), mix(y, v, i / n), t, t, color);
  }
  function poly(pts, color) {
    c.fillStyle = color;
    c.beginPath();
    for (let i = 0; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
    c.closePath();
    c.fill();
  }
  function glow(x, y, r, color) {
    let f = c.createRadialGradient(x, y, 0, x, y, r);
    f.addColorStop(0, color);
    f.addColorStop(1, color.slice(0, 7) + "00");
    c.fillStyle = f;
    c.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  function lamp(x, y, size = 1, red = false) {
    glow(x, y, 8 * size, red ? "#ff274a65" : "#ff692957");
    glow(x, y, 3 * size, "#ff883566");
    box(x, y, size, size, red ? "#ff4654" : "#fff0b4");
    if (size > 1) {
      line(x - size * 2, y, x + size * 2, y, "#ffae7780");
      lights.push([x, y, size]);
    }
  }
  const noiseMap = new Float32Array(256 * 256);
  function noise(x, y) {
    const i = Math.floor(x),
      j = Math.floor(y);
    let a = x - i,
      b = y - j;
    a *= a * (3 - 2 * a);
    b *= b * (3 - 2 * b);
    const p = (u, v) => noiseMap[(u & 255) + ((v & 255) << 8)];
    return mix(mix(p(i, j), p(i + 1, j), a), mix(p(i, j + 1), p(i + 1, j + 1), a), b);
  }
  function fb(x, y) {
    return (
      noise(x, y) * 0.52 +
      noise(x * 2.1, y * 2.1) * 0.24 +
      noise(x * 4.4, y * 4.4) * 0.13 +
      noise(x * 8, y * 8) * 0.07 +
      noise(x * 16, y * 16) * 0.04
    );
  }
  function sky() {
    for (let i = 0; i < noiseMap.length; i++) noiseMap[i] = rand();
    const stops = [
      [0, [3, 13, 17]],
      [0.26, [6, 29, 36]],
      [0.48, [8, 55, 61]],
      [0.67, [24, 91, 93]],
      [0.81, [77, 138, 121]],
      [0.93, [242, 160, 81]],
      [1, [255, 207, 115]],
    ];
    let img = c.createImageData(W, Y),
      d = img.data;
    for (let y = 0; y < Y; y++)
      for (let x = 0; x < W; x++) {
        const p = y / Y,
          q = x / W,
          edge = Math.pow(2 * q - 1, 2),
          v = sat(p - edge * 0.015 + 0.024 * Math.sin(q * 9));
        let i = 1;
        while (stops[i][0] < v) i++;
        const [h1, t1] = stops[i - 1],
          [h2, t2] = stops[i];
        let rgb = blend(t1, t2, (v - h1) / (h2 - h1));
        const xx = q * 9,
          yy = p * 10;
        let haze = fb(xx + 2, yy + 1) - 0.5;
        let light = 6 * haze + rand() * 3 - 1.5 + ((x + y) % 2) * 1.5;
        const yy2 = yy + 1.1 * (q - 0.55) ** 2 + haze * 0.4;
        let n = fb(xx * 1.5 + 5, yy2 * 2.8 + 24) * 0.78 + fb(xx * 0.76 + 4, yy2 * 1.1) * 0.22;
        const mass = n + 0.12 * edge + 0.15 * p - 0.63;
        const opacity =
          sat((p - 0.38) * 3) *
          sat(9 * (1.02 - p)) *
          (1 - 0.63 * (1 - sat(edge * 6)) * sat((0.88 - p) * 10)) *
          (0.03 + 0.96 * sat((edge + 0.015) * 1.5 + (p - 0.65) * 4));
        if (mass > 0) {
          const rim = mass < 0.023;
          let tone = rim
            ? blend([72, 155, 148], [240, 181, 104], sat((p - 0.5) * 2.15))
            : blend([4, 42, 47], [110, 80, 42], sat((p - 0.52) * 1.95));
          rgb = blend(rgb, tone, opacity * (rim ? 0.44 : mass > 0.105 ? 0.82 : 0.59));
        }
        let z = fb(xx * 1.7, yy * 11 + haze * 2);
        if (z > 0.65 && p > 0.56) rgb = blend(rgb, p > 0.78 ? [248, 169, 76] : [90, 163, 154], opacity * 0.55);
        const shade = mobile
          ? 0.52 * (1 - sat((p - 0.49) * 4))
          : 0.85 * (1 - sat((q - 0.18) * 2.2)) * (1 - sat((p - 0.71) * 5.6));
        rgb = blend(rgb, [3, 18, 21], shade);
        const pos = (y * W + x) * 4;
        for (let k = 0; k < 3; k++) d[pos + k] = rgb[k] + light;
        d[pos + 3] = 255;
      }
    c.putImageData(img, 0, 0);
    for (let i = 0; i < W * 0.39; i++) {
      let x = R(0, W),
        y = R(4, Y * 0.82);
      if (
        y < Y * 0.245 ||
        (mobile && y < Y * 0.69) ||
        (!mobile && x < W * 0.65) ||
        (kind === "lighthouse" && y < Y * 0.74)
      )
        continue;
      let a = rand();
      box(x, y, 1, 1, "rgba(235,233,255," + (a * 0.73 + 0.16) + ")");
      if (a > 0.981) {
        glow(x, y, 5, "#7bded45c");
        line(x - 1, y, x + 1, y, "#fbe8ff88");
        line(x, y - 1, x, y + 1, "#fbe8ffb0");
      }
    }
    if (kind !== "port") return;
    const mx = mobile ? W * 0.875 : W * 0.662,
      my = mobile ? Y * (W < 380 ? 0.544 : 0.392) : Y * 0.29,
      r = mobile ? 11 : Math.round(Y * 0.062);
    glow(mx, my, r * 4, "#ffaf602d");
    glow(mx, my, r * 1.7, "#ffd78b4d");
    for (let y = -r; y <= r; y++)
      for (let x = -r; x <= r; x++)
        if (x * x + y * y < r * r && (x - r * 0.43) ** 2 + (y + r * 0.28) ** 2 > r * r * 0.92)
          box(mx + x, my + y, 1, 1, "#fff2c6");
  }
  function skyline() {
    for (let j = 0; j < 3; j++) {
      let col = ["#947748", "#42625a", "#224441"][j];
      for (let x = 0; x < W; x++) {
        let q = x / W;
        let h =
          (0.14 + 0.6 * Math.abs(q - 0.55)) * fb(q * 12 + 2, j * 6 + 3) * 100 + noise(x * 0.015, j + 2) * 10;
        let n = (3 - j) * h * 0.56 * (kind === "strip" ? Y / 120 : 1);
        box(x, Y - n * (mobile ? 0.65 : 0.42), 1, n * (mobile ? 0.65 : 0.42) + 1, col);
      }
    }
    const bld = ["#73583a", "#314440", "#102b2c"];
    for (let j = 0; j < 3; j++) {
      for (let x = -5; x < W;) {
        let w = R(3, 14),
          t =
            R(2, 18) +
            Math.floor((2 - j) * rand() * 18) +
            Math.floor(16 * Math.pow(Math.sin(x * 0.019), 12) * rand());
        t *= kind === "strip" ? Y / 154 : mobile ? 0.56 : 0.39 + 0.52 * sat((x / W - 0.33) * 4);
        let y = Y - t;
        box(x, y, w, t, bld[j]);
        if (rand() < 0.52) box(x + 1, y - 3, w * 0.54, 3, bld[j]);
        if (rand() < 0.28) {
          box(x + 2, y - 7, 1, 7, bld[j]);
          if (rand() < 0.6) lamp(x + 2, y - 7, 1, true);
        }
        for (let i = x + 1; i < x + w - 1; i += 3)
          for (let k = y + 2; k < Y; k += 3)
            if (rand() < 0.28)
              box(
                i,
                k,
                rand() < 0.45 ? 2 : 1,
                1,
                ["#ff912c", "#fff4ab", "#ffd89e", "#ea651d", "#87beac"][R(0, 5)],
              );
        x += w + R(0, 3);
      }
    }
    for (let i = 0; i < W / 7; i++) {
      let x = R(0, W);
      lamp(x, Y - R(0, 6), rand() < 0.1 ? 1.5 : 1);
    }
  }
  function frame(x, y, s, f = 1) {
    c.save();
    c.translate(x, y);
    c.scale(f * s, s);
  }
  const ink = "#031115";
  function freight(x, y, w, h, col, front = false) {
    box(x, y, w, h, ink);
    box(x + 1, y + 1, w - 2, h - 2, col);
    box(x + 1, y, w - 1, 1, "#ffb39b90");
    box(x + 1, y + 1, 1, h - 2, "#ffba8139");
    for (let i = x + 3; i < x + w - 1; i += 3) {
      box(i, y + 2, 1, h - 3, "#160f0f66");
      box(i + 1, y + 2, 1, h - 4, "#ffb68c3b");
    }
    box(x + 2, y + 2, Math.max(2, w * 0.12), h * 0.2, "#ffd5a699");
    if (front) {
      box(x + w - 5, y, 4, h, ink);
      box(x + w - 5, y, 1, h, "#ff8a6b");
      box(x + w - 3, y, 1, h, "#f3806055");
      box(x + 4, y + h - 3, 8, 1, "#ffe0b8b0");
    }
  }
  function crane(x, y, s, f = 1, distant = false, cargo = false) {
    frame(x, y, s, f);
    let dark = distant ? "#122f35" : ink,
      mid = distant ? "#1d4141" : "#12323b",
      edge = distant ? "#345663" : "#315360",
      rim = distant ? "#ca7243" : "#e07638";
    const beam = (x, y, a, b, w = 1) => {
      line(x, y, a, b, dark, w);
      if (w >= 3) line(x + w - 1, y, a + w - 1, b, edge);
    };
    for (let d of [0, -10]) {
      beam(d - 22, -3, d - 3, -128, 6);
      beam(d + 32, -4, d + 6, -128, 5);
      beam(d - 2, -126, d - 1, -174, 4);
      beam(d + 5, -126, d + 2, -174, 3);
      beam(d - 30, -38, d + 34, -38, 5);
      beam(d - 14, -84, d + 21, -84, 3);
      beam(d - 13, -78, d + 10, -120, 2);
      beam(d + 18, -78, d - 3, -117, 2);
      beam(d - 19, -40, d + 17, -81, 2);
      for (let i = -175; i < -120; i += 7) line(d, i, d + 5, i + 4, mid);
    }
    for (let a of [-59, -41, 34, 74, 115, 133]) {
      line(1, -173, a, -119, dark, 1);
      line(-9, -173, a - 6, -119, mid, 1);
    }
    box(-70, -125, 206, 8, dark);
    box(-70, -125, 205, 2, edge);
    box(-27, -124, 160, 1, rim);
    box(21, -119, 113, 1, "#93462a");
    for (let i = -67; i < 129; i += 7) {
      box(i, -123, 1, 5, mid);
      line(i, -122, i + 6, -119, mid);
    }
    line(-62, -129, 135, -129, mid);
    for (let i = -62; i < 134; i += 6) box(i, -129, 1, 4, mid);
    box(-66, -135, 40, 12, dark);
    box(-66, -135, 40, 1, edge);
    box(-50, -140, 9, 6, dark);
    box(-60, -122, 20, 11, mid);
    box(-61, -112, 23, 2, dark);
    for (let i = 0; i < 7; i++) box(-65 + i * 5, -132, 3, 3, i % 3 ? "#e16434" : "#ffd09d");
    box(-15, -177, 23, 5, dark);
    box(-15, -177, 22, 1, edge);
    box(1, -183, 1, 6, dark);
    box(-11, -180, 4, 4, dark);
    box(-14, -156, 22, 2, dark);
    box(-18, -109, 15, 14, dark);
    box(-17, -106, 12, 4, mid);
    box(-6, -107, 4, 4, "#ff9770");
    line(-18, -90, -33, -41, mid);
    for (let i = 0; i < 19; i++) line(-18 - i * 0.7, -89 + i * 2.6, -13 - i * 0.7, -89 + i * 2.6, edge);
    for (let i of [-28, 31]) {
      box(i - 10, -12, 24, 11, dark);
      box(i - 6, -14, 16, 2, edge);
      box(i + 8, -11, 5, 7, rim);
    }
    box(68, -117, 29, 4, dark);
    box(72, -114, 10, 8, dark);
    box(74, -112, 6, 3, "#ffb176");
    const ht = cargo ? -71 : -90;
    for (let i of [70, 75, 94, 97]) line(i, -114, i + (i < 80 ? -2 : 2), ht, dark);
    box(65, ht - 1, 38, 3, dark);
    if (cargo) {
      freight(62, ht + 2, 43, 16, "#db5218", true);
      box(62, ht + 2, 42, 2, "#ffa049");
      box(102, ht + 3, 2, 13, "#6e2832");
    }
    c.restore();
    if (!distant) {
      for (let [a, b, t] of [
        [1, -183, 1],
        [-62, -138, 1],
        [135, -129, 1],
        [78, -112, 0],
        [-4, -107, 0],
        [24, -82, 0],
        [122, -117, 0],
        [-11, -174, 0],
      ])
        lamp(x + a * f * s, y + s * b, s > 1 ? 1.65 : 1, !!t);
    } else lamp(x, y - s * 177, 1, true);
  }
  function ship(x, y, s, f) {
    frame(x, y, s, f);
    const dark = "#031419",
      top = "#274046";
    for (let i = 0; i < 10; i++) {
      let h = [1, 2, 2, 3, 2, 3, 3, 3, 2, 1][i];
      for (let k = 0; k < h; k++)
        freight(
          29 + i * 19,
          -32 - k * 9,
          18,
          9,
          ["#b04829", "#294145", "#70341d", "#475955", "#a44729", "#414b40"][R(0, 6)],
        );
    }
    box(48, -66, 12, 32, ink);
    box(48, -63, 12, 8, "#ab4940");
    box(47, -68, 14, 3, ink);
    box(65, -76, 26, 51, top);
    box(62, -78, 34, 10, ink);
    box(64, -75, 32, 3, "#ffbb84");
    for (let i = 65; i < 96; i += 5) box(i, -76, 1, 6, ink);
    for (let k = -68; k < -40; k += 6) {
      box(63, k, 30, 2, ink);
      for (let i = 68; i < 90; i += 6) box(i, k + 2, 2, 1, "#ffa679");
    }
    box(64, -81, 32, 3, top);
    box(70, -86, 11, 5, ink);
    box(81, -98, 2, 20, ink);
    box(76, -92, 13, 1, ink);
    box(78, -96, 9, 1, ink);
    line(81, -93, 91, -80, ink);
    line(81, -93, 68, -80, ink);
    for (let i of [31, 221]) {
      box(i, -53, 1, 28, ink);
      box(i - 4, -47, 9, 1, ink);
      line(i, -47, i - 10, -29, ink);
    }
    poly([0, -26, 16, -26, 21, -22, 197, -22, 207, -34, 243, -34, 230, -12, 220, -2, 212, 0, 16, 0, 5, -7], dark);
    line(4, -25, 198, -22, "#373058", 2);
    line(198, -22, 209, -34, "#cb6262");
    box(208, -34, 35, 1, "#ff9c75");
    box(17, -5, 202, 4, "#993f22");
    box(15, -2, 201, 2, "#3b231a");
    box(25, -14, 48, 2, top);
    for (let i = 13; i < 219; i += 4) box(i, -26, 1, 4, ink);
    box(13, -26, 192, 1, ink);
    for (let i = 0; i < 20; i++) box(21 + i * 10, -20, 1, 1, rand() < 0.7 ? "#ffc289" : "#537482");
    box(217, -24, 3, 4, top);
    c.restore();
    for (let [a, b] of [
      [81, -99],
      [95, -74],
      [64, -74],
      [221, -54],
      [31, -54],
      [216, -30],
      [201, -24],
      [120, -23],
    ])
      lamp(x + f * a * s, y + s * b, b === -74 ? 2 : 1, b === -99);
  }
  function dock(x, y, s, f) {
    frame(x, y, s, f);
    box(-10, -9, 170, 11, ink);
    box(-10, -10, 170, 1, "#a05659");
    for (let i = 0; i < 163; i += 9) box(i, -3, 4, 9, ink);
    for (let i = 0; i < 5; i++)
      for (let j = 0; j < [2, 3, 2, 1, 2][i]; j++)
        freight(i * 27 - 3, -22 - 12 * j, 27, 12, ["#402725", "#8e4124", "#273934", "#122830"][R(0, 4)]);
    for (let i of [36, 122]) {
      box(i, -62, 1, 54, ink);
      box(i - 4, -63, 8, 3, ink);
      box(i + 1, -61, 1, 51, "#a05150");
    }
    c.restore();
    for (let i of [36, 122]) {
      lamp(x + f * i * s, y - 60 * s, 2);
      glow(x + f * i * s, y - 58 * s, 24 * s, "#ff713c61");
    }
  }
  function water() {
    const gradient = c.createLinearGradient(0, Y, 0, H);
    gradient.addColorStop(0, "#7d795b");
    gradient.addColorStop(0.05, "#2e4c49");
    gradient.addColorStop(0.32, "#09242b");
    gradient.addColorStop(0.75, "#050f12");
    c.fillStyle = gradient;
    c.fillRect(0, Y, W, H - Y);
    for (let i = 0; i < W * 6; i++) {
      let x = R(0, W),
        t = rand() ** 2;
      box(x, Y + t * 235, R(2, 12 + t * 20), 1, rand() < 0.52 ? "#041d2638" : "#87cbad1a");
    }
  }
  function mirror() {
    const src = c.getImageData(0, 0, W, H),
      pix = src.data,
      dst = new Uint8ClampedArray(pix);

    for (let x = 0; x < W; x++) {
      let bottom = waterline(x);
      for (let y = bottom; y < H; y++) {
        let t = y - bottom,
          dis = 1 + t * 0.08,
          a = (noise(x * 0.06, y * 1.47) - 0.5) * dis * 4;
        let u = Math.round(x + a),
          v = Math.floor(bottom - t * (0.66 + noise(x * 0.034, y * 5) * 0.49) + a);
        if (v < 0 || v >= H || u < 0 || u >= W) continue;
        let off = (y * W + x) * 4,
          so = (v * W + u) * 4;
        for (let k = 0; k < 3; k++) dst[off + k] = mix(pix[off + k], pix[so + k], sat(0.76 - t * 0.0045));
      }
    }
    pix.set(dst);
    c.putImageData(src, 0, 0);
    for (let i = 0; i < W * 5; i++) {
      let x = R(0, W),
        t = rand() ** 1.5,
        y = Y + t * 242;
      if (y < waterline(x)) continue;
      let k = R(1, 5 + 17 * t);
      box(x, y, k, 1, rand() < 0.5 ? "#02121655" : "#9dfdd81a");
    }
    for (let i = 0; i < W / 13; i++) {
      let x = R(0, W),
        base = waterline(x) + 1,
        h = R(16, 146);
      for (let j = 0; j < h; j += R(1, 4)) {
        let t = j / h;
        let xx = x + (rand() - 0.5) * (4 + 10 * t);
        c.globalAlpha = (1 - t) * (0.15 + rand() * 0.72);
        box(xx, base + j, R(1, 6), 1, i % 4 === 0 ? "#8cede3" : "#ff9039");
        if (rand() < 0.1) ripples.push([xx, base + j, rand()]);
      }
      c.globalAlpha = 1;
    }
  }
  function waterline(x) {
    if (kind === "strip") return Y + 5;
    for (const [u, v, y] of bounds) if (x >= u && x < v) return Y + y;
    return Y;
  }
  sky();
  if (kind === "strip") {
    skyline();
    water();
    let scale = Y / 163;
    crane(0.095 * W, Y, scale * 0.83, 1, false, true);
    dock(0.095 * W - 25 * scale, Y + 3, 0.95 * scale, 1);
    crane(0.245 * W, Y, scale * 0.62, 1, true);
    crane(0.68 * W, Y, scale * 0.52, -1, true);
    crane(0.805 * W, Y, scale * 0.73, -1);
    crane(0.94 * W, Y, scale * 0.81, -1, false, true);
    dock(0.96 * W, Y + 2, 0.88 * scale, -1);
    ship(W * 0.38, Y + 4, Math.min(W / 750, scale * 1.46), 1);
    mirror();
    const v = c.createLinearGradient(0, 0, 0, H);
    v.addColorStop(0, "#050f1255");
    v.addColorStop(0.65, "#06141718");
    v.addColorStop(1, "#050f12b8");
    c.fillStyle = v;
    c.fillRect(0, 0, W, H);
    return;
  }
  if (kind === "lighthouse") {
    let v = c.createLinearGradient(0, 0, 0, Y);
    v.addColorStop(0, "#050f12");
    v.addColorStop(0.28, "#050f12ed");
    v.addColorStop(0.64, "#050f1270");
    v.addColorStop(1, "#0e2d3235");
    c.fillStyle = v;
    c.fillRect(0, 0, W, Y);
    for (let j = 0; j < 3; j++)
      for (let x = 0; x < W; x++) {
        const n = Math.floor(
          (Math.pow(Math.abs(x / W - 0.49) * 2, 2) * 125 + 12) * fb(x / 90, j * 27) * [1.1, 0.68, 0.45][j],
        );
        box(x, Y - n, 1, n, ["#2f5855", "#163b3d", "#0a2529"][j]);
      }
    for (let i = 0; i < W / 12; i++) {
      let x = R(0, W);
      lamp(x, Y - R(1, 5));
    }
    water();
    let x0 = W * 0.136;
    const scale = Math.min(W / 665, Y / 286);
    frame(x0, Y, scale);
    poly([-23, 0, -10, -11, -7, -84, 7, -84, 10, -11, 22, 0], ink);
    box(-10, -86, 20, 4, ink);
    box(-9, -90, 18, 2, ink);
    box(-6, -101, 12, 14, ink);
    box(-4, -99, 8, 8, "#fff4bf");
    poly([-10, -101, 0, -109, 10, -101], ink);
    box(0, -117, 1, 12, ink);
    box(4, -54, 2, 5, "#ffb876");
    box(3, -27, 2, 5, "#ffb876");
    box(9, -17, 18, 17, ink);
    box(13, -13, 4, 6, "#ffc47a");
    c.restore();
    let yy = Y - 95 * scale;
    glow(x0, yy, 24, "#ffb07499");
    glow(x0, yy, 7, "#ffe697");
    let beam = c.createLinearGradient(x0, 0, x0 + W * 0.5, 0);
    beam.addColorStop(0, "#fff5ca78");
    beam.addColorStop(1, "#fff8d300");
    poly([x0, yy - 2, x0 + W * 0.51, yy + Y * 0.03, x0 + W * 0.51, yy + Y * 0.2, x0, yy + 2], beam);
    ship(W * 0.46, Y + 6, Math.min(W / 500, Y / 405), 1);
    for (let i = 0; i < 160; i++) {
      let y = R(0, 85);
      box(x0 + R(-6, 6) * (0.3 + y / 75), Y + y, R(1, 8), 1, "#ffb78090");
    }
    for (let i = 0; i < 5; i++) {
      let x = W * 0.76 + R(-35, 32),
        y = Y - R(30, 66) * scale;
      line(x - 3, y - 2, x, y, ink);
      line(x, y, x + 4, y - 3, ink);
    }
    v = c.createLinearGradient(0, Y, 0, H);
    v.addColorStop(0, "#050f1200");
    v.addColorStop(0.96, "#050f12");
    c.fillStyle = v;
    c.fillRect(0, Y, W, H - Y);
    return;
  }
  for (let i = 0; i < 12; i++) glow(R(W * 0.42, W), Y - R(0, 43), R(18, 80), "#ff711524");
  skyline();
  for (let [x, s, dir] of [
    [0.016, 0.36, 1],
    [0.34, 0.25, 1],
    [0.41, 0.32, 1],
    [0.5, 0.39, 1],
    [0.68, 0.44, -1],
    [0.76, 0.53, -1],
    [0.96, 0.62, -1],
  ]) {
    if ((mobile && x < 0.92) || x < 0.09 || x === 0.76 || x === 0.69) continue;
    crane(x * W, Y, ((s * Y) / 320) * (mobile ? 0.56 : 1), dir, true);
  }
  water();
  let size = mobile ? Math.min(W * 0.00213, 1.22) : Math.min(Y / 245, W / 553);
  let ox = mobile ? W * 0.93 : W * 0.904,
    sy = mobile ? 0.75 : Math.min(0.94, W / 740),
    bow = mobile ? W * 0.31 : ox - size * 225,
    shipB = mobile ? 22 : 18;
  if (mobile) {
    crane(0.034 * W, Y + 2, 0.5, 1, true);
    crane(0.22 * W, Y + 2, 0.34, 1, true);
  } else {
    crane(0.565 * W, Y + 1, size * 0.48, 1);
    crane(1.07 * W, Y + 1, size * 0.63, -1);
  }
  crane(ox, Y + 8 * size, size, -1, false, true);
  beacons = [
    [ox - 135 * size, Y - 121 * size],
    [ox - 78 * size, Y - 104 * size],
  ];
  dock(ox + 67 * size, Y + 9 * size, 0.79 * size, -1);
  ship(bow, Y + shipB, sy, 1);
  bounds = [
    [bow + 10 * sy, bow + 230 * sy, shipB],
    [ox - 60 * size, W, Math.round(9 * size)],
  ];
  mirror();
  let fade = c.createLinearGradient(0, Y + 40, 0, H);
  fade.addColorStop(0, "#050f1200");
  fade.addColorStop(0.45, "#050f1270");
  fade.addColorStop(0.94, "#050f12");
  c.fillStyle = fade;
  c.fillRect(0, Y + 40, W, H - Y - 40);

  const still = document.createElement("canvas");
  still.width = W;
  still.height = H;
  still.getContext("2d").drawImage(canvas, 0, 0);
  return function light(time, level) {
    c.drawImage(still, 0, 0);
    c.globalCompositeOperation = "lighter";
    const t = time,
      warm = level;
    beacons.forEach(([x, y], i) => {
      c.globalAlpha = sat(warm - i) * 0.8;
      glow(x, y, 15, "#ff972678");
      glow(x, y, 5, "#ffae44bd");
      box(x - 2, y, 5, 1, "#ff8d26");
    });
    for (let [x, y, s] of lights) {
      c.globalAlpha = 0.33 + 0.3 * Math.cos(t * 0.002 + x + y);
      glow(x, y, 8 * s, "#ff6a3950");
    }
    for (let [x, y, ph] of ripples) {
      let f = t * 0.0016 + ph * 32;
      c.globalAlpha = 0.54 * Math.max(0, Math.sin(f));
      box(x + Math.sin(f) * 3, y, 4, 1, "#ffd5ab");
    }
    c.globalAlpha = 1;
    c.globalCompositeOperation = "source-over";
  };
}
