/**
 * car.js - the player's taxi: a simple but physically-motivated model that
 * drives along a Route (so it always follows real streets).
 *
 *   m * dv/dt = F_engine - F_drag - F_rolling - F_brake
 *
 *   F_engine  = min(P / v, F_traction * grip) * throttle     (power- then traction-limited)
 *   F_drag    = 0.5 * rho * CdA * v^2
 *   F_rolling = Crr * m * g
 *   F_brake   = brake pedal * F_brakeMax * grip              (+ handbrake)
 *
 * Steering is implicit (the route is the road), but the road's geometry limits
 * cornering: each corner has a radius, and sqrt(a_lat * R) is the safe speed.
 * With "cornering assist" on the car auto-brakes for corners; with it off, taking
 * a corner too fast produces a `cornering` event (skid + speed scrub) that the
 * rules/rating code penalises.
 */
import { clamp, lerpAngle, MS_TO_MPH } from './util.js';

export const CAR_SPEC = {
  mass: 1700, // kg, taxi + driver
  power: 105000, // W at the wheels
  tractionForce: 6200, // N (max drive force at low speed)
  cdA: 0.8, // drag coefficient * frontal area, m^2
  airDensity: 1.225,
  crr: 0.013, // rolling resistance coefficient
  brakeForce: 14000, // N at full pedal on dry road
  engineBrake: 0.5, // m/s^2 when coasting
  g: 9.81,
  length: 4.6, // m
  width: 1.9, // m
};

export class Car {
  /** @param {{maxSpeedMs?: number}} [opts] */
  constructor(opts = {}) {
    this.maxSpeed = opts.maxSpeedMs || 60 / MS_TO_MPH;
    this.route = null;
    this.s = 0; // progress along the route, metres
    this.speed = 0; // m/s (never negative: no reversing on rails)
    this.accel = 0; // last acceleration, m/s^2 (for HUD / sound / brake-lights)
    this.heading = 0; // degrees, smoothed
    this.pos = { lat: 51.5074, lng: -0.1278 };
    this.distanceTravelled = 0; // metres since reset
    this.braking = false;
    this._lastCornerHit = -1;
    this._skid = 0; // seconds of skid left (for visuals/sound)
  }

  /** Park the car at a location with no route. */
  place(latlng, heading = 0) {
    this.route = null;
    this.s = 0;
    this.speed = 0;
    this.accel = 0;
    this.pos = { lat: latlng.lat, lng: latlng.lng };
    this.heading = heading;
  }

  /** Start following a new route from its beginning, keeping current speed. */
  setRoute(route, { keepSpeed = false } = {}) {
    this.route = route;
    this.s = 0;
    if (!keepSpeed) this.speed = 0;
    this._lastCornerHit = -1;
    const p = route.positionAt(0);
    this.pos = { lat: p.lat, lng: p.lng };
    this.heading = p.heading;
  }

  get remaining() {
    return this.route ? Math.max(0, this.route.length - this.s) : 0;
  }
  get skidding() {
    return this._skid > 0;
  }

  /**
   * Advance the simulation by dt seconds.
   * @param {number} dt
   * @param {{throttle:number, brake:number, handbrake:boolean, target?:number}} input
   *        `target` (m/s) switches to autopilot speed control.
   * @param {{grip:number, assist:boolean}} env
   * @returns {{events: object[]}}
   */
  update(dt, input, env = { grip: 1, assist: true }) {
    const events = [];
    const route = this.route;
    const grip = env.grip ?? 1;
    const spec = CAR_SPEC;
    let throttle = input.throttle || 0;
    let brake = input.brake || 0;
    let handbrake = !!input.handbrake;
    const autopilot = input.target !== undefined;
    if (autopilot) {
      throttle = clamp((input.target - this.speed) * 0.8, 0, 1);
      brake = clamp((this.speed - input.target) * 0.5, 0, 0.6);
    }

    const v = this.speed;
    // --- forces
    let drive = 0;
    if (throttle > 0 && v < this.maxSpeed) {
      drive = Math.min(spec.tractionForce * grip, spec.power / Math.max(v, 2)) * throttle;
    }
    const drag = 0.5 * spec.airDensity * spec.cdA * v * v;
    const rolling = v > 0.05 ? spec.crr * spec.mass * spec.g : 0;
    let brakeF = brake * spec.brakeForce * grip;
    if (handbrake) brakeF += spec.brakeForce * 0.7 * grip;
    let a = (drive - drag - rolling - brakeF) / spec.mass;
    if (throttle === 0 && brake === 0 && !handbrake && v > 0.2) a -= spec.engineBrake;
    this.braking = brakeF > 1500 || (a < -2.5 && v > 1);

    let nv = Math.max(0, v + a * dt);
    let realAccel = (nv - v) / dt;

    if (route) {
      // --- corner limiting (assist / autopilot) and end-of-route stop
      const brakeDecel = (spec.brakeForce * grip) / spec.mass;
      const endAllowed = Math.sqrt(2 * 4.5 * Math.max(0, route.length - this.s));
      let allowed = endAllowed;
      if (env.assist || autopilot) {
        allowed = Math.min(allowed, route.cornerLimit(this.s, 260, brakeDecel * 0.55, grip));
      }
      if (nv > allowed) {
        // auto-brake overrides the throttle: decelerate from the *previous* speed
        const slow = Math.min(nv, Math.max(allowed, v - brakeDecel * 0.7 * dt));
        realAccel = (slow - v) / dt;
        nv = slow;
        this.braking = true;
      }

      // --- unsafe cornering detection (only matters when assist is off):
      // judged at the moment the car reaches each corner.
      for (let i = route.firstCornerIndex(this.s - 4); i < route.corners.length; i++) {
        const c = route.corners[i];
        if (c.dist - this.s > 0.5) break;
        if (i <= this._lastCornerHit) continue;
        this._lastCornerHit = i;
        const safe = c.safe * Math.sqrt(grip);
        const ratio = nv / safe;
        if (ratio > 1.3) {
          events.push({ type: 'cornering', ratio, severity: ratio > 1.8 ? 2 : 1 });
          nv *= ratio > 1.8 ? 0.55 : 0.8; // scrub speed in the slide
          this._skid = 1.2;
        }
      }

      // --- integrate position
      this.s += ((v + nv) / 2) * dt;
      this.distanceTravelled += ((v + nv) / 2) * dt;
      if (route.length - this.s < 1.2 && nv < 1.5) {
        this.distanceTravelled += route.length - this.s;
        this.s = route.length;
        nv = 0;
        realAccel = 0;
      }
      if (this.s >= route.length) {
        this.s = route.length;
        nv = 0;
      }
      // --- pose
      const p = route.positionAt(this.s);
      const ahead = route.positionAt(Math.min(route.length, this.s + 6));
      this.pos = { lat: p.lat, lng: p.lng };
      const wantHeading = ahead.heading;
      this.heading = lerpAngle(this.heading, wantHeading, clamp(dt * 8, 0, 1));
    } else {
      nv = Math.max(0, nv - 8 * dt);
    }
    this.speed = nv;
    this.accel = realAccel;
    if (this._skid > 0) this._skid = Math.max(0, this._skid - dt);
    return { events };
  }

  /** Hard impact: set speed and apply a short skid flag. */
  impact(newSpeed) {
    this.speed = Math.max(0, newSpeed);
    this._skid = 0.6;
  }
}
