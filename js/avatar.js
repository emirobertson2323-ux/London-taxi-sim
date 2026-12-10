/**
 * avatar.js - placeholder passenger portraits drawn with canvas paths.
 * Colours, hair and accessories come from the passenger object, and the face
 * follows their current mood.
 */

/**
 * @param {HTMLCanvasElement} canvas
 * @param {object} p passenger (see dialogue.js createPassenger)
 * @param {number} [mood] 0..100 (defaults to p.mood)
 */
export function drawAvatar(canvas, p, mood = p.mood) {
  const ctx = canvas.getContext('2d');
  const S = canvas.width;
  const k = S / 96;
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.clearRect(0, 0, 96, 96);

  // background
  const bg = ctx.createLinearGradient(0, 0, 0, 96);
  bg.addColorStop(0, '#2b3a55');
  bg.addColorStop(1, '#1a2336');
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.arc(48, 48, 47, 0, Math.PI * 2);
  ctx.fill();
  ctx.save();
  ctx.beginPath();
  ctx.arc(48, 48, 47, 0, Math.PI * 2);
  ctx.clip();

  // shoulders / shirt
  ctx.fillStyle = p.shirt;
  ctx.beginPath();
  ctx.ellipse(48, 100, 36, 28, 0, Math.PI, 0);
  ctx.fill();
  // neck
  ctx.fillStyle = shade(p.skin, -18);
  ctx.fillRect(41, 60, 14, 14);

  // hair (back layer for long hair)
  if (p.hairStyle === 1) {
    ctx.fillStyle = p.hair;
    ctx.beginPath();
    ctx.ellipse(48, 48, 25, 28, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(23, 46, 50, 30);
  }

  // head
  ctx.fillStyle = p.skin;
  ctx.beginPath();
  ctx.ellipse(48, 46, 19, 22, 0, 0, Math.PI * 2);
  ctx.fill();

  // hair (front)
  ctx.fillStyle = p.hair;
  if (p.hairStyle === 0) {
    ctx.beginPath();
    ctx.ellipse(48, 33, 20, 12, 0, Math.PI, 0);
    ctx.fill();
  } else if (p.hairStyle === 1) {
    ctx.beginPath();
    ctx.ellipse(48, 32, 21, 13, 0, Math.PI, 0);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.ellipse(48, 30, 19, 7, 0, Math.PI, 0);
    ctx.fill();
  }

  // face features by mood
  const happy = mood >= 66;
  const upset = mood < 40;
  const eyeY = 46;
  if (p.personality === 'chilled') {
    ctx.fillStyle = '#111'; // sunglasses
    roundBox(ctx, 31, eyeY - 5, 14, 8, 3);
    roundBox(ctx, 51, eyeY - 5, 14, 8, 3);
    ctx.fillRect(44, eyeY - 3, 8, 2);
  } else {
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.ellipse(40, eyeY, 4.2, 3.6, 0, 0, Math.PI * 2);
    ctx.ellipse(56, eyeY, 4.2, 3.6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#222';
    ctx.beginPath();
    ctx.arc(40.5, eyeY + 0.5, 2, 0, Math.PI * 2);
    ctx.arc(55.5, eyeY + 0.5, 2, 0, Math.PI * 2);
    ctx.fill();
  }
  // eyebrows
  ctx.strokeStyle = shade(p.hair, -10);
  ctx.lineWidth = 2;
  ctx.beginPath();
  const tilt = upset || p.personality === 'grumpy' ? 3 : happy ? -1.5 : 0;
  ctx.moveTo(34, eyeY - 8 + tilt);
  ctx.lineTo(45, eyeY - 8 - tilt);
  ctx.moveTo(62, eyeY - 8 + tilt);
  ctx.lineTo(51, eyeY - 8 - tilt);
  ctx.stroke();
  // nose
  ctx.strokeStyle = shade(p.skin, -35);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(48, 48);
  ctx.lineTo(46, 55);
  ctx.lineTo(50, 55);
  ctx.stroke();
  // mouth
  ctx.strokeStyle = '#7a2b2b';
  ctx.fillStyle = '#7a2b2b';
  ctx.lineWidth = 2;
  ctx.beginPath();
  if (happy) {
    ctx.arc(48, 58, 7, 0.1 * Math.PI, 0.9 * Math.PI);
    ctx.stroke();
    if (p.personality === 'chatty') {
      ctx.beginPath();
      ctx.ellipse(48, 62, 5, 3, 0, 0, Math.PI);
      ctx.fill();
    }
  } else if (upset) {
    ctx.arc(48, 66, 7, 1.15 * Math.PI, 1.85 * Math.PI);
    ctx.stroke();
  } else {
    ctx.moveTo(42, 63);
    ctx.lineTo(54, 63);
    ctx.stroke();
  }

  // accessories by personality
  if (p.personality === 'tourist') {
    ctx.fillStyle = '#d9a441'; // sun hat
    ctx.beginPath();
    ctx.ellipse(48, 30, 30, 5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(48, 28, 16, 9, 0, Math.PI, 0);
    ctx.fill();
    ctx.fillStyle = '#222'; // camera strap + camera
    ctx.fillRect(40, 76, 16, 10);
    ctx.fillStyle = '#888';
    ctx.beginPath();
    ctx.arc(48, 81, 3.5, 0, Math.PI * 2);
    ctx.fill();
  } else if (p.personality === 'quiet') {
    ctx.strokeStyle = '#222'; // headphones
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(48, 44, 22, Math.PI * 1.05, Math.PI * 1.95);
    ctx.stroke();
    ctx.fillStyle = '#222';
    roundBox(ctx, 25, 42, 7, 14, 3);
    roundBox(ctx, 64, 42, 7, 14, 3);
  } else if (p.personality === 'hurry') {
    ctx.fillStyle = '#7fd4ff'; // sweat drop
    ctx.beginPath();
    ctx.moveTo(70, 34);
    ctx.quadraticCurveTo(75, 42, 70, 46);
    ctx.quadraticCurveTo(65, 42, 70, 34);
    ctx.fill();
  }
  ctx.restore();
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(48, 48, 46, 0, Math.PI * 2);
  ctx.stroke();
}

function roundBox(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  ctx.fill();
}

/** Lighten/darken a #rrggbb colour by `amt` (-255..255). */
function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v) => Math.max(0, Math.min(255, v + amt));
  return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`;
}
