import './calculator.js';
import './playground.js';

const screens = {
  chat: {
    alt: 'Graphite’s calculator chat screen with a question and a generated response',
    description: 'Press 2nd, then ALPHA to lock letter entry. Press ENTER to submit.',
  },
  stats: {
    alt: 'Graphite calculator chat with a sidebar showing generation statistics',
    description: 'The optional sidebar shows character throughput, elapsed time and selected-character confidence as the model runs.',
  },
  modes: {
    alt: 'Calculator settings menu listing Quality, Balanced, Fast and Turbo',
    description: 'Graphite 1.4 starts in Quality mode. Balanced, Fast and Turbo trade numerical precision for speed and keep the full four-layer model.',
  },
};

const controls = [...document.querySelectorAll('[data-screen]')];
const capture = document.querySelector('#capture');
const description = document.querySelector('#screen-description');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
let screenRequest = 0;
let screenAnimation;

for (const button of controls) {
  button.addEventListener('click', async () => {
    const key = button.dataset.screen;
    if (button.getAttribute('aria-pressed') === 'true') {
      screenRequest++;
      return;
    }
    const request = ++screenRequest;
    const source = `assets/ce14-${key}.png`;
    const next = new Image();
    next.src = source;
    try {
      await next.decode();
    } catch {
      if (request === screenRequest) description.textContent = 'This capture could not load. Select the screen again to retry.';
      return;
    }
    if (request !== screenRequest) return;
    const screen = screens[key];
    for (const control of controls) control.setAttribute('aria-pressed', String(button === control));
    capture.src = source;
    capture.alt = screen.alt;
    description.textContent = screen.description;
    screenAnimation?.cancel();
    if (!motion.matches && capture.animate) {
      screenAnimation = capture.animate([{ opacity: .3 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
    }
  });
}

const stage = document.querySelector('.hero-stage');
const field = document.querySelector('.field');
const fieldMode = document.querySelector('.field-mode');
const context = field.getContext('2d');
const target = { x: 0, y: 0, scroll: 0, mode: 0 };
const view = { ...target };
let frame = 0;
let width = 0;
let height = 0;
let ratio = 1;
let onScreen = true;

function resizeField() {
  width = stage.clientWidth;
  height = stage.clientHeight;
  ratio = Math.min(1.8, devicePixelRatio || 1);
  field.width = Math.round(width * ratio);
  field.height = Math.round(height * ratio);
  updateScroll();
}

function updateScroll() {
  if (motion.matches) return schedule();
  target.scroll = Math.max(0, Math.min(1, -stage.getBoundingClientRect().top / Math.max(1, height)));
  if (onScreen) schedule();
}

function drawField() {
  if (!context || !width || !height) return;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  const mobile = width < 600;
  const scale = Math.min(width * (mobile ? .87 : .58), height * 1.03);
  const originX = width * (mobile ? .64 : .75) + view.x * 17;
  const originY = height * (mobile ? .5 : .53) + view.y * 13 - view.scroll * 26;
  const pitch = .43 + view.y * .04;
  const yaw = -.3 + view.mode * .79 + view.x * .1;
  const sine = Math.sin(yaw);
  const cosine = Math.cos(yaw);

  const light = context.createRadialGradient(originX, originY, 0, originX, originY, scale * .7);
  light.addColorStop(0, '#66794049');
  light.addColorStop(1, '#29301b00');
  context.fillStyle = light;
  context.fillRect(0, 0, width, height);

  context.strokeStyle = '#c9e78030';
  context.lineWidth = .7;
  context.setLineDash([3, 5]);
  for (const ring of [.46, .69, .94, 1.18]) {
    context.beginPath();
    context.ellipse(originX, originY, scale * ring * .48, scale * ring * .35, -.2, 0, Math.PI * 2);
    context.stroke();
  }
  context.setLineDash([]);

  const density = mobile ? 39 : 55;
  for (let row = 0; row <= density; row++) {
    const baseY = row / density * 2 - 1;
    for (let col = 0; col <= density; col++) {
      const baseX = col / density * 2 - 1;
      const radius = Math.hypot(baseX, baseY);
      if (radius > 1) continue;
      const angle = Math.atan2(baseY, baseX);
      const waveform = Math.cos(radius * (15 - view.mode * 4) - view.scroll * 5 + angle * view.mode * 3);
      const dome = Math.sqrt(Math.max(0, 1 - radius * radius)) * .52;
      const z = dome + waveform * .055;
      const x = baseX * cosine - baseY * sine;
      const y = baseX * sine + baseY * cosine;
      const screenX = originX + x * scale * .5;
      const screenY = originY + (y * pitch - z * .45 + .12) * scale * .65;
      const alpha = .14 + (waveform + 1) * .11 + (1 - radius) * .2;
      const size = waveform > .72 ? 2 : 1.15;
      context.fillStyle = `rgba(194,225,124,${alpha})`;
      context.fillRect(screenX, screenY, size, size);
    }
  }
}

function paint() {
  frame = 0;
  let moving = false;
  for (const key of Object.keys(target)) {
    const desired = motion.matches && key !== 'mode' ? 0 : target[key];
    const difference = desired - view[key];
    if (motion.matches || Math.abs(difference) < .002) view[key] = desired;
    else {
      view[key] += difference * .17;
      moving = true;
    }
  }
  stage.style.setProperty('--tilt-x', `${5 - view.y * 10}deg`);
  stage.style.setProperty('--tilt-y', `${-13 + view.x * 10}deg`);
  stage.style.setProperty('--hero-scroll', view.scroll);
  drawField();
  if (moving && onScreen) schedule();
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(paint);
}

new ResizeObserver(resizeField).observe(stage);
new IntersectionObserver(([entry]) => {
  onScreen = entry.isIntersecting;
  if (onScreen) updateScroll();
}).observe(stage);

stage.addEventListener('pointermove', (event) => {
  if (motion.matches || event.pointerType === 'touch') return;
  const bounds = stage.getBoundingClientRect();
  target.x = (event.clientX - bounds.left) / width * 2 - 1;
  target.y = (event.clientY - bounds.top) / height * 2 - 1;
  schedule();
});
stage.addEventListener('pointerleave', () => {
  target.x = 0;
  target.y = 0;
  schedule();
});
fieldMode.addEventListener('click', () => {
  target.mode = 1 - target.mode;
  fieldMode.setAttribute('aria-pressed', String(Boolean(target.mode)));
  schedule();
});
motion.addEventListener('change', updateScroll);
window.addEventListener('scroll', updateScroll, { passive: true });
