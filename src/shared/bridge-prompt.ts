const PROMPTS: Record<string, string> = {
  'zh-CN': `请帮我在本机搭建一个轻量级的本地 OpenAI 兼容桥接服务，用来接入 Chrome 浏览器插件 AnySail。

请按以下步骤直接帮我完成实现、启动并验证：

1. 先检查我电脑上目前已经安装并可用的本地 AI 工具或模型服务（例如 codex CLI、claude CLI、gemini CLI、ollama、lmstudio，或者我即将告诉你的其他本地 AI 接口）。如果检测到多个，请先让我选一个，或默认全部路由支持。
2. 在一个干净的本地目录中编写一个最小化的单文件 Node.js（或 Python）HTTP 服务，满足以下规范：
   - 仅监听本机 127.0.0.1（推荐端口 4319，若被占用则自动换一个空闲端口）。
   - 安全校验：仅放行 chrome-extension:// 来源的 CORS 预检与请求，并校验 Authorization: Bearer <本地随机 Token>。
   - 提供 GET /health 返回状态，以及 POST /v1/chat/completions（标准 OpenAI Chat Completions 协议）。
   - 重要：AnySail 是浏览器代理，请求体会携带 tools（OpenAI function calling 定义）和 messages（包含 role: system、user、assistant、tool）。如果底层是 CLI 工具（不支持原生 tool_calls），请在桥接层把 tools 转为结构化 JSON 输出约束，再把结果组装回标准 OpenAI 响应格式（choices[0].message.content 与 choices[0].message.tool_calls）。
   - 如果底层是 CLI 工具，请确保以只读安全模式运行，避免误改本机文件。
   - 兼容 AnySail 的「测试连通」请求（不带 tools 的简单消息直接返回文本即可）。
3. 帮我直接启动这个服务，并用 curl 自测 /health 与 /v1/chat/completions 确保返回 200 且格式正确。
4. 全部就绪后，请用最简明的方式把以下 4 项配置直接列给我，让我复制到 AnySail 设置页的「自定义 OpenAI 兼容」中：
   - 协议：OpenAI 兼容
   - Base URL：http://127.0.0.1:<端口>/v1
   - API Key：<本次生成的本地 Token>
   - Model ID：<推荐填写的模型名称>
   并告诉我后续如何重启或停止这个后台服务。`,

  'zh-TW': `請幫我在本機架設一個輕量級的本機 OpenAI 相容橋接服務，用來接入 Chrome 瀏覽器擴充功能 AnySail。

請依以下步驟直接幫我完成實作、啟動並驗證：

1. 先檢查我電腦上目前已安裝且可用的本機 AI 工具或模型服務（例如 codex CLI、claude CLI、gemini CLI、ollama、lmstudio，或我即將告訴你的其他本機 AI 介面）。若偵測到多個，請先讓我選擇，或預設全部路由支援。
2. 在乾淨的本機目錄中撰寫最小化的單檔 Node.js（或 Python）HTTP 服務，符合以下規範：
   - 僅監聽本機 127.0.0.1（建議埠號 4319，若被佔用則自動改用空閒埠號）。
   - 安全校驗：僅放行 chrome-extension:// 來源的 CORS 請求，並驗證 Authorization: Bearer <本機隨機 Token>。
   - 提供 GET /health 與 POST /v1/chat/completions（標準 OpenAI Chat Completions 協議）。
   - 重要：AnySail 是瀏覽器代理，請求會攜帶 tools 與 messages（包含 system、user、assistant、tool）。若底層是 CLI 工具，請在橋接層將 tools 轉為結構化 JSON 輸出約束，再組裝回標準 choices[0].message.content 與 choices[0].message.tool_calls 格式。
   - 若底層是 CLI 工具，請務必以唯讀安全模式執行，避免誤改本機檔案。
   - 相容 AnySail 的「測試」請求（不帶 tools 的簡單訊息直接回傳文字即可）。
3. 直接幫我啟動服務，並用 curl 測試 /health 與 /v1/chat/completions 確保回傳 200 且格式正確。
4. 全部就緒後，請直接列出以下 4 項設定讓我貼到 AnySail 設定頁的「自訂 OpenAI 相容」中：
   - 協議：OpenAI 相容
   - Base URL：http://127.0.0.1:<埠號>/v1
   - API Key：<本次產生的本機 Token>
   - Model ID：<建議填寫的模型名稱>
   並告訴我之後如何重啟或停止此背景服務。`,

  ja: `Chrome 拡張機能「AnySail」からローカル AI を利用できるよう、軽量な OpenAI 互換ローカルブリッジサーバーをこの PC 上に構築・起動してください。

以下の手順で実装、起動、動作確認までお願いします：

1. この PC にインストール済みのローカル AI ツールやランタイム（codex CLI、claude CLI、gemini CLI、Ollama、LM Studio など）を確認してください。複数ある場合はどれを使うか確認するか、モデル名のプレフィックスで振り分けられるようにしてください。
2. 最小構成の Node.js（または Python）HTTP サーバーを作成してください：
   - 127.0.0.1 のみにバインド（既定ポート 4319、使用中なら空きポートを自動選択）。
   - セキュリティ：chrome-extension:// オリジンのみ CORS 許可し、Authorization: Bearer <ランダムなローカル Token> を必須にする。
   - GET /health と POST /v1/chat/completions（標準 OpenAI Chat Completions 形式）を提供。
   - 重要：AnySail はブラウザエージェントのため、リクエストに tools（function calling 定義）と messages（system / user / assistant / tool）が含まれます。CLI ツールがネイティブの tool_calls を返さない場合は、構造化 JSON 出力を強制し、標準の choices[0].message.content と choices[0].message.tool_calls に変換して返してください。
   - CLI ツールは必ず読み取り専用の安全なモードで実行し、ローカルファイルを変更しないようにしてください。
   - tools なしの単純な接続テストリクエストにも正常に応答できるようにしてください。
3. サーバーを起動し、curl で /health と /v1/chat/completions が HTTP 200 の正常な JSON を返すことを検証してください。
4. 完了後、AnySail の設定画面「カスタム OpenAI 互換」にそのまま貼り付けられる 4 項目を提示してください：
   - プロトコル：OpenAI 互換
   - Base URL：http://127.0.0.1:<ポート>/v1
   - API Key：<生成したローカル Token>
   - Model ID：<入力するモデル名>
   あわせて、今後の再起動・停止方法も教えてください。`,

  ko: `Chrome 확장 프로그램 AnySail에 로컬 AI를 연결할 수 있도록, 이 컴퓨터에 경량 OpenAI 호환 로컬 브리지 서버를 구축하고 실행해 주세요.

다음 순서대로 구현, 실행 및 검증을 진행해 주세요:

1. 현재 컴퓨터에 설치되어 사용 가능한 로컬 AI 도구 또는 런타임(codex CLI, claude CLI, gemini CLI, Ollama, LM Studio 등)을 먼저 확인해 주세요. 여러 개가 감지되면 선택을 물어보거나 모델 접두사로 자동 라우팅해 주세요.
2. 최소 구성의 Node.js(또는 Python) HTTP 서버를 만들어 주세요:
   - 반드시 127.0.0.1에만 바인딩(기본 포트 4319, 사용 중이면 빈 포트 자동 선택).
   - 보안: chrome-extension:// 출처만 CORS 허용하고 Authorization: Bearer <랜덤 로컬 토큰> 헤더를 필수 검증.
   - GET /health 및 표준 OpenAI Chat Completions 형식의 POST /v1/chat/completions 제공.
   - 중요: AnySail은 브라우저 에이전트이므로 요청에 tools(function calling 정의)와 messages(system, user, assistant, tool)가 포함됩니다. CLI 도구가 네이티브 tool_calls를 지원하지 않으면 구조화된 JSON 출력을 강제한 뒤 표준 choices[0].message.content 및 choices[0].message.tool_calls 형식으로 변환해 주세요.
   - CLI 도구는 로컬 파일을 수정하지 않도록 반드시 읽기 전용 안전 모드로 실행해 주세요.
   - tools가 없는 단순 연결 테스트 요청에도 정상 응답해야 합니다.
3. 서버를 실행한 뒤 curl로 /health와 /v1/chat/completions가 HTTP 200과 올바른 JSON을 반환하는지 자체 검증해 주세요.
4. 준비가 완료되면 AnySail 설정의「커스텀 OpenAI 호환」에 바로 붙여 넣을 4가지 값을 정리해 주세요:
   - 프로토콜: OpenAI 호환
   - Base URL: http://127.0.0.1:<포트>/v1
   - API Key: <생성된 로컬 토큰>
   - Model ID: <입력할 모델 이름>
   그리고 추후 서버를 재시작하거나 중지하는 방법도 함께 알려 주세요.`,

  es: `Por favor, crea e inicia un servidor puente local ligero compatible con OpenAI en mi ordenador para conectar mi IA local a la extensión de Chrome AnySail.

Sigue estos pasos y encárgate de toda la configuración:

1. Comprueba qué herramientas o motores de IA locales están instalados en mi equipo (como codex CLI, claude CLI, gemini CLI, Ollama, LM Studio u otro que yo indique). Si hay varios, pregúntame cuál usar o enrútalos por prefijo de modelo.
2. Crea un servidor HTTP mínimo en Node.js (o Python) con estos requisitos:
   - Escuchar estrictamente en 127.0.0.1 (puerto 4319 por defecto, o un puerto libre).
   - Seguridad: permitir CORS solo para orígenes chrome-extension:// y exigir la cabecera Authorization: Bearer <token-local-aleatorio>.
   - Exponer GET /health y POST /v1/chat/completions según el esquema estándar de OpenAI Chat Completions.
   - Importante: AnySail es un agente de navegador que envía "tools" (function calling) y "messages" (system, user, assistant, tool). Si la CLI subyacente no devuelve tool_calls nativos, solicita salida JSON estructurada y conviértela a choices[0].message.content y choices[0].message.tool_calls.
   - Ejecuta cualquier CLI en modo de solo lectura para evitar modificar archivos locales.
   - Soportar solicitudes simples sin tools para que el botón "Probar" de AnySail funcione de inmediato.
3. Inicia el servidor y verifica con curl que /health y /v1/chat/completions devuelvan HTTP 200 y JSON válido.
4. Al terminar, muéstrame los 4 valores exactos para pegar en AnySail -> OpenAI Compatible personalizado:
   - Protocolo: OpenAI Compatible
   - Base URL: http://127.0.0.1:<puerto>/v1
   - API Key: <token local generado>
   - Model ID: <nombre del modelo>
   Indícame también cómo reiniciar o detener el servicio después.`,

  fr: `Merci de créer et démarrer un serveur passerelle local léger compatible OpenAI sur mon ordinateur afin de connecter mon IA locale à l’extension Chrome AnySail.

Suis ces étapes et réalise toute la mise en place :

1. Vérifie quels outils ou moteurs d’IA locaux sont déjà installés sur ma machine (codex CLI, claude CLI, gemini CLI, Ollama, LM Studio ou tout autre outil que je préciserai). S’il y en a plusieurs, demande-moi lequel utiliser ou route-les par préfixe de modèle.
2. Écris un serveur HTTP minimal en Node.js (ou Python) respectant ces règles :
   - Écouter uniquement sur 127.0.0.1 (port 4319 par défaut, ou un port libre).
   - Sécurité : autoriser CORS uniquement pour les origines chrome-extension:// et exiger l’en-tête Authorization: Bearer <token-local-aléatoire>.
   - Exposer GET /health et POST /v1/chat/completions au format standard OpenAI Chat Completions.
   - Important : AnySail est un agent navigateur qui envoie des « tools » (function calling) et des « messages » (system, user, assistant, tool). Si l’outil CLI ne renvoie pas de tool_calls natifs, impose une sortie JSON structurée et reconvertis-la en choices[0].message.content et choices[0].message.tool_calls.
   - Exécute toute CLI en mode lecture seule afin de ne jamais modifier de fichiers locaux.
   - Répondre normalement aux requêtes simples sans tools pour le bouton de test d’AnySail.
3. Lance le serveur et vérifie avec curl que /health et /v1/chat/completions retournent HTTP 200 et un JSON valide.
4. Une fois prêt, donne-moi exactement les 4 champs à coller dans AnySail -> OpenAI compatible personnalisé :
   - Protocole : OpenAI compatible
   - Base URL : http://127.0.0.1:<port>/v1
   - API Key : <token local généré>
   - Model ID : <nom du modèle>
   Explique-moi aussi comment redémarrer ou arrêter ce service plus tard.`,

  de: `Bitte erstelle und starte einen schlanken lokalen OpenAI-kompatiblen Bridge-Server auf meinem Computer, damit ich meine lokale KI mit der Chrome-Erweiterung AnySail verbinden kann.

Gehe dabei bitte wie folgt vor:

1. Prüfe zunächst, welche lokalen KI-Tools oder Runtimes bereits installiert sind (z. B. codex CLI, claude CLI, gemini CLI, Ollama, LM Studio oder ein anderes Tool, das ich nenne). Falls mehrere vorhanden sind, frag nach oder route nach Modell-Präfix.
2. Erstelle einen minimalen lokalen HTTP-Server in Node.js (oder Python) mit folgenden Anforderungen:
   - Ausschließlich an 127.0.0.1 binden (Standardport 4319 oder einen freien Port).
   - Sicherheit: CORS nur für chrome-extension:// zulassen und den Header Authorization: Bearer <zufälliges-lokales-Token> verlangen.
   - GET /health und POST /v1/chat/completions im Standard-OpenAI-Chat-Completions-Format bereitstellen.
   - Wichtig: AnySail ist ein Browser-Agent und sendet "tools" (Function Calling) sowie "messages" (system, user, assistant, tool). Falls das zugrunde liegende CLI keine nativen tool_calls liefert, erzwinge strukturiertes JSON und wandle es in choices[0].message.content und choices[0].message.tool_calls um.
   - Führe jedes CLI strikt im schreibgeschützten Modus aus, sodass keine lokalen Dateien verändert werden.
   - Einfache Anfragen ohne tools unterstützen, damit der Verbindungstest in AnySail sofort erfolgreich ist.
3. Starte den Server und teste /health sowie /v1/chat/completions mit curl auf HTTP 200 und gültiges JSON.
4. Gib mir anschließend genau diese 4 Werte zum Einfügen in AnySail -> Benutzerdefiniert OpenAI-kompatibel aus:
   - Protokoll: OpenAI-kompatibel
   - Base URL: http://127.0.0.1:<Port>/v1
   - API Key: <erzeugtes lokales Token>
   - Model ID: <einzutragender Modellname>
   Erkläre außerdem kurz, wie ich den Dienst später neu starten oder beenden kann.`,

  en: `Please build and start a lightweight local OpenAI-compatible bridge server on my computer so I can connect my local AI to the AnySail Chrome extension.

Follow these steps and handle the setup for me:

1. Check which local AI tools or model runtimes are already installed and available on my machine (such as codex CLI, claude CLI, gemini CLI, Ollama, LM Studio, or another local AI I specify). If multiple are available, ask which one to connect or support routing by model prefix.
2. Create a minimal local Node.js (or Python) HTTP server with these exact requirements:
   - Bind strictly to 127.0.0.1 (port 4319 by default, or another free port if busy).
   - Security: allow CORS only for chrome-extension:// origins and require an Authorization: Bearer <random-local-token> header.
   - Expose GET /health and POST /v1/chat/completions following the standard OpenAI Chat Completions schema.
   - Important: AnySail is a browser agent and sends OpenAI-format "tools" (function calling definitions) and "messages" (system, user, assistant, tool). If the underlying local CLI does not natively emit OpenAI tool_calls, wrap the prompt to enforce structured JSON output and convert it back into standard choices[0].message.content and choices[0].message.tool_calls.
   - Run any underlying CLI in read-only / isolated mode so it cannot modify local files.
   - Support plain non-tool requests so AnySail's "Test" connection button passes immediately.
3. Start the bridge server for me and run a quick curl self-test against /health and /v1/chat/completions to confirm HTTP 200 and valid JSON.
4. Once verified, give me the exact 4 values to paste into AnySail Settings -> Custom OpenAI-Compatible:
   - Protocol: OpenAI-Compatible
   - Base URL: http://127.0.0.1:<port>/v1
   - API Key: <generated local token>
   - Model ID: <model name to enter>
   Also tell me how to restart or stop the bridge later.`,
};

export function getLocalAiSetupPrompt(
  resolvedLocaleCode: string,
  resolvedLocaleLabel?: string
): string {
  if (PROMPTS[resolvedLocaleCode]) {
    return PROMPTS[resolvedLocaleCode];
  }
  const lower = resolvedLocaleCode.toLowerCase();
  if (lower.startsWith('zh-tw') || lower.startsWith('zh-hk') || lower.startsWith('zh-hant')) {
    return PROMPTS['zh-TW'];
  }
  if (lower.startsWith('zh')) return PROMPTS['zh-CN'];
  if (lower.startsWith('ja')) return PROMPTS.ja;
  if (lower.startsWith('ko')) return PROMPTS.ko;
  if (lower.startsWith('es')) return PROMPTS.es;
  if (lower.startsWith('fr')) return PROMPTS.fr;
  if (lower.startsWith('de')) return PROMPTS.de;

  // For custom AI-translated languages (e.g. pt-BR, ru, vi, ar), instruct the local AI to reply in that language
  if (resolvedLocaleLabel && lower !== 'en' && !lower.startsWith('en-')) {
    return `(Please communicate and provide all final instructions in ${resolvedLocaleLabel}.)\n\n${PROMPTS.en}`;
  }
  return PROMPTS.en;
}
