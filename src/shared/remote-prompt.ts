const REMOTE_MCP_PROMPTS: Record<string, string> = {
  'zh-CN': `请帮我在本机自动部署并配对 AnySail Browser MCP Server，让你（或我本机的其他 AI）可以通过标准 MCP 协议安全操控我当前已登录的 Chrome 浏览器。

请直接帮我完成以下步骤并验证：

1. 检查本机环境（Node.js 18+ 与 pnpm）。如果尚未安装 pnpm，可按本机包管理器自动安装或启用 corepack。
2. 定位我电脑上已有的 AnySail 仓库目录；如果还没有，请克隆 https://github.com/bunajianke/any-sail.git 到一个合适目录并运行 pnpm install。
3. 以安全模式在后台启动本地桥接服务（pnpm bridge）：
   - 必须仅监听 127.0.0.1:4319（或指定空闲端口），切勿暴露到局域网/公网，切勿关闭 Token 鉴权。
   - 推荐帮我配置开机或后台守护（如 macOS launchd、Linux systemd user service 或后台常驻），确保长期稳定运行。
   - 用 curl http://127.0.0.1:4319/health 验证桥接已就绪。
4. 读取 ~/.anysail/bridge.json（该文件已自动生成 token 与单行 pairCode），并直接把 AnySail MCP Server 注册进你自己的 MCP 配置中：
   - 服务名：anysail-browser
   - 启动命令：pnpm --dir <AnySail仓库绝对路径> mcp
5. 完成后，请直接把 ~/.anysail/bridge.json 里的单行配对码（格式为 anysail-pair://v1/...）单独列给我，让我复制到 AnySail 扩展的「设置 -> 工作流与自动化 -> 外部 AI 接管 -> 一键配对」中点击导入。
6. 等我回复「已粘贴连接」后，请调用 MCP 工具 browser_status 验证 connected 为 true，并简要告诉我日常如何重启或查看桥接日志。`,

  'zh-TW': `請幫我在本機自動部署並配對 AnySail Browser MCP Server，讓你（或本機其他 AI）可以透過標準 MCP 協定安全操控我目前已登入的 Chrome 瀏覽器。

請直接幫我完成以下步驟並驗證：

1. 檢查本機環境（Node.js 18+ 與 pnpm），若尚未安裝 pnpm 可直接安裝或啟用 corepack。
2. 尋找我電腦上現有的 AnySail 專案目錄；若尚無，請 clone https://github.com/bunajianke/any-sail.git 並執行 pnpm install。
3. 以安全模式在背景啟動本機橋接服務（pnpm bridge）：
   - 必須僅監聽 127.0.0.1:4319，切勿對外開放，並保持 Token 驗證開啟。
   - 建議順手設定背景常駐或開機自啟（如 macOS launchd 或 Linux systemd），並以 curl http://127.0.0.1:4319/health 確認就緒。
4. 讀取 ~/.anysail/bridge.json（內含 token 與單行 pairCode），直接將 anysail-browser 註冊進你的 MCP 設定（命令：pnpm --dir <AnySail絕對路徑> mcp）。
5. 完成後請直接把單行配對碼（anysail-pair://v1/...）列給我，讓我貼進 AnySail 擴充功能「設定 -> 工作流與自動化 -> 外部 AI 接管 -> 一鍵配對」。
6. 我回覆已連線後，請呼叫 browser_status 確認 connected 為 true。`,

  ja: `この PC 上に AnySail Browser MCP Server をセットアップし、標準 MCP 経由でログイン済みの Chrome ブラウザを安全に操作できるよう設定・検証してください。

以下の手順を直接実行してください：

1. Node.js 18+ と pnpm の有無を確認し、不足していれば導入してください。
2. ローカルにある AnySail リポジトリを探すか、なければ https://github.com/bunajianke/any-sail.git を clone して pnpm install を実行してください。
3. 安全設定のままローカルブリッジ（pnpm bridge）をバックグラウンド起動してください：
   - 127.0.0.1:4319 のみにバインドし、Token 認証は必ず有効のままにする。
   - 可能であれば常駐設定（macOS launchd / Linux systemd など）を行い、curl http://127.0.0.1:4319/health で稼働確認する。
4. ~/.anysail/bridge.json を読み取り、あなた自身の MCP 設定に anysail-browser（コマンド: pnpm --dir <AnySail絶対パス> mcp）を登録してください。
5. 完了したら ~/.anysail/bridge.json 内の 1 行ペアリングコード（anysail-pair://v1/...）だけを分かりやすく提示してください。私が AnySail 拡張の「ワンクリックペアリング」に貼り付けます。
6. 接続完了と返信したら browser_status を呼び出して connected: true を確認してください。`,

  ko: `이 PC에 AnySail Browser MCP Server를 자동으로 설치하고 페어링해서, 표준 MCP 프로토콜로 현재 로그인된 Chrome 브라우저를 안전하게 제어할 수 있게 설정해 주세요.

다음 단계를 순서대로 직접 진행해 주세요:

1. Node.js 18+ 및 pnpm 설치 여부를 확인하고 필요 시 설치해 주세요.
2. 기존 AnySail 저장소 폴더를 찾거나 없으면 https://github.com/bunajianke/any-sail.git 를 클론하고 pnpm install 을 실행해 주세요.
3. 로컬 브리지(pnpm bridge)를 백그라운드로 안전하게 실행해 주세요:
   - 반드시 127.0.0.1:4319 에만 바인딩하고 Token 인증을 유지하세요.
   - 가능하면 백그라운드 상주(launchd / systemd 등)를 설정하고 curl http://127.0.0.1:4319/health 로 상태를 확인하세요.
4. ~/.anysail/bridge.json 을 읽어 본인의 MCP 설정에 anysail-browser(명령: pnpm --dir <AnySail절대경로> mcp)를 등록해 주세요.
5. 완료되면 ~/.anysail/bridge.json 의 한 줄 페어링 코드(anysail-pair://v1/...)를 바로 복사할 수 있게 출력해 주세요. 제가 AnySail 확장 설정의 원클릭 페어링에 붙여 넣겠습니다.
6. 연결 완료라고 답하면 browser_status 를 호출해 connected: true 인지 검증해 주세요.`,

  en: `Please set up and pair AnySail Browser MCP Server on my machine so you (or my other local AI tools) can safely control my logged-in Chrome browser via standard MCP.

Please carry out and verify these steps directly:

1. Check my local environment for Node.js 18+ and pnpm (install pnpm or enable corepack if missing).
2. Locate my local AnySail repository, or clone https://github.com/bunajianke/any-sail.git into a clean directory and run pnpm install.
3. Start the local bridge (pnpm bridge) in the background with safe defaults:
   - Bind strictly to 127.0.0.1:4319 (never expose publicly, keep Token auth enabled).
   - Optionally configure a background service (macOS launchd / Linux systemd user service) and verify with curl http://127.0.0.1:4319/health.
4. Read ~/.anysail/bridge.json (which contains the persistent token and single-line pairCode) and register the MCP server in your own MCP config:
   - Name: anysail-browser
   - Command: pnpm --dir <absolute-path-to-any-sail> mcp
5. Output ONLY the single-line pairing code (anysail-pair://v1/...) clearly so I can paste it into AnySail Settings -> Workflows -> External AI Takeover -> Quick Pair.
6. Once I confirm it is connected, call browser_status to verify connected: true and share how to restart or check bridge logs later.`,
};

export function getRemoteMcpSetupPrompt(localeCode: string): string {
  if (REMOTE_MCP_PROMPTS[localeCode]) return REMOTE_MCP_PROMPTS[localeCode];
  const lower = localeCode.toLowerCase();
  if (lower.startsWith('zh-tw') || lower.startsWith('zh-hk')) {
    return REMOTE_MCP_PROMPTS['zh-TW'];
  }
  if (lower.startsWith('zh')) return REMOTE_MCP_PROMPTS['zh-CN'];
  if (lower.startsWith('ja')) return REMOTE_MCP_PROMPTS.ja;
  if (lower.startsWith('ko')) return REMOTE_MCP_PROMPTS.ko;
  return REMOTE_MCP_PROMPTS.en;
}
