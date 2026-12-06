const form = document.querySelector('#prompt-form');
const input = document.querySelector('#prompt');
const consoleView = document.querySelector('#console');
const idle = document.querySelector('#console-idle');
const transcript = document.querySelector('#transcript');
const state = document.querySelector('#state');
const progress = document.querySelector('#progress');
const run = document.querySelector('#run');
const stop = document.querySelector('#stop');
const reset = document.querySelector('#reset');
const creativity = document.querySelector('#creativity');
let worker;
let job;
let sequence = 0;
let isWarm = false;

function status(text, mode = 'idle') {
  state.textContent = text;
  state.dataset.state = mode;
}

function setBusy(busy) {
  run.hidden = busy;
  stop.hidden = !busy;
  stop.disabled = false;
  input.readOnly = busy;
  creativity.disabled = busy;
  reset.disabled = !busy && !transcript.children.length && state.dataset.state !== 'error';
}

function follow(shouldFollow = true) {
  if (shouldFollow) consoleView.scrollTop = consoleView.scrollHeight;
}

function makeTurn(prompt) {
  const turn = document.createElement('article');
  turn.className = 'turn';
  const entries = ['You', 'Graphite'].map((role) => {
    const row = document.createElement('p');
    const label = document.createElement('span');
    label.className = 'turn-label';
    label.textContent = role;
    const content = document.createElement('span');
    row.append(label, content);
    turn.append(row);
    return content;
  });
  entries[0].textContent = prompt;
  entries[1].className = 'turn-answer';
  const meta = document.createElement('small');
  meta.className = 'turn-meta';
  turn.append(meta);
  transcript.append(turn);
  idle.hidden = true;
  follow();
  return { answer: entries[1], meta };
}

function releaseWorker() {
  worker?.terminate();
  worker = undefined;
  isWarm = false;
}

function complete({ stopped = false, count = 0, duration = 0, error = '' } = {}) {
  if (!job) return;
  const restoreFocus = document.activeElement === stop;
  if (error) {
    input.value = job.prompt;
    job.meta.textContent = error;
    progress.value = 0;
    status(error, 'error');
  } else if (stopped) {
    job.meta.textContent = 'Stopped.';
    status('Stopped');
  } else {
    if (!count) job.answer.textContent = 'No characters generated.';
    const seconds = (duration / 1000).toFixed(2);
    job.meta.textContent = `${count} ${count === 1 ? 'character' : 'characters'} · ${seconds} s on this device`;
    progress.value = 1;
    status('');
  }
  job = undefined;
  setBusy(false);
  if (restoreFocus) input.focus();
}

function handleMessage({ data }) {
  if (!job || job.id !== data.id) return;
  if (job.stopping && data.type !== 'done' && data.type !== 'error') return;
  switch (data.type) {
    case 'loading':
      status('Loading model…', 'busy');
      break;
    case 'load-progress':
      progress.value = data.loaded / data.total;
      status(`Loading weights · ${Math.floor(progress.value * 100)}%`, 'busy');
      break;
    case 'initializing':
      progress.removeAttribute('value');
      status('Verifying model…', 'busy');
      break;
    case 'prefill':
      isWarm = true;
      progress.value = Math.min(.2, .2 * data.done / data.total);
      if (data.done === 1) status('Reading prompt…', 'busy');
      break;
    case 'character': {
      const nearEnd = consoleView.scrollHeight - consoleView.scrollTop - consoleView.clientHeight < 36;
      job.answer.append(data.text);
      progress.value = .2 + .8 * data.position / 128;
      if (data.count === 1) status('Generating…', 'streaming');
      follow(nearEnd);
      break;
    }
    case 'done':
      complete(data);
      break;
    case 'error':
      if (data.stage === 'loading') releaseWorker();
      complete({ error: data.stage === 'loading' ? 'Model could not load. Run again to retry.' : 'Generation failed. Run again to retry.' });
      break;
  }
}

function begin(prompt) {
  if (job) return;
  job = { ...makeTurn(prompt), id: ++sequence, prompt };
  const focusedRun = document.activeElement === run;
  setBusy(true);
  if (focusedRun) stop.focus();
  progress.removeAttribute('value');
  status(isWarm ? 'Reading prompt…' : 'Loading model…', 'busy');
  try {
    if (!worker) {
      worker = new Worker(new URL('runtime/worker.js', import.meta.url));
      worker.addEventListener('message', handleMessage);
      worker.addEventListener('error', () => {
        releaseWorker();
        complete({ error: 'The browser could not start inference. Run again to retry.' });
      });
    }
    worker.postMessage({ type: 'run', id: job.id, prompt, creativity: Number(creativity.value) });
  } catch {
    releaseWorker();
    complete({ error: 'The browser could not start inference. Run again to retry.' });
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const prompt = input.value;
  if (!prompt.trim() || /[^\x20-\x7e]/.test(prompt)) {
    input.setCustomValidity('Enter a question using basic Latin letters, digits, or standard punctuation.');
    input.reportValidity();
    return;
  }
  input.value = '';
  begin(prompt);
});

input.addEventListener('input', () => input.setCustomValidity(''));
document.querySelectorAll('[data-prompt]').forEach((button) => button.addEventListener('click', () => {
  if (job) return;
  input.setCustomValidity('');
  input.value = button.dataset.prompt;
  input.focus({ preventScroll: true });
}));

stop.addEventListener('click', () => {
  if (!job) return;
  if (!isWarm) {
    releaseWorker();
    progress.value = 0;
    complete({ stopped: true });
    return;
  }
  job.stopping = true;
  stop.disabled = true;
  status('Stopping…', 'busy');
  worker.postMessage({ type: 'stop', id: job.id });
});

reset.addEventListener('click', () => {
  if (job) releaseWorker();
  job = undefined;
  transcript.replaceChildren();
  idle.hidden = false;
  input.value = '';
  input.setCustomValidity('');
  progress.value = 0;
  status('');
  setBusy(false);
  input.focus();
});
