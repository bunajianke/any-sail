const attachedTabs = new Set<number>();
const lastCursorPos = new Map<number, { x: number; y: number }>();
let detachListenerInstalled = false;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface Point2D {
  x: number;
  y: number;
}

/**
 * Generates a smooth, slightly curved ease-out cursor trajectory from `from` to `to`.
 * Pure function so it can be unit-tested deterministically.
 */
export function buildCursorPath(
  from: Point2D,
  to: Point2D,
  steps = 5
): Point2D[] {
  const count = Math.max(1, Math.round(steps));
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);

  if (count === 1 || dist < 4) {
    return [{ x: Math.round(to.x), y: Math.round(to.y) }];
  }

  // Subtle perpendicular curve proportional to travel distance (capped at 14px)
  const curveAmp = Math.min(14, dist * 0.045);
  const nx = -dy / dist;
  const ny = dx / dist;

  const points: Point2D[] = [];
  for (let i = 1; i <= count; i++) {
    const t = i / count;
    // Cubic ease-out for natural deceleration near target
    const eased = 1 - Math.pow(1 - t, 3);
    const arc = Math.sin(Math.PI * t) * curveAmp;
    const x = i === count ? to.x : from.x + dx * eased + nx * arc;
    const y = i === count ? to.y : from.y + dy * eased + ny * arc;
    points.push({ x: Math.round(x), y: Math.round(y) });
  }
  return points;
}

/**
 * Splits a scroll delta into natural eased wheel ticks summing to the exact target delta.
 */
export function buildWheelDeltas(totalDelta: number, steps = 4): number[] {
  const count = Math.max(1, Math.round(steps));
  if (count === 1 || Math.abs(totalDelta) < 20) {
    return [Math.round(totalDelta)];
  }
  // Bell-like weights (accelerate then decelerate)
  const weights: number[] = [];
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count;
    weights.push(0.55 + Math.sin(Math.PI * t));
  }
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const chunks: number[] = [];
  let accumulated = 0;
  for (let i = 0; i < count; i++) {
    if (i === count - 1) {
      chunks.push(Math.round(totalDelta - accumulated));
    } else {
      const part = Math.round((totalDelta * weights[i]) / weightSum);
      chunks.push(part);
      accumulated += part;
    }
  }
  return chunks;
}

function ensureDetachListener() {
  if (detachListenerInstalled || !chrome.debugger?.onDetach) return;
  detachListenerInstalled = true;
  chrome.debugger.onDetach.addListener((source) => {
    if (source.tabId !== undefined) {
      attachedTabs.delete(source.tabId);
      lastCursorPos.delete(source.tabId);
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
  lastCursorPos.delete(tabId);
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

export async function cdpMoveTo(
  tabId: number,
  x: number,
  y: number
): Promise<boolean> {
  const attached = await attachCdp(tabId);
  if (!attached) return false;

  const target: Point2D = { x: Math.round(x), y: Math.round(y) };
  const prev = lastCursorPos.get(tabId) ?? {
    x: Math.max(12, target.x - 90),
    y: Math.max(12, target.y - 45),
  };
  const dist = Math.hypot(target.x - prev.x, target.y - prev.y);
  const steps = dist > 360 ? 6 : dist > 120 ? 4 : 3;
  const path = buildCursorPath(prev, target, steps);

  for (let i = 0; i < path.length; i++) {
    const pt = path[i];
    await sendCdpCommand(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: pt.x,
      y: pt.y,
      button: 'none',
    });
    if (i < path.length - 1) {
      await sleep(16);
    }
  }

  lastCursorPos.set(tabId, target);
  return true;
}

export async function cdpClickAt(
  tabId: number,
  x: number,
  y: number
): Promise<boolean> {
  const moved = await cdpMoveTo(tabId, x, y);
  if (!moved) return false;

  const rx = Math.round(x);
  const ry = Math.round(y);
  await sendCdpCommand(tabId, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: rx,
    y: ry,
    button: 'left',
    clickCount: 1,
  });
  // Human-like button hold duration (65–95ms)
  await sleep(65 + Math.floor(Math.random() * 30));
  await sendCdpCommand(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: rx,
    y: ry,
    button: 'left',
    clickCount: 1,
  });
  return true;
}

export async function cdpScrollWheel(
  tabId: number,
  x: number,
  y: number,
  deltaX: number,
  deltaY: number,
  steps = 4
): Promise<boolean> {
  const moved = await cdpMoveTo(tabId, x, y);
  if (!moved) return false;

  const rx = Math.round(x);
  const ry = Math.round(y);
  const partsX = buildWheelDeltas(deltaX, steps);
  const partsY = buildWheelDeltas(deltaY, steps);
  const len = Math.max(partsX.length, partsY.length);

  for (let i = 0; i < len; i++) {
    await sendCdpCommand(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: rx,
      y: ry,
      deltaX: partsX[i] ?? 0,
      deltaY: partsY[i] ?? 0,
    });
    if (i < len - 1) {
      await sleep(28);
    }
  }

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
  await sleep(35);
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
