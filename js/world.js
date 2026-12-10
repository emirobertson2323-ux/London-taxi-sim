/**
 * world.js - canvas rendering on top of the Google map.
 *
 * Three canvases, all aligned with the map (the camera is always centred on the car,
 * so we can project lat/lng with the same Web-Mercator maths Google uses):
 *
 *   world  - the taxi, AI cars, pedestrians, zebra crossings, stop lines + signal heads, pickup/drop-off pins
 *   fx     - night darkness with headlight/street-lamp cut-outs, rain/drizzle/fog
 *   mini   - small route minimap (heading-up)
 *
 * Everything is placeholder art drawn with canvas paths (no image files).
 */
import { toRad, clamp } from './util.js';
import { lightState } from './route.js';
import { CAR_SPEC } from './car.js';

const TILE = 256;
const LANE = 2.3; // metres from the road centre-line to a lane centre
export const LANE_OFFSET = LANE;

export const QUALITY = {
  low: { fxScale: 0.5, dpr: 1, rain: 0.4, lamps: 5, aiLights: 3, everyOther: true },
  medium: { fxScale: 0.75, dpr: 1, rain: 1, lamps: 8, aiLights: 6, everyOther: false },
  high: { fxScale: 1, dpr: 2, rain: 1.8, lamps: 12, aiLights: 12, everyOther: false },
};

/** Web-Mercator world pixel for a lat/lng at a zoom level. */
export function worldPixel(lat, lng, zoom) {
  const size = TILE * 2 ** zoom;
  const x = ((lng + 180) / 360) * size;
  const s = Math.sin(toRad(clamp(lat, -85, 85)));
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size;
  return { x, y };
}

export class WorldRenderer {
  /**
   * @param {{world:HTMLCanvasElement, fx:HTMLCanvasElement, mini:HTMLCanvasElement}} canvases
   */
  constructor({ world, fx, mini }) {
    this.cWorld = world;
    this.cFx = fx;
    this.cMini = mini;
    this.ctx = world.getContext('2d');
    this.fx = fx.getContext('2d');
    this.mini = mini.getContext('2d');
    this.quality = 'medium';
    this.W = 0;
    this.H = 0;
    this.center = { lat: 51.5, lng: -0.12 };
    this.zoom = 18;
    this.rotation = 0; // map heading in degrees (0 on raster maps)
    this.mpp = 0.4; // metres per CSS pixel
    this.kv = 1; // sprite magnification so cars stay visible when zoomed out
    this.drops = [];
    this.frame = 0;
    this._centerPx = { x: 0, y: 0 };
    this.resize();
  }

  setQuality(q) {
    this.quality = QUALITY[q] ? q : 'medium';
    this.resize();
  }

  resize() {
    const rect = this.cWorld.parentElement.getBoundingClientRect();
    this.W = Math.max(1, Math.floor(rect.width));
    this.H = Math.max(1, Math.floor(rect.height));
    const q = QUALITY[this.quality];
    const dpr = Math.min(window.devicePixelRatio || 1, q.dpr);
    this.cWorld.width = this.W * dpr;
    this.cWorld.height = this.H * dpr;
    this.cWorld.style.width = this.W + 'px';
    this.cWorld.style.height = this.H + 'px';
    this.dpr = dpr;
    this.cFx.width = Math.floor(this.W * q.fxScale);
    this.cFx.height = Math.floor(this.H * q.fxScale);
    this.cFx.style.width = this.W + 'px';
    this.cFx.style.height = this.H + 'px';
  }

  /** Point the camera. Must be called before drawing each frame. */
  setCamera(center, zoom, rotation = 0) {
    this.center = center;
    this.zoom = zoom;
    this.rotation = rotation;
    this._centerPx = worldPixel(center.lat, center.lng, zoom);
    this.mpp = (156543.03392 * Math.cos(toRad(center.lat))) / 2 ** zoom;
    this.kv = Math.max(1, 20 / (CAR_SPEC.length / this.mpp));
  }

  /** lat/lng -> CSS pixel on the canvas. */
  project(p) {
    const w = worldPixel(p.lat, p.lng, this.zoom);
    let dx = w.x - this._centerPx.x;
    let dy = w.y - this._centerPx.y;
    if (this.rotation) {
      const r = toRad(-this.rotation);
      const c = Math.cos(r);
      const s = Math.sin(r);
      [dx, dy] = [dx * c - dy * s, dx * s + dy * c];
    }
    return { x: this.W / 2 + dx, y: this.H / 2 + dy };
  }

  /** Pixel offset to the LEFT of a heading by `metres` (negative = right). */
  leftOffset(heading, metres) {
    const h = toRad(heading - this.rotation);
    const px = (metres * this.kv) / this.mpp;
    return { x: -Math.cos(h) * px, y: -Math.sin(h) * px };
  }

  /** Position on screen of a route point with a lateral offset (metres, + = left). */
  at(route, s, lateral = 0) {
    const pos = route.positionAt(s);
    const p = this.project(pos);
    if (!lateral) return { x: p.x, y: p.y, heading: pos.heading };
    const o = this.leftOffset(pos.heading, lateral);
    return { x: p.x + o.x, y: p.y + o.y, heading: pos.heading };
  }

  // ===================================================================== WORLD

  /**
   * @param {object} sc scene (see main.js `buildScene`)
   */
  drawWorld(sc) {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    const route = sc.route;

    if (route && sc.showTraffic) {
      this._drawCrossings(ctx, sc, route);
      this._drawLights(ctx, sc, route);
    }

    // pins (pickup / destination)
    for (const pin of sc.pins) this._drawPin(ctx, pin);

    if (route && sc.showTraffic) {
      for (const w of sc.walkers) {
        const pt = this.at(route, w.s, w.lat);
        this._drawPerson(ctx, pt.x, pt.y, w.shirt, 0.9);
      }
      for (const c of sc.cars) {
        const lateral = sc.driveSign * c.dir * LANE;
        const pt = this.at(route, c.s, lateral);
        const heading = pt.heading + (c.dir === 1 ? 0 : 180);
        this._drawCar(ctx, pt.x, pt.y, heading - this.rotation, { color: c.color, braking: c.braking, lights: sc.lightsOn });
      }
    }

    // the taxi (drawn where the camera is, nudged into the correct lane)
    const car = sc.car;
    const o = this.leftOffset(car.heading, car.lateral);
    this._drawCar(ctx, this.W / 2 + o.x, this.H / 2 + o.y, car.heading - this.rotation, {
      color: '#15181d', taxi: true, braking: car.braking, lights: sc.lightsOn, skid: car.skid,
    });
  }

  _drawCar(ctx, x, y, headingDeg, o) {
    const L = CAR_SPEC.length * this.kv / this.mpp;
    const Wd = CAR_SPEC.width * this.kv / this.mpp;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(toRad(headingDeg));
    // shadow
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(-Wd / 2 + 1.5, -L / 2 + 2, Wd, L);
    // body
    ctx.fillStyle = o.color;
    roundRect(ctx, -Wd / 2, -L / 2, Wd, L, Wd * 0.28);
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.stroke();
    // windscreen + rear window
    ctx.fillStyle = 'rgba(150,200,235,0.75)';
    roundRect(ctx, -Wd * 0.38, -L * 0.22, Wd * 0.76, L * 0.16, 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(100,140,170,0.7)';
    roundRect(ctx, -Wd * 0.34, L * 0.18, Wd * 0.68, L * 0.1, 2);
    ctx.fill();
    if (o.taxi) {
      ctx.fillStyle = '#ffcc00'; // roof sign
      roundRect(ctx, -Wd * 0.28, -L * 0.02, Wd * 0.56, L * 0.12, 1.5);
      ctx.fill();
    }
    // lights
    const lw = Math.max(2, Wd * 0.2);
    const lh = Math.max(1.5, L * 0.05);
    ctx.fillStyle = o.lights ? '#fff6c8' : '#e9e4c0';
    ctx.fillRect(-Wd / 2 + 1, -L / 2, lw, lh);
    ctx.fillRect(Wd / 2 - 1 - lw, -L / 2, lw, lh);
    ctx.fillStyle = o.braking ? '#ff2a2a' : '#7a1515';
    ctx.fillRect(-Wd / 2 + 1, L / 2 - lh, lw, lh);
    ctx.fillRect(Wd / 2 - 1 - lw, L / 2 - lh, lw, lh);
    if (o.skid) {
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(-Wd / 2, L / 2);
      ctx.lineTo(-Wd / 2, L / 2 + L * 0.8);
      ctx.moveTo(Wd / 2, L / 2);
      ctx.lineTo(Wd / 2, L / 2 + L * 0.8);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawPerson(ctx, x, y, color, scale = 1) {
    const r = Math.max(2.2, 0.45 * this.kv / this.mpp) * scale;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, y, r * 1.3, r, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f0c8a0';
    ctx.beginPath();
    ctx.arc(x, y, r * 0.65, 0, Math.PI * 2);
    ctx.fill();
  }

  _drawCrossings(ctx, sc, route) {
    for (const z of route.crossings) {
      if (Math.abs(z.dist - sc.s) > 140) continue;
      const centre = route.positionAt(z.dist);
      const base = this.project(centre);
      const h = toRad(centre.heading - this.rotation);
      const fwd = { x: Math.sin(h), y: -Math.cos(h) };
      const left = { x: -Math.cos(h), y: -Math.sin(h) };
      const pm = this.kv / this.mpp; // pixels per metre
      ctx.save();
      ctx.translate(base.x, base.y);
      ctx.rotate(Math.atan2(fwd.y, fwd.x) + Math.PI / 2);
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      for (let m = -4.4; m <= 4.4; m += 1.1) ctx.fillRect(m * pm - 0.3 * pm, -1.5 * pm, 0.6 * pm, 3 * pm);
      ctx.restore();
      // belisha beacons (orange globes) either side
      ctx.fillStyle = '#ff9f1a';
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(base.x + left.x * pm * 5.6 * side, base.y + left.y * pm * 5.6 * side, Math.max(2.5, pm * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
      // pedestrian on / waiting at the crossing
      const st = sc.crossingStates.get(z.id);
      if (st && (st.phase === 'wait' || st.phase === 'cross')) {
        const lat = (st.phase === 'wait' ? 0 : st.p) * 10.4 - 5.2;
        const side = st.dirSign;
        this._drawPerson(ctx, base.x + left.x * pm * lat * side, base.y + left.y * pm * lat * side, st.shirt, 1.1);
      }
    }
  }

  _drawLights(ctx, sc, route) {
    for (const l of route.lights) {
      if (Math.abs(l.dist - sc.s) > 160) continue;
      const stateNow = lightState(l, sc.t);
      const centre = route.positionAt(l.dist);
      const base = this.project(centre);
      const h = toRad(centre.heading - this.rotation);
      const left = { x: -Math.cos(h), y: -Math.sin(h) };
      const fwd = { x: Math.sin(h), y: -Math.cos(h) };
      const pm = this.kv / this.mpp;
      const side = sc.driveSign; // stop line on our side of the road
      // stop line across our lane
      ctx.save();
      ctx.translate(base.x + left.x * pm * LANE * side, base.y + left.y * pm * LANE * side);
      ctx.rotate(Math.atan2(fwd.y, fwd.x) + Math.PI / 2);
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.fillRect(-1.6 * pm, -0.2 * pm, 3.2 * pm, 0.4 * pm);
      ctx.restore();
      // signal head at the kerb, a little beyond the line
      const hx = base.x + left.x * pm * 5 * side + fwd.x * pm * 3;
      const hy = base.y + left.y * pm * 5 * side + fwd.y * pm * 3;
      const r = Math.max(2.5, 0.45 * pm);
      ctx.fillStyle = '#111';
      roundRect(ctx, hx - r * 1.1, hy - r * 3.2, r * 2.2, r * 6.4, r * 0.8);
      ctx.fill();
      const lamps = [['red', '#ff3b30'], ['amber', '#ffb400'], ['green', '#2ee05a']];
      lamps.forEach(([name, col], i) => {
        ctx.fillStyle = name === stateNow ? col : '#2a2a2a';
        ctx.beginPath();
        ctx.arc(hx, hy + (i - 1) * r * 2.1, r * 0.8, 0, Math.PI * 2);
        ctx.fill();
      });
    }
  }

  _drawPin(ctx, pin) {
    const p = this.project(pin.pos);
    const margin = 46;
    let x = p.x;
    let y = p.y;
    const off = x < margin || y < margin || x > this.W - margin || y > this.H - margin;
    if (off) {
      x = clamp(x, margin, this.W - margin);
      y = clamp(y, margin + 60, this.H - margin - 40);
    }
    ctx.save();
    ctx.translate(x, y);
    const col = pin.kind === 'pickup' ? '#22c55e' : '#ef4444';
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath();
    ctx.ellipse(0, 2, 11, 4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(-18, -20, -14, -44, 0, -44);
    ctx.bezierCurveTo(14, -44, 18, -20, 0, 0);
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 16px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(pin.kind === 'pickup' ? '🧍' : '⚑', 0, -27);
    if (off) {
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.fillStyle = 'rgba(0,0,0,0.65)';
      const label = pin.label || '';
      const w = ctx.measureText(label).width + 10;
      ctx.fillRect(-w / 2, 6, w, 16);
      ctx.fillStyle = '#fff';
      ctx.fillText(label, 0, 14);
    }
    ctx.restore();
  }

  // ======================================================================== FX

  /** Night darkness, headlights, weather. Called every frame (every 2nd on Low). */
  drawFx(sc, dt) {
    const q = QUALITY[this.quality];
    this.frame++;
    if (q.everyOther && this.frame % 2) return;
    const ctx = this.fx;
    const k = q.fxScale;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, this.W, this.H);
    const W = this.W;
    const H = this.H;
    const pm = 1 / this.mpp; // pixels per (real) metre
    const car = sc.car;
    const co = this.leftOffset(car.heading, car.lateral);
    const cx = W / 2 + co.x;
    const cy = H / 2 + co.y;
    const hr = toRad(car.heading - this.rotation);
    const fwd = { x: Math.sin(hr), y: -Math.cos(hr) };
    const night = sc.night;

    // ---- darkness with light cut-outs
    if (night > 0.03) {
      ctx.fillStyle = `rgba(5,9,34,${0.72 * night})`;
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'destination-out';
      const hole = (x, y, r, a) => {
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, `rgba(0,0,0,${a})`);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      };
      hole(cx, cy, 16 * pm * this.kv, 0.7); // glow around the taxi
      hole(cx + fwd.x * 18 * pm, cy + fwd.y * 18 * pm, 20 * pm, 0.95); // headlight beams
      hole(cx + fwd.x * 40 * pm, cy + fwd.y * 40 * pm, 26 * pm, 0.8);
      if (sc.route && sc.showTraffic) {
        // street lamps: pools of light spaced along the road
        let n = 0;
        const first = Math.ceil((sc.s - 120) / 55) * 55;
        for (let d = first; d < sc.s + 220 && n < q.lamps; d += 55, n++) {
          if (d < 0 || d > sc.route.length) continue;
          const side = n % 2 ? 1 : -1;
          const pt = this.at(sc.route, d, side * 6);
          hole(pt.x, pt.y, 17 * pm, 0.6);
        }
        // AI headlights (cap by quality)
        let m = 0;
        for (const c of sc.cars) {
          if (m++ >= q.aiLights) break;
          const pt = this.at(sc.route, c.s, sc.driveSign * c.dir * LANE);
          const h = toRad(pt.heading + (c.dir === 1 ? 0 : 180) - this.rotation);
          hole(pt.x + Math.sin(h) * 9 * pm, pt.y - Math.cos(h) * 9 * pm, 11 * pm, 0.7);
        }
      }
      // warm additive glow on top of the cut-outs
      ctx.globalCompositeOperation = 'lighter';
      const glow = (x, y, r, rgba) => {
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, rgba);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      };
      glow(cx + fwd.x * 22 * pm, cy + fwd.y * 22 * pm, 24 * pm, `rgba(255,236,170,${0.22 * night})`);
      if (sc.route && sc.showTraffic) {
        for (const l of sc.route.lights) {
          if (Math.abs(l.dist - sc.s) > 160) continue;
          const st = lightState(l, sc.t);
          const pt = this.at(sc.route, l.dist, sc.driveSign * 5);
          const col = st === 'red' ? '255,60,50' : st === 'amber' ? '255,180,0' : '60,230,100';
          glow(pt.x, pt.y, 12 * pm * this.kv, `rgba(${col},${0.5 * night})`);
        }
      }
      ctx.globalCompositeOperation = 'source-over';
    }

    // ---- weather
    const wt = sc.weather;
    const inten = sc.weatherIntensity;
    if (inten > 0.02 && wt !== 'clear') {
      if (wt === 'fog') {
        ctx.fillStyle = `rgba(200,206,212,${0.62 * inten})`;
        ctx.fillRect(0, 0, W, H);
        ctx.globalCompositeOperation = 'destination-out';
        const r = (28 + 80 * sc.visibility) * pm;
        const g = ctx.createRadialGradient(cx, cy, r * 0.15, cx, cy, r);
        g.addColorStop(0, `rgba(0,0,0,${0.85 * inten})`);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
        ctx.globalCompositeOperation = 'source-over';
      } else {
        ctx.fillStyle = `rgba(20,30,60,${0.12 * inten})`;
        ctx.fillRect(0, 0, W, H);
        this._drawRain(ctx, wt, inten, dt || 0.016);
      }
    }
  }

  _drawRain(ctx, kind, intensity, dt) {
    const q = QUALITY[this.quality];
    const target = Math.round((kind === 'rain' ? 170 : 60) * q.rain * intensity);
    while (this.drops.length < target) {
      this.drops.push({ x: Math.random() * this.W, y: Math.random() * this.H, v: 0.8 + Math.random() * 0.5, l: 8 + Math.random() * 10 });
    }
    if (this.drops.length > target) this.drops.length = target;
    const fall = (kind === 'rain' ? 1100 : 600) * dt;
    const slant = -0.18;
    ctx.strokeStyle = kind === 'rain' ? 'rgba(200,220,255,0.55)' : 'rgba(210,225,255,0.35)';
    ctx.lineWidth = kind === 'rain' ? 1.3 : 1;
    ctx.beginPath();
    for (const d of this.drops) {
      d.y += fall * d.v;
      d.x += fall * d.v * slant;
      if (d.y > this.H || d.x < -20) {
        d.y = -20;
        d.x = Math.random() * (this.W + 40);
      }
      ctx.moveTo(d.x, d.y);
      ctx.lineTo(d.x + d.l * slant, d.y + d.l);
    }
    ctx.stroke();
  }

  // ==================================================================== MINIMAP

  drawMini(sc) {
    const ctx = this.mini;
    const S = this.cMini.width;
    const r = S / 2;
    const scale = 0.28; // px per metre => ~ 250 m radius
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, S, S);
    ctx.save();
    ctx.beginPath();
    ctx.arc(r, r, r - 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = sc.night > 0.5 ? '#141c2b' : '#27384f';
    ctx.fillRect(0, 0, S, S);
    // rings
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    for (const m of [80, 160]) {
      ctx.beginPath();
      ctx.arc(r, r, m * scale, 0, Math.PI * 2);
      ctx.stroke();
    }
    const origin = sc.car.pos;
    const hdg = toRad(sc.car.heading);
    const kLng = Math.cos(toRad(origin.lat)) * 111320;
    const toXY = (p) => {
      const dx = (p.lng - origin.lng) * kLng;
      const dy = (origin.lat - p.lat) * 110574;
      // rotate so the car's heading points up
      const c = Math.cos(hdg);
      const s = Math.sin(hdg);
      return { x: r + (dx * c + dy * s) * scale, y: r + (-dx * s + dy * c) * scale };
    };
    const route = sc.route;
    if (route) {
      const i0 = route.indexAt(Math.max(0, sc.s - 320));
      const i1 = Math.min(route.path.length - 1, route.indexAt(sc.s + 600) + 1);
      const path = (from, to, col, w) => {
        ctx.strokeStyle = col;
        ctx.lineWidth = w;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        for (let i = from; i <= to; i++) {
          const p = toXY(route.path[i]);
          i === from ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      };
      const iNow = route.indexAt(sc.s);
      path(i0, iNow, 'rgba(160,170,190,0.6)', 3);
      path(iNow, i1, '#4da3ff', 4);
      if (sc.showTraffic) {
        for (const l of route.lights) {
          if (Math.abs(l.dist - sc.s) > 300) continue;
          const p = toXY(route.positionAt(l.dist));
          ctx.fillStyle = { red: '#ff3b30', amber: '#ffb400', green: '#2ee05a' }[lightState(l, sc.t)];
          ctx.beginPath();
          ctx.arc(p.x, p.y, 2.6, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = '#ddd';
        for (const c of sc.cars) {
          const p = toXY(route.positionAt(c.s));
          ctx.fillRect(p.x - 1.5, p.y - 1.5, 3, 3);
        }
      }
    }
    for (const pin of sc.pins) {
      const p = toXY(pin.pos);
      const dx = p.x - r;
      const dy = p.y - r;
      const dist = Math.hypot(dx, dy);
      const k2 = dist > r - 12 ? (r - 12) / dist : 1;
      ctx.fillStyle = pin.kind === 'pickup' ? '#22c55e' : '#ef4444';
      ctx.beginPath();
      ctx.arc(r + dx * k2, r + dy * k2, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    // car arrow
    ctx.fillStyle = '#ffcc00';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(r, r - 9);
    ctx.lineTo(r + 6, r + 7);
    ctx.lineTo(r, r + 3);
    ctx.lineTo(r - 6, r + 7);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // north marker
    const n = { x: r - Math.sin(hdg) * (r - 12), y: r - Math.cos(hdg) * (r - 12) };
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', n.x, n.y);
    ctx.restore();
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(r, r, r - 2, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
