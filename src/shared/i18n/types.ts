export type BuiltinLocale =
  | 'en'
  | 'zh-CN'
  | 'zh-TW'
  | 'ja'
  | 'ko'
  | 'es'
  | 'fr'
  | 'de';

export type LocalePreference = 'auto' | BuiltinLocale | `custom:${string}`;

export interface TranslationDictionary {
  // Common
  save: string;
  cancel: string;
  delete: string;
  edit: string;
  close: string;
  saved: string;
  manage: string;
  send: string;
  retry: string;
  copy: string;
  copied: string;
  stop: string;
  clear: string;
  exportJson: string;
  exportMarkdown: string;
  selectPlaceholder: string;

  // Header & Nav
  connectModel: string;
  newChat: string;
  chatHistory: string;
  activityLogs: string;
  backToChat: string;
  settings: string;
  manageOrAddModel: string;
  switchModelLabel: string;
  customModelPlaceholder: string;
  refreshModels: string;
  reasoningEffortLabel: string;
  effortLow: string;
  effortMedium: string;
  effortHigh: string;
  visionBadge: string;
  defaultBadge: string;
  noKeyBadge: string;

  // Run status
  statusRunning: string;
  statusWaitingApproval: string;
  statusWaitingUser: string;
  thinkingNext: string;
  executingStep: string;
  completedSteps: string;
  riskMedium: string;
  riskHigh: string;

  // Empty & Onboarding
  connectAiTitle: string;
  connectAiDesc: string;
  goToSettings: string;
  heroTitle: string;
  heroDesc: string;
  quickCommands: string;

  // Composer
  composerPlaceholderEmpty: string;
  composerPlaceholderFollowUp: string;
  composerPlaceholderNoModel: string;
  commandsButton: string;
  escHint: string;

  // Approval & Question
  approvalTitle: string;
  approvalAllow: string;
  approvalDeny: string;
  questionTitle: string;
  questionPlaceholder: string;

  // Skill generator
  saveAsSkill: string;
  distillingSkill: string;
  generateSkillTitle: string;
  generateSkillDesc: string;
  skillSavedToast: string;
  skillNameLabel: string;
  skillCategoryLabel: string;
  skillDescLabel: string;
  skillPromptLabel: string;
  saveSkillBtn: string;

  // History & Logs views
  noHistoryYet: string;
  untitledChat: string;
  noLogsYet: string;
  logsTitleWithCount: string;
  linkTooltip: string;
  openInNewTab: string;

  // Options Page
  optionsTagline: string;
  tabModels: string;
  tabSkills: string;
  tabWorkflows: string;
  tabSafety: string;
  tabLanguage: string;
  tabLogs: string;
  privacyNote: string;
  connectedModels: string;
  customAdd: string;
  noModelsYet: string;
  setDefault: string;
  testConnection: string;
  testSuccess: string;
  testFailed: string;

  // Preset groups
  groupLocalTitle: string;
  groupLocalSubtitle: string;
  groupOfficialTitle: string;
  groupOfficialSubtitle: string;
  groupGatewayTitle: string;
  groupGatewaySubtitle: string;

  // Provider Modal
  configureModelTitle: string;
  fieldName: string;
  fieldProtocol: string;
  fieldBaseUrl: string;
  fieldApiKey: string;
  fieldModelId: string;
  fieldSupportsVision: string;

  // Local AI Bridge Helper Prompt
  aiSetupHelperTitle: string;
  aiSetupHelperDesc: string;
  aiSetupCopyBtn: string;
  aiSetupCopiedBtn: string;
  aiSetupPreviewToggle: string;
  aiSetupHideToggle: string;

  // Skills Tab
  skillsSubtitle: string;
  restoreDefaults: string;
  newSkillBtn: string;
  editSkillTitle: string;
  importSkillsBtn: string;
  exportSkillsBtn: string;
  skillParamsTitle: string;
  skillParamsRunBtn: string;
  skillVariablesHint: string;

  // Workflows Tab (Scheduled Monitors + Local MCP)
  scheduledTasksTitle: string;
  scheduledTasksDesc: string;
  newScheduleBtn: string;
  runNowBtn: string;
  noSchedulesYet: string;
  mcpBridgeTitle: string;
  mcpBridgeDesc: string;
  mcpEnableLabel: string;
  mcpReloadBtn: string;
  mcpNoToolsYet: string;
  remoteControlTitle: string;
  remoteControlDesc: string;
  remoteEnableLabel: string;
  remoteAllowDelegateLabel: string;
  remoteConnectedBadge: string;
  remoteDisconnectedBadge: string;
  remoteBusyBanner: string;
  remoteReconnectBtn: string;

  // Safety Tab
  approvalPolicyTitle: string;
  approvalPolicyDesc: string;
  policyHighOnlyTitle: string;
  policyHighOnlyDesc: string;
  policyMediumHighTitle: string;
  policyMediumHighDesc: string;
  policyStrictTitle: string;
  policyStrictDesc: string;
  cdpModeTitle: string;
  cdpModeDesc: string;
  cdpGranted: string;
  cdpOnDemand: string;
  toggleTabGroupTitle: string;
  toggleTabGroupDesc: string;
  toggleOverlayTitle: string;
  toggleOverlayDesc: string;
  toggleHighlightTitle: string;
  toggleHighlightDesc: string;
  toggleScreenshotTitle: string;
  toggleScreenshotDesc: string;
  maxStepsLabel: string;
  maxStepsUnlimited: string;
  maxStepsHint: string;
  continueRunning: string;
  blockedDomainsLabel: string;
  extraPromptLabel: string;
  extraPromptPlaceholder: string;
  saveSafetyBtn: string;

  // Appearance & Theme
  appearanceTitle: string;
  appearanceDesc: string;
  themeSystem: string;
  themeLight: string;
  themeDark: string;
  toggleThemeTooltip: string;

  // Language & AI Translation Tab
  languageTitle: string;
  languageDesc: string;
  languageAutoOption: string;
  detectedBrowserLang: string;
  aiTranslateTitle: string;
  aiTranslateDesc: string;
  aiTranslateTargetLabel: string;
  aiTranslateTargetPlaceholder: string;
  aiTranslateGenerateBtn: string;
  aiTranslateGenerating: string;
  aiTranslateSuccess: string;
  aiTranslateNeedModel: string;
  customPacksTitle: string;
  customPacksEmpty: string;
  aiGeneratedBadge: string;
  applyLanguageBtn: string;
  activeLanguageBadge: string;

  // Logs table
  logsLocalHint: string;
  colTime: string;
  colAction: string;
  colStatus: string;
  colDetail: string;
}

export type MessageKey = keyof TranslationDictionary;

export interface CustomLanguagePack {
  id: string;
  code: string;
  name: string;
  createdAt: number;
  generatedBy?: string;
  messages: TranslationDictionary;
}
