// SPDX-License-Identifier: GPL-3.0-or-later
import { DirectUsb, TI_USB } from './link.js';
import { readKit } from './kit.js';

export function browserSupportsUsb(browser) {
  if (!browser.isSecureContext || typeof browser.navigator.usb?.requestDevice !== 'function' ||
      !browser.crypto?.subtle) return false;
  try {
    new browser.DecompressionStream('deflate-raw');
    return true;
  } catch {
    return false;
  }
}

export function assertModel(model) {
  if (!/^TI-84 Plus CE(?: Python(?: Edition)?)?$/i.test(model)) {
    throw new Error('This installer requires a TI-84 Plus CE. Other models are not supported.');
  }
}

export function planTransfer(entries, directory, free) {
  const send = [];
  const replace = [];
  const keep = [];
  const apps = directory.filter(item => item.type === 0x24 && item.name.toUpperCase() === 'GRAPHITE');
  const appInstalled = apps.length === 1;
  for (const entry of entries) {
    const matches = directory.filter(item => item.name.toUpperCase() === entry.name.toUpperCase() &&
      // TI stores Flash apps separately from programs of the same name.
      !(entry.name === 'GRAPHITE' && item.type === 0x24));
    const existing = matches[0];
    if (existing && (matches.length !== 1 || existing.type !== entry.type || existing.name !== entry.name)) {
      throw new Error(`A different calculator file uses the name ${entry.name}. It was left alone.`);
    }
    if (existing && entry.library) {
      keep.push(entry.name);
    } else {
      if (existing) replace.push(entry.name);
      send.push(entry);
    }
  }
  const total = send.reduce((sum, entry) => sum + entry.data.length, 0);
  if (free !== null && free < total) {
    throw new Error(`Not enough free Archive space. This transfer needs at least ${(total / 1024).toFixed(0)} KiB.`);
  }
  return { send, replace, keep, total, appInstalled };
}

export async function transfer(link, plan, { cancelled, progress, completed }) {
  let sent = 0;
  for (const entry of plan.send) {
    if (cancelled()) return false;
    await link.sendVariable(entry, count => progress(sent + count, entry.name));
    sent += entry.data.length;
    completed();
  }
  if (cancelled()) return false;
  await link.ping();
  const directory = await link.directory();
  if (!plan.send.every(entry => directory.some(item =>
    item.name === entry.name && item.type === entry.type && item.archived === true))) {
    throw new Error('The calculator did not confirm every transferred file in Archive.');
  }
  return true;
}

function messageFor(error) {
  switch (error.name) {
    case 'NotFoundError':
      return 'No calculator selected. Turn it on and try a USB data cable.';
    case 'SecurityError':
    case 'NotAllowedError':
      return 'USB access was declined or blocked. Check browser permissions and use the ZIP if access is restricted.';
    case 'NetworkError':
    case 'InvalidStateError':
      return 'USB could not be opened. Close TI Connect CE and other calculator tabs, then reconnect.';
    default:
      return error.message || 'Calculator communication failed.';
  }
}

export function attachInstaller(panel, browser = window) {
  const connect = panel.querySelector('#usb-connect');
  const send = panel.querySelector('#usb-send');
  const stop = panel.querySelector('#usb-stop');
  const disconnect = panel.querySelector('#usb-disconnect');
  const replacement = panel.querySelector('#usb-replacement');
  const existingNames = panel.querySelector('#usb-existing');
  const replace = panel.querySelector('#usb-replace');
  const launcherRow = panel.querySelector('#usb-launcher-row');
  const launcher = panel.querySelector('#usb-launcher');
  const info = panel.querySelector('#usb-info');
  const status = panel.querySelector('#usb-status');
  const progress = panel.querySelector('#usb-progress');
  const stages = [...panel.querySelectorAll('[data-usb-stage]')];
  const supported = browserSupportsUsb(browser);
  let session, kit, plan;
  let phase = 'idle';
  let cancellation = false;

  function show(message, error = false) {
    status.textContent = message;
    status.classList.toggle('usb-error', error);
  }

  function render(next = phase) {
    phase = next;
    const ready = phase === 'ready';
    connect.hidden = !supported || !['idle', 'done'].includes(phase);
    send.hidden = !ready;
    send.disabled = !ready || (!plan.appInstalled && !launcher.checked) ||
      (plan.replace.length > 0 && !replace.checked);
    disconnect.hidden = !ready;
    stop.hidden = phase !== 'sending';
    stop.disabled = cancellation;
    replacement.hidden = !ready || !plan.replace.length;
    launcherRow.hidden = !ready || plan.appInstalled;
    progress.hidden = phase !== 'sending';
    const current = phase === 'done' ? 'launch' : ['ready', 'checking', 'sending'].includes(phase) ? 'install' : 'connect';
    for (const stage of stages) {
      if (stage.dataset.usbStage === current) stage.setAttribute('aria-current', 'step');
      else stage.removeAttribute('aria-current');
    }
  }

  async function close() {
    const active = session;
    session = undefined;
    await active?.link.close();
  }

  function showPlan(next, device) {
    plan = next;
    replace.checked = false;
    existingNames.textContent = plan.replace.join(', ');
    const archive = device.free === null ? 'Archive space unavailable' : `${(device.free / 1024).toFixed(0)} KiB free in Archive`;
    info.textContent = `${device.model} · ${device.os ? `OS ${device.os}` : 'OS unavailable'} · ${archive}`;
    const compatibility = device.os && device.os !== '5.8.2' ? ' The kit was tested in CEmu on OS 5.8.2.' : '';
    const libraries = plan.keep.length > 0 ? ' Existing CE libraries will stay in place.' : '';
    const app = plan.appInstalled ? ' Graphite is already in APPS.' : '';
    show(`${plan.send.length} variables to archive · ${(plan.total / 1024).toFixed(0)} KiB.${app}${libraries}${compatibility}`);
    render('ready');
  }

  async function inspect(active) {
    const device = await active.link.info();
    assertModel(device.model);
    const directory = await active.link.directory();
    return { plan: planTransfer(kit, directory, device.free), device };
  }

  connect.addEventListener('click', async () => {
    if (!['idle', 'done'].includes(phase)) return;
    launcher.checked = false;
    info.textContent = '';
    render('connecting');
    show('Choose your calculator in the USB picker.');
    try {
      const device = await browser.navigator.usb.requestDevice({ filters: [TI_USB] });
      const controller = new AbortController();
      const link = new DirectUsb(device, controller.signal);
      session = { device, controller, link };
      const local = session;
      show('Checking the calculator and Graphite kit…');
      await link.open();
      if (!kit) {
        const result = await fetch(new URL('../downloads/Graphite-Credits-Update-Calculator-Kit.zip', import.meta.url),
          { signal: controller.signal });
        if (!result.ok) throw new Error('Could not load the Graphite kit. Reload the page and try again.');
        kit = await readKit(await result.arrayBuffer());
      }
      const prepared = await inspect(local);
      showPlan(prepared.plan, prepared.device);
    } catch (error) {
      await close();
      show(messageFor(error), true);
      render('idle');
    }
  });

  send.addEventListener('click', async () => {
    if (phase !== 'ready' || send.disabled) return;
    const active = session;
    const approved = JSON.stringify([plan.replace, plan.keep, plan.appInstalled]);
    cancellation = false;
    let confirmed = 0;
    let transferStarted = false;
    render('checking');
    show('Rechecking the calculator file list…');
    try {
      const prepared = await inspect(active);
      if (JSON.stringify([prepared.plan.replace, prepared.plan.keep, prepared.plan.appInstalled]) !== approved) {
        showPlan(prepared.plan, prepared.device);
        status.append(' The file list changed. Review it before installing.');
        return;
      }
      plan = prepared.plan;
      progress.max = plan.total;
      progress.value = 0;
      render('sending');
      show('Starting the USB transfer…');
      transferStarted = true;
      const finished = await transfer(active.link, plan, {
        cancelled: () => cancellation,
        completed: () => {
          confirmed++;
          if (confirmed === plan.send.length && !cancellation) {
            stop.disabled = true;
            show('Verifying the files in Archive…');
          }
        },
        progress: (count, name) => {
          // Keep the progress bar below 100% until all files verify.
          progress.value = Math.min(count, plan.total - 1);
          if (!cancellation && status.dataset.file !== name) {
            status.dataset.file = name;
            show(`Sending ${name} · ${confirmed + 1} of ${plan.send.length}`);
          }
        },
      });
      await close();
      if (finished) {
        show(plan.appInstalled
          ? 'Transfer verified. Unplug USB, press APPS on the calculator, select Graphite, and wait for Ready.'
          : 'Transfer verified. Unplug USB, open GRAPHITE from your existing native-program launcher, and wait for Ready.');
        render('done');
      } else {
        show(`Stopped after ${confirmed} of ${plan.send.length} variables. Files already sent stay on the calculator.`);
        render('idle');
      }
    } catch (error) {
      await close();
      const partial = transferStarted ? ` Confirmed ${confirmed} of ${plan.send.length}. Check the calculator before retrying.` : '';
      show(messageFor(error) + partial, true);
      render('idle');
    } finally {
      delete status.dataset.file;
    }
  });

  stop.addEventListener('click', () => {
    cancellation = true;
    show('Stopping after the current file finishes. Keep the cable connected.');
    render();
  });
  disconnect.addEventListener('click', async () => {
    render('connecting');
    await close();
    info.textContent = '';
    show('Calculator disconnected.');
    render('idle');
  });
  browser.navigator.usb?.addEventListener('disconnect', event => {
    if (event.device !== session?.device) return;
    session.controller.abort(new Error('The calculator was unplugged.'));
    if (phase === 'ready') {
      void close();
      info.textContent = '';
      show('Calculator unplugged. Reconnect to install.', true);
      render('idle');
    }
  });
  replace.addEventListener('change', () => render());
  launcher.addEventListener('change', () => render());
  if (!supported) show('USB installation requires desktop Chrome or Edge and a secure page. You can still download the kit.');
  render();
}

if (typeof document !== 'undefined') {
  const panel = document.querySelector('#usb-installer');
  if (panel) attachInstaller(panel);
}
