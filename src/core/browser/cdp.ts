const attachedTabs = new Set<number>();
let detachListenerInstalled = false;

function ensureDetachListener() {
  if (detachListenerInstalled || !chrome.debugger?.onDetach) return;
  detachListenerInstalled = true;
  chrome.debugger.onDetach.addListener((source) => {
    if (source.tabId !== undefined) {
      attachedTabs.delete(source.tabId);
    }
  });
}

export async function hasDebuggerPermission(): Promise<boolean> {
  try {
    return await chrome.permissions.contains({ permissions: ['debugger'] });
  } catch {
    return false;
  }
}

export async function attachCdp(tabId: number): Promise<boolean> {
  if (!chrome.debugger) return false;
  const granted = await hasDebuggerPermission();
  if (!granted) return false;

  ensureDetachListener();
  if (attachedTabs.has(tabId)) return true;

  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    attachedTabs.add(tabId);
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('Already attached')) {
      attachedTabs.add(tabId);
      return true;
    }
    return false;
  }
}

export async function detachCdp(tabId: number): Promise<void> {
  if (!chrome.debugger || !attachedTabs.has(tabId)) return;
  attachedTabs.delete(tabId);
  try {
    await chrome.debugger.detach({ tabId });
  } catch {
    // Already detached or tab closed
  }
}

export async function detachAllCdp(): Promise<void> {
  const tabs = Array.from(attachedTabs);
  await Promise.all(tabs.map((id) => detachCdp(id)));
}

async function sendCdpCommand(
  tabId: number,
  method: string,
  params?: Record<string, unknown>
): Promise<unknown> {
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

export async function cdpClickAt(
  tabId: number,
  x: number,
  y: number
): Promise<boolean> {
  const attached = await attachCdp(tabId);
  if (!attached) return false;

  const rx = Math.round(x);
  const ry = Math.round(y);
  await sendCdpCommand(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: rx,
    y: ry,
    button: 'none',
  });
  await sendCdpCommand(tabId, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: rx,
    y: ry,
    button: 'left',
    clickCount: 1,
  });
  await sendCdpCommand(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: rx,
    y: ry,
    button: 'left',
    clickCount: 1,
  });
  return true;
}

const SPECIAL_KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { code: 'Tab', keyCode: 9 },
  Escape: { code: 'Escape', keyCode: 27 },
  Backspace: { code: 'Backspace', keyCode: 8 },
  Delete: { code: 'Delete', keyCode: 46 },
  ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  Space: { code: 'Space', keyCode: 32, text: ' ' },
};

export async function cdpPressKey(tabId: number, key: string): Promise<boolean> {
  const attached = await attachCdp(tabId);
  if (!attached) return false;

  const spec = SPECIAL_KEYS[key];
  await sendCdpCommand(tabId, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key,
    code: spec?.code ?? key,
    windowsVirtualKeyCode: spec?.keyCode ?? 0,
    nativeVirtualKeyCode: spec?.keyCode ?? 0,
    ...(spec?.text ? { text: spec.text } : {}),
  });
  if (spec?.text) {
    await sendCdpCommand(tabId, 'Input.dispatchKeyEvent', {
      type: 'char',
      text: spec.text,
    });
  }
  await sendCdpCommand(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code: spec?.code ?? key,
    windowsVirtualKeyCode: spec?.keyCode ?? 0,
    nativeVirtualKeyCode: spec?.keyCode ?? 0,
  });
  return true;
}

export async function cdpInsertText(
  tabId: number,
  text: string,
  pressEnter = false
): Promise<boolean> {
  const attached = await attachCdp(tabId);
  if (!attached) return false;

  if (text.length > 0) {
    await sendCdpCommand(tabId, 'Input.insertText', { text });
  }
  if (pressEnter) {
    await cdpPressKey(tabId, 'Enter');
  }
  return true;
}
