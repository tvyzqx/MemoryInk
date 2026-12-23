import { describe, expect, it, vi } from 'vitest';
import { UPDATE_CHECK_PAUSE_MS, watchForUpdates } from './app-update.js';

type Worker = ServiceWorker;
const worker = (name: string) => ({ name }) as unknown as Worker;

async function setup(controller: Worker | null, silent = false) {
  const update = vi.fn(async () => undefined);
  const register = vi.fn(async () => ({ update }));
  const container = Object.assign(new EventTarget(), { controller, register });
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const reload = vi.fn();
  const onUpdateReady = vi.fn();
  let time = 0;
  await watchForUpdates({
    container: container as never,
    doc: doc as never,
    canReloadSilently: () => silent,
    reload,
    onUpdateReady,
    now: () => time,
  });
  return {
    update, register, reload, onUpdateReady,
    takeOver(next: Worker, event = true) {
      container.controller = next;
      if (event) container.dispatchEvent(new Event('controllerchange'));
    },
    show(after: number) {
      time += after;
      doc.dispatchEvent(new Event('visibilitychange'));
    },
  };
}

describe('watchForUpdates', () => {
  it('offers the new version once', async () => {
    const t = await setup(worker('a'));
    t.takeOver(worker('b'));
    t.takeOver(worker('c'));
    expect(t.onUpdateReady).toHaveBeenCalledTimes(1);
    expect(t.reload).not.toHaveBeenCalled();
  });

  it('reloads by itself while nothing can be lost', async () => {
    const t = await setup(worker('a'), true);
    t.takeOver(worker('b'));
    expect(t.reload).toHaveBeenCalledTimes(1);
    expect(t.onUpdateReady).not.toHaveBeenCalled();
  });

  it('first installation is no update, the next version is', async () => {
    const t = await setup(null, true);
    t.takeOver(worker('a'));
    expect(t.reload).not.toHaveBeenCalled();
    t.takeOver(worker('b'));
    expect(t.reload).toHaveBeenCalledTimes(1);
  });

  it('checks when the page comes back, with a pause, past the browser cache', async () => {
    const t = await setup(worker('a'));
    expect(t.register).toHaveBeenCalledWith('/sw.js', { scope: '/', updateViaCache: 'none' });
    t.show(1000);
    expect(t.update).not.toHaveBeenCalled();
    t.show(UPDATE_CHECK_PAUSE_MS);
    expect(t.update).toHaveBeenCalledTimes(1);
  });

  it('notices a change missed while the page was frozen', async () => {
    const t = await setup(worker('a'));
    t.takeOver(worker('b'), false);
    t.show(10);
    expect(t.onUpdateReady).toHaveBeenCalledTimes(1);
  });
});
