import type { ApprovalMode, InteractiveElementInfo, RiskLevel } from '@/shared/types';

export interface RiskAssessment {
  level: RiskLevel;
  reason: string;
}

const HIGH_RISK_ACTION_RE =
  /(pay(\s|$)|payment|checkout|place\s+order|submit\s+order|buy\s+now|purchase|confirm\s+order|complete\s+order|subscribe|delete|remove\s+account|destroy|erase|permanently|transfer|wire\s+money|send\s+money|withdraw|publish|post\s+now|send\s+message|send\s+email|submit\s+application|revoke|sign\s+out|log\s+out|支付|付款|立即购买|结算|下单|提交订单|确认支付|购买|转账|提现|删除|永久删除|清空|注销|卸载|发送|发布|群发|提交申请|解绑|退出登录)/i;

const CHECKOUT_URL_RE = /(checkout|payment|billing|pay\.|order\/confirm|transfer|delete-account)/i;

const RESTRICTED_PROTOCOLS = ['chrome:', 'chrome-extension:', 'edge:', 'about:', 'devtools:', 'view-source:'];

export function isRestrictedBrowserUrl(url: string): boolean {
  if (!url) return true;
  const lower = url.toLowerCase().trim();
  return RESTRICTED_PROTOCOLS.some((proto) => lower.startsWith(proto));
}

export function isBlockedDomain(url: string, blockedDomains: string[]): boolean {
  if (isRestrictedBrowserUrl(url)) return true;
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return blockedDomains.some((raw) => {
      const domain = raw.trim().toLowerCase().replace(/^\*\./, '');
      if (!domain) return false;
      return hostname === domain || hostname.endsWith(`.${domain}`);
    });
  } catch {
    return true;
  }
}

export function summarizeElement(el?: InteractiveElementInfo): string | undefined {
  if (!el) return undefined;
  const label = el.text || el.ariaLabel || el.placeholder || el.name || el.href || '';
  const tagDesc = el.type ? `<${el.tag} type="${el.type}">` : `<${el.tag}>`;
  return label ? `[${el.id}] ${tagDesc} "${label.slice(0, 80)}"` : `[${el.id}] ${tagDesc}`;
}

export function assessToolRisk(
  toolName: string,
  args: Record<string, unknown>,
  targetElement?: InteractiveElementInfo,
  currentUrl?: string
): RiskAssessment {
  switch (toolName) {
    case 'get_page_state':
    case 'scroll_page':
    case 'wait':
    case 'list_tabs':
    case 'read_tabs':
    case 'switch_tab':
    case 'close_tab':
    case 'close_tabs':
    case 'go_back':
    case 'ask_user':
    case 'finish_task':
    case 'eval_extract':
    case 'screenshot':
    case 'capture_network':
      return { level: 'low', reason: '只读或受白名单保护的结构化提取操作' };

    case 'run_batch': {
      const steps = Array.isArray(args.steps)
        ? (args.steps as Array<{ action?: unknown; url?: unknown }>)
        : [];
      const riskyStep = steps.find(
        (s) =>
          (s.action === 'open_tab' || s.action === 'navigate') &&
          typeof s.url === 'string' &&
          CHECKOUT_URL_RE.test(s.url)
      );
      if (riskyStep && typeof riskyStep.url === 'string') {
        return {
          level: 'high',
          reason: `批量动作序列包含疑似支付或敏感页面：${riskyStep.url}`,
        };
      }
      return { level: 'low', reason: `本地批量执行 ${steps.length} 个确定性动作` };
    }

    case 'open_tabs': {
      const urls = Array.isArray(args.urls) ? args.urls.map((u) => String(u ?? '')) : [];
      const risky = urls.find((u) => CHECKOUT_URL_RE.test(u));
      if (risky) {
        return {
          level: 'high',
          reason: `批量打开的网址中包含疑似支付/结算或敏感页面：${risky}`,
        };
      }
      return { level: 'low', reason: `并行打开 ${urls.length} 个普通网页` };
    }

    case 'navigate':
    case 'open_tab': {
      const targetUrl = String(args.url ?? '');
      if (CHECKOUT_URL_RE.test(targetUrl)) {
        return {
          level: 'high',
          reason: `即将访问疑似支付/结算或敏感页面：${targetUrl}`,
        };
      }
      return { level: 'low', reason: '打开或跳转普通网页' };
    }

    case 'click_element': {
      const desc = [
        targetElement?.text,
        targetElement?.ariaLabel,
        targetElement?.name,
        targetElement?.href,
        targetElement?.type,
      ]
        .filter(Boolean)
        .join(' ');

      if (HIGH_RISK_ACTION_RE.test(desc)) {
        return {
          level: 'high',
          reason: `即将点击可能触发支付、删除、发送或关键提交的按钮：${summarizeElement(targetElement) ?? desc}`,
        };
      }
      if (
        targetElement?.type === 'submit' &&
        currentUrl &&
        CHECKOUT_URL_RE.test(currentUrl)
      ) {
        return {
          level: 'high',
          reason: '即将在支付/敏感页面提交表单',
        };
      }
      return {
        level: 'medium',
        reason: `点击页面元素 ${summarizeElement(targetElement) ?? `#${String(args.element_id ?? '')}`}`,
      };
    }

    case 'click_at': {
      const desc = String(args.reason ?? '');
      if (HIGH_RISK_ACTION_RE.test(desc) || (currentUrl && CHECKOUT_URL_RE.test(currentUrl))) {
        return {
          level: 'high',
          reason: `即将在敏感页面或关键区域执行坐标点击 (${String(args.x)}, ${String(args.y)})${desc ? `：${desc}` : ''}`,
        };
      }
      return {
        level: 'medium',
        reason: `在坐标 (${String(args.x)}, ${String(args.y)}) 执行原生点击${desc ? `：${desc}` : ''}`,
      };
    }

    case 'type_text': {
      if (targetElement?.redacted) {
        return {
          level: 'high',
          reason: `目标输入框被识别为密码/银行卡/敏感字段：${summarizeElement(targetElement) ?? ''}`,
        };
      }
      if (args.press_enter && currentUrl && CHECKOUT_URL_RE.test(currentUrl)) {
        return {
          level: 'high',
          reason: '即将在敏感页面输入内容并按回车提交',
        };
      }
      return {
        level: 'medium',
        reason: `向页面输入框填入文本 ${summarizeElement(targetElement) ?? `#${String(args.element_id ?? '')}`}`,
      };
    }

    case 'select_option':
      return {
        level: 'medium',
        reason: `修改下拉选项 ${summarizeElement(targetElement) ?? `#${String(args.element_id ?? '')}`}`,
      };

    case 'press_key': {
      const key = String(args.key ?? '');
      if (key.toLowerCase() === 'enter' && currentUrl && CHECKOUT_URL_RE.test(currentUrl)) {
        return { level: 'high', reason: '即将在敏感页面按下 Enter 提交' };
      }
      return { level: 'medium', reason: `发送按键 ${key}` };
    }

    default:
      return { level: 'medium', reason: `执行工具 ${toolName}` };
  }
}

export function requiresApproval(riskLevel: RiskLevel, mode: ApprovalMode): boolean {
  if (mode === 'always-ask') return riskLevel !== 'low';
  if (mode === 'medium-and-high') return riskLevel === 'medium' || riskLevel === 'high';
  return riskLevel === 'high';
}
