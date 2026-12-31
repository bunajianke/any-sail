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

export interface CapturedNetworkResponse {
  url: string;
  status: number;
  mimeType: string;
  body: unknown;
}

/**
 * Transient, on-demand CDP Network response capture.
 * Attaches chrome.debugger only for the duration of this single capture, waits for the
 * first response whose URL matches `urlPattern`, reads its body, and immediately detaches
 * if it was not attached before.
 */
export async function cdpCaptureNetworkResponse(
  tabId: number,
  options: {
    urlPattern: string;
    navigateUrl?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }
): Promise<CapturedNetworkResponse> {
  const pattern = options.urlPattern.trim();
  if (!pattern) {
    throw new Error('capture_network 需要提供 url_pattern（URL 子串或正则表达式）');
  }

  const wasAttached = attachedTabs.has(tabId);
  const attached = await attachCdp(tabId);
  if (!attached) {
    throw new Error(
      '按需网络捕获需要授予 debugger 权限（请先在 AnySail 设置 -> 安全与策略 中开启一次原生 CDP 模式完成授权）'
    );
  }

  let regex: RegExp | null = null;
  if (pattern.startsWith('/') && pattern.lastIndexOf('/') > 0) {
    const lastSlash = pattern.lastIndexOf('/');
    try {
      regex = new RegExp(pattern.slice(1, lastSlash), pattern.slice(lastSlash + 1) || 'i');
    } catch {
      regex = null;
    }
  }
  const matchesUrl = (candidate: string): boolean =>
    regex ? regex.test(candidate) : candidate.toLowerCase().includes(pattern.toLowerCase());

  const timeoutMs = Math.min(20_000, Math.max(1000, Math.round(options.timeoutMs ?? 8000)));
  const matchedMeta = new Map<string, { url: string; status: number; mimeType: string }>();

  try {
    await sendCdpCommand(tabId, 'Network.enable', {});

    const captured = await new Promise<CapturedNetworkResponse>((resolve, reject) => {
      let settled = false;

      const finish = (err?: Error, value?: CapturedNetworkResponse) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        chrome.debugger.onEvent.removeListener(onEvent);
        options.signal?.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve(value!);
      };

      const onAbort = () => finish(new Error('网络捕获已被中止'));

      const timer = setTimeout(() => {
        finish(new Error(`在 ${timeoutMs}ms 内未捕获到匹配「${pattern}」的网络响应`));
      }, timeoutMs);

      const onEvent = (
        source: chrome.debugger.Debuggee,
        method: string,
        rawParams?: object
      ) => {
        const params = rawParams as Record<string, unknown> | undefined;
        if (source.tabId !== tabId || !params) return;

        if (method === 'Network.responseReceived') {
          const requestId = String(params.requestId ?? '');
          const response = params.response as
            | { url?: string; status?: number; mimeType?: string }
            | undefined;
          if (requestId && response?.url && matchesUrl(response.url)) {
            matchedMeta.set(requestId, {
              url: response.url,
              status: Number(response.status ?? 200),
              mimeType: String(response.mimeType ?? 'application/json'),
            });
          }
          return;
        }

        if (method === 'Network.loadingFinished') {
          const requestId = String(params.requestId ?? '');
          const meta = matchedMeta.get(requestId);
          if (!meta) return;
          matchedMeta.delete(requestId);

          void sendCdpCommand(tabId, 'Network.getResponseBody', { requestId })
            .then((res) => {
              const payload = res as { body?: string; base64Encoded?: boolean } | undefined;
              let rawText = payload?.body ?? '';
              if (payload?.base64Encoded && rawText) {
                try {
                  rawText = atob(rawText);
                } catch {
                  // Keep raw if decode fails
                }
              }
              let parsedBody: unknown = rawText;
              const trimmed = rawText.trim();
              if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
                try {
                  parsedBody = JSON.parse(trimmed);
                } catch {
                  parsedBody = rawText;
                }
              }
              finish(undefined, {
                url: meta.url,
                status: meta.status,
                mimeType: meta.mimeType,
                body: parsedBody,
              });
            })
            .catch((err) => {
              finish(
                new Error(
                  `读取响应体失败：${err instanceof Error ? err.message : String(err)}`
                )
              );
            });
        }
      };

      chrome.debugger.onEvent.addListener(onEvent);
      options.signal?.addEventListener('abort', onAbort, { once: true });

      if (options.navigateUrl) {
        void chrome.tabs.update(tabId, { url: options.navigateUrl }).catch((err) => {
          finish(err instanceof Error ? err : new Error(String(err)));
        });
      }
    });

    return captured;
  } finally {
    await sendCdpCommand(tabId, 'Network.disable', {}).catch(() => {});
    if (!wasAttached) {
      await detachCdp(tabId);
    }
  }
}
