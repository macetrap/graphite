// Scale the case around the silhouette of TI's 373 × 832 front image.
const faceWidth = 373;
const faceHeight = 832;
const outline = [
  [48, 1], [324, 1], [339, 7], [354, 23], [364, 52], [366, 75],
  [366, 230], [369, 450], [371, 660], [371, 776], [366, 795],
  [357, 809], [347, 819], [332, 827], [321, 830], [49, 830],
  [39, 827], [24, 819], [13, 809], [5, 795], [1, 776],
  [1, 660], [2, 450], [5, 230], [5, 75], [7, 52], [19, 23], [34, 7],
];
const outlineClip = 'polygon(' + outline.map(([x, y]) =>
  `${x / faceWidth * 100}% ${y / faceHeight * 100}%`).join(', ') + ')';

function makeCase() {
  const parts = document.createDocumentFragment();
  const back = document.createElement('span');
  back.className = 'model-back';
  back.style.clipPath = outlineClip;
  parts.append(back);

  for (const [index, [x, y]] of outline.entries()) {
    const [nextX, nextY] = outline[(index + 1) % outline.length];
    const dx = nextX - x;
    const dy = nextY - y;
    const length = Math.hypot(dx, dy);
    const wall = document.createElement('span');
    wall.className = 'model-wall';
    wall.style.left = `${x / faceWidth * 100}%`;
    wall.style.top = `${y / faceHeight * 100}%`;
    wall.style.width = `calc(${length / faceWidth * 100}% + 0.6px)`;
    wall.style.transform = `rotateZ(${Math.atan2(dy, dx)}rad) rotateX(-90deg)`;
    const light = Math.max(0, (dy * .8 - dx * .6) / length);
    wall.style.setProperty('--case-lightness', `${11 + 15 * light}%`);
    parts.append(wall);
  }
  return parts;
}

for (const model of document.querySelectorAll('.calc-model')) {
  const housing = document.createElement('span');
  housing.className = 'model-housing';
  housing.setAttribute('aria-hidden', 'true');
  housing.append(makeCase());
  model.prepend(housing);
}
