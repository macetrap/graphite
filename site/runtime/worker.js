const MODEL_SIZE = 381808;
const CONTEXT_SIZE = 128;
const MAX_PROMPT = 72;
const encoder = new TextEncoder();
let engine;
let current;

self.addEventListener('message', ({ data }) => {
  if (data.type === 'stop' && current?.id === data.id) current.stopped = true;
  if (data.type === 'run' && !current) void run(data);
});

function send(job, type, details = {}) {
  self.postMessage({ id: job.id, type, ...details });
}

async function downloadWeights(job) {
  const response = await fetch(new URL('weights.bin', self.location.href));
  if (!response.ok) throw new Error('Weights request failed.');
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const bytes = new Uint8Array(MODEL_SIZE);
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > bytes.length) throw new Error('Unexpected weights size.');
      bytes.set(value, offset);
      offset += value.byteLength;
      send(job, 'load-progress', { loaded: offset, total: MODEL_SIZE });
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== bytes.length) throw new Error('Incomplete weights.');
  return bytes;
}

async function load(job) {
  if (engine) return engine;
  send(job, 'loading');
  const weights = downloadWeights(job);
  const runtime = fetch(new URL('graphite.wasm', self.location.href)).then((response) => {
    if (!response.ok) throw new Error('Runtime request failed.');
    return response.arrayBuffer();
  });
  const [bytes, wasm] = await Promise.all([weights, runtime]);
  if (bytes.byteLength !== MODEL_SIZE) throw new Error('Unexpected weights size.');
  send(job, 'initializing');
  const env = { exp: Math.exp, sqrt: Math.sqrt, rand: () => Math.floor(Math.random() * 1_000_000) };
  const { instance } = await WebAssembly.instantiate(wasm, { env });
  const loaded = instance.exports;
  new Uint8Array(loaded.memory.buffer, loaded.model_buffer(), bytes.length).set(bytes);
  if (!loaded.boot()) throw new Error('Model integrity check failed.');
  engine = loaded;
  return engine;
}

// Yield between characters so Stop can be processed even when the model is warm.
const yieldToWorker = () => new Promise((resolve) => setTimeout(resolve, 0));

async function run({ id, prompt, creativity }) {
  const job = { id, stopped: false };
  current = job;
  let stage = 'loading';
  try {
    if (typeof prompt !== 'string' || !/^[\x20-\x7e]{1,72}$/.test(prompt)) throw new Error('Invalid prompt.');
    const model = await load(job);
    stage = 'inference';
    const buffer = new Uint8Array(model.memory.buffer, model.prompt_buffer(), MAX_PROMPT + 1);
    buffer.fill(0);
    buffer.set(encoder.encode(prompt));
    const length = model.begin_turn();
    const startedAt = performance.now();
    let position = 0;
    let count = 0;
    for (; position <= length && !job.stopped; position++) {
      if (!model.prefill_character(position, length)) throw new Error('Prompt evaluation failed.');
      send(job, 'prefill', { done: position + 1, total: length + 1 });
      await yieldToWorker();
    }
    for (; position < CONTEXT_SIZE && !job.stopped; position++) {
      const character = model.next_character(creativity, position);
      if (character < 0) throw new Error('Token evaluation failed.');
      if (character === 0) break;
      send(job, 'character', { text: String.fromCharCode(character), count: ++count, position: position + 1 });
      await yieldToWorker();
    }
    send(job, 'done', { stopped: job.stopped, count, duration: performance.now() - startedAt });
  } catch {
    send(job, 'error', { stage });
  } finally {
    current = undefined;
  }
}
