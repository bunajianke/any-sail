# Chrome Web Store & Edge Add-ons Submission Guide

Ready-to-paste copy and compliance checklist for submitting **AnySail** to the Chrome Web Store and Microsoft Edge Add-ons.

---

## 1. Store Listing Metadata

- **Extension Name:** `AnySail — BYOK AI Browser Agent`
- **Short Summary (≤ 132 chars):**  
  `Bring any AI model (API key, Ollama, or local CLI) to Chrome's Side Panel for fast, private, user-supervised web automation.`
- **Category:** Productivity
- **Privacy Policy URL:** `https://github.com/bunajianke/any-sail/blob/main/PRIVACY.md`
- **Homepage / Support URL:** `https://github.com/bunajianke/any-sail`

---

## 2. Single Purpose Description

> AnySail is a user-supervised, bring-your-own-key (BYOK) AI assistant inside Chrome's Side Panel that reads web pages and executes browser workflows (multi-tab research, summarization, structured extraction, and form assistance) using whichever AI model the user configures.

---

## 3. Permission Justifications (Copy into Store Review Form)

- **`sidePanel`**: Displays the persistent chat, execution trace, approval cards, and quick skills interface alongside web pages.
- **`tabs` & `tabGroups`**: Opens, reads, switches, and closes tabs requested by the user and keeps all automated tabs isolated inside a single blue `AnySail` tab group so the user can monitor or stop automation at a glance.
- **`activeTab` & `scripting` & `<all_urls>`**: Injects the local content script on demand into user-visited web pages (including Shadow DOM and same-origin iframes) to extract visible text, locate interactive elements, highlight targets, and execute clicks, typing, or scrolling requested by the user. All code is bundled locally inside the extension with zero remote code execution.
- **`storage`**: Persists user-configured provider endpoints/API keys, custom skills, scheduled monitor definitions, theme/locale preferences, and local activity audit logs strictly inside `chrome.storage.local`.
- **`alarms` & `notifications`**: Runs user-created periodic web monitors (for example release checks or price watches) on the configured interval and notifies the user upon completion.
- **`debugger` (Optional permission, requested only if user opts in)**: Enables native Chrome DevTools Protocol input dispatch (`Input.dispatchMouseEvent` / `Input.insertText`) for complex editors and canvas apps. Automatically detached immediately after every run or tab switch.

---

## 4. Reviewer Testing Notes

1. No proprietary account is required. Open AnySail Options -> Models and connect any OpenAI-compatible, Anthropic, Google Gemini API key, or local Ollama endpoint.
2. Local CLI Bridge (Codex CLI / Gemini CLI) and Local MCP Bridge are strictly optional self-hosted localhost tools (`127.0.0.1:4319`) for advanced local users; all core extension features work standalone with standard API keys.
3. Sensitive fields (passwords, credit cards, OTP inputs) are redacted locally before sending any page snapshot to an AI provider, and high-risk actions (payments, deletions, form submissions) require explicit user approval.
