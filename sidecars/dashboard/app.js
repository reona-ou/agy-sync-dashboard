(function () {
  'use strict';

  const apiFetch =
    window.sidecar && typeof window.sidecar.fetch === 'function'
      ? window.sidecar.fetch.bind(window.sidecar)
      : window.fetch.bind(window);

  const I18N = {
    'zh-CN': {
      title: 'Sync Dashboard',
      syncBtn: '同步',
      syncingBtn: '同步中…',
      syncBtnTitle: '立即同步',
      tablistAria: '仪表盘视图',
      loadingMsg: '正在加载本机与多设备数据…',
      loadFailed: '加载仪表盘数据失败',
      tabs: { overview: '总览', devices: '设备', models: '模型', settings: '设置' },
      badgeSynced: (n) => `${n} 台设备已合并`,
      badgeLocalOnly: '仅本机模式',
      badgeSyncErr: '同步异常',
      quotaTitle: '账号实时额度 (RPC)',
      quotaNote: '按账户统计',
      quotaOffline: '未检测到运行中的 Antigravity 本地服务，配额暂不可用。',
      quotaWin5h: '5 小时周期',
      quotaWinWeekly: '周周期',
      quotaResetIn: (t) => `重置于 ${t}`,
      quotaDisabled: '不可用',
      fcCurrUsed: (v) => `本周期 ${v}`,
      fcCurrCache: (v) => `本周期命中 ${v}`,
      fcPrevCacheTip: (v, isWeekly) => `${isWeekly ? '上周' : '前5h'}缓存命中率：${v}`,
      fcPrior5hUsed: (v) => `前5h用量 ${v}`,
      fcPrior7dUsed: (v) => `上周用量 ${v}`,
      fcCurrCycleTip: (range, active) => (active ? `本周期区间：${range}` : '本周期尚未开始'),
      fcRefillBadge: '中途重置',
      fcRefillTip: (at, fullTotal) => `检测到中途额度重置（重置时间未变），已自 ${at} 起重新统计 · 原周期累计 ${fullTotal}`,
      fcPrevCycleTip: (range) => `统计区间：${range}`,
      fcEstRem: (v) => `预计剩余 ~${v}`,
      fcEstRemNone: '预计剩余 --',
      fcRateBasis: {
        curr: '当前周期',
        'curr+prior5h': '本周期+前5h',
        prior5h: '前5h',
        'curr+prior7d': '本周期+上周',
        prior7d: '上周',
        none: '无消耗',
      },
      fcRunwaySafe: (d) => `可用 ~${d}（可撑至重置）`,
      fcRunwayRisk: (d) => `可用 ~${d}（重置前可能耗尽）`,
      fcRunwayNeutral: (d) => `可用 ~${d}`,
      fcRunwayDepleted: '已耗尽，等待重置',
      fcRunwayInsufficient: '暂无足够消耗样本预测',
      fcRateTip: (rate, basis) => `平均速率 ${rate}/h（依据：${basis}）`,
      totalsTitle: '多设备累计用量',
      todayLabel: '今日累计',
      allTimeLabel: '历史总计',
      cacheRateLabel: '综合缓存命中率',
      devicesLabel: '同步设备 / 会话数',
      deviceCountTag: (n) => `${n} 台设备`,
      latestGenTitle: '本机最近一次生成',
      trendTitle: '近 14 天多设备趋势',
      trendPeak: '峰值',
      vsPrevDay: '较昨日',
      recentTitle: '最近对话 (跨设备)',
      devicesTitle: '设备周期用量',
      modelsTitle: '模型周期用量',
      modelCountTag: (n) => `${n} 个模型`,
      filterDeviceLabel: '设备',
      filterModelLabel: '模型',
      allDevicesOption: '全部设备',
      allModelsOption: '全部模型',
      noActiveModelsOption: '当前周期暂无有用量模型',
      periodFilterAria: '用量统计周期',
      period5h: '5h',
      periodToday: '今日',
      period7d: '当前周期',
      periodAll: '全部',
      periodAllChip: '累计',
      periodHints: {
        '5h': '近 5 小时滚动窗口',
        today: '今日累计 (00:00 至今)',
        '7d': '当前配额周期累计',
        all: '历史全部累计',
      },
      periodDesc: {
        '5h': '近 5 小时',
        today: '今日累计',
        '7d': '当前周期',
        all: '历史累计',
      },
      rangeLabel: '日期区间',
      rangePlaceholder: '选择起止日期…',
      rangePickerAria: '选择日期区间',
      rangeDaysTag: (n) => `${n} 天`,
      rangeStartTag: '起',
      rangeEndTag: '止',
      rangeSingleTag: '单日',
      rangeTodayTag: '今',
      rangeWeekdays: ['日', '一', '二', '三', '四', '五', '六'],
      rangeMonthTitle: (y, m) => `${y}年 ${m}月`,
      rangePrevMonth: '上个月',
      rangeNextMonth: '下个月',
      rangeHintStart: '请点击开始日期',
      rangeHintEnd: (s) => `起点 ${s}，请选结束日期（再点同日查单日）`,
      rangeClearBtn: '清除',
      rangeDoneBtn: '确定',
      rangePresets: {
        last7: '近 7 天',
        last14: '近 14 天',
        last30: '近 30 天',
        thisMonth: '本月',
        lastMonth: '上月',
      },
      rangePartialModelNote: '部分旧版设备快照暂无该区间的按模型日明细',
      noPeriodData: (label) => `${label}暂无用量记录，可切换上方周期查看。`,
      noScopePeriodData: (scope, label) => `${scope} · ${label}暂无用量记录，可切换上方筛选或周期查看。`,
      noData: '暂无统计数据，请确认本地会话或同步目录。',
      currentDevice: '本机',
      staleBadge: '超过24小时未更新',
      archivedBadge: '历史设备',
      archivedDevicesTitle: '历史设备',
      deviceCountSplitTag: (a, h) => `${a} 台活跃 · ${h} 台历史`,
      archiveDevice: '归档',
      restoreDevice: '恢复',
      deleteArchivedDevice: '删除',
      confirmDeleteArchived: '确认删除?',
      noActiveDevices: '暂无活跃设备，历史设备记录保留在下方。',
      archivedAtLabel: '归档于',
      collapseArchived: '收起',
      expandArchived: '展开',
      conflictWarning: (files) =>
        `检测到 ${files.length} 个 Syncthing 冲突文件 (${files.join(', ')})，已自动忽略，建议在同步目录中清理多余冲突副本。`,
      settingsTitle: '多设备同步配置',
      labelSyncMode: '同步方式',
      modeFolder: '同步目录',
      modeWebdav: 'WebDAV',
      modeBoth: '目录 + WebDAV',
      modeLocal: '仅本机',
      folderSectionTitle: '本地 / Syncthing / 网盘同步目录',
      syncDirPlaceholder: '选择或输入同步目录路径',
      pickFolderBtn: '选择目录…',
      pickingBtn: '选择中…',
      folderPickerUnsupported: '当前设备不支持浏览目录，请直接在上方输入框填写路径。',
      testFolderBtn: '测试目录',
      webdavSectionTitle: 'WebDAV 云同步',
      testWebdavBtn: '测试连接',
      testingBtn: '测试中…',
      presetsLabel: '常用模板:',
      presetJianguoyun: '坚果云',
      labelDavUrl: '服务器地址 (URL)',
      labelDavPath: '远端同步子目录',
      labelDavUser: '用户名',
      labelDavPass: '应用密码',
      passPlaceholderNew: '输入密码 / 应用密码',
      passPlaceholderSaved: '已保存（留空保持不变）',
      passSavedHint: '已在本机安全保存密码，留空保存不会覆盖原密码。',
      passClearedMsg: '密码将在保存时清除。',
      labelDavEncryption: '端到端加密（自动密钥）',
      davEncryptionHint: '设备之间自动交换公钥；私钥只保存在本机，不会上传。',
      securityHttps: 'HTTPS 传输',
      securityLoopback: '本机回环',
      securityTailscale: 'Tailscale / 加密隧道',
      securityHttp: 'HTTP 未启用 TLS；请确认在 Tailscale 或可信内网',
      securityUnconfigured: '尚未配置 WebDAV',
      securityInvalid: 'WebDAV 地址格式异常',
      encryptionOn: '端到端加密已启用',
      encryptionOff: '端到端加密已关闭，会话标题会脱敏后上传',
      diagSecurity: '传输安全',
      diagEncryption: '加密',
      diagTraffic: '本月流量',
      diagCredential: '凭据存储',
      credentialUnreadable: '读取凭据失败，已保留引用（下次同步重试）',
      diagConflict: '设备冲突',
      diagInvalidPeers: '异常快照',
      clearPassBtn: '清除',
      prefsSectionTitle: '设备与偏好设置',
      labelSyncDir: '同步文件夹路径 (Syncthing / 网盘)',
      labelDeviceName: '本机显示名称',
      remoteSectionTitle: 'SSH 远程设备',
      remotePageTitle: '远程设备同步配置',
      remoteHowTitle: '远程设备如何同步',
      remoteHowDesc:
        '① SSH 在线时自动镜像：插件已通过 SSH 把远端对话镜像到本机，并借由“本机设备”的同步目录 / WebDAV 自动发布。\n② 断开 SSH 后独立同步（可选）：在下方直接编辑远端 config.json，配合远端后台定时任务（systemd / cron），即可脱离本机独立上传快照。',
      remoteLabelSyncMode: '远端同步方式',
      remoteModeLocal: '仅随 SSH 镜像',
      remoteFolderTitle: '远端同步目录 (远程主机 Linux 路径)',
      remoteSyncDirPlaceholder: '/home/user/Sync/agy-sync-dashboard',
      remoteWebdavTitle: '远端 WebDAV 云同步',
      remotePrefsTitle: '远程设备与采集设置',
      remoteLabelInterval: '独立采集周期 (秒)',
      remoteSaveBtn: '保存远端配置',
      remoteSavedMsg: '已写入远端 config.json',
      remoteCollectorTitle: '断开 SSH 后的独立后台同步',
      remoteCollectorInstalled: '已安装定时采集',
      remoteCollectorMissing: '未检测到定时任务',
      remoteCollectorHintInstalled: '检测到远端 systemd 定时采集任务，保存上方配置后将在下次周期自动生效。',
      remoteCollectorHintMissing: '当前仅在 SSH 连接期间随本机镜像同步；若需断开 SSH 后继续同步，可在远端仓库目录执行以下命令安装后台定时采集：',
      copyCmdBtn: '复制命令',
      copiedCmdBtn: '已复制',
      diagRemoteConfig: '远端配置文件',
      remoteConnectedBadge: '已连接',
      remoteUnmirroredBadge: '未镜像',
      labelRemoteDeviceName: '远程设备显示名称',
      settingsLocalTag: '本机',
      settingsRemoteTag: '远程',
      remoteStatusDesc: (st) => {
        const host = st?.hostAlias || st?.remoteName || 'SSH';
        if (st?.reason === 'remote-agy-dir-not-found') {
          return `已连接 ${host}（主目录: ${st.remoteHome || '--'}），但远端尚无 ~/.gemini/antigravity 对话数据。下方“多设备同步配置”始终对应本机客户端；如需采集远端独立 Agent，请设置 agySyncDashboard.remoteHome 或在远端运行 scripts/install-remote-collector.sh。`;
        }
        if (st?.reason === 'remote-home-not-found') {
          const tried = st.triedHomes?.length ? `（已探测: ${st.triedHomes.slice(0, 4).join(', ')}）` : '';
          return `已连接 ${host}，但未能自动定位含 ~/.gemini/antigravity 的远程主目录${tried}。下方配置仍为本机客户端；可在设置中填写 agySyncDashboard.remoteHome 指定远程主目录。`;
        }
        if (st?.reason === 'authority-missing') {
          return `已连接 ${host}，但当前窗口尚未打开任何远程文件夹或文件，无法自动读取远程目录。下方配置为本机客户端。`;
        }
        if (st?.reason === 'disabled') {
          return `已连接 ${host}，当前已关闭 agySyncDashboard.remoteMirror.enabled。下方配置为本机客户端。`;
        }
        return `已连接 ${host}，远程镜像暂未激活（${st?.error || st?.reason || 'unknown'}）。下方配置为本机客户端。`;
      },
      labelInterval: '自动刷新周期 (秒)',
      labelLang: '界面语言',
      themeBtnLabel: '切换主题',
      themeMenuLabel: '主题模式',
      themeAuto: '跟随系统',
      themeLight: '浅色（蓝白）',
      themeDark: '深色（深夜蓝）',
      showPassword: '显示密码',
      hidePassword: '隐藏密码',
      dialogConfirmTitle: '确认操作',
      dialogConfirmBtn: '确认',
      dialogCancelBtn: '取消',
      saveBtn: '保存并立即同步',
      savingBtn: '保存中…',
      savedMsg: '已保存并完成同步',
      testFolderOk: (files) =>
        `目录可读写。当前发现 ${files.length} 个设备快照${files.length ? `: ${files.join(', ')}` : '（首次同步后生成）'}`,
      testWebdavOk: (ms, files, url) =>
        `WebDAV 连接成功 (${ms} ms) · 目录: ${url} · 远端设备快照 (${files.length}): ${files.length ? files.join(', ') : '暂无'}`,
      testFail: (msg) => `测试失败: ${msg}`,
      diagSyncDir: '同步目录',
      diagRemoteDir: 'WebDAV 目录',
      diagSnapshot: '本机快照',
      diagRemoteDevice: 'SSH 远程设备',
      diagRemoteHome: '远程 Agent 目录',
      diagRemoteSync: '远程最近镜像',
      diagRemoteStatus: 'SSH 镜像状态',
      diagLastSync: '最近同步',
      diagVersion: '当前版本',
      diagSyncError: '同步错误',
      updateSectionTitle: '版本与更新',
      autoUpdateLabel: '启动时自动检查更新',
      updateBadgeText: (v) => `新版本 v${v}`,
      checkUpdateBtn: '检查更新',
      checkingUpdateBtn: '检查中…',
      applyUpdateBtn: '立即更新',
      updatingBtn: '更新中…',
      reloadWindowBtn: '重载窗口',
      releaseNotesLink: '查看发布页',
      updateUpToDate: (v) => `已是最新版本 (v${v})`,
      updateAvailable: (latest, current) => `发现新版本 v${latest}（当前 v${current}）`,
      updateDevRepoHint: '当前为源码开发目录，请使用 git pull 或前往发布页手动更新。',
      updateAppliedSidecar: (v) => `已更新至 v${v}，刷新或重启插件面板后生效。`,
      updateAppliedVscode: (v) => `已安装 v${v}，请重载窗口以启用新版本。`,
      updateCheckFail: (msg) => `检查更新失败: ${msg}`,
      updateApplyFail: (msg) => `更新失败: ${msg}`,
      ctxTitle: '活动对话',
      ctxActiveCount: (n) => `${n} 个活动`,
      ctxRunningCount: (n) => `${n} 个运行中`,
      ctxRemainLabel: '剩余',
      ctxEstLabel: (v) => `预估 ${v}`,
      ctxSourceExact: 'API 实测',
      ctxSourceEst: '本地预估',
      ctxRunning: '生成中',
      ctxLatestGen: '最近生成',
      ctxLabelShort: '上下文',
      ctxActiveBadge: '活动',
      ctxPending: '该会话尚未产生模型调用，发送消息后将显示上下文占用。',
      ctxEmpty: '暂未检测到本地对话记录。',
      ctxThinkTok: '思考',
      ctxInstructionsTools: '指令与工具',
      ctxConversation: '对话',
      ctxFree: '剩余',
      ctxCatSystem: '系统提示',
      ctxCatTools: '工具定义',
      ctxCatRules: '规则',
      ctxCatSkills: '技能',
      ctxCatSubagents: '子代理',
      ctxCatPlugins: '插件',
      ctxCatMcp: 'MCP',
      ctxCatMessages: '对话消息',
      cacheRateShort: (v) => `命中率 ${v}`,
      inTok: '输入',
      outTok: '输出',
      cacheTok: '缓存命中',
      costLabel: '估算价值',
      gens: '次生成',
      convs: '会话',
      share: '占比',
      todayShort: '今日',
      totalShort: '累计',
      justNow: '刚刚',
      minsAgo: (m) => `${m} 分钟前`,
      hoursAgo: (h) => `${h} 小时前`,
      daysAgo: (d) => `${d} 天前`,
    },
    en: {
      title: 'Sync Dashboard',
      syncBtn: 'Sync',
      syncingBtn: 'Syncing…',
      syncBtnTitle: 'Sync Now',
      tablistAria: 'Dashboard views',
      loadingMsg: 'Loading local & multi-device usage data…',
      loadFailed: 'Failed to load dashboard',
      tabs: { overview: 'Overview', devices: 'Devices', models: 'Models', settings: 'Settings' },
      badgeSynced: (n) => `${n} devices merged`,
      badgeLocalOnly: 'Local only',
      badgeSyncErr: 'Sync error',
      quotaTitle: 'Account Live Quota (RPC)',
      quotaNote: 'Account-wide',
      quotaOffline: 'Local Antigravity language server not detected.',
      quotaWin5h: '5h Window',
      quotaWinWeekly: 'Weekly',
      quotaResetIn: (t) => `Resets in ${t}`,
      quotaDisabled: 'Unavailable',
      fcCurrUsed: (v) => `Curr ${v}`,
      fcCurrCache: (v) => `Cache ${v}`,
      fcPrevCacheTip: (v, isWeekly) => `${isWeekly ? 'Last 7d' : 'Prev 5h'} cache hit: ${v}`,
      fcPrior5hUsed: (v) => `Prev 5h ${v}`,
      fcPrior7dUsed: (v) => `Last 7d ${v}`,
      fcCurrCycleTip: (range, active) => (active ? `Current cycle: ${range}` : 'Current cycle not started yet'),
      fcRefillBadge: 'Mid-cycle refill',
      fcRefillTip: (at, fullTotal) => `Mid-cycle quota refill detected (reset time unchanged); counting since ${at} · Full cycle total ${fullTotal}`,
      fcPrevCycleTip: (range) => `Window: ${range}`,
      fcEstRem: (v) => `Est. left ~${v}`,
      fcEstRemNone: 'Est. left --',
      fcRateBasis: {
        curr: 'current cycle',
        'curr+prior5h': 'curr+prev 5h',
        prior5h: 'prev 5h',
        'curr+prior7d': 'curr+last 7d',
        prior7d: 'last 7d',
        none: 'no usage',
      },
      fcRunwaySafe: (d) => `~${d} left (lasts past reset)`,
      fcRunwayRisk: (d) => `~${d} left (may deplete early)`,
      fcRunwayNeutral: (d) => `~${d} left`,
      fcRunwayDepleted: 'Depleted until reset',
      fcRunwayInsufficient: 'Not enough usage data to forecast',
      fcRateTip: (rate, basis) => `Burn rate ${rate}/h (${basis})`,
      totalsTitle: 'Multi-Device Summed Usage',
      todayLabel: 'Today (All Devices)',
      allTimeLabel: 'All-Time Sum',
      cacheRateLabel: 'Blended Cache Hit',
      devicesLabel: 'Devices / Conversations',
      deviceCountTag: (n) => `${n} devices`,
      latestGenTitle: 'Latest Local Generation',
      trendTitle: '14-Day Multi-Device Trend',
      trendPeak: 'Peak',
      vsPrevDay: 'vs yesterday',
      recentTitle: 'Recent Conversations (All Devices)',
      devicesTitle: 'Device Usage by Period',
      modelsTitle: 'Model Usage by Period',
      modelCountTag: (n) => `${n} models`,
      filterDeviceLabel: 'Device',
      filterModelLabel: 'Model',
      allDevicesOption: 'All devices',
      allModelsOption: 'All models',
      noActiveModelsOption: 'No models used in this period',
      periodFilterAria: 'Usage period filter',
      period5h: '5h',
      periodToday: 'Today',
      period7d: 'Cycle',
      periodAll: 'All',
      periodAllChip: 'All',
      periodHints: {
        '5h': 'Rolling 5-hour window',
        today: 'Today (since midnight)',
        '7d': 'Current quota cycle',
        all: 'All-time cumulative',
      },
      periodDesc: {
        '5h': 'Last 5h',
        today: 'Today',
        '7d': 'Current cycle',
        all: 'All-time',
      },
      rangeLabel: 'Date range',
      rangePlaceholder: 'Select start & end dates…',
      rangePickerAria: 'Select date range',
      rangeDaysTag: (n) => `${n}d`,
      rangeStartTag: 'Start',
      rangeEndTag: 'End',
      rangeSingleTag: '1d',
      rangeTodayTag: 'Today',
      rangeWeekdays: ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'],
      rangeMonthTitle: (y, m) =>
        new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'short', year: 'numeric' }),
      rangePrevMonth: 'Previous month',
      rangeNextMonth: 'Next month',
      rangeHintStart: 'Click a start date',
      rangeHintEnd: (s) => `Start ${s} — pick end date (click again for 1 day)`,
      rangeClearBtn: 'Clear',
      rangeDoneBtn: 'Done',
      rangePresets: {
        last7: 'Last 7d',
        last14: 'Last 14d',
        last30: 'Last 30d',
        thisMonth: 'This month',
        lastMonth: 'Last month',
      },
      rangePartialModelNote: 'Some legacy peer snapshots lack per-model daily data for this range',
      noPeriodData: (label) => `No usage recorded for ${label}. Switch period above to inspect other ranges.`,
      noScopePeriodData: (scope, label) => `${scope} · No usage recorded for ${label}. Switch filter or period above.`,
      noData: 'No token records found yet.',
      currentDevice: 'This device',
      staleBadge: 'Stale (>24h)',
      archivedBadge: 'Historical',
      archivedDevicesTitle: 'Historical Devices',
      deviceCountSplitTag: (a, h) => `${a} active · ${h} historical`,
      archiveDevice: 'Archive',
      restoreDevice: 'Restore',
      deleteArchivedDevice: 'Delete',
      confirmDeleteArchived: 'Confirm?',
      noActiveDevices: 'No active devices. Historical records are kept below.',
      archivedAtLabel: 'Archived',
      collapseArchived: 'Hide',
      expandArchived: 'Show',
      conflictWarning: (files) =>
        `Detected ${files.length} Syncthing conflict file(s) (${files.join(', ')}). Ignored automatically; consider cleaning duplicates.`,
      settingsTitle: 'Multi-Device Sync Configuration',
      labelSyncMode: 'Sync Transport',
      modeFolder: 'Sync Folder',
      modeWebdav: 'WebDAV',
      modeBoth: 'Folder + WebDAV',
      modeLocal: 'Local Only',
      folderSectionTitle: 'Local / Syncthing / Cloud Folder',
      syncDirPlaceholder: 'Select or enter sync folder path',
      pickFolderBtn: 'Browse…',
      pickingBtn: 'Opening…',
      folderPickerUnsupported: 'Directory browsing is not supported on this device. Please enter the path manually.',
      testFolderBtn: 'Test Folder',
      webdavSectionTitle: 'WebDAV Remote Sync',
      testWebdavBtn: 'Test Connection',
      testingBtn: 'Testing…',
      presetsLabel: 'Presets:',
      presetJianguoyun: 'Jianguoyun',
      labelDavUrl: 'Server URL',
      labelDavPath: 'Remote Subdirectory',
      labelDavUser: 'Username',
      labelDavPass: 'Password / App Token',
      passPlaceholderNew: 'Enter password or app token',
      passPlaceholderSaved: 'Saved (leave blank to keep)',
      passSavedHint: 'Password saved locally. Leave blank to keep existing credential.',
      passClearedMsg: 'Saved password will be removed on Save.',
      labelDavEncryption: 'End-to-end encryption (automatic keys)',
      davEncryptionHint: 'Devices exchange public keys automatically; private keys stay on this machine.',
      securityHttps: 'HTTPS transport',
      securityLoopback: 'Local loopback',
      securityTailscale: 'Tailscale / encrypted tunnel',
      securityHttp: 'HTTP has no TLS; confirm you are on Tailscale or a trusted LAN',
      securityUnconfigured: 'WebDAV is not configured',
      securityInvalid: 'WebDAV URL is invalid',
      encryptionOn: 'End-to-end encryption enabled',
      encryptionOff: 'End-to-end encryption disabled; conversation titles are redacted before upload',
      diagSecurity: 'Transport',
      diagEncryption: 'Encryption',
      diagTraffic: 'Traffic this month',
      diagCredential: 'Credential store',
      credentialUnreadable: 'Credential read failed; reference kept for retry',
      diagConflict: 'Device conflict',
      diagInvalidPeers: 'Invalid snapshots',
      clearPassBtn: 'Clear',
      prefsSectionTitle: 'Device & Preferences',
      labelSyncDir: 'Sync Folder Path (Syncthing / Cloud Drive)',
      labelDeviceName: 'This Device Display Name',
      remoteSectionTitle: 'SSH Remote Device',
      remotePageTitle: 'Remote Device Sync Settings',
      remoteHowTitle: 'How Remote Sync Works',
      remoteHowDesc:
        '1) Auto SSH Mirror (active now): while SSH is connected, this extension mirrors remote conversations and publishes them via your Local Device sync folder / WebDAV.\n2) Standalone Sync (optional): edit the remote host config.json below and install the background collector timer so it continues syncing even when SSH is closed.',
      remoteLabelSyncMode: 'Remote Sync Mode',
      remoteModeLocal: 'SSH Mirror Only',
      remoteFolderTitle: 'Remote Sync Folder (Linux POSIX Path)',
      remoteSyncDirPlaceholder: '/home/user/Sync/agy-sync-dashboard',
      remoteWebdavTitle: 'Remote WebDAV Cloud Sync',
      remotePrefsTitle: 'Remote Device & Collector Settings',
      remoteLabelInterval: 'Collector Interval (s)',
      remoteSaveBtn: 'Save Remote Config',
      remoteSavedMsg: 'Saved to remote config.json',
      remoteCollectorTitle: 'Standalone Sync When SSH Disconnected',
      remoteCollectorInstalled: 'Timer Installed',
      remoteCollectorMissing: 'No Timer Detected',
      remoteCollectorHintInstalled: 'Systemd user timer detected on remote host. Saved changes above will apply on the next collector run.',
      remoteCollectorHintMissing: 'Currently syncing only while SSH is open. To sync independently without SSH, run this once inside the repo on the remote host:',
      copyCmdBtn: 'Copy',
      copiedCmdBtn: 'Copied',
      diagRemoteConfig: 'Remote config file',
      remoteConnectedBadge: 'Connected',
      remoteUnmirroredBadge: 'Not Mirrored',
      labelRemoteDeviceName: 'Remote Device Display Name',
      settingsLocalTag: 'Local',
      settingsRemoteTag: 'Remote',
      remoteStatusDesc: (st) => {
        const host = st?.hostAlias || st?.remoteName || 'SSH';
        if (st?.reason === 'remote-agy-dir-not-found') {
          return `Connected to ${host} (home: ${st.remoteHome || '--'}), but ~/.gemini/antigravity was not found on the remote host. Settings below always belong to this local UI host; set agySyncDashboard.remoteHome or run scripts/install-remote-collector.sh if the remote runs headless agents.`;
        }
        if (st?.reason === 'remote-home-not-found') {
          const tried = st.triedHomes?.length ? ` (tried: ${st.triedHomes.slice(0, 4).join(', ')})` : '';
          return `Connected to ${host}, but could not locate a remote home with ~/.gemini/antigravity${tried}. Settings below belong to this local UI host; set agySyncDashboard.remoteHome to specify it.`;
        }
        if (st?.reason === 'authority-missing') {
          return `Connected to ${host}, but no remote folder or file is open yet to resolve the remote filesystem authority. Settings below belong to this local UI host.`;
        }
        if (st?.reason === 'disabled') {
          return `Connected to ${host}; agySyncDashboard.remoteMirror.enabled is disabled. Settings below belong to this local UI host.`;
        }
        return `Connected to ${host}; remote mirror inactive (${st?.error || st?.reason || 'unknown'}). Settings below belong to this local UI host.`;
      },
      labelInterval: 'Refresh Interval (s)',
      labelLang: 'Language',
      themeBtnLabel: 'Switch theme',
      themeMenuLabel: 'Theme mode',
      themeAuto: 'Follow system',
      themeLight: 'Light (Blue-White)',
      themeDark: 'Dark (Midnight Blue)',
      showPassword: 'Show password',
      hidePassword: 'Hide password',
      dialogConfirmTitle: 'Confirm action',
      dialogConfirmBtn: 'Confirm',
      dialogCancelBtn: 'Cancel',
      saveBtn: 'Save & Sync Now',
      savingBtn: 'Saving…',
      savedMsg: 'Saved and synced',
      testFolderOk: (files) =>
        `Folder writable. Found ${files.length} device snapshot(s)${files.length ? `: ${files.join(', ')}` : ''}`,
      testWebdavOk: (ms, files, url) =>
        `WebDAV OK (${ms} ms) · ${url} · ${files.length} device file(s): ${files.length ? files.join(', ') : 'none yet'}`,
      testFail: (msg) => `Test failed: ${msg}`,
      diagSyncDir: 'Sync folder',
      diagRemoteDir: 'WebDAV folder',
      diagSnapshot: 'Local snapshot',
      diagRemoteDevice: 'SSH remote device',
      diagRemoteHome: 'Remote agent path',
      diagRemoteSync: 'Remote last mirror',
      diagRemoteStatus: 'SSH mirror status',
      diagLastSync: 'Last sync',
      diagVersion: 'Version',
      diagSyncError: 'Sync error',
      updateSectionTitle: 'Version & Updates',
      autoUpdateLabel: 'Check for updates on startup',
      updateBadgeText: (v) => `v${v} available`,
      checkUpdateBtn: 'Check for Updates',
      checkingUpdateBtn: 'Checking…',
      applyUpdateBtn: 'Update Now',
      updatingBtn: 'Updating…',
      reloadWindowBtn: 'Reload Window',
      releaseNotesLink: 'Release Notes',
      updateUpToDate: (v) => `You are up to date (v${v})`,
      updateAvailable: (latest, current) => `Update available: v${latest} (current v${current})`,
      updateDevRepoHint: 'Running from a git development checkout. Run git pull or update from the release page.',
      updateAppliedSidecar: (v) => `Updated to v${v}. Refresh or restart the plugin panel to load it.`,
      updateAppliedVscode: (v) => `Installed v${v}. Reload the window to apply.`,
      updateCheckFail: (msg) => `Update check failed: ${msg}`,
      updateApplyFail: (msg) => `Update failed: ${msg}`,
      ctxTitle: 'Active Sessions',
      ctxActiveCount: (n) => `${n} active`,
      ctxRunningCount: (n) => `${n} running`,
      ctxRemainLabel: 'Left',
      ctxEstLabel: (v) => `Est. ${v}`,
      ctxSourceExact: 'Measured',
      ctxSourceEst: 'Estimated',
      ctxRunning: 'Running',
      ctxLatestGen: 'Last gen',
      ctxLabelShort: 'Context',
      ctxActiveBadge: 'Active',
      ctxPending: 'No model turns in this session yet. Send a message to see context usage.',
      ctxEmpty: 'No local conversations found yet.',
      ctxThinkTok: 'Think',
      ctxInstructionsTools: 'Instructions & tools',
      ctxConversation: 'Conversation',
      ctxFree: 'Free',
      ctxCatSystem: 'System Prompt',
      ctxCatTools: 'Tools',
      ctxCatRules: 'Rules',
      ctxCatSkills: 'Skills',
      ctxCatSubagents: 'Subagents',
      ctxCatPlugins: 'Plugins',
      ctxCatMcp: 'MCP',
      ctxCatMessages: 'Messages',
      cacheRateShort: (v) => `Hit ${v}`,
      inTok: 'In',
      outTok: 'Out',
      cacheTok: 'Cache',
      costLabel: 'Est. value',
      gens: 'reqs',
      convs: 'chats',
      share: 'Share',
      todayShort: 'Today',
      totalShort: 'Total',
      justNow: 'just now',
      minsAgo: (m) => `${m}m ago`,
      hoursAgo: (h) => `${h}h ago`,
      daysAgo: (d) => `${d}d ago`,
    },
    ja: {
      title: 'Sync Dashboard',
      syncBtn: '同期',
      syncingBtn: '同期中…',
      syncBtnTitle: '今すぐ同期',
      tablistAria: 'ダッシュボードビュー',
      loadingMsg: 'ローカルおよびマルチデバイスデータを読み込み中…',
      loadFailed: 'ダッシュボードの読み込みに失敗しました',
      tabs: { overview: '概要', devices: 'デバイス', models: 'モデル', settings: '設定' },
      badgeSynced: (n) => `${n} 台を統合済み`,
      badgeLocalOnly: 'ローカルのみ',
      badgeSyncErr: '同期エラー',
      quotaTitle: 'アカウントリアルタイム枠 (RPC)',
      quotaNote: 'アカウント別集計',
      quotaOffline: '稼働中のローカル Antigravity サービスが見つかりません。枠情報は現在利用できません。',
      quotaWin5h: '5時間枠',
      quotaWinWeekly: '週間枠',
      quotaResetIn: (t) => `リセットまで ${t}`,
      quotaDisabled: '利用不可',
      fcCurrUsed: (v) => `今周期 ${v}`,
      fcCurrCache: (v) => `キャッシュ ${v}`,
      fcPrevCacheTip: (v, isWeekly) => `${isWeekly ? '先週' : '前5h'}キャッシュヒット率: ${v}`,
      fcPrior5hUsed: (v) => `前5h ${v}`,
      fcPrior7dUsed: (v) => `先週 ${v}`,
      fcCurrCycleTip: (range, active) => (active ? `今周期の範囲: ${range}` : '今周期はまだ開始されていません'),
      fcRefillBadge: '途中リセット',
      fcRefillTip: (at, fullTotal) => `途中の枠リセットを検出（リセット時刻変更なし）。${at} 以降を集計中 · 元周期合計 ${fullTotal}`,
      fcPrevCycleTip: (range) => `集計区間: ${range}`,
      fcEstRem: (v) => `推定残量 ~${v}`,
      fcEstRemNone: '推定残量 --',
      fcRateBasis: {
        curr: '今周期',
        'curr+prior5h': '今周期+前5h',
        prior5h: '前5h',
        'curr+prior7d': '今周期+先週',
        prior7d: '先週',
        none: '消費なし',
      },
      fcRunwaySafe: (d) => `残り ~${d}（リセットまで持続）`,
      fcRunwayRisk: (d) => `残り ~${d}（リセット前に枯渇の可能性）`,
      fcRunwayNeutral: (d) => `残り ~${d}`,
      fcRunwayDepleted: '枯渇済み（リセット待ち）',
      fcRunwayInsufficient: '予測に必要な消費データが不足しています',
      fcRateTip: (rate, basis) => `平均消費速度 ${rate}/h（根拠：${basis}）`,
      totalsTitle: 'マルチデバイス累計使用量',
      todayLabel: '本日の累計',
      allTimeLabel: '全期間合計',
      cacheRateLabel: '統合キャッシュヒット率',
      devicesLabel: '同期デバイス / 会話数',
      deviceCountTag: (n) => `${n} 台`,
      latestGenTitle: 'ローカル最新生成',
      trendTitle: '直近14日間のマルチデバイス推移',
      trendPeak: 'ピーク',
      vsPrevDay: '前日比',
      recentTitle: '最近の会話 (全デバイス)',
      devicesTitle: 'デバイス別・期間別使用量',
      modelsTitle: 'モデル別・期間別使用量',
      modelCountTag: (n) => `${n} モデル`,
      filterDeviceLabel: 'デバイス',
      filterModelLabel: 'モデル',
      allDevicesOption: '全デバイス',
      allModelsOption: '全モデル',
      noActiveModelsOption: 'この期間の使用モデルなし',
      periodFilterAria: '集計期間の切り替え',
      period5h: '5h',
      periodToday: '本日',
      period7d: '今周期',
      periodAll: '全期間',
      periodAllChip: '累計',
      periodHints: {
        '5h': '直近5時間のロール集計',
        today: '本日の累計 (0:00以降)',
        '7d': '現在のクォータ周期',
        all: '全期間の累計',
      },
      periodDesc: {
        '5h': '直近5時間',
        today: '本日累計',
        '7d': '今周期',
        all: '全期間累計',
      },
      rangeLabel: '期間指定',
      rangePlaceholder: '開始・終了日を選択…',
      rangePickerAria: '日付範囲を選択',
      rangeDaysTag: (n) => `${n}日間`,
      rangeStartTag: '開始',
      rangeEndTag: '終了',
      rangeSingleTag: '単日',
      rangeTodayTag: '今日',
      rangeWeekdays: ['日', '月', '火', '水', '木', '金', '土'],
      rangeMonthTitle: (y, m) => `${y}年${m}月`,
      rangePrevMonth: '前の月',
      rangeNextMonth: '次の月',
      rangeHintStart: '開始日をクリックしてください',
      rangeHintEnd: (s) => `開始 ${s} — 終了日を選択（同日クリックで単日）`,
      rangeClearBtn: 'クリア',
      rangeDoneBtn: '完了',
      rangePresets: {
        last7: '直近7日',
        last14: '直近14日',
        last30: '直近30日',
        thisMonth: '今月',
        lastMonth: '先月',
      },
      rangePartialModelNote: '一部の旧版デバイスにはこの期間のモデル別日次データがありません',
      noPeriodData: (label) => `${label}の使用記録はありません。上の期間を切り替えて確認できます。`,
      noScopePeriodData: (scope, label) => `${scope} · ${label}の使用記録はありません。上のフィルターまたは期間を切り替えてください。`,
      noData: '統計データがまだありません。ローカル会話または同期ディレクトリを確認してください。',
      currentDevice: 'この端末',
      staleBadge: '24時間以上未更新',
      archivedBadge: '過去デバイス',
      archivedDevicesTitle: '過去のデバイス',
      deviceCountSplitTag: (a, h) => `${a} 台稼働 · ${h} 台履歴`,
      archiveDevice: 'アーカイブ',
      restoreDevice: '復元',
      deleteArchivedDevice: '削除',
      confirmDeleteArchived: '削除確認?',
      noActiveDevices: '稼働中のデバイスはありません。過去の記録は下に保持されています。',
      archivedAtLabel: 'アーカイブ日',
      collapseArchived: '折りたたむ',
      expandArchived: '展開',
      conflictWarning: (files) =>
        `${files.length} 件の Syncthing 競合ファイル (${files.join(', ')}) を検出し、自動的に除外しました。同期ディレクトリ内の不要な競合コピーを削除することをおすすめします。`,
      settingsTitle: 'マルチデバイス同期設定',
      labelSyncMode: '同期方式',
      modeFolder: '同期フォルダ',
      modeWebdav: 'WebDAV',
      modeBoth: 'フォルダ + WebDAV',
      modeLocal: 'ローカルのみ',
      folderSectionTitle: 'ローカル / Syncthing / クラウドフォルダ',
      syncDirPlaceholder: '同期フォルダのパスを選択または入力',
      pickFolderBtn: '選択…',
      pickingBtn: '選択中…',
      folderPickerUnsupported: '現在のデバイスではディレクトリ参照に対応していません。上の入力欄に直接パスを入力してください。',
      testFolderBtn: 'フォルダテスト',
      webdavSectionTitle: 'WebDAV クラウド同期',
      testWebdavBtn: '接続テスト',
      testingBtn: 'テスト中…',
      presetsLabel: 'テンプレート:',
      presetJianguoyun: 'Jianguoyun (堅果雲)',
      labelDavUrl: 'サーバー URL',
      labelDavPath: 'リモートサブディレクトリ',
      labelDavUser: 'ユーザー名',
      labelDavPass: 'パスワード / アプリパスワード',
      passPlaceholderNew: 'パスワード / アプリパスワードを入力',
      passPlaceholderSaved: '保存済み（空欄で現状維持）',
      passSavedHint: 'パスワードはローカルに安全保存されています。空欄のまま保存すると変更されません。',
      passClearedMsg: '保存時にパスワードが削除されます。',
      labelDavEncryption: 'エンドツーエンド暗号化（自動鍵）',
      davEncryptionHint: 'デバイス間で公開鍵を自動交換します。秘密鍵はこの端末にのみ保存されます。',
      securityHttps: 'HTTPS 通信',
      securityLoopback: 'ローカルループバック',
      securityTailscale: 'Tailscale / 暗号化トンネル',
      securityHttp: 'HTTP は TLS 未使用です。Tailscale または信頼できる LAN か確認してください',
      securityUnconfigured: 'WebDAV は未設定です',
      securityInvalid: 'WebDAV URL が不正です',
      encryptionOn: 'エンドツーエンド暗号化は有効です',
      encryptionOff: 'エンドツーエンド暗号化は無効です。会話タイトルはマスクして送信します',
      diagSecurity: '通信',
      diagEncryption: '暗号化',
      diagTraffic: '今月の通信量',
      diagCredential: '認証情報の保存先',
      credentialUnreadable: '認証情報を読めません。参照は保持され次回再試行します',
      diagConflict: 'デバイス競合',
      diagInvalidPeers: '異常なスナップショット',
      clearPassBtn: 'クリア',
      prefsSectionTitle: 'デバイスと環境設定',
      labelSyncDir: '同期フォルダパス (Syncthing / クラウド)',
      labelDeviceName: 'この端末の表示名',
      remoteSectionTitle: 'SSH リモートデバイス',
      remotePageTitle: 'リモートデバイス同期設定',
      remoteHowTitle: 'リモート同期の仕組み',
      remoteHowDesc:
        '① SSH 接続中の自動ミラー: SSH 接続中は自動で会話をミラーし、ローカル端末の同期先経由で公開します。\n② SSH 切断後の単独同期（任意）: 下でリモート側の config.json を保存し、定期コレクタを導入すると SSH 切断後も単独で同期できます。',
      remoteLabelSyncMode: 'リモート同期方式',
      remoteModeLocal: 'SSH ミラーのみ',
      remoteFolderTitle: 'リモート同期フォルダ (Linux パス)',
      remoteSyncDirPlaceholder: '/home/user/Sync/agy-sync-dashboard',
      remoteWebdavTitle: 'リモート WebDAV 同期',
      remotePrefsTitle: 'リモート端末・コレクタ設定',
      remoteLabelInterval: '収集間隔 (秒)',
      remoteSaveBtn: 'リモート設定を保存',
      remoteSavedMsg: 'リモート config.json に保存しました',
      remoteCollectorTitle: 'SSH 切断後のバックグラウンド同期',
      remoteCollectorInstalled: 'タイマー導入済み',
      remoteCollectorMissing: 'タイマー未検出',
      remoteCollectorHintInstalled: 'リモート側で systemd タイマーを検出しました。保存した設定は次回実行時に反映されます。',
      remoteCollectorHintMissing: '現在は SSH 接続中のみミラーされます。SSH なしでも同期するにはリモート側で以下を実行してください:',
      copyCmdBtn: 'コピー',
      copiedCmdBtn: 'コピー済み',
      diagRemoteConfig: 'リモート設定ファイル',
      remoteConnectedBadge: '接続済み',
      remoteUnmirroredBadge: '未ミラー',
      labelRemoteDeviceName: 'リモートデバイスの表示名',
      settingsLocalTag: 'ローカル',
      settingsRemoteTag: 'リモート',
      remoteStatusDesc: (st) => {
        const host = st?.hostAlias || st?.remoteName || 'SSH';
        if (st?.reason === 'remote-agy-dir-not-found') {
          return `${host} に接続済み（ホーム: ${st.remoteHome || '--'}）ですが、リモート側に ~/.gemini/antigravity が見つかりません。下の設定はローカル端末専用です。必要に応じて agySyncDashboard.remoteHome を設定してください。`;
        }
        if (st?.reason === 'remote-home-not-found') {
          const tried = st.triedHomes?.length ? `（試行: ${st.triedHomes.slice(0, 4).join(', ')}）` : '';
          return `${host} に接続済みですが、~/.gemini/antigravity を含むホームディレクトリを特定できませんでした${tried}。agySyncDashboard.remoteHome で明示指定できます。`;
        }
        if (st?.reason === 'authority-missing') {
          return `${host} に接続済みですが、リモートフォルダまたはファイルが開かれていないためリモートパスを取得できません。下の設定はローカル端末用です。`;
        }
        if (st?.reason === 'disabled') {
          return `${host} に接続済みですが、agySyncDashboard.remoteMirror.enabled が無効です。下の設定はローカル端末用です。`;
        }
        return `${host} に接続済みですが、リモートミラーは無効です（${st?.error || st?.reason || 'unknown'}）。`;
      },
      labelInterval: '自動更新間隔 (秒)',
      labelLang: '表示言語',
      themeBtnLabel: 'テーマを切替',
      themeMenuLabel: 'テーマモード',
      themeAuto: 'システムに従う',
      themeLight: 'ライト（ブルーホワイト）',
      themeDark: 'ダーク（ミッドナイトブルー）',
      showPassword: 'パスワードを表示',
      hidePassword: 'パスワードを隠す',
      dialogConfirmTitle: '操作の確認',
      dialogConfirmBtn: '確認',
      dialogCancelBtn: 'キャンセル',
      saveBtn: '保存して今すぐ同期',
      savingBtn: '保存中…',
      savedMsg: '保存して同期しました',
      testFolderOk: (files) =>
        `フォルダは読み書き可能です。デバイススナップショット ${files.length} 件を検出${files.length ? `: ${files.join(', ')}` : '（初回同期後に生成されます）'}`,
      testWebdavOk: (ms, files, url) =>
        `WebDAV 接続成功 (${ms} ms) · ディレクトリ: ${url} · リモートスナップショット (${files.length}): ${files.length ? files.join(', ') : 'なし'}`,
      testFail: (msg) => `テスト失敗: ${msg}`,
      diagSyncDir: '同期フォルダ',
      diagRemoteDir: 'WebDAV フォルダ',
      diagSnapshot: 'ローカルスナップショット',
      diagRemoteDevice: 'SSH リモートデバイス',
      diagRemoteHome: 'リモート Agent パス',
      diagRemoteSync: 'リモート最終ミラー',
      diagRemoteStatus: 'SSH ミラー状態',
      diagLastSync: '最終同期',
      diagVersion: 'バージョン',
      diagSyncError: '同期エラー',
      updateSectionTitle: 'バージョンと更新',
      autoUpdateLabel: '起動時に自動で更新を確認',
      updateBadgeText: (v) => `新バージョン v${v}`,
      checkUpdateBtn: '更新を確認',
      checkingUpdateBtn: '確認中…',
      applyUpdateBtn: '今すぐ更新',
      updatingBtn: '更新中…',
      reloadWindowBtn: 'ウィンドウを再読み込み',
      releaseNotesLink: 'リリースページ',
      updateUpToDate: (v) => `最新バージョンです (v${v})`,
      updateAvailable: (latest, current) => `新しいバージョン v${latest} があります（現在 v${current}）`,
      updateDevRepoHint: '開発用 Git リポジトリで実行中のため、git pull またはリリースページから更新してください。',
      updateAppliedSidecar: (v) => `v${v} に更新しました。パネルを再読み込みまたは再起動すると反映されます。`,
      updateAppliedVscode: (v) => `v${v} をインストールしました。ウィンドウを再読み込みして反映してください。`,
      updateCheckFail: (msg) => `更新確認に失敗しました: ${msg}`,
      updateApplyFail: (msg) => `更新に失敗しました: ${msg}`,
      ctxTitle: 'アクティブな会話',
      ctxActiveCount: (n) => `${n} 件稼働中`,
      ctxRunningCount: (n) => `${n} 件実行中`,
      ctxRemainLabel: '残り',
      ctxEstLabel: (v) => `推定 ${v}`,
      ctxSourceExact: '実測値',
      ctxSourceEst: '推定値',
      ctxRunning: '生成中',
      ctxLatestGen: '最新生成',
      ctxLabelShort: 'コンテキスト',
      ctxActiveBadge: 'アクティブ',
      ctxPending: 'この会話ではまだモデル呼び出しがありません。メッセージ送信後に表示されます。',
      ctxEmpty: 'ローカルの会話履歴がまだ見つかりません。',
      ctxThinkTok: '思考',
      ctxInstructionsTools: '指示とツール',
      ctxConversation: '会話',
      ctxFree: '空き',
      ctxCatSystem: 'システム指示',
      ctxCatTools: 'ツール定義',
      ctxCatRules: 'ルール',
      ctxCatSkills: 'スキル',
      ctxCatSubagents: 'サブエージェント',
      ctxCatPlugins: 'プラグイン',
      ctxCatMcp: 'MCP',
      ctxCatMessages: '会話メッセージ',
      cacheRateShort: (v) => `ヒット率 ${v}`,
      inTok: '入力',
      outTok: '出力',
      cacheTok: 'キャッシュ',
      costLabel: '推定価値',
      gens: '回生成',
      convs: '会話',
      share: '割合',
      todayShort: '本日',
      totalShort: '累計',
      justNow: 'たった今',
      minsAgo: (m) => `${m} 分前`,
      hoursAgo: (h) => `${h} 時間前`,
      daysAgo: (d) => `${d} 日前`,
    },
  };

  let state = {
    lang: 'zh-CN',
    dashboard: null,
    selectedDateKey: null,
    devicesPeriod: '5h',
    devicesPrevPeriod: '5h',
    devicesModel: 'all',
    devicesCustomRange: null,
    rangePickerOpen: false,
    rangePickerDraft: null,
    archivedCollapsed: false,
    deviceActionPending: '',
    deviceActionError: '',
    modelsPeriod: '5h',
    modelsDevice: 'all',
    syncing: false,
    settingsScope: 'auto',
    settingsDirty: false,
    selectedSyncMode: 'folder',
    clearPassword: false,
    remoteSettingsDirty: false,
    selectedRemoteSyncMode: 'local-only',
    remoteClearPassword: false,
    remoteSettingsData: null,
    remoteSettingsDeviceId: '',
    hostThemeHint: null,
    lastThemeSig: '',
    lastRevision: null,
    lastContextSig: '',
    versionEndpointSupported: true,
    sessionContextEndpointSupported: true,
    refreshIntervalMs: 30000,
    lastDashboardFetchAt: 0,
    inFlightLoad: null,
    inFlightContextLoad: null,
    fullRefreshTimer: null,
    updateState: null,
    updating: false,
    startupUpdateChecked: false,
  };

  const probeCtx = (() => {
    try {
      const c = document.createElement('canvas');
      c.width = 1;
      c.height = 1;
      return c.getContext('2d', { willReadFrequently: true });
    } catch {
      return null;
    }
  })();

  function parseCssColor(val) {
    if (!val || typeof val !== 'string' || !probeCtx) return null;
    let trimmed = val.trim();
    if (!trimmed) return null;
    if (/^\d+(?:\.\d+)?\s+\d+(?:\.\d+)?%\s+\d+(?:\.\d+)?%$/.test(trimmed)) {
      trimmed = `hsl(${trimmed})`;
    }
    probeCtx.clearRect(0, 0, 1, 1);
    probeCtx.fillStyle = 'rgba(0,0,0,0)';
    probeCtx.fillStyle = trimmed;
    if (probeCtx.fillStyle === 'rgba(0, 0, 0, 0)' && trimmed !== 'transparent') {
      return null;
    }
    probeCtx.fillRect(0, 0, 1, 1);
    const data = probeCtx.getImageData(0, 0, 1, 1).data;
    if (data[3] < 10) return null;
    return { css: trimmed, r: data[0], g: data[1], b: data[2], a: data[3] / 255 };
  }

  function luminance(rgb) {
    const lin = (c) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b);
  }

  const THEME_PREF_KEY = 'app-theme';
  let themeSwitchTimer = null;

  function getThemePref() {
    try {
      const v = localStorage.getItem(THEME_PREF_KEY);
      if (v === 'light' || v === 'dark' || v === 'auto') return v;
    } catch {}
    return 'auto';
  }

  function resolveAutoIsDark(hint) {
    const root = document.documentElement;
    const cs = getComputedStyle(root);
    const bgRaw = cs.getPropertyValue('--background').trim();
    const bgParsed = parseCssColor(bgRaw);
    if (bgParsed) return luminance(bgParsed) < 0.45;
    if (hint?.mode === 'light') return false;
    if (hint?.mode === 'dark') return true;
    if (window.matchMedia) return window.matchMedia('(prefers-color-scheme: dark)').matches;
    return false;
  }

  function updateThemeUi(pref, resolvedTheme) {
    const items = document.querySelectorAll('#theme-menu [data-theme-pref]');
    items.forEach((btn) => {
      btn.setAttribute('aria-checked', String(btn.dataset.themePref === pref));
    });
    const iconEl = document.getElementById('theme-btn-icon');
    if (iconEl) {
      iconEl.innerHTML =
        resolvedTheme === 'dark'
          ? '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z"/>'
          : '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>';
    }
  }

  function applyResolvedTheme(theme, pref, animate = false) {
    const root = document.documentElement;
    if (animate && root.dataset.theme !== theme) {
      root.classList.add('theme-switching');
      clearTimeout(themeSwitchTimer);
      themeSwitchTimer = setTimeout(() => root.classList.remove('theme-switching'), 250);
    }
    root.dataset.theme = theme;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.content = theme === 'dark' ? 'dark' : 'light';
    updateThemeUi(pref, theme);
  }

  function setThemePref(pref) {
    const safePref = pref === 'light' || pref === 'dark' ? pref : 'auto';
    try {
      localStorage.setItem(THEME_PREF_KEY, safePref);
    } catch {}
    state.lastThemeSig = '';
    const isDark = safePref === 'dark' || (safePref === 'auto' && resolveAutoIsDark(state.hostThemeHint));
    applyResolvedTheme(isDark ? 'dark' : 'light', safePref, true);
  }

  function syncHostTheme(hostThemeHint) {
    if (hostThemeHint !== undefined) {
      state.hostThemeHint = hostThemeHint;
    }
    const pref = getThemePref();
    const hint = state.hostThemeHint;
    const root = document.documentElement;
    const bgRaw = getComputedStyle(root).getPropertyValue('--background').trim();
    const sig = `${pref}|${bgRaw}|${hint?.mode || ''}`;
    if (sig === state.lastThemeSig && root.dataset.theme) return;
    state.lastThemeSig = sig;

    const isDark = pref === 'dark' || (pref === 'auto' && resolveAutoIsDark(hint));
    applyResolvedTheme(isDark ? 'dark' : 'light', pref, false);
  }

  function watchHostTheme() {
    syncHostTheme();
    window.addEventListener('message', (event) => {
      if (event.data?.type === 'theme-change') {
        requestAnimationFrame(() => syncHostTheme());
      }
    });
    if (typeof MutationObserver !== 'undefined') {
      let scheduled = false;
      const obs = new MutationObserver(() => {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => {
          scheduled = false;
          syncHostTheme();
        });
      });
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    }
    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', () => {
          state.lastThemeSig = '';
          syncHostTheme();
        });
      }
    }
  }

  function setupThemeMenu() {
    const btn = document.getElementById('btn-theme');
    const menu = document.getElementById('theme-menu');
    if (!btn || !menu) return;
    const items = Array.from(menu.querySelectorAll('[data-theme-pref]'));

    const closeMenu = (restoreFocus = false) => {
      if (menu.hidden) return;
      menu.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      if (restoreFocus) btn.focus();
    };

    const openMenu = () => {
      menu.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      const checked = items.find((i) => i.getAttribute('aria-checked') === 'true') || items[0];
      requestAnimationFrame(() => checked?.focus());
    };

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (menu.hidden) openMenu();
      else closeMenu(false);
    });

    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        if (menu.hidden) {
          e.preventDefault();
          openMenu();
        }
      }
    });

    menu.addEventListener('keydown', (e) => {
      const idx = items.indexOf(document.activeElement);
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMenu(true);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        items[(idx + 1) % items.length]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        items[(idx - 1 + items.length) % items.length]?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        items[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        items[items.length - 1]?.focus();
      }
    });

    items.forEach((item) => {
      item.addEventListener('click', () => {
        setThemePref(item.dataset.themePref);
        closeMenu(true);
      });
    });

    document.addEventListener('click', (e) => {
      if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) {
        closeMenu(false);
      }
    });
  }

  function setupTopbarScroll() {
    const bar = document.getElementById('app-topbar');
    if (!bar) return;
    const sync = () => bar.classList.toggle('is-stuck', window.scrollY > 4);
    sync();
    window.addEventListener('scroll', sync, { passive: true });
  }

  function setupPasswordToggles() {
    document.querySelectorAll('[data-pwd-target]').forEach((btn) => {
      const input = document.getElementById(btn.dataset.pwdTarget);
      if (!input) return;
      btn.addEventListener('click', () => {
        const dict = t();
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.setAttribute('aria-pressed', String(show));
        const pwdLabel = show ? dict.hidePassword : dict.showPassword;
        btn.setAttribute('aria-label', pwdLabel);
        btn.setAttribute('title', pwdLabel);
        const svg = btn.querySelector('svg');
        if (svg) {
          svg.innerHTML = show
            ? '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c6.4 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3.6 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/>'
            : '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>';
        }
      });
    });
  }

  function showSnackbar(message, opts = {}) {
    const host = document.getElementById('m3e-snackbar-host');
    if (!host || !message) return;
    while (host.children.length >= 3) {
      host.firstElementChild?.remove();
    }
    const tone = opts.tone === 'err' ? 'is-err' : opts.tone === 'good' ? 'is-good' : '';
    const duration = opts.duration || (opts.tone === 'err' ? 4200 : 2600);
    const toast = el('div', { className: `snackbar ${tone}`.trim(), role: 'status' }, [
      el('span', { className: 'snackbar-dot', 'aria-hidden': 'true' }),
      el('span', { text: String(message) }),
    ]);
    let dismissed = false;
    const dismiss = () => {
      if (dismissed) return;
      dismissed = true;
      toast.classList.add('is-leaving');
      setTimeout(() => toast.remove(), 220);
    };
    toast.addEventListener('click', dismiss);
    host.appendChild(toast);
    setTimeout(dismiss, duration);
  }

  function openConfirmDialog({ title, message, confirmText, cancelText, danger = true }) {
    const dict = t();
    const dlg = document.getElementById('m3e-confirm-dialog');
    if (!dlg || typeof dlg.showModal !== 'function') {
      const promptMsg = [title || dict.dialogConfirmTitle, message].filter(Boolean).join('\n');
      return Promise.resolve(typeof window.confirm === 'function' ? window.confirm(promptMsg) : false);
    }
    const titleEl = document.getElementById('m3e-dialog-title');
    const bodyEl = document.getElementById('m3e-dialog-body');
    const cancelBtn = document.getElementById('m3e-dialog-cancel');
    const confirmBtn = document.getElementById('m3e-dialog-confirm');
    if (titleEl) titleEl.textContent = title || dict.dialogConfirmTitle;
    if (bodyEl) bodyEl.textContent = message || '';
    if (cancelBtn) cancelBtn.textContent = cancelText || dict.dialogCancelBtn;
    if (confirmBtn) {
      confirmBtn.textContent = confirmText || dict.dialogConfirmBtn;
      confirmBtn.classList.toggle('danger', Boolean(danger));
    }
    dlg.returnValue = '';
    return new Promise((resolve) => {
      const onClose = () => {
        const confirmed = dlg.returnValue === 'confirm';
        dlg.returnValue = '';
        resolve(confirmed);
      };
      dlg.addEventListener('close', onClose, { once: true });
      dlg.showModal();
      requestAnimationFrame(() => cancelBtn?.focus());
    });
  }

  const CARD_ICON_PATHS = {
    context: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    quota: '<path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>',
    totals: '<rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/>',
    trend: '<path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/>',
    recent: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    devices: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
    archived: '<rect x="2" y="4" width="20" height="5" rx="2"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/>',
    models: '<path d="M12 2 2 7l10 5 10-5-10-5Z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',
  };

  function makeCardHead(title, iconKey, trailing = []) {
    const badge = document.createElement('span');
    badge.className = 'card-icon-badge';
    badge.setAttribute('aria-hidden', 'true');
    badge.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${CARD_ICON_PATHS[iconKey] || CARD_ICON_PATHS.totals}</svg>`;
    const main = el('div', { className: 'card-head-main' }, [
      badge,
      el('h2', { className: 'card-title', text: title }),
    ]);
    return el('div', { className: 'card-head' }, [main, ...trailing.filter(Boolean)]);
  }

  function t() {
    return I18N[state.lang] || I18N['zh-CN'];
  }

  function el(tag, props, children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (k === 'className') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'style' && typeof v === 'object') {
          for (const [sk, sv] of Object.entries(v)) {
            if (sv === undefined || sv === null) continue;
            if (sk.startsWith('--')) node.style.setProperty(sk, String(sv));
            else node.style[sk] = sv;
          }
        }
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (typeof v === 'boolean') {
          if (v) node.setAttribute(k, '');
          else node.removeAttribute(k);
        } else if (v !== undefined && v !== null) node.setAttribute(k, String(v));
      }
    }
    if (Array.isArray(children)) {
      for (const c of children) {
        if (c !== null && c !== undefined) {
          node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
        }
      }
    }
    return node;
  }

  function fmtTokens(n) {
    const val = Number(n || 0);
    if (val >= 1e9) return `${(val / 1e9).toFixed(2)}B`;
    if (val >= 1e6) return `${(val / 1e6).toFixed(2)}M`;
    if (val >= 1e3) return `${(val / 1e3).toFixed(1)}K`;
    return String(Math.round(val));
  }

  // Estimated API-equivalent value. USD per 1M tokens: [input, cacheRead, cacheWrite, output].
  // Thinking tokens are already part of outputTokens. Approximate public list prices.
  // Fallback base prices (USD / 1M tokens) used ONLY for legacy peer snapshots that have no
  // compute-on-write costUsd yet. Aligned with current Google / LiteLLM list prices.
  const MODEL_PRICING = [
    [/gemini.*4.*carbon/, [4, 0.2, 4, 20]],
    [/gemini.*4.*argon/, [4, 0.2, 4, 20]],
    [/gemini.*4.*neon/, [3, 0.15, 3, 15]],
    [/gemini.*4.*hydrogen/, [1.5, 0.075, 1.5, 7.5]],
    [/gemini.*3[.-][678].*flash/, [0.75, 0.075, 0.75, 3.75]],
    [/gemini.*3[.-]5.*flash.*lite/, [0.3, 0.03, 0.3, 2.5]],
    [/gemini.*3[.-]5.*flash/, [1.5, 0.15, 1.5, 9]],
    [/gemini.*3[.-]1.*flash.*lite/, [0.25, 0.025, 0.25, 1.5]],
    [/gemini.*3[.-]1.*pro/, [2, 0.2, 2, 12]],
    [/gemini.*2[.-]5.*pro/, [1.25, 0.125, 1.25, 10]],
    [/gemini.*2[.-]5.*flash.*lite/, [0.1, 0.01, 0.1, 0.4]],
    [/gemini.*2[.-]5.*flash/, [0.3, 0.03, 0.3, 2.5]],
    [/gemini.*pro/, [2, 0.2, 2, 12]],
    [/gemini.*flash/, [0.5, 0.05, 0.5, 3]],
    [/gemini/, [1.5, 0.075, 1.5, 7.5]],
    [/claude.*(fable|mythos).*5[.-]2/, [8, 0.2, 10, 40]],
    [/claude.*(fable|mythos).*5[.-]1/, [10, 0.25, 12.5, 50]],
    [/claude.*(fable|mythos)/, [10, 1, 12.5, 50]],
    [/opus.*5[.-]5/, [4, 0.2, 5, 20]],
    [/opus/, [5, 0.5, 6.25, 25]],
    [/sonnet.*4[.-][56]/, [3, 0.3, 3.75, 15]],
    [/claude[-.\s]4[.-][56][-.\s]sonnet/, [3, 0.3, 3.75, 15]],
    [/sonnet.*5[.-]5/, [2, 0.1, 2.5, 10]],
    [/claude[-.\s]5[.-]5[-.\s]sonnet/, [2, 0.1, 2.5, 10]],
    [/sonnet[-.\s]5(?=$|[-.\s](?!\d{1,2}(?:$|[-.\s])))/, [2, 0.2, 2.5, 10]],
    [/claude[-.\s]5[-.\s]sonnet(?=$|[-.\s])/, [2, 0.2, 2.5, 10]],
    [/sonnet/, [3, 0.3, 3.75, 15]],
    [/haiku.*5[.-]5/, [0.1, 0.01, 0.125, 0.5]],
    [/haiku/, [1, 0.1, 1.25, 5]],
    [/gpt-oss/, [0.1, 0.1, 0.1, 0.5]],
  ];

  const VARIANT_SUFFIX_RE = /^-(\d{6,8}|latest|preview[a-z0-9-]*)$/;
  const REASONING_SUFFIX_RE = /-(n-|s-|tiered-)?(extra-high|very-high|xhigh|minimal|low|medium|med|high|min|max|thinking|tiered)$/;
  const CLAUDE_REORDER_RE = /^claude-(\d+(?:-\d+)?)-(opus|sonnet|haiku|fable|mythos)(.*)$/;
  const MODEL_PRICE_ALIASES = {
    'gemini-3-pro': ['gemini-3-pro-preview', 'gemini-3-1-pro-preview'],
    'gemini-3-flash': ['gemini-3-flash-preview'],
  };

  // Latest synced base prices from /api/pricing (used only for legacy peer snapshots without costUsd).
  let syncedPricing = { models: {}, fetchedAt: 0, stale: true };

  function normPriceKey(raw) {
    let id = String(raw || '')
      .toLowerCase()
      .replace(/^.*\//, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const reordered = CLAUDE_REORDER_RE.exec(id);
    if (reordered) id = `claude-${reordered[2]}-${reordered[1]}${reordered[3]}`;
    for (let i = 0; i < 3; i += 1) id = id.replace(REASONING_SUFFIX_RE, '');
    return id;
  }

  function syncedPrice(model) {
    const models = syncedPricing.models || {};
    const keys = Object.keys(models);
    if (!keys.length) return null;
    const id = normPriceKey(model?.modelId);
    if (!id) return null;
    if (Object.hasOwn(models, id)) return models[id];
    for (const alias of MODEL_PRICE_ALIASES[id] || []) {
      if (Object.hasOwn(models, alias)) return models[alias];
    }
    const hitKey =
      keys
        .filter((k) => k.startsWith(`${id}-`) && VARIANT_SUFFIX_RE.test(k.slice(id.length)))
        .sort((a, b) => a.length - b.length)[0] || null;
    return hitKey ? models[hitKey] : null;
  }

  function modelPrice(model) {
    const synced = syncedPrice(model);
    if (synced) return synced;
    const key = `${model?.modelId || ''} ${model?.displayName || ''}`.toLowerCase();
    for (const [re, price] of MODEL_PRICING) if (re.test(key)) return price;
    return null;
  }

  async function loadPricingTable() {
    try {
      const res = await requestJson('/api/pricing', { method: 'GET' });
      if (res && res.models && Object.keys(res.models).length) {
        syncedPricing = res;
        if (state.dashboard) {
          renderOverview(state.dashboard);
          renderDevices(state.dashboard, { fromUserAction: false });
          renderModels(state.dashboard, { fromUserAction: false });
        }
      }
    } catch {
      // keep built-in fallback for legacy snapshots
    }
  }

  // Prefer exact compute-on-write costUsd when full; top up unpriced portion for mixed/legacy buckets.
  function resolveBucketCost(b, fallbackFn) {
    if (!b) return 0;
    const total = Number(b.totalTokens || 0);
    const costTokens = Number(b.costTokens || 0);
    const recorded = Number(b.costUsd || 0);
    if (costTokens > 0 && (total <= 0 || costTokens >= total)) return recorded;
    if (!total) return 0;
    const fallback = Number(fallbackFn(total, b) || 0);
    if (!(fallback > 0)) return recorded;
    return costTokens > 0 ? recorded + fallback * ((total - costTokens) / total) : fallback;
  }

  function bucketCost(model, b) {
    return resolveBucketCost(b, () => {
      const price = modelPrice(model);
      if (!price) return 0;
      return (
        (Number(b.inputTokens || 0) * price[0] +
          Number(b.cacheReadTokens || 0) * price[1] +
          Number(b.cacheWriteTokens || 0) * price[2] +
          Number(b.outputTokens || 0) * price[3]) /
        1e6
      );
    });
  }

  function estimateCost(models, periodKey) {
    let usd = 0;
    let unpriced = 0;
    const unpricedNames = [];
    for (const m of models || []) {
      const b = getPeriodBucket(m, periodKey, m);
      const totalTok = Number(b?.totalTokens || 0);
      if (!totalTok) continue;
      const costTok = Number(b.costTokens || 0);
      const fullyPriced = costTok > 0 && costTok >= totalTok;
      const c = bucketCost(m, b);
      if (!(c > 0) && !(costTok > 0)) {
        unpriced += 1;
        unpricedNames.push(m.displayName || m.modelId);
      } else {
        usd += c;
        if (!fullyPriced && !modelPrice(m)) {
          unpriced += 1;
          unpricedNames.push(m.displayName || m.modelId);
        }
      }
    }
    return { usd, unpriced, unpricedNames };
  }

  function deviceBucketCost(dev, pBucket, periodKey) {
    if (!pBucket) return 0;
    const total = Number(pBucket.totalTokens || 0);
    const costTokens = Number(pBucket.costTokens || 0);
    const recorded = Number(pBucket.costUsd || 0);
    if (costTokens > 0 && (total <= 0 || costTokens >= total)) return recorded;
    const devModels = Object.values(dev?.models || {});
    if (devModels.length > 0) {
      const est = estimateCost(devModels, periodKey).usd;
      return est > 0 ? est : recorded;
    }
    return recorded;
  }

  function fmtUsd(v) {
    const n = Number(v || 0);
    if (n >= 1000) return `$${(n / 1000).toFixed(2)}K`;
    if (n >= 100) return `$${n.toFixed(0)}`;
    return `$${n.toFixed(2)}`;
  }

  function fmtPct(ratio) {
    return `${(Number(ratio || 0) * 100).toFixed(1)}%`;
  }

  function fmtBytes(bytes) {
    const n = Number(bytes || 0);
    if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
    if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${Math.round(n)} B`;
  }

  function calcCacheRate(inputTokens, cacheReadTokens) {
    const inp = Number(inputTokens || 0);
    const cr = Number(cacheReadTokens || 0);
    const denom = inp + cr;
    return denom > 0 ? cr / denom : 0;
  }

  function fmtRelative(ms) {
    if (!ms) return '--';
    const diffSec = Math.max(0, Math.floor((Date.now() - Number(ms)) / 1000));
    const dict = t();
    if (diffSec < 60) return dict.justNow;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return dict.minsAgo(mins);
    const hrs = Math.floor(mins / 60);
    if (hrs < 48) return dict.hoursAgo(hrs);
    return dict.daysAgo(Math.floor(hrs / 24));
  }

  function fmtDurationMs(ms) {
    if (ms === null || ms === undefined || !Number.isFinite(ms)) return '--';
    const clamped = Math.max(0, ms);
    const totalMins = Math.round(clamped / 60000);
    if (totalMins < 1) return '< 1m';
    const hrs = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    if (hrs >= 24 * 30) {
      return '> 30d';
    }
    if (hrs >= 24) {
      const days = Math.floor(hrs / 24);
      const remH = hrs % 24;
      return remH > 0 ? `${days}d ${remH}h` : `${days}d`;
    }
    return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
  }

  function fmtCountdown(isoTime) {
    if (!isoTime) return '';
    const target = Date.parse(isoTime);
    if (!Number.isFinite(target)) return '';
    return fmtDurationMs(Math.max(0, target - Date.now()));
  }

  function fmtCyclePoint(ms) {
    if (!Number.isFinite(ms)) return '';
    const d = new Date(ms);
    const mon = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const hr = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${mon}/${day} ${hr}:${min}`;
  }

  function fmtCycleRange(startMs, endMs) {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return '';
    return `${fmtCyclePoint(startMs)} ~ ${fmtCyclePoint(endMs)}`;
  }

  function quotaLevelClass(frac) {
    if (frac <= 0.15) return 'danger';
    if (frac <= 0.4) return 'warn';
    return 'ok';
  }

  async function requestJson(url, options) {
    const res = await apiFetch(url, options);
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const body = await res.json();
        if (body?.error) msg = body.error;
      } catch {}
      throw new Error(msg);
    }
    return res.json();
  }

  function setupTabs() {
    const tablist = document.querySelector('.tablist');
    const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));

    function activateTab(tab, focusIt) {
      if (tab.id !== 'tab-devices' && state.rangePickerOpen) {
        closeDeviceRangePicker(false);
      }
      for (const tb of tabs) {
        const active = tb === tab;
        tb.setAttribute('aria-selected', String(active));
        tb.setAttribute('tabindex', active ? '0' : '-1');
        const panelId = tb.getAttribute('aria-controls');
        const panel = document.getElementById(panelId);
        if (panel) panel.hidden = !active;
      }
      if (focusIt) tab.focus();
    }

    tabs.forEach((tab, idx) => {
      tab.addEventListener('click', () => activateTab(tab, false));
      tab.addEventListener('keydown', (e) => {
        let nextIdx = idx;
        if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = tabs.length - 1;
        else return;
        e.preventDefault();
        activateTab(tabs[nextIdx], true);
      });
    });

    const params = new URLSearchParams(window.location.search);
    if (
      window.location.pathname === '/settings' ||
      params.get('view') === 'settings' ||
      window.location.hash === '#settings'
    ) {
      const settingsTab = document.getElementById('tab-settings');
      if (settingsTab) activateTab(settingsTab, false);
    }
  }

  function setModeUi(groupId, folderId, webdavId, stateKey, mode) {
    const chosen = mode || 'local-only';
    state[stateKey] = chosen;
    document.querySelectorAll(`#${groupId} .mode-btn`).forEach((btn) => {
      btn.setAttribute('aria-checked', String(btn.dataset.mode === chosen));
    });
    const folderEl = document.getElementById(folderId);
    const webdavEl = document.getElementById(webdavId);
    if (folderEl) folderEl.hidden = chosen !== 'folder' && chosen !== 'both';
    if (webdavEl) webdavEl.hidden = chosen !== 'webdav' && chosen !== 'both';
  }

  function applySyncModeUi(mode) {
    setModeUi('sync-mode-group', 'section-folder', 'section-webdav', 'selectedSyncMode', mode);
  }

  function applyRemoteSyncModeUi(mode) {
    setModeUi(
      'remote-sync-mode-group',
      'remote-section-folder',
      'remote-section-webdav',
      'selectedRemoteSyncMode',
      mode
    );
  }

  function applySettingsScope(scope) {
    const resolved = scope === 'remote' ? 'remote' : 'local';
    state.settingsScope = resolved;
    const remoteBtn = document.getElementById('scope-btn-remote');
    const localBtn = document.getElementById('scope-btn-local');
    const remotePane = document.getElementById('settings-remote-pane');
    const localPane = document.getElementById('settings-local-pane');
    if (remoteBtn) remoteBtn.setAttribute('aria-selected', String(resolved === 'remote'));
    if (localBtn) localBtn.setAttribute('aria-selected', String(resolved === 'local'));
    if (remotePane) remotePane.hidden = resolved !== 'remote';
    if (localPane) localPane.hidden = resolved !== 'local';
  }

  function applyStaticLabels() {
    const dict = t();
    document.documentElement.lang = state.lang;
    document.getElementById('ui-title').textContent = dict.title;
    const syncBtnEl = document.getElementById('btn-sync');
    syncBtnEl.setAttribute('aria-label', dict.syncBtnTitle);
    syncBtnEl.setAttribute('title', dict.syncBtnTitle);
    document.getElementById('ui-sync-label').textContent = state.syncing ? dict.syncingBtn : dict.syncBtn;
    const themeBtnEl = document.getElementById('btn-theme');
    if (themeBtnEl) {
      themeBtnEl.setAttribute('aria-label', dict.themeBtnLabel);
      themeBtnEl.setAttribute('title', dict.themeBtnLabel);
    }
    const themeMenuEl = document.getElementById('theme-menu');
    if (themeMenuEl) themeMenuEl.setAttribute('aria-label', dict.themeMenuLabel);
    const rangePopoverEl = document.getElementById('device-range-popover');
    if (rangePopoverEl) rangePopoverEl.setAttribute('aria-label', dict.rangePickerAria);
    document.querySelectorAll('[data-pwd-target]').forEach((btn) => {
      const target = document.getElementById(btn.dataset.pwdTarget);
      const label = target && target.type === 'text' ? dict.hidePassword : dict.showPassword;
      btn.setAttribute('aria-label', label);
      btn.setAttribute('title', label);
    });
    const tablistEl = document.getElementById('ui-tablist');
    if (tablistEl) tablistEl.setAttribute('aria-label', dict.tablistAria);
    const loadingEl = document.getElementById('ui-loading');
    if (loadingEl) loadingEl.textContent = dict.loadingMsg;
    document.getElementById('tab-overview').textContent = dict.tabs.overview;
    document.getElementById('tab-devices').textContent = dict.tabs.devices;
    document.getElementById('tab-models').textContent = dict.tabs.models;
    document.getElementById('tab-settings').textContent = dict.tabs.settings;
    document.getElementById('ui-settings-title').textContent = dict.settingsTitle;
    document.getElementById('ui-label-syncmode').textContent = dict.labelSyncMode;
    document.getElementById('sync-mode-group').setAttribute('aria-label', dict.labelSyncMode);
    document.getElementById('mode-btn-folder').textContent = dict.modeFolder;
    document.getElementById('mode-btn-webdav').textContent = dict.modeWebdav;
    document.getElementById('mode-btn-both').textContent = dict.modeBoth;
    document.getElementById('mode-btn-local').textContent = dict.modeLocal;
    document.getElementById('ui-folder-section-title').textContent = dict.folderSectionTitle;
    document.getElementById('input-syncdir').placeholder = dict.syncDirPlaceholder;
    document.getElementById('btn-pick-folder').textContent = dict.pickFolderBtn;
    document.getElementById('btn-test-folder').textContent = dict.testFolderBtn;
    document.getElementById('ui-webdav-section-title').textContent = dict.webdavSectionTitle;
    document.getElementById('btn-test-webdav').textContent = dict.testWebdavBtn;
    document.getElementById('ui-presets-label').textContent = dict.presetsLabel;
    document.getElementById('preset-jianguoyun').textContent = dict.presetJianguoyun;
    document.getElementById('ui-label-davurl').textContent = dict.labelDavUrl;
    document.getElementById('ui-label-davpath').textContent = dict.labelDavPath;
    document.getElementById('ui-label-davuser').textContent = dict.labelDavUser;
    document.getElementById('ui-label-davpass').textContent = dict.labelDavPass;
    const encryptionLabel = document.getElementById('ui-label-dav-encryption');
    if (encryptionLabel) encryptionLabel.textContent = dict.labelDavEncryption;
    document.getElementById('btn-clear-davpass').textContent = dict.clearPassBtn;
    document.getElementById('ui-prefs-section-title').textContent = dict.prefsSectionTitle;
    document.getElementById('ui-label-devicename').textContent = dict.labelDeviceName;
    document.getElementById('ui-label-interval').textContent = dict.labelInterval;
    document.getElementById('ui-label-lang').textContent = dict.labelLang;
    document.getElementById('btn-save-settings').textContent = dict.saveBtn;

    const setTxt = (id, text) => {
      const node = document.getElementById(id);
      if (node) node.textContent = text;
    };
    setTxt('ui-theme-auto', dict.themeAuto);
    setTxt('ui-theme-light', dict.themeLight);
    setTxt('ui-theme-dark', dict.themeDark);
    setTxt('ui-remote-page-title', dict.remotePageTitle);
    setTxt('ui-remote-how-title', dict.remoteHowTitle);
    setTxt('remote-how-desc', dict.remoteHowDesc);
    setTxt('ui-remote-label-syncmode', dict.remoteLabelSyncMode);
    setTxt('remote-mode-btn-folder', dict.modeFolder);
    setTxt('remote-mode-btn-webdav', dict.modeWebdav);
    setTxt('remote-mode-btn-both', dict.modeBoth);
    setTxt('remote-mode-btn-local', dict.remoteModeLocal);
    setTxt('ui-remote-folder-title', dict.remoteFolderTitle);
    const remSyncInput = document.getElementById('input-remote-syncdir');
    if (remSyncInput) remSyncInput.placeholder = dict.remoteSyncDirPlaceholder;
    setTxt('btn-remote-pick-folder', dict.pickFolderBtn);
    setTxt('btn-remote-test-folder', dict.testFolderBtn);
    setTxt('ui-remote-webdav-title', dict.remoteWebdavTitle);
    setTxt('btn-remote-test-webdav', dict.testWebdavBtn);
    setTxt('ui-remote-presets-label', dict.presetsLabel);
    setTxt('remote-preset-jianguoyun', dict.presetJianguoyun);
    setTxt('ui-remote-label-davurl', dict.labelDavUrl);
    setTxt('ui-remote-label-davpath', dict.labelDavPath);
    setTxt('ui-remote-label-davuser', dict.labelDavUser);
    setTxt('ui-remote-label-davpass', dict.labelDavPass);
    setTxt('btn-remote-clear-davpass', dict.clearPassBtn);
    setTxt('ui-remote-prefs-title', dict.remotePrefsTitle);
    setTxt('ui-remote-label-devicename', dict.labelRemoteDeviceName);
    setTxt('ui-remote-label-interval', dict.remoteLabelInterval);
    setTxt('btn-save-remote-settings', dict.remoteSaveBtn);
    setTxt('ui-remote-collector-title', dict.remoteCollectorTitle);
    setTxt('btn-copy-remote-cmd', dict.copyCmdBtn);

    const updateTitleEl = document.getElementById('ui-update-section-title');
    if (updateTitleEl) updateTitleEl.textContent = dict.updateSectionTitle;
    const autoUpdateEl = document.getElementById('ui-label-auto-update');
    if (autoUpdateEl) autoUpdateEl.textContent = dict.autoUpdateLabel;
    const checkUpdateBtn = document.getElementById('btn-check-update');
    if (checkUpdateBtn && !checkUpdateBtn.disabled) checkUpdateBtn.textContent = dict.checkUpdateBtn;
    renderUpdateBox();
  }

  function renderTopStatus(data) {
    const dict = t();
    const dot = document.getElementById('sync-dot');
    const badge = document.getElementById('sync-badge');
    const status = data?.syncStatus;
    const count = data?.merged?.deviceCount || 1;

    dot.className = 'brand-dot';
    badge.className = 'status-pill';

    if (!status || status.mode === 'local-only') {
      dot.classList.add('warn');
      badge.classList.add('warn');
      badge.textContent = dict.badgeLocalOnly;
      badge.title = badge.textContent;
    } else if (status.mode === 'sync-error') {
      dot.classList.add('err');
      badge.classList.add('err');
      badge.textContent = dict.badgeSyncErr;
      badge.title = status.error || badge.textContent;
    } else {
      dot.classList.add('ok');
      badge.classList.add('ok');
      badge.textContent = dict.badgeSynced(count);
      badge.title = badge.textContent;
    }
  }

  function contextLevelClass(usedRatio) {
    if (usedRatio >= 0.85) return 'danger';
    if (usedRatio >= 0.65) return 'warn';
    return 'ok';
  }

  function ctxBucketColor(key) {
    if (key === 'instructions') return 'var(--ctx-cat-tools)';
    if (key === 'conversation') return 'var(--ctx-cat-messages)';
    return 'var(--ctx-cat-other)';
  }

  function ctxSubCategoryLabel(group, dict) {
    const baseKey = String(group?.key || '').replace(/-\d+$/, '');
    switch (baseKey) {
      case 'system_prompt':
        return dict.ctxCatSystem;
      case 'tools':
        return dict.ctxCatTools;
      case 'rules':
        return dict.ctxCatRules;
      case 'skills':
        return dict.ctxCatSkills;
      case 'subagents':
        return dict.ctxCatSubagents;
      case 'plugins':
        return dict.ctxCatPlugins;
      case 'mcp_tools':
        return dict.ctxCatMcp;
      case 'messages':
        return dict.ctxCatMessages;
      default:
        return group?.label || group?.key || '';
    }
  }

  function fmtSharePct(ratio) {
    const pct = Number(ratio || 0) * 100;
    if (pct > 0 && pct < 0.1) return '<0.1%';
    return `${pct.toFixed(1)}%`;
  }

  function scalePairToTotal(a, b, targetTotal) {
    const safeA = Math.max(0, Number(a || 0));
    const safeB = Math.max(0, Number(b || 0));
    const target = Math.max(0, Math.round(Number(targetTotal || 0)));
    const rawSum = safeA + safeB;
    if (target <= 0 || rawSum <= 0) return [safeA, safeB];
    if (rawSum === target) return [safeA, safeB];
    const scaledA = Math.min(target, Math.round((safeA / rawSum) * target));
    return [scaledA, target - scaledA];
  }

  function buildContextBreakdownBlock(sess, dict, ownerBox) {
    const bd = sess?.contextBreakdown;
    const rawGroups = Array.isArray(bd?.groups) ? bd.groups.filter((g) => Number(g?.tokens || 0) > 0) : [];
    const rawInstr = Number(bd?.instructionsTokens || 0);
    const rawConv = Number(bd?.conversationTokens || 0);
    const usedTokens = Number(sess?.usedTokens || 0);
    if (usedTokens <= 0 || (!rawGroups.length && rawInstr + rawConv <= 0)) return null;

    const maxCtx = Number(sess.maxContextTokens || 0);
    const instrBase =
      rawInstr > 0 || rawConv > 0
        ? rawInstr
        : rawGroups.filter((g) => g.isOverhead).reduce((sum, g) => sum + Number(g.tokens || 0), 0);
    const convBase =
      rawInstr > 0 || rawConv > 0
        ? rawConv
        : rawGroups.filter((g) => !g.isOverhead).reduce((sum, g) => sum + Number(g.tokens || 0), 0);

    const [instrTok, convTok] = scalePairToTotal(instrBase, convBase, usedTokens);
    const freeTok = maxCtx > 0 ? Math.max(0, maxCtx - usedTokens) : 0;
    const barDenom = Math.max(maxCtx, usedTokens, 1);
    const pctDenom = maxCtx > 0 ? maxCtx : Math.max(usedTokens, 1);

    const overheadParts = rawGroups
      .filter((g) => g.isOverhead)
      .sort((a, b) => Number(b.tokens || 0) - Number(a.tokens || 0));
    const scaleFactor = instrBase > 0 && instrTok > 0 ? instrTok / instrBase : 1;
    const instrDetailTip = overheadParts.length
      ? overheadParts
          .map((g) => `${ctxSubCategoryLabel(g, dict)} ${fmtTokens(Math.round(Number(g.tokens || 0) * scaleFactor))}`)
          .join(' · ')
      : '';

    const setHoverCat = (catKey) => {
      if (!ownerBox || !catKey) return;
      ownerBox.dataset.hoverCat = catKey;
      for (const node of ownerBox.querySelectorAll('.ctx-seg[data-cat], .ctx-simple-row[data-cat]')) {
        node.classList.toggle('is-hovered', node.dataset.cat === catKey);
      }
    };
    const clearHoverCat = () => {
      if (!ownerBox) return;
      delete ownerBox.dataset.hoverCat;
      for (const node of ownerBox.querySelectorAll('.is-hovered')) {
        node.classList.remove('is-hovered');
      }
    };

    const segments = [
      {
        key: 'instructions',
        label: dict.ctxInstructionsTools,
        tokens: instrTok,
        title: `${dict.ctxInstructionsTools}: ${instrTok.toLocaleString()} tok (${fmtPct(instrTok / pctDenom)})${instrDetailTip ? `\n${instrDetailTip}` : ''}`,
      },
      {
        key: 'conversation',
        label: dict.ctxConversation,
        tokens: convTok,
        title: `${dict.ctxConversation}: ${convTok.toLocaleString()} tok (${fmtPct(convTok / pctDenom)})`,
      },
    ].filter((s) => s.tokens > 0);

    const listEl = el('div', { className: 'ctx-simple-list', onMouseLeave: clearHoverCat });

    for (const seg of segments) {
      const shareRatio = seg.tokens / pctDenom;
      listEl.appendChild(
        el(
          'div',
          {
            className: 'ctx-simple-row',
            'data-cat': seg.key,
            title: seg.title,
            onMouseEnter: () => setHoverCat(seg.key),
          },
          [
            el('span', { className: 'ctx-simple-label' }, [
              el('span', { className: 'ctx-dot', style: { background: ctxBucketColor(seg.key) }, 'aria-hidden': 'true' }),
              el('span', { text: seg.label }),
            ]),
            el('span', { className: 'ctx-simple-pct', text: fmtSharePct(shareRatio) }),
            el('span', { className: 'ctx-simple-tok', text: fmtTokens(seg.tokens) }),
          ]
        )
      );
    }

    if (maxCtx > 0) {
      const freeRatio = freeTok / maxCtx;
      listEl.appendChild(
        el(
          'div',
          {
            className: 'ctx-simple-row is-free',
            title: `${dict.ctxFree}: ${freeTok.toLocaleString()} tok (${fmtPct(freeRatio)})`,
          },
          [
            el('span', { className: 'ctx-simple-label' }, [
              el('span', { className: 'ctx-dot free', 'aria-hidden': 'true' }),
              el('span', { text: dict.ctxFree }),
            ]),
            el('span', { className: 'ctx-simple-pct', text: fmtSharePct(freeRatio) }),
            el('span', { className: 'ctx-simple-tok', text: fmtTokens(freeTok) }),
          ]
        )
      );
    }

    return { listEl, denom: barDenom, segments, setHoverCat, clearHoverCat };
  }

  function buildSessionTile(sess, fallbackGen, showModelTag, detectionSource) {
    const dict = t();
    const box = el('li', {
      className: `ctx-box${sess?.isRunning ? ' live' : ''}`,
      ...(sess?.conversationId ? { 'data-conv': sess.conversationId } : {}),
    });

    if (sess) {
      const statusText = sess.isRunning
        ? dict.ctxRunning
        : sess.source === 'estimate'
          ? dict.ctxSourceEst
          : sess.source === 'usage'
            ? dict.ctxSourceExact
            : '';
      const srcHint = detectionSource ? ` (${detectionSource})` : '';
      const modelText = showModelTag ? sess.displayName || sess.modelId || '' : '';
      const badges = el('div', { className: 'ctx-badges' }, [
        modelText
          ? el('span', { className: 'tag accent ctx-model-tag', text: modelText, title: modelText })
          : null,
        statusText
          ? el('span', {
              className: `ctx-badge${sess.isRunning ? ' live' : ''}`,
              text: statusText,
            })
          : null,
      ]);

      box.appendChild(
        el('div', { className: 'ctx-conv-row' }, [
          el('span', {
            className: 'ctx-conv-name',
            text: sess.title || sess.conversationId,
            title: `${sess.title || sess.conversationId}${srcHint}`,
          }),
          badges.childNodes.length ? badges : null,
        ])
      );

      if (sess.maxContextTokens > 0 || sess.usedTokens > 0) {
        const hasMax = sess.maxContextTokens > 0;
        const ratio = hasMax ? Math.max(0, Number(sess.usageRatio || 0)) : 0;
        const pctClamped = hasMax ? Math.min(100, Math.max(1, Math.round(ratio * 100))) : 0;
        const usedMainText = `${fmtTokens(sess.usedTokens)} / ${hasMax ? fmtTokens(sess.maxContextTokens) : '--'}`;
        const usedSubParts = [];
        if (hasMax) usedSubParts.push(fmtPct(ratio));
        if (hasMax) usedSubParts.push(`${dict.ctxRemainLabel} ${fmtTokens(sess.remainingTokens)}`);

        const exactTipBase = hasMax
          ? `${Number(sess.usedTokens || 0).toLocaleString()} / ${Number(sess.maxContextTokens || 0).toLocaleString()} tokens`
          : `${Number(sess.usedTokens || 0).toLocaleString()} tokens`;
        const exactTip =
          sess.estimatedTokensUsed > 0 && sess.source === 'usage'
            ? `${exactTipBase} (${dict.ctxEstLabel(fmtTokens(sess.estimatedTokensUsed))})`
            : exactTipBase;

        box.appendChild(
          el('div', { className: 'ctx-numbers', title: exactTip }, [
            el('span', { className: 'ctx-used-main', text: usedMainText }),
            el('span', { className: 'ctx-used-sub', text: usedSubParts.join(' · ') }),
          ])
        );
        const breakdownUi = buildContextBreakdownBlock(sess, dict, box);
        if (breakdownUi) {
          const headlinePct = hasMax ? Math.min(100, Math.round(ratio * 100)) : 0;
          box.appendChild(
            el(
              'div',
              {
                className: 'ctx-stacked-meter',
                role: 'progressbar',
                'aria-label': `${sess.title || sess.conversationId} ${dict.ctxLabelShort}`,
                'aria-valuemin': '0',
                'aria-valuemax': '100',
                'aria-valuenow': String(headlinePct),
                onMouseLeave: breakdownUi.clearHoverCat,
              },
              breakdownUi.segments.map((seg) => {
                const segPct = (seg.tokens / breakdownUi.denom) * 100;
                return el('div', {
                  className: 'ctx-seg',
                  'data-cat': seg.key,
                  style: { width: `${segPct.toFixed(2)}%`, background: ctxBucketColor(seg.key) },
                  title: seg.title,
                  onMouseEnter: () => breakdownUi.setHoverCat(seg.key),
                });
              })
            )
          );
          box.appendChild(breakdownUi.listEl);
        } else {
          box.appendChild(
            el(
              'div',
              {
                className: 'meter',
                role: 'progressbar',
                'aria-label': `${sess.title || sess.conversationId} ${dict.ctxLabelShort}`,
                'aria-valuemin': '0',
                'aria-valuemax': '100',
                'aria-valuenow': String(hasMax ? Math.min(100, Math.round(ratio * 100)) : 0),
              },
              [
                el('div', {
                  className: `meter-fill ${hasMax ? contextLevelClass(ratio) : ''}`,
                  style: { width: `${pctClamped}%` },
                }),
              ]
            )
          );
        }

        const metaItems = [];
        if (sess.promptTokens > 0) {
          metaItems.push(el('span', { text: `${dict.inTok} ${fmtTokens(sess.promptTokens)}` }));
        }
        if (sess.responseTokens > 0) {
          metaItems.push(el('span', { text: `${dict.outTok} ${fmtTokens(sess.responseTokens)}` }));
        }
        if (sess.thinkingTokens > 0) {
          metaItems.push(el('span', { text: `${dict.ctxThinkTok} ${fmtTokens(sess.thinkingTokens)}` }));
        }
        const hasSessionCache =
          Number(sess.sessionInputTokens || 0) + Number(sess.sessionCacheReadTokens || 0) > 0;
        const hasTurnCache = Number(sess.inputTokens || 0) + Number(sess.cacheReadTokens || 0) > 0;
        if (hasSessionCache || hasTurnCache) {
          const sessionRate = hasSessionCache
            ? typeof sess.sessionCacheHitRate === 'number'
              ? sess.sessionCacheHitRate
              : calcCacheRate(sess.sessionInputTokens, sess.sessionCacheReadTokens)
            : typeof sess.cacheHitRate === 'number'
              ? sess.cacheHitRate
              : calcCacheRate(sess.inputTokens, sess.cacheReadTokens);
          metaItems.push(el('span', { text: `${dict.cacheTok} ${fmtPct(sessionRate)}` }));
        }
        const ts = sess.lastUserViewMs || sess.lastModifiedMs;
        if (ts) {
          metaItems.push(el('span', { text: fmtRelative(ts) }));
        }
        if (metaItems.length) {
          box.appendChild(el('div', { className: 'entity-sub' }, metaItems));
        }
      } else {
        box.appendChild(el('p', { className: 'empty-note', text: dict.ctxPending }));
      }
    }

    const genInfo = sess?.latestGeneration || fallbackGen || null;
    if (genInfo) {
      const genItems = [
        el('span', { className: 'ctx-gen-label', text: dict.ctxLatestGen }),
        el('span', { text: `${fmtTokens(genInfo.totalTokens)} tok` }),
      ];
      if (Number(genInfo.inputTokens || 0) + Number(genInfo.cacheReadTokens || 0) > 0) {
        const genCacheRate =
          typeof genInfo.cacheHitRate === 'number'
            ? genInfo.cacheHitRate
            : calcCacheRate(genInfo.inputTokens, genInfo.cacheReadTokens);
        genItems.push(el('span', { text: dict.cacheRateShort(fmtPct(genCacheRate)) }));
      }
      if (genInfo.tps > 0) {
        genItems.push(el('span', { text: `${genInfo.tps} tok/s` }));
      }
      if (genInfo.ttftMs > 0) {
        genItems.push(el('span', { text: `TTFT ${(genInfo.ttftMs / 1000).toFixed(2)}s` }));
      }
      if (genInfo.timestampMs) {
        genItems.push(el('span', { text: fmtRelative(genInfo.timestampMs) }));
      }
      box.appendChild(el('div', { className: 'ctx-gen-foot' }, genItems));
    }

    return box;
  }

  function buildContextCard(sessionContext, localLatestGen) {
    const dict = t();
    const card = el('article', { className: 'card' });
    const current = sessionContext?.current || null;
    const activeList =
      Array.isArray(sessionContext?.activeConversations) && sessionContext.activeConversations.length
        ? sessionContext.activeConversations
        : current
          ? [current]
          : [];
    const runningCount = activeList.filter((s) => s.isRunning).length;

    let rightTagText = '';
    if (activeList.length > 1) {
      rightTagText = runningCount > 0 ? dict.ctxRunningCount(runningCount) : dict.ctxActiveCount(activeList.length);
    } else if (activeList.length === 1) {
      rightTagText =
        activeList[0].displayName || activeList[0].modelId || localLatestGen?.displayName || '';
    } else if (localLatestGen?.displayName) {
      rightTagText = localLatestGen.displayName;
    }

    card.appendChild(
      makeCardHead(dict.ctxTitle, 'context', [
        rightTagText ? el('span', { className: 'tag accent', text: rightTagText, title: rightTagText }) : null,
      ])
    );

    if (!activeList.length && !localLatestGen) {
      card.appendChild(el('p', { className: 'empty-note', text: dict.ctxEmpty }));
      return card;
    }

    const list = el('ul', { className: 'ctx-list', role: 'list' });
    if (activeList.length) {
      const showPerRowModel = activeList.length > 1;
      activeList.forEach((sess, idx) => {
        const fallbackGen = activeList.length === 1 && idx === 0 ? localLatestGen : null;
        list.appendChild(buildSessionTile(sess, fallbackGen, showPerRowModel, sessionContext?.detectionSource));
      });
    } else if (localLatestGen) {
      list.appendChild(buildSessionTile(null, localLatestGen, false, sessionContext?.detectionSource));
    }

    card.appendChild(list);
    return card;
  }

  // Blended USD per token for a quota group, from the matching rolling window's models.
  function quotaGroupRate(models, family, windowKind) {
    const match = (m) => {
      const key = `${m?.modelId || ''} ${m?.displayName || ''}`.toLowerCase();
      if (family === 'argon') return /argon/.test(key);
      if (family === 'claude_gpt') return /claude|gpt/.test(key);
      return /gemini/.test(key) && !/argon/.test(key);
    };
    const pick = (period) => {
      let usd = 0;
      let tokens = 0;
      for (const m of models || []) {
        if (!match(m)) continue;
        const b = getPeriodBucket(m, period, m);
        if (!b || !Number(b.totalTokens || 0)) continue;
        const c = bucketCost(m, b);
        if (!(c > 0)) continue;
        usd += c;
        tokens += Number(b.totalTokens || 0);
      }
      return tokens > 0 ? usd / tokens : 0;
    };
    return pick(windowKind === 'weekly' ? '7d' : '5h') || pick('all');
  }

  function buildQuotaCard(quota, models) {
    const dict = t();
    const card = el('article', { className: 'card' });
    const quotaTagText = quota?.maskedEmail
      ? `${quota.maskedEmail}${quota.planName ? ` · ${quota.planName}` : ''}`
      : dict.quotaNote;
    card.appendChild(
      makeCardHead(dict.quotaTitle, 'quota', [
        el('span', { className: 'tag', text: quotaTagText, title: quotaTagText }),
      ])
    );

    if (!quota?.connected || !quota.groups?.length) {
      card.appendChild(el('p', { className: 'empty-note', text: dict.quotaOffline }));
      const reason = typeof quota?.error === 'string' ? quota.error.trim() : '';
      if (reason) {
        card.appendChild(el('p', { className: 'quota-reason', text: reason }));
      }
      return card;
    }

    const list = el('div', { className: 'quota-list' });
    for (const grp of quota.groups) {
      const windows = grp.windows || [];
      for (const win of windows) {
        const frac = Math.max(0, Math.min(1, Number(win.remainingFraction || 0)));
        const winLabel = win.kind === 'weekly' ? dict.quotaWinWeekly : dict.quotaWin5h;
        const resetText = win.disabled
          ? dict.quotaDisabled
          : win.resetTime
            ? dict.quotaResetIn(fmtCountdown(win.resetTime))
            : '';
        const itemChildren = [
          el('div', { className: 'quota-top' }, [
            el('span', {
              className: 'quota-name',
              text: `${grp.title} (${winLabel})`,
              title: `${grp.title} (${winLabel})`,
            }),
            el('span', {
              className: 'quota-meta',
              text: `${Math.round(frac * 100)}%${resetText ? ` · ${resetText}` : ''}`,
            }),
          ]),
          el('div', { className: 'meter' }, [
            el('div', {
              className: `meter-fill ${win.disabled ? '' : quotaLevelClass(frac)}`,
              style: { width: `${Math.round(frac * 100)}%` },
            }),
          ]),
        ];

        const fc = win.forecast;
        if (fc) {
          const prevValText = fmtTokens(fc.prevUsedTokens || 0);
          const isWeekly = fc.kind === 'weekly';
          const cycleUsd = resolveBucketCost(
            { totalTokens: fc.currUsedTokens, costTokens: fc.currCostTokens, costUsd: fc.currUsedCostUsd },
            (total) => quotaGroupRate(models, grp.family, win.kind) * total
          );
          const currStr =
            dict.fcCurrUsed(fmtTokens(fc.currUsedTokens || 0)) + (cycleUsd > 0 ? ` · ≈ ${fmtUsd(cycleUsd)}` : '');
          const prevStr = isWeekly ? dict.fcPrior7dUsed(prevValText) : dict.fcPrior5hUsed(prevValText);
          const remStr =
            fc.estimatedRemainingTokens !== null && fc.estimatedRemainingTokens !== undefined
              ? dict.fcEstRem(fmtTokens(fc.estimatedRemainingTokens))
              : dict.fcEstRemNone;

          let runwayText = dict.fcRunwayInsufficient;
          let runwayClass = 'forecast-runway';
          if (fc.status === 'depleted') {
            runwayText = dict.fcRunwayDepleted;
            runwayClass += ' danger';
          } else if (fc.estimatedRunwayMs !== null && fc.estimatedRunwayMs !== undefined) {
            const durText = fmtDurationMs(fc.estimatedRunwayMs);
            if (fc.willLastUntilReset === true) {
              runwayText = dict.fcRunwaySafe(durText);
              runwayClass += ' ok';
            } else if (fc.willLastUntilReset === false) {
              runwayText = dict.fcRunwayRisk(durText);
              runwayClass += ' warn';
            } else {
              runwayText = dict.fcRunwayNeutral(durText);
            }
          }

          let rateBasisKey = fc.rateSource || 'none';
          if (rateBasisKey === 'curr+prev' || rateBasisKey === 'prev') {
            rateBasisKey =
              rateBasisKey === 'curr+prev'
                ? isWeekly
                  ? 'curr+prior7d'
                  : 'curr+prior5h'
                : isWeekly
                  ? 'prior7d'
                  : 'prior5h';
          }
          const basisLabel = dict.fcRateBasis[rateBasisKey] || dict.fcRateBasis[fc.rateSource || 'none'] || rateBasisKey;
          const rateTip =
            fc.burnRatePerHour > 0 ? dict.fcRateTip(fmtTokens(fc.burnRatePerHour), basisLabel) : '';
          const currRange = fmtCycleRange(fc.cycleStartMs, fc.cycleEndMs);
          const refillTip =
            fc.midCycleRefill && fc.refillAtMs
              ? dict.fcRefillTip(fmtCyclePoint(fc.refillAtMs), fmtTokens(fc.fullCycleUsedTokens || 0))
              : '';
          const currTip = refillTip
            ? `${refillTip}${currRange ? ` · ${currRange}` : ''}`
            : currRange
              ? dict.fcCurrCycleTip(currRange, fc.cycleActive !== false)
              : '';
          const prevRange = fmtCycleRange(fc.prevCycleStartMs, fc.prevCycleEndMs);
          const prevTip = prevRange ? dict.fcPrevCycleTip(prevRange) : '';

          const refillBadgeEl = fc.midCycleRefill
            ? el('span', {
                className: 'forecast-refill-badge',
                text: dict.fcRefillBadge,
                ...(refillTip ? { title: refillTip } : {}),
              })
            : null;

          const currCacheEl =
            fc.currCacheHitRate !== null && fc.currCacheHitRate !== undefined
              ? el('span', {
                  text: dict.fcCurrCache(fmtPct(fc.currCacheHitRate)),
                  ...(fc.prevCacheHitRate !== null && fc.prevCacheHitRate !== undefined
                    ? { title: dict.fcPrevCacheTip(fmtPct(fc.prevCacheHitRate), isWeekly) }
                    : {}),
                })
              : null;

          const fcBox = el(
            'div',
            { className: 'quota-forecast', ...(rateTip ? { title: rateTip } : {}) },
            [
              el('div', { className: 'forecast-metrics' }, [
                refillBadgeEl,
                el('span', { text: currStr, ...(currTip ? { title: currTip } : {}) }),
                el('span', { text: prevStr, ...(prevTip ? { title: prevTip } : {}) }),
                el('span', { text: remStr }),
                currCacheEl,
              ]),
              el('div', { className: 'forecast-foot' }, [
                el('span', { className: runwayClass, text: runwayText }),
                fc.burnRatePerHour > 0
                  ? el('span', {
                      className: 'forecast-rate',
                      text: `${fmtTokens(fc.burnRatePerHour)}/h · ${basisLabel}`,
                    })
                  : null,
              ]),
            ]
          );
          itemChildren.push(fcBox);
        }

        const item = el('div', { className: 'quota-item' }, itemChildren);
        list.appendChild(item);
      }
    }
    card.appendChild(list);
    return card;
  }

  function buildTrendCard(byDate, todayKey) {
    const dict = t();
    const dates = [];
    const base = new Date(`${todayKey}T00:00:00`);
    for (let i = 13; i >= 0; i--) {
      const d = new Date(base.getTime() - i * 86400000);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      dates.push(`${y}-${m}-${day}`);
    }

    const maxVal = Math.max(
      0,
      ...dates.map((dk) => Number(byDate?.[dk]?.totalTokens || 0))
    );
    // Square-root scale: on a linear axis one heavy day flattens every other
    // bar to the 2px floor, which reads as "no usage" when it is not.
    const barHeightPct = (val) =>
      val > 0 && maxVal > 0 ? Math.max(8, Math.round(Math.sqrt(val / maxVal) * 100)) : 2;

    if (!state.selectedDateKey || !dates.includes(state.selectedDateKey)) {
      state.selectedDateKey = todayKey;
    }

    const card = el('article', { className: 'card' });
    card.appendChild(
      makeCardHead(dict.trendTitle, 'trend', [
        el('span', {
          className: maxVal > 0 ? 'tag accent' : 'tag',
          text: maxVal > 0 ? `${dict.trendPeak} ${fmtTokens(maxVal)}` : '14d',
        }),
      ])
    );

    const bars = el('div', { className: 'chart-bars' });
    const detail = el('div', { className: 'chart-detail' });

    const updateDetail = (dk) => {
      state.selectedDateKey = dk;
      const b = byDate?.[dk];
      if (!b || !b.totalTokens) {
        detail.textContent = `${dk}: 0`;
      } else {
        const dayCache = calcCacheRate(b.inputTokens, b.cacheReadTokens);
        detail.textContent = `${dk}: ${fmtTokens(b.totalTokens)} (${dict.inTok} ${fmtTokens(b.inputTokens)} / ${dict.cacheTok} ${fmtTokens(b.cacheReadTokens)} (${fmtPct(dayCache)}) / ${dict.outTok} ${fmtTokens(b.outputTokens)} · ${b.generations} ${dict.gens})`;
      }
      Array.from(bars.children).forEach((col, idx) => {
        const active = dates[idx] === dk;
        col.classList.toggle('active', active);
        col.setAttribute('aria-pressed', String(active));
      });
    };

    dates.forEach((dk) => {
      const val = Number(byDate?.[dk]?.totalTokens || 0);
      const label = `${dk}: ${fmtTokens(val)}`;
      const col = el(
        'button',
        {
          type: 'button',
          className: `chart-col${dk === state.selectedDateKey ? ' active' : ''}`,
          'aria-label': label,
          'aria-pressed': String(dk === state.selectedDateKey),
          title: label,
        },
        [el('div', { className: 'chart-bar', style: { height: `${barHeightPct(val)}%` } })]
      );
      col.addEventListener('click', () => updateDetail(dk));
      bars.appendChild(col);
    });

    const axis = el('div', { className: 'chart-axis' }, [
      el('span', { text: dates[0].slice(5) }),
      el('span', { text: dates[dates.length - 1].slice(5) }),
    ]);

    updateDetail(state.selectedDateKey);
    card.appendChild(el('div', { className: 'chart-wrap' }, [bars, axis, detail]));
    return card;
  }

  function renderOverview(data) {
    const dict = t();
    const root = document.getElementById('overview-root');

    // Preserve cross-highlight hover inside context summary across poll rebuilds.
    const savedCtxHover = new Map();
    for (const box of root.querySelectorAll('.ctx-box[data-conv][data-hover-cat]')) {
      savedCtxHover.set(box.dataset.conv, box.dataset.hoverCat);
    }

    root.textContent = '';

    const merged = data.merged;
    const totals = merged.totals;
    const today = merged.today;
    const todayCost = estimateCost(merged.models, 'today');
    const allCost = estimateCost(merged.models, 'all');

    // Leading metric gets a day-over-day delta; no extra node, same sub line.
    const todaySubText = () => {
      const todayCache = calcCacheRate(today.inputTokens, today.cacheReadTokens);
      const base = `${dict.inTok} ${fmtTokens(today.inputTokens)} · ${dict.outTok} ${fmtTokens(today.outputTokens)} · ${dict.cacheRateShort(fmtPct(todayCache))}${todayCost.usd > 0 ? ` · ≈ ${fmtUsd(todayCost.usd)}` : ''}`;
      const yest = new Date(`${merged.todayKey}T00:00:00`);
      yest.setDate(yest.getDate() - 1);
      const yestKey = `${yest.getFullYear()}-${String(yest.getMonth() + 1).padStart(2, '0')}-${String(
        yest.getDate()
      ).padStart(2, '0')}`;
      const prevTotal = Number(merged.byDate?.[yestKey]?.totalTokens || 0);
      if (!(prevTotal > 0 && today.totalTokens > 0)) return base;
      const ratio = today.totalTokens / prevTotal - 1;
      return `${base} · ${ratio >= 0 ? '▲' : '▼'} ${fmtPct(Math.abs(ratio))} ${dict.vsPrevDay}`;
    };

    root.appendChild(buildContextCard(data.sessionContext, data.device?.local?.latestGeneration));
    if (savedCtxHover.size) {
      for (const [convId, catKey] of savedCtxHover.entries()) {
        const box = Array.from(root.querySelectorAll('.ctx-box[data-conv]')).find(
          (n) => n.dataset.conv === convId
        );
        if (!box) continue;
        box.dataset.hoverCat = catKey;
        for (const node of box.querySelectorAll('.ctx-seg[data-cat], .ctx-simple-row[data-cat]')) {
          node.classList.toggle('is-hovered', node.dataset.cat === catKey);
        }
      }
    }
    root.appendChild(buildQuotaCard(data.quota, merged.models));

    // Totals KPI card
    const totalsCard = el('article', { className: 'card' });
    totalsCard.appendChild(
      makeCardHead(dict.totalsTitle, 'totals', [
        el('span', { className: 'tag accent', text: dict.deviceCountTag(merged.deviceCount) }),
      ])
    );

    const grid = el('div', { className: 'kpi-grid' }, [
      el('div', { className: 'kpi-box' }, [
        el('div', { className: 'kpi-label', text: dict.todayLabel }),
        el('div', { className: 'kpi-value', text: fmtTokens(today.totalTokens) }),
        el('div', {
          className: 'kpi-sub',
          text: todaySubText(),
        }),
      ]),
      el('div', { className: 'kpi-box' }, [
        el('div', { className: 'kpi-label', text: dict.allTimeLabel }),
        el('div', { className: 'kpi-value', text: fmtTokens(totals.totalTokens) }),
        el('div', {
          className: 'kpi-sub',
          text: `${totals.generations} ${dict.gens}${allCost.usd > 0 ? ` · ≈ ${fmtUsd(allCost.usd)}` : ''}`,
          title: allCost.unpricedNames.length ? `${dict.costLabel}: ${allCost.unpricedNames.join(', ')} ?` : dict.costLabel,
        }),
      ]),
      el('div', { className: 'kpi-box' }, [
        el('div', { className: 'kpi-label', text: dict.cacheRateLabel }),
        el('div', { className: 'kpi-value', text: fmtPct(totals.cacheHitRate) }),
        el('div', {
          className: 'kpi-sub',
          text: `${dict.cacheTok} ${fmtTokens(totals.cacheReadTokens)}`,
        }),
      ]),
      el('div', { className: 'kpi-box' }, [
        el('div', { className: 'kpi-label', text: dict.devicesLabel }),
        el('div', { className: 'kpi-value', text: `${merged.deviceCount} / ${merged.conversationCount}` }),
        el('div', {
          className: 'kpi-sub',
          text: fmtRelative(data.syncStatus?.lastSyncAt),
        }),
      ]),
    ]);
    totalsCard.appendChild(grid);
    root.appendChild(totalsCard);

    // 14-day trend
    root.appendChild(buildTrendCard(merged.byDate, merged.todayKey));

    // Recent conversations
    if (merged.recentConversations?.length) {
      const liveConvMap = new Map(
        (data.sessionContext?.conversations || []).map((item) => [item.conversationId, item])
      );
      const activeConvIds = new Set(
        (data.sessionContext?.activeConversations || [])
          .map((item) => item?.conversationId)
          .filter(Boolean)
      );
      if (!activeConvIds.size && data.sessionContext?.current?.conversationId) {
        activeConvIds.add(data.sessionContext.current.conversationId);
      }
      const convCard = el('article', { className: 'card' });
      convCard.appendChild(makeCardHead(dict.recentTitle, 'recent'));
      const list = el('div', { className: 'conv-list' });
      for (const c of merged.recentConversations.slice(0, 8)) {
        const live = liveConvMap.get(c.conversationId);
        const ctxUsed = Number(live?.usedTokens || c.contextUsedTokens || 0);
        const ctxMax = Number(live?.maxContextTokens || c.maxContextTokens || 0);
        const modelLabel = live?.displayName || c.displayName || c.modelId || '';
        const isCurrent = activeConvIds.has(c.conversationId);
        const isRunning = Boolean(live?.isRunning);

        const rowChildren = [
          el('div', { className: 'conv-top' }, [
            el('div', { className: 'conv-title-wrap' }, [
              el('span', {
                className: 'conv-title',
                text: c.title || c.conversationId,
                title: c.title || c.conversationId,
              }),
              isRunning
                ? el('span', { className: 'ctx-badge live', text: dict.ctxRunning })
                : isCurrent
                  ? el('span', { className: 'ctx-badge', text: dict.ctxActiveBadge })
                  : null,
            ]),
            el('span', { className: 'entity-val', text: fmtTokens(c.totalTokens) }),
          ]),
        ];

        if (ctxMax > 0 || ctxUsed > 0) {
          const hasMax = ctxMax > 0;
          const ratio = hasMax ? Math.max(0, ctxUsed / ctxMax) : 0;
          const pctW = hasMax ? Math.min(100, Math.max(2, Math.round(ratio * 100))) : 0;
          if (hasMax) {
            rowChildren.push(
              el('div', { className: 'meter mini' }, [
                el('div', {
                  className: `meter-fill ${contextLevelClass(ratio)}`,
                  style: { width: `${pctW}%` },
                }),
              ])
            );
          }
          const ctxText = hasMax
            ? `${dict.ctxLabelShort} ${fmtTokens(ctxUsed)} / ${fmtTokens(ctxMax)} (${fmtPct(ratio)})`
            : `${dict.ctxLabelShort} ${fmtTokens(ctxUsed)}`;
          rowChildren.push(
            el('div', { className: 'conv-ctx' }, [
              el('span', { text: ctxText }),
              modelLabel ? el('span', { text: modelLabel }) : null,
            ])
          );
        } else if (modelLabel) {
          rowChildren.push(
            el('div', { className: 'conv-ctx' }, [el('span', { text: modelLabel })])
          );
        }

        const metaLeftParts = [`${c.deviceName} · ${c.generations} ${dict.gens}`];
        if (Number(c.inputTokens || 0) + Number(c.cacheReadTokens || 0) > 0) {
          metaLeftParts.push(dict.cacheRateShort(fmtPct(calcCacheRate(c.inputTokens, c.cacheReadTokens))));
        }
        if (c.latestGeneration?.tps > 0) {
          metaLeftParts.push(`${c.latestGeneration.tps} tok/s`);
        }
        rowChildren.push(
          el('div', { className: 'conv-meta' }, [
            el('span', { text: metaLeftParts.join(' · ') }),
            el('span', { text: fmtRelative(c.lastModifiedMs) }),
          ])
        );

        list.appendChild(el('div', { className: 'conv-row' }, rowChildren));
      }
      convCard.appendChild(list);
      root.appendChild(convCard);
    }
  }

  const PERIOD_KEYS = ['5h', 'today', '7d', 'all'];

  function getMergedPeriods(merged) {
    if (merged?.periods) return merged.periods;
    return {
      '5h': { totalTokens: 0, generations: 0, cacheHitRate: 0 },
      today: { ...(merged?.today || {}), cacheHitRate: 0 },
      '7d': { totalTokens: 0, generations: 0, cacheHitRate: 0 },
      all: merged?.totals || { totalTokens: 0, generations: 0, cacheHitRate: 0 },
    };
  }

  function getPeriodBucket(entity, periodKey, fallbackAllBucket) {
    if (entity?.periods?.[periodKey]) return entity.periods[periodKey];
    if (periodKey === 'all') {
      return fallbackAllBucket || entity?.totals || entity || { totalTokens: 0, generations: 0, cacheHitRate: 0, shareRatio: 0 };
    }
    if (periodKey === 'today') {
      return {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: Number(entity?.todayTokens || 0),
        generations: 0,
        cacheHitRate: 0,
        shareRatio: 0,
      };
    }
    return {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      totalTokens: 0,
      generations: 0,
      cacheHitRate: 0,
      shareRatio: 0,
    };
  }

  function periodTabLabel(dict, key, isChip = false) {
    if (key === '5h') return dict.period5h;
    if (key === 'today') return dict.periodToday;
    if (key === '7d') return dict.period7d;
    return isChip ? dict.periodAllChip : dict.periodAll;
  }

  function rerenderPreservingFocus(root, renderBody, opts) {
    const active = document.activeElement;
    if (!opts?.fromUserAction && active && root.contains(active) && active.tagName === 'SELECT') {
      return;
    }
    const popoverEl = document.getElementById('device-range-popover');
    const focusInPopover = Boolean(popoverEl && active && popoverEl.contains(active));
    const focusedPeriod =
      !focusInPopover && active && root.contains(active) ? active.getAttribute('data-period') : null;
    const focusedId =
      !focusInPopover && active && root.contains(active) && active.id ? active.id : null;
    renderBody();
    if (focusInPopover) return;
    if (focusedPeriod) {
      const nextBtn = root.querySelector(`.period-btn[data-period="${focusedPeriod}"]`);
      if (nextBtn) nextBtn.focus({ preventScroll: true });
    } else if (focusedId) {
      const nextEl = document.getElementById(focusedId);
      if (nextEl) nextEl.focus({ preventScroll: true });
    }
  }

  function buildFilterSelectRow({ id, label, options, value, onChange }) {
    const select = el(
      'select',
      {
        className: 'input filter-select',
        id,
      },
      [
        el('button', { type: 'button', className: 'select-trigger' }, [el('selectedcontent')]),
        ...options.map((opt) =>
          el('option', {
            value: opt.value,
            text: opt.label,
            selected: opt.value === value ? '' : undefined,
          })
        ),
      ]
    );
    select.value = value;
    select.addEventListener('change', (e) => onChange(e.target.value));
    return el('div', { className: 'filter-bar' }, [
      el('label', { className: 'filter-label', for: id, text: label }),
      select,
    ]);
  }

  function buildPeriodSelector(mergedPeriods, activePeriod, onSelect) {
    const dict = t();
    const grid = el('div', {
      className: 'period-grid',
      role: 'group',
      'aria-label': dict.periodFilterAria,
    });
    for (const pKey of PERIOD_KEYS) {
      const b = mergedPeriods?.[pKey] || {};
      const label = periodTabLabel(dict, pKey, false);
      const hint = dict.periodHints?.[pKey] || label;
      const isSelected = pKey === activePeriod;
      const btn = el(
        'button',
        {
          type: 'button',
          className: 'period-btn',
          'data-period': pKey,
          'aria-pressed': String(isSelected),
          title: `${hint} · ${Number(b.totalTokens || 0).toLocaleString()} tokens`,
        },
        [
          el('span', { className: 'period-btn-label', text: label }),
          el('span', { className: 'period-btn-val', text: fmtTokens(b.totalTokens || 0) }),
        ]
      );
      btn.addEventListener('click', () => {
        if (pKey !== activePeriod) onSelect(pKey);
      });
      grid.appendChild(btn);
    }
    return grid;
  }

  function buildPeriodMetaBar(mergedPeriods, activePeriod) {
    const dict = t();
    const b = mergedPeriods?.[activePeriod] || {};
    const desc = dict.periodDesc?.[activePeriod] || periodTabLabel(dict, activePeriod, false);
    const items = [
      el('span', { className: 'period-meta-desc', text: desc }),
      el('span', { text: `${Number(b.generations || 0)} ${dict.gens}` }),
      el('span', { text: `${dict.cacheTok} ${fmtPct(b.cacheHitRate || 0)}` }),
    ];
    return el('div', { className: 'period-meta-bar' }, items);
  }

  function buildEntityPeriodsRow(entity, activePeriod, fallbackAllBucket, customRangeChip = null) {
    const dict = t();
    const row = el('div', { className: 'entity-periods' });
    if (customRangeChip) {
      row.appendChild(
        el('span', {
          className: 'entity-period-chip active',
          text: `${customRangeChip.label} ${fmtTokens(customRangeChip.tokens || 0)}`,
          title: `${customRangeChip.title}: ${Number(customRangeChip.tokens || 0).toLocaleString()} tokens`,
        })
      );
    }
    for (const pKey of PERIOD_KEYS) {
      const b = getPeriodBucket(entity, pKey, fallbackAllBucket);
      const label = periodTabLabel(dict, pKey, true);
      row.appendChild(
        el('span', {
          className: `entity-period-chip${pKey === activePeriod ? ' active' : ''}`,
          text: `${label} ${fmtTokens(b.totalTokens || 0)}`,
          title: `${dict.periodHints?.[pKey] || label}: ${Number(b.totalTokens || 0).toLocaleString()} tokens`,
        })
      );
    }
    return row;
  }

  // ── Flight-Style Date Range Picker (Devices Page) ──

  function supportsNativePopover() {
    return typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover');
  }

  function parseDateKey(key) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
    if (!m) return null;
    return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  }

  function formatDateKey(year, month, day) {
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  function getTodayDateKey(data) {
    if (parseDateKey(data?.merged?.todayKey)) return data.merged.todayKey;
    const now = new Date();
    return formatDateKey(now.getFullYear(), now.getMonth() + 1, now.getDate());
  }

  function shiftDateKey(key, deltaDays) {
    const p = parseDateKey(key);
    if (!p) return key;
    const d = new Date(p.year, p.month - 1, p.day + deltaDays);
    return formatDateKey(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }

  function addMonths(year, month, delta) {
    const d = new Date(year, month - 1 + delta, 1);
    return { year: d.getFullYear(), month: d.getMonth() + 1 };
  }

  function diffDaysInclusive(startKey, endKey) {
    const s = parseDateKey(startKey);
    const e = parseDateKey(endKey);
    if (!s || !e) return 0;
    const ms = Date.UTC(e.year, e.month - 1, e.day) - Date.UTC(s.year, s.month - 1, s.day);
    return Math.max(1, Math.round(ms / 86400000) + 1);
  }

  function formatShortDateRange(startKey, endKey) {
    if (!startKey) return '';
    if (!endKey || startKey === endKey) return startKey.slice(5).replace('-', '/');
    const s = parseDateKey(startKey);
    const e = parseDateKey(endKey);
    if (s && e && s.year === e.year) {
      return `${startKey.slice(5).replace('-', '/')}–${endKey.slice(5).replace('-', '/')}`;
    }
    return `${startKey}–${endKey}`;
  }

  function formatFullDateRange(startKey, endKey) {
    if (!startKey) return '';
    if (!endKey || startKey === endKey) return startKey;
    return `${startKey} → ${endKey}`;
  }

  function emptyUsageBucket() {
    return {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      thinkingTokens: 0,
      totalTokens: 0,
      generations: 0,
      costUsd: 0,
      costTokens: 0,
      cacheHitRate: 0,
    };
  }

  function accumulateUsageBucket(dst, src) {
    if (!src) return dst;
    dst.inputTokens += Number(src.inputTokens || 0);
    dst.outputTokens += Number(src.outputTokens || 0);
    dst.cacheReadTokens += Number(src.cacheReadTokens || 0);
    dst.cacheWriteTokens += Number(src.cacheWriteTokens || 0);
    dst.thinkingTokens += Number(src.thinkingTokens || 0);
    dst.totalTokens += Number(src.totalTokens || 0);
    dst.generations += Number(src.generations || 0);
    dst.costUsd += Number(src.costUsd || 0);
    dst.costTokens += Number(src.costTokens || 0);
    return dst;
  }

  function finalizeUsageBucket(bucket) {
    const denom = bucket.inputTokens + bucket.cacheReadTokens;
    bucket.cacheHitRate = denom > 0 ? bucket.cacheReadTokens / denom : 0;
    return bucket;
  }

  function sumDailyBuckets(byDateMap, startKey, endKey) {
    const acc = emptyUsageBucket();
    if (!byDateMap || typeof byDateMap !== 'object' || !startKey || !endKey) return acc;
    for (const [dk, bucket] of Object.entries(byDateMap)) {
      if (dk >= startKey && dk <= endKey) {
        accumulateUsageBucket(acc, bucket);
      }
    }
    return finalizeUsageBucket(acc);
  }

  function sumDeviceRangeBucket(dev, startKey, endKey, modelId = null) {
    if (!dev || !startKey || !endKey) return emptyUsageBucket();
    if (!modelId) {
      return sumDailyBuckets(dev.byDate, startKey, endKey);
    }
    const acc = emptyUsageBucket();
    const byDateModel = dev.byDateModel;
    if (!byDateModel || typeof byDateModel !== 'object') return acc;
    for (const [dk, mMap] of Object.entries(byDateModel)) {
      if (dk < startKey || dk > endKey || !mMap || typeof mMap !== 'object') continue;
      if (mMap[modelId]) {
        accumulateUsageBucket(acc, mMap[modelId]);
      }
    }
    return finalizeUsageBucket(acc);
  }

  function deviceRangeBucketCost(dev, rangeBucket, startKey, endKey) {
    if (!rangeBucket) return 0;
    const total = Number(rangeBucket.totalTokens || 0);
    const costTokens = Number(rangeBucket.costTokens || 0);
    const recorded = Number(rangeBucket.costUsd || 0);
    if (costTokens > 0 && (total <= 0 || costTokens >= total)) return recorded;
    const byDateModel = dev?.byDateModel;
    if (byDateModel && typeof byDateModel === 'object') {
      const perModel = new Map();
      for (const [dk, mMap] of Object.entries(byDateModel)) {
        if (dk < startKey || dk > endKey || !mMap) continue;
        for (const [mId, mb] of Object.entries(mMap)) {
          if (!perModel.has(mId)) perModel.set(mId, emptyUsageBucket());
          accumulateUsageBucket(perModel.get(mId), mb);
        }
      }
      if (perModel.size > 0) {
        let usd = 0;
        for (const [mId, mb] of perModel.entries()) {
          const modelMeta = dev.models?.[mId] || { modelId: mId, displayName: mId };
          usd += bucketCost(modelMeta, mb);
        }
        if (usd > 0) return usd;
      }
    }
    return recorded;
  }

  function computeCustomRangeModelStats(devices, allModels, startKey, endKey) {
    const modelMap = new Map();
    const byIdMeta = new Map((allModels || []).map((m) => [m.modelId, m]));
    let hasPartialModelBreakdown = false;

    for (const dev of devices || []) {
      const devAllRange = sumDailyBuckets(dev.byDate, startKey, endKey);
      let devModelTokensInRange = 0;
      const byDateModel = dev.byDateModel;
      if (byDateModel && typeof byDateModel === 'object') {
        for (const [dk, mMap] of Object.entries(byDateModel)) {
          if (dk < startKey || dk > endKey || !mMap) continue;
          for (const [mId, mb] of Object.entries(mMap)) {
            if (!modelMap.has(mId)) {
              const meta = byIdMeta.get(mId) || dev.models?.[mId] || { modelId: mId, displayName: mId };
              modelMap.set(mId, { model: meta, bucket: emptyUsageBucket() });
            }
            accumulateUsageBucket(modelMap.get(mId).bucket, mb);
            devModelTokensInRange += Number(mb?.totalTokens || 0);
          }
        }
      }
      if (devAllRange.totalTokens > 0 && devModelTokensInRange === 0) {
        hasPartialModelBreakdown = true;
      }
    }

    const activeModels = Array.from(modelMap.values())
      .map(({ model, bucket }) => ({ model, bucket: finalizeUsageBucket(bucket) }))
      .filter((item) => item.bucket.totalTokens > 0)
      .sort((a, b) => b.bucket.totalTokens - a.bucket.totalTokens);

    return { activeModels, hasPartialModelBreakdown };
  }

  function isDualMonthViewport() {
    return window.innerWidth >= 560;
  }

  function getEffectiveDraftRange(draft) {
    if (!draft?.start) return { start: null, end: null, isHoverPreview: false };
    if (draft.end) {
      return draft.start <= draft.end
        ? { start: draft.start, end: draft.end, isHoverPreview: false }
        : { start: draft.end, end: draft.start, isHoverPreview: false };
    }
    if (draft.hover) {
      return draft.start <= draft.hover
        ? { start: draft.start, end: draft.hover, isHoverPreview: true }
        : { start: draft.hover, end: draft.start, isHoverPreview: true };
    }
    return { start: draft.start, end: null, isHoverPreview: false };
  }

  function syncRangePopoverHighlight(popover) {
    const dict = t();
    const draft = state.rangePickerDraft;
    const todayKey = getTodayDateKey(state.dashboard);
    const eff = getEffectiveDraftRange(draft);
    const hasBand = Boolean(eff.start && eff.end && eff.start !== eff.end);

    popover.querySelectorAll('.range-cal-day[data-date]').forEach((btn) => {
      const dk = btn.dataset.date;
      const isSingle = Boolean(eff.start && eff.end && eff.start === eff.end && dk === eff.start);
      const isStart = Boolean(!isSingle && eff.start && dk === eff.start);
      const isEnd = Boolean(!isSingle && eff.end && dk === eff.end);
      const isInRange = Boolean(hasBand && dk > eff.start && dk < eff.end);

      btn.classList.toggle('is-range-single', isSingle);
      btn.classList.toggle('is-range-start', isStart);
      btn.classList.toggle('is-range-end', isEnd);
      btn.classList.toggle('has-range-band', hasBand && (isStart || isEnd));
      btn.classList.toggle('is-in-range', isInRange && !eff.isHoverPreview);
      btn.classList.toggle('is-hover-range', isInRange && eff.isHoverPreview);
      btn.setAttribute('aria-pressed', String(isSingle || isStart || isEnd));

      const tagEl = btn.querySelector('.range-cal-tag');
      if (tagEl) {
        if (isSingle) tagEl.textContent = dict.rangeSingleTag;
        else if (isStart) tagEl.textContent = dict.rangeStartTag;
        else if (isEnd) tagEl.textContent = dict.rangeEndTag;
        else if (dk === todayKey) tagEl.textContent = dict.rangeTodayTag;
        else tagEl.textContent = '';
      }
    });

    const statusEl = popover.querySelector('.range-cal-status');
    if (statusEl) {
      statusEl.textContent = '';
      if (draft?.start && draft?.end) {
        const s = draft.start <= draft.end ? draft.start : draft.end;
        const e = draft.start <= draft.end ? draft.end : draft.start;
        const days = diffDaysInclusive(s, e);
        statusEl.appendChild(el('strong', { text: formatFullDateRange(s, e) }));
        statusEl.appendChild(document.createTextNode(` · ${dict.rangeDaysTag(days)}`));
      } else if (draft?.start) {
        statusEl.textContent = dict.rangeHintEnd(draft.start);
      } else {
        statusEl.textContent = dict.rangeHintStart;
      }
    }
  }

  function applyCustomDateRange(startKey, endKey, { closeAfter = false, rerenderPopover = false } = {}) {
    const start = startKey <= endKey ? startKey : endKey;
    const end = startKey <= endKey ? endKey : startKey;
    if (state.devicesPeriod !== 'custom' && PERIOD_KEYS.includes(state.devicesPeriod)) {
      state.devicesPrevPeriod = state.devicesPeriod;
    }
    state.devicesCustomRange = { start, end };
    state.devicesPeriod = 'custom';
    if (state.rangePickerDraft) {
      state.rangePickerDraft.start = start;
      state.rangePickerDraft.end = end;
      state.rangePickerDraft.hover = null;
    }
    if (state.dashboard) renderDevices(state.dashboard, { fromUserAction: true });
    if (closeAfter) {
      closeDeviceRangePicker(true);
    } else if (state.rangePickerOpen) {
      const popover = document.getElementById('device-range-popover');
      if (rerenderPopover || !popover) {
        renderDeviceRangePopover();
      } else {
        popover.querySelectorAll('.range-preset-chip[data-preset-start]').forEach((chip) => {
          chip.classList.toggle(
            'is-active',
            chip.dataset.presetStart === start && chip.dataset.presetEnd === end
          );
        });
        syncRangePopoverHighlight(popover);
      }
    }
  }

  function clearCustomDateRange({ closeAfter = false } = {}) {
    state.devicesCustomRange = null;
    if (state.devicesPeriod === 'custom') {
      state.devicesPeriod = PERIOD_KEYS.includes(state.devicesPrevPeriod) ? state.devicesPrevPeriod : '5h';
    }
    if (state.rangePickerDraft) {
      state.rangePickerDraft.start = null;
      state.rangePickerDraft.end = null;
      state.rangePickerDraft.hover = null;
    }
    if (state.dashboard) renderDevices(state.dashboard, { fromUserAction: true });
    if (closeAfter) {
      closeDeviceRangePicker(true);
    } else if (state.rangePickerOpen) {
      renderDeviceRangePopover();
    }
  }

  function renderDeviceRangePopover() {
    const popover = document.getElementById('device-range-popover');
    if (!popover) return;
    const dict = t();
    const todayKey = getTodayDateKey(state.dashboard);
    const todayParts = parseDateKey(todayKey) || {
      year: new Date().getFullYear(),
      month: new Date().getMonth() + 1,
      day: new Date().getDate(),
    };
    const dual = isDualMonthViewport();
    popover.classList.toggle('is-single-month', !dual);
    popover.setAttribute('aria-label', dict.rangePickerAria);

    if (!state.rangePickerDraft) {
      const anchor = parseDateKey(state.devicesCustomRange?.end || todayKey) || todayParts;
      const base = dual ? addMonths(anchor.year, anchor.month, -1) : { year: anchor.year, month: anchor.month };
      state.rangePickerDraft = {
        start: state.devicesCustomRange?.start || null,
        end: state.devicesCustomRange?.end || null,
        hover: null,
        viewYear: base.year,
        viewMonth: base.month,
      };
    }

    const draft = state.rangePickerDraft;
    const monthsToRender = dual
      ? [
          { year: draft.viewYear, month: draft.viewMonth },
          addMonths(draft.viewYear, draft.viewMonth, 1),
        ]
      : [{ year: draft.viewYear, month: draft.viewMonth }];

    // Daily totals across devices for dot indicators & tooltips
    const dailyTotals = state.dashboard?.merged?.byDate || {};
    const curMonthStart = formatDateKey(todayParts.year, todayParts.month, 1);
    const prevMonthRef = addMonths(todayParts.year, todayParts.month, -1);
    const prevMonthStart = formatDateKey(prevMonthRef.year, prevMonthRef.month, 1);
    const prevMonthLastDay = new Date(prevMonthRef.year, prevMonthRef.month, 0).getDate();
    const prevMonthEnd = formatDateKey(prevMonthRef.year, prevMonthRef.month, prevMonthLastDay);

    const presets = [
      { key: 'last7', label: dict.rangePresets.last7, start: shiftDateKey(todayKey, -6), end: todayKey },
      { key: 'last14', label: dict.rangePresets.last14, start: shiftDateKey(todayKey, -13), end: todayKey },
      { key: 'last30', label: dict.rangePresets.last30, start: shiftDateKey(todayKey, -29), end: todayKey },
      { key: 'thisMonth', label: dict.rangePresets.thisMonth, start: curMonthStart, end: todayKey },
      { key: 'lastMonth', label: dict.rangePresets.lastMonth, start: prevMonthStart, end: prevMonthEnd },
    ];

    popover.textContent = '';

    // 1. Quick presets bar
    const presetsBar = el('div', { className: 'range-cal-presets' });
    for (const p of presets) {
      const isActive =
        Boolean(draft.start && draft.end && draft.start === p.start && draft.end === p.end);
      presetsBar.appendChild(
        el('button', {
          type: 'button',
          className: `range-preset-chip${isActive ? ' is-active' : ''}`,
          'data-preset-start': p.start,
          'data-preset-end': p.end,
          text: p.label,
          onClick: () => {
            const endParts = parseDateKey(p.end) || todayParts;
            const nextBase = dual
              ? addMonths(endParts.year, endParts.month, -1)
              : { year: endParts.year, month: endParts.month };
            const viewChanged = draft.viewYear !== nextBase.year || draft.viewMonth !== nextBase.month;
            draft.viewYear = nextBase.year;
            draft.viewMonth = nextBase.month;
            applyCustomDateRange(p.start, p.end, { rerenderPopover: viewChanged });
          },
        })
      );
    }
    popover.appendChild(el('div', { className: 'range-cal-top' }, [presetsBar]));

    // 2. Navigation & month titles
    const lastShown = monthsToRender[monthsToRender.length - 1];
    const canGoNext =
      lastShown.year < todayParts.year ||
      (lastShown.year === todayParts.year && lastShown.month < todayParts.month);

    const prevBtn = el('button', {
      type: 'button',
      className: 'range-cal-nav-btn',
      'aria-label': dict.rangePrevMonth,
      title: dict.rangePrevMonth,
      onClick: () => {
        const next = addMonths(draft.viewYear, draft.viewMonth, -1);
        draft.viewYear = next.year;
        draft.viewMonth = next.month;
        renderDeviceRangePopover();
      },
    });
    prevBtn.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>';

    const nextBtn = el('button', {
      type: 'button',
      className: 'range-cal-nav-btn',
      disabled: !canGoNext,
      'aria-label': dict.rangeNextMonth,
      title: dict.rangeNextMonth,
      onClick: () => {
        if (!canGoNext) return;
        const next = addMonths(draft.viewYear, draft.viewMonth, 1);
        draft.viewYear = next.year;
        draft.viewMonth = next.month;
        renderDeviceRangePopover();
      },
    });
    nextBtn.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';

    const titles = el(
      'div',
      { className: 'range-cal-titles' },
      monthsToRender.map((m) =>
        el('div', { className: 'range-cal-month-title', text: dict.rangeMonthTitle(m.year, m.month) })
      )
    );

    popover.appendChild(el('div', { className: 'range-cal-nav-row' }, [prevBtn, titles, nextBtn]));

    // 3. Calendar month grids
    const monthsWrap = el('div', { className: 'range-cal-months' });
    monthsWrap.addEventListener('pointerleave', () => {
      if (draft.start && !draft.end && draft.hover) {
        draft.hover = null;
        syncRangePopoverHighlight(popover);
      }
    });

    for (const { year, month } of monthsToRender) {
      const monthBox = el('div', { className: 'range-cal-month' });
      const weekdays = el(
        'div',
        { className: 'range-cal-weekdays', 'aria-hidden': 'true' },
        dict.rangeWeekdays.map((wd) => el('span', { text: wd }))
      );
      monthBox.appendChild(weekdays);

      const grid = el('div', { className: 'range-cal-grid' });
      const firstWeekday = new Date(year, month - 1, 1).getDay();
      const daysInMonth = new Date(year, month, 0).getDate();

      for (let i = 0; i < firstWeekday; i++) {
        grid.appendChild(el('span', { className: 'range-cal-pad', 'aria-hidden': 'true' }));
      }

      for (let day = 1; day <= daysInMonth; day++) {
        const dk = formatDateKey(year, month, day);
        const isFuture = dk > todayKey;
        const isToday = dk === todayKey;
        const dayTokens = Number(dailyTotals[dk]?.totalTokens || 0);
        const hasData = dayTokens > 0;
        const dayTitle = hasData
          ? `${dk} · ${fmtTokens(dayTokens)} (${dayTokens.toLocaleString()} tokens)`
          : dk;

        const btn = el(
          'button',
          {
            type: 'button',
            className: `range-cal-day${isToday ? ' is-today' : ''}${hasData ? ' has-data' : ''}`,
            'data-date': dk,
            disabled: isFuture,
            title: dayTitle,
            'aria-label': dayTitle,
            'aria-pressed': 'false',
          },
          [
            el('span', { className: 'range-cal-tag', text: isToday ? dict.rangeTodayTag : '' }),
            el('span', { className: 'range-cal-num', text: String(day) }),
            el('span', { className: 'range-cal-dot', 'aria-hidden': 'true' }),
          ]
        );

        if (!isFuture) {
          btn.addEventListener('pointerenter', () => {
            if (draft.start && !draft.end && draft.hover !== dk) {
              draft.hover = dk;
              syncRangePopoverHighlight(popover);
            }
          });
          btn.addEventListener('click', () => {
            if (!draft.start || draft.end) {
              // Start a fresh round-trip range selection
              draft.start = dk;
              draft.end = null;
              draft.hover = null;
              syncRangePopoverHighlight(popover);
              return;
            }
            // Complete round-trip range (auto-orders start <= end, same day = single day)
            applyCustomDateRange(draft.start, dk);
          });
        }

        grid.appendChild(btn);
      }

      monthBox.appendChild(grid);
      monthsWrap.appendChild(monthBox);
    }

    popover.appendChild(monthsWrap);

    // 4. Footer with selection status & Clear / Done actions
    const statusEl = el('div', { className: 'range-cal-status' });
    const actions = el('div', { className: 'range-cal-actions' }, [
      el('button', {
        type: 'button',
        className: 'm3e-text-btn',
        text: dict.rangeClearBtn,
        onClick: () => clearCustomDateRange({ closeAfter: true }),
      }),
      el('button', {
        type: 'button',
        className: 'primary-btn',
        text: dict.rangeDoneBtn,
        onClick: () => {
          if (draft.start && draft.end) {
            applyCustomDateRange(draft.start, draft.end, { closeAfter: true });
          } else if (draft.start && !draft.end) {
            applyCustomDateRange(draft.start, draft.start, { closeAfter: true });
          } else {
            closeDeviceRangePicker(true);
          }
        },
      }),
    ]);

    popover.appendChild(el('div', { className: 'range-cal-footer' }, [statusEl, actions]));
    syncRangePopoverHighlight(popover);
  }

  function updateRangeTriggerExpanded(expanded) {
    const trigger = document.getElementById('devices-range-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', String(Boolean(expanded)));
  }

  function prepareDeviceRangeDraft() {
    const todayKey = getTodayDateKey(state.dashboard);
    const dual = isDualMonthViewport();
    const anchorKey = state.devicesCustomRange?.end || todayKey;
    const anchorParts = parseDateKey(anchorKey) || {
      year: new Date().getFullYear(),
      month: new Date().getMonth() + 1,
      day: new Date().getDate(),
    };
    let viewBase = dual
      ? addMonths(anchorParts.year, anchorParts.month, -1)
      : { year: anchorParts.year, month: anchorParts.month };
    // If start & end fall in two adjacent months in dual mode, anchor on start's month
    if (dual && state.devicesCustomRange?.start && state.devicesCustomRange?.end) {
      const sp = parseDateKey(state.devicesCustomRange.start);
      const ep = parseDateKey(state.devicesCustomRange.end);
      if (sp && ep && (sp.year !== ep.year || sp.month !== ep.month)) {
        const nextOfStart = addMonths(sp.year, sp.month, 1);
        if (nextOfStart.year === ep.year && nextOfStart.month === ep.month) {
          viewBase = { year: sp.year, month: sp.month };
        }
      }
    }

    state.rangePickerDraft = {
      start: state.devicesCustomRange?.start || null,
      end: state.devicesCustomRange?.end || null,
      hover: null,
      viewYear: viewBase.year,
      viewMonth: viewBase.month,
    };
    renderDeviceRangePopover();
  }

  function openDeviceRangePicker() {
    const popover = document.getElementById('device-range-popover');
    if (!popover) return;
    prepareDeviceRangeDraft();
    state.rangePickerOpen = true;

    if (supportsNativePopover()) {
      try {
        if (!popover.matches(':popover-open')) popover.showPopover();
      } catch {
        popover.classList.add('is-manual-open');
      }
    } else {
      popover.classList.add('is-manual-open');
    }
    updateRangeTriggerExpanded(true);
  }

  function closeDeviceRangePicker(restoreFocus = false) {
    const popover = document.getElementById('device-range-popover');
    state.rangePickerOpen = false;
    if (popover) {
      if (supportsNativePopover()) {
        try {
          if (popover.matches(':popover-open')) popover.hidePopover();
        } catch {}
      }
      popover.classList.remove('is-manual-open');
    }
    updateRangeTriggerExpanded(false);
    if (restoreFocus) {
      const trigger = document.getElementById('devices-range-trigger');
      if (trigger) trigger.focus({ preventScroll: true });
    }
  }

  function setupDeviceRangePopover() {
    const popover = document.getElementById('device-range-popover');
    if (!popover) return;
    if (supportsNativePopover()) {
      popover.addEventListener('beforetoggle', (e) => {
        if (e.newState === 'open') {
          prepareDeviceRangeDraft();
        }
      });
      popover.addEventListener('toggle', (e) => {
        const isOpen = e.newState === 'open';
        state.rangePickerOpen = isOpen;
        updateRangeTriggerExpanded(isOpen);
      });
    } else {
      document.addEventListener('click', (e) => {
        if (!state.rangePickerOpen) return;
        const trigger = document.getElementById('devices-range-trigger');
        if (popover.contains(e.target) || (trigger && trigger.contains(e.target))) return;
        closeDeviceRangePicker(false);
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && state.rangePickerOpen) {
          closeDeviceRangePicker(true);
        }
      });
    }

    let lastDual = isDualMonthViewport();
    window.addEventListener('resize', () => {
      if (!state.rangePickerOpen) return;
      const nextDual = isDualMonthViewport();
      if (nextDual !== lastDual) {
        lastDual = nextDual;
        if (nextDual && state.rangePickerDraft) {
          const todayParts = parseDateKey(getTodayDateKey(state.dashboard));
          const rightMonth = addMonths(state.rangePickerDraft.viewYear, state.rangePickerDraft.viewMonth, 1);
          if (
            todayParts &&
            (rightMonth.year > todayParts.year ||
              (rightMonth.year === todayParts.year && rightMonth.month > todayParts.month))
          ) {
            const shifted = addMonths(state.rangePickerDraft.viewYear, state.rangePickerDraft.viewMonth, -1);
            state.rangePickerDraft.viewYear = shifted.year;
            state.rangePickerDraft.viewMonth = shifted.month;
          }
        }
        renderDeviceRangePopover();
      }
    });
  }

  function buildRangeTriggerRow(customRange, isActive) {
    const dict = t();
    const calSvg =
      '<svg class="range-trigger-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="3"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>';
    const chevronSvg =
      '<svg class="range-trigger-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

    const nativePopover = supportsNativePopover();
    const triggerBtn = el('button', {
      type: 'button',
      id: 'devices-range-trigger',
      className: 'range-trigger-btn',
      'aria-pressed': String(isActive),
      'aria-expanded': String(Boolean(state.rangePickerOpen)),
      'aria-controls': 'device-range-popover',
      ...(nativePopover
        ? { popovertarget: 'device-range-popover' }
        : {
            onClick: () => {
              if (state.rangePickerOpen) {
                closeDeviceRangePicker(true);
              } else {
                openDeviceRangePicker();
              }
            },
          }),
    });
    triggerBtn.innerHTML = calSvg;
    triggerBtn.appendChild(el('span', { className: 'range-trigger-label', text: dict.rangeLabel }));

    if (customRange?.start && customRange?.end) {
      const days = diffDaysInclusive(customRange.start, customRange.end);
      triggerBtn.appendChild(
        el('span', {
          className: 'range-trigger-val',
          text: formatFullDateRange(customRange.start, customRange.end),
        })
      );
      triggerBtn.appendChild(el('span', { className: 'range-trigger-days', text: dict.rangeDaysTag(days) }));
    } else {
      triggerBtn.appendChild(
        el('span', { className: 'range-trigger-val is-placeholder', text: dict.rangePlaceholder })
      );
    }

    const chevWrap = document.createElement('span');
    chevWrap.innerHTML = chevronSvg;
    if (chevWrap.firstChild) triggerBtn.appendChild(chevWrap.firstChild);

    const row = el('div', { className: 'range-trigger-row' }, [triggerBtn]);

    if (customRange?.start && customRange?.end) {
      const clearBtn = el('button', {
        type: 'button',
        id: 'devices-range-clear',
        className: 'range-clear-btn',
        'aria-label': dict.rangeClearBtn,
        title: dict.rangeClearBtn,
        onClick: () => clearCustomDateRange({ closeAfter: false }),
      });
      clearBtn.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
      row.appendChild(clearBtn);
    }

    return row;
  }

  function renderDevices(data, opts) {
    const dict = t();
    const root = document.getElementById('devices-root');
    const isCustomRange =
      state.devicesPeriod === 'custom' &&
      Boolean(state.devicesCustomRange?.start && state.devicesCustomRange?.end);
    const activePeriod = isCustomRange
      ? 'custom'
      : PERIOD_KEYS.includes(state.devicesPeriod)
        ? state.devicesPeriod
        : '5h';
    state.devicesPeriod = activePeriod;

    rerenderPreservingFocus(
      root,
      () => {
        root.textContent = '';

        const conflicts = data.syncStatus?.conflictFiles || [];
        if (conflicts.length > 0) {
          root.appendChild(el('div', { className: 'notice', text: dict.conflictWarning(conflicts) }));
        }
        if (state.deviceActionError) {
          root.appendChild(el('div', { className: 'notice', text: state.deviceActionError }));
        }

        const devices = data.merged.devices || [];
        const allModels = data.merged.models || [];
        const mergedPeriods = getMergedPeriods(data.merged);

        const card = el('article', { className: 'card' });
        card.appendChild(
          makeCardHead(dict.devicesTitle, 'devices', [
            el('span', { className: 'tag', text: dict.deviceCountTag(data.merged.deviceCount) }),
          ])
        );

        if (!devices.length) {
          card.appendChild(el('p', { className: 'empty-note', text: dict.noData }));
          root.appendChild(card);
          return;
        }

        const customStart = isCustomRange ? state.devicesCustomRange.start : null;
        const customEnd = isCustomRange ? state.devicesCustomRange.end : null;
        const customAllDevicesBucket = isCustomRange
          ? finalizeUsageBucket(
              devices.reduce((acc, dev) => accumulateUsageBucket(acc, sumDailyBuckets(dev.byDate, customStart, customEnd)), emptyUsageBucket())
            )
          : null;
        const customModelStats = isCustomRange
          ? computeCustomRangeModelStats(devices, allModels, customStart, customEnd)
          : null;

        // Model filter on Devices page: only live-display models with >0 usage in the active period/range.
        const activePeriodModels = isCustomRange
          ? customModelStats.activeModels
          : allModels
              .map((m) => ({ model: m, bucket: getPeriodBucket(m, activePeriod, m) }))
              .filter((item) => Number(item.bucket.totalTokens || 0) > 0)
              .sort((a, b) => Number(b.bucket.totalTokens || 0) - Number(a.bucket.totalTokens || 0));

        const selectedModelItem =
          state.devicesModel !== 'all'
            ? activePeriodModels.find((item) => item.model.modelId === state.devicesModel) || null
            : null;
        if (!selectedModelItem) {
          state.devicesModel = 'all';
        }
        const selectedModel = selectedModelItem ? selectedModelItem.model : null;
        const scopePeriods = selectedModel
          ? getMergedPeriods({ periods: selectedModel.periods })
          : mergedPeriods;
        const activeScopeBucket = isCustomRange
          ? selectedModelItem
            ? selectedModelItem.bucket
            : customAllDevicesBucket
          : scopePeriods?.[activePeriod] || {};

        if (allModels.length) {
          const allScopeTokens = isCustomRange
            ? customAllDevicesBucket?.totalTokens || 0
            : mergedPeriods[activePeriod]?.totalTokens || 0;
          const allOptLabel = activePeriodModels.length
            ? `${dict.allModelsOption} (${activePeriodModels.length}) · ${fmtTokens(allScopeTokens)}`
            : `${dict.allModelsOption} · ${dict.noActiveModelsOption}`;
          const modelOptions = [
            { value: 'all', label: allOptLabel },
            ...activePeriodModels.map(({ model: m, bucket: mb }) => ({
              value: m.modelId,
              label: `${m.displayName || m.modelId} · ${fmtTokens(mb.totalTokens || 0)}`,
            })),
          ];
          card.appendChild(
            buildFilterSelectRow({
              id: 'devices-model-select',
              label: dict.filterModelLabel,
              options: modelOptions,
              value: state.devicesModel,
              onChange: (nextModel) => {
                state.devicesModel = nextModel;
                if (state.dashboard) renderDevices(state.dashboard, { fromUserAction: true });
              },
            })
          );
        }

        card.appendChild(
          buildPeriodSelector(scopePeriods, activePeriod, (nextPeriod) => {
            state.devicesPrevPeriod = nextPeriod;
            state.devicesPeriod = nextPeriod;
            if (state.dashboard) renderDevices(state.dashboard, { fromUserAction: true });
          })
        );
        card.appendChild(buildRangeTriggerRow(state.devicesCustomRange, isCustomRange));

        if (isCustomRange) {
          const days = diffDaysInclusive(customStart, customEnd);
          const metaItems = [
            el('span', {
              className: 'period-meta-desc',
              text: `${formatFullDateRange(customStart, customEnd)} (${dict.rangeDaysTag(days)})`,
            }),
            el('span', { text: fmtTokens(activeScopeBucket.totalTokens || 0) }),
            el('span', { text: `${Number(activeScopeBucket.generations || 0)} ${dict.gens}` }),
            el('span', { text: `${dict.cacheTok} ${fmtPct(activeScopeBucket.cacheHitRate || 0)}` }),
          ];
          card.appendChild(el('div', { className: 'period-meta-bar' }, metaItems));
          if (selectedModel && customModelStats?.hasPartialModelBreakdown) {
            card.appendChild(el('div', { className: 'notice', text: dict.rangePartialModelNote }));
          }
        } else {
          card.appendChild(buildPeriodMetaBar(scopePeriods, activePeriod));
        }

        const periodTotal = Math.max(0, Number(activeScopeBucket?.totalTokens || 0));
        const getDevScopeEntity = (dev) =>
          selectedModel ? dev.models?.[selectedModel.modelId] || null : dev;
        const getDevFallbackAll = (dev) =>
          selectedModel ? dev.models?.[selectedModel.modelId]?.periods?.all || null : dev.totals;
        const getDevActiveBucket = (dev) =>
          isCustomRange
            ? sumDeviceRangeBucket(dev, customStart, customEnd, selectedModel?.modelId || null)
            : getPeriodBucket(getDevScopeEntity(dev), activePeriod, getDevFallbackAll(dev));

        const sortedDevices = [...devices].sort((a, b) => {
          const aTok = Number(getDevActiveBucket(a).totalTokens || 0);
          const bTok = Number(getDevActiveBucket(b).totalTokens || 0);
          if (bTok !== aTok) return bTok - aTok;
          if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
          return Number(b.totals?.totalTokens || 0) - Number(a.totals?.totalTokens || 0);
        });

        const activeDevices = sortedDevices.filter((d) => !d.isArchived);
        const archivedDevices = sortedDevices.filter((d) => d.isArchived);

        if (archivedDevices.length > 0) {
          const headTag = card.querySelector('.card-head .tag');
          if (headTag) {
            headTag.textContent = dict.deviceCountSplitTag(activeDevices.length, archivedDevices.length);
          }
        }

        const now = Date.now();
        const buildDeviceRow = (dev) => {
          const isStale = !dev.isArchived && dev.updatedAt && now - dev.updatedAt > 24 * 3600 * 1000;
          const devEntity = getDevScopeEntity(dev);
          const fallbackAll = getDevFallbackAll(dev);
          const pBucket = getDevActiveBucket(dev);
          const pTokens = Number(pBucket.totalTokens || 0);
          const share =
            isCustomRange || selectedModel
              ? periodTotal > 0
                ? pTokens / periodTotal
                : 0
              : typeof pBucket.shareRatio === 'number'
                ? pBucket.shareRatio
                : periodTotal > 0
                  ? pTokens / periodTotal
                  : 0;
          const pct = pTokens > 0 ? Math.max(2, Math.min(100, Math.round(share * 100))) : 0;
          const devMeta = [dev.platform, fmtRelative(dev.updatedAt)].filter(Boolean).join(' · ');

          const subItems = [
            el('span', { text: `${dict.share} ${fmtPct(share)}` }),
            el('span', { text: `${dict.cacheTok} ${fmtPct(pBucket.cacheHitRate || 0)}` }),
            el('span', { text: `${Number(pBucket.generations || 0)} ${dict.gens}` }),
          ];
          if (!selectedModel && !isCustomRange) {
            subItems.push(el('span', { text: `${dev.conversationCount} ${dict.convs}` }));
          }
          const devUsd = isCustomRange
            ? selectedModel
              ? bucketCost(selectedModel, pBucket)
              : deviceRangeBucketCost(dev, pBucket, customStart, customEnd)
            : selectedModel
              ? bucketCost(devEntity, pBucket)
              : deviceBucketCost(dev, pBucket, activePeriod);
          if (devUsd > 0) {
            subItems.push(el('span', { text: `≈ ${fmtUsd(devUsd)}`, title: dict.costLabel }));
          }
          if (devMeta) subItems.push(el('span', { text: devMeta }));
          if (dev.isArchived && dev.archivedAt) {
            subItems.push(el('span', { text: `${dict.archivedAtLabel} ${fmtRelative(dev.archivedAt)}` }));
          }

          const busy = state.deviceActionPending === dev.deviceId;
          if (!dev.isCurrent) {
            const actions = el('span', { className: 'entity-actions' });
            if (!dev.isArchived) {
              actions.appendChild(
                el('button', {
                  type: 'button',
                  className: 'mini-btn',
                  text: dict.archiveDevice,
                  disabled: busy,
                  onClick: () => void runDeviceAction('/api/devices/archive', dev.deviceId),
                })
              );
            } else {
              actions.appendChild(
                el('button', {
                  type: 'button',
                  className: 'mini-btn',
                  text: dict.restoreDevice,
                  disabled: busy,
                  onClick: () => void runDeviceAction('/api/devices/unarchive', dev.deviceId),
                })
              );
              actions.appendChild(
                el('button', {
                  type: 'button',
                  className: 'mini-btn danger',
                  text: dict.deleteArchivedDevice,
                  disabled: busy,
                  onClick: async () => {
                    const ok = await openConfirmDialog({
                      title: dict.deleteArchivedDevice,
                      message: `${dev.deviceName} (${dev.deviceId})`,
                      confirmText: dict.confirmDeleteArchived || dict.deleteArchivedDevice,
                      cancelText: dict.dialogCancelBtn,
                      danger: true,
                    });
                    if (!ok) return;
                    const deleted = await runDeviceAction('/api/devices/delete-archived', dev.deviceId);
                    if (deleted) {
                      showSnackbar(`${dict.deleteArchivedDevice}: ${dev.deviceName}`, { tone: 'good' });
                    } else if (state.deviceActionError) {
                      showSnackbar(state.deviceActionError, { tone: 'err' });
                    }
                  },
                })
              );
            }
            subItems.push(actions);
          }

          const customChip = isCustomRange
            ? {
                label: formatShortDateRange(customStart, customEnd),
                title: formatFullDateRange(customStart, customEnd),
                tokens: pTokens,
              }
            : null;

          return el('div', { className: dev.isArchived ? 'entity-row is-archived' : 'entity-row' }, [
            el('div', { className: 'entity-top' }, [
              el('div', { className: 'entity-title' }, [
                el('span', { text: dev.deviceName, title: dev.deviceName }),
                dev.isCurrent ? el('span', { className: 'tag accent', text: dict.currentDevice }) : null,
                dev.isArchived ? el('span', { className: 'tag archived', text: dict.archivedBadge }) : null,
                isStale ? el('span', { className: 'tag', text: dict.staleBadge }) : null,
              ]),
              el('span', {
                className: 'entity-val',
                text: fmtTokens(pTokens),
                title: `${pTokens.toLocaleString()} tokens`,
              }),
            ]),
            el('div', { className: 'meter' }, [
              el('div', { className: 'meter-fill', style: { width: `${pct}%` } }),
            ]),
            el('div', { className: 'entity-sub' }, subItems),
            buildEntityPeriodsRow(devEntity, activePeriod, fallbackAll, customChip),
          ]);
        };

        if (activeDevices.length > 0) {
          const list = el('div', { className: 'bar-list' });
          for (const dev of activeDevices) {
            list.appendChild(buildDeviceRow(dev));
          }
          card.appendChild(list);
        } else {
          card.appendChild(el('p', { className: 'empty-note', text: dict.noActiveDevices }));
        }
        root.appendChild(card);

        if (archivedDevices.length > 0) {
          const archCard = el('article', { className: 'card' });
          archCard.appendChild(
            makeCardHead(dict.archivedDevicesTitle, 'archived', [
              el('div', { className: 'card-head-actions' }, [
                el('span', { className: 'tag archived', text: dict.deviceCountTag(archivedDevices.length) }),
                el('button', {
                  type: 'button',
                  className: 'mini-btn',
                  text: state.archivedCollapsed ? dict.expandArchived : dict.collapseArchived,
                  onClick: () => {
                    state.archivedCollapsed = !state.archivedCollapsed;
                    if (state.dashboard) renderDevices(state.dashboard, { fromUserAction: true });
                  },
                }),
              ]),
            ])
          );
          if (!state.archivedCollapsed) {
            const archList = el('div', { className: 'bar-list' });
            for (const dev of archivedDevices) {
              archList.appendChild(buildDeviceRow(dev));
            }
            archCard.appendChild(archList);
          }
          root.appendChild(archCard);
        }
      },
      opts
    );
  }

  function renderModels(data, opts) {
    const dict = t();
    const root = document.getElementById('models-root');
    const activePeriod = PERIOD_KEYS.includes(state.modelsPeriod) ? state.modelsPeriod : '5h';
    state.modelsPeriod = activePeriod;

    rerenderPreservingFocus(
      root,
      () => {
        root.textContent = '';

        const devices = data.merged.devices || [];
        const mergedPeriods = getMergedPeriods(data.merged);
        const allModels = data.merged.models || [];

        const selectedDevice =
          state.modelsDevice !== 'all'
            ? devices.find((d) => d.deviceId === state.modelsDevice) || null
            : null;
        if (!selectedDevice) {
          state.modelsDevice = 'all';
        }

        const scopePeriods = selectedDevice
          ? getMergedPeriods({ periods: selectedDevice.periods, totals: selectedDevice.totals })
          : mergedPeriods;
        const rawModels = selectedDevice
          ? Object.values(selectedDevice.models || {})
          : allModels;
        const periodTotal = Math.max(0, Number(scopePeriods?.[activePeriod]?.totalTokens || 0));

        const activeModels = rawModels
          .map((m) => ({ model: m, bucket: getPeriodBucket(m, activePeriod, m) }))
          .filter((item) => Number(item.bucket.totalTokens || 0) > 0)
          .sort((a, b) => Number(b.bucket.totalTokens || 0) - Number(a.bucket.totalTokens || 0));

        const card = el('article', { className: 'card' });
        card.appendChild(
          makeCardHead(dict.modelsTitle, 'models', [
            allModels.length ? el('span', { className: 'tag', text: dict.modelCountTag(activeModels.length) }) : null,
          ])
        );

        if (!allModels.length) {
          card.appendChild(el('p', { className: 'empty-note', text: dict.noData }));
          root.appendChild(card);
          return;
        }

        if (devices.length) {
          const sortedDevices = [...devices].sort((a, b) => {
            const aTok = Number(getPeriodBucket(a, activePeriod, a.totals).totalTokens || 0);
            const bTok = Number(getPeriodBucket(b, activePeriod, b.totals).totalTokens || 0);
            if (bTok !== aTok) return bTok - aTok;
            if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
            return Number(b.totals?.totalTokens || 0) - Number(a.totals?.totalTokens || 0);
          });
          const deviceOptions = [
            {
              value: 'all',
              label: `${dict.allDevicesOption} (${devices.length}) · ${fmtTokens(mergedPeriods[activePeriod]?.totalTokens || 0)}`,
            },
            ...sortedDevices.map((dev) => {
              const dTok = Number(getPeriodBucket(dev, activePeriod, dev.totals).totalTokens || 0);
              const suffix = dev.isCurrent
                ? ` (${dict.currentDevice})`
                : dev.isArchived
                  ? ` (${dict.archivedBadge})`
                  : '';
              const name = `${dev.deviceName}${suffix}`;
              return {
                value: dev.deviceId,
                label: `${name} · ${fmtTokens(dTok)}`,
              };
            }),
          ];
          card.appendChild(
            buildFilterSelectRow({
              id: 'models-device-select',
              label: dict.filterDeviceLabel,
              options: deviceOptions,
              value: state.modelsDevice,
              onChange: (nextDevice) => {
                state.modelsDevice = nextDevice;
                if (state.dashboard) renderModels(state.dashboard, { fromUserAction: true });
              },
            })
          );
        }

        card.appendChild(
          buildPeriodSelector(scopePeriods, activePeriod, (nextPeriod) => {
            state.modelsPeriod = nextPeriod;
            if (state.dashboard) renderModels(state.dashboard, { fromUserAction: true });
          })
        );
        card.appendChild(buildPeriodMetaBar(scopePeriods, activePeriod));

        if (!activeModels.length) {
          const desc = dict.periodDesc?.[activePeriod] || periodTabLabel(dict, activePeriod, false);
          const emptyMsg = selectedDevice
            ? dict.noScopePeriodData(selectedDevice.deviceName, desc)
            : dict.noPeriodData(desc);
          card.appendChild(el('p', { className: 'empty-note', text: emptyMsg }));
          root.appendChild(card);
          return;
        }

        const list = el('div', { className: 'bar-list' });
        for (const { model: m, bucket: pBucket } of activeModels) {
          const pTokens = Number(pBucket.totalTokens || 0);
          const share =
            typeof pBucket.shareRatio === 'number'
              ? pBucket.shareRatio
              : periodTotal > 0
                ? pTokens / periodTotal
                : 0;
          const pct = pTokens > 0 ? Math.max(2, Math.min(100, Math.round(share * 100))) : 0;

          list.appendChild(
            el('div', { className: 'entity-row' }, [
              el('div', { className: 'entity-top' }, [
                el('span', { className: 'entity-title' }, [
                  // inner span: text-overflow needs a block, and the row is a flex
                  // container once the name is wrapped in an element of its own
                  el('span', { text: m.displayName || m.modelId, title: m.displayName || m.modelId }),
                ]),
                el('span', {
                  className: 'entity-val',
                  text: fmtTokens(pTokens),
                  title: `${pTokens.toLocaleString()} tokens`,
                }),
              ]),
              el('div', { className: 'meter' }, [
                el('div', { className: 'meter-fill', style: { width: `${pct}%` } }),
              ]),
              el('div', { className: 'entity-sub' }, [
                el('span', { text: `${dict.inTok} ${fmtTokens(pBucket.inputTokens || 0)}` }),
                el('span', {
                  text: `${dict.cacheTok} ${fmtTokens(pBucket.cacheReadTokens || 0)} (${fmtPct(pBucket.cacheHitRate || 0)})`,
                }),
                el('span', { text: `${dict.outTok} ${fmtTokens(pBucket.outputTokens || 0)}` }),
                el('span', { text: `${Number(pBucket.generations || 0)} ${dict.gens} · ${fmtPct(share)}` }),
                (() => {
                  const mUsd = bucketCost(m, pBucket);
                  return mUsd > 0 ? el('span', { text: `≈ ${fmtUsd(mUsd)}`, title: dict.costLabel }) : null;
                })(),
              ]),
              buildEntityPeriodsRow(m, activePeriod, m),
            ])
          );
        }
        card.appendChild(list);
        root.appendChild(card);
      },
      opts
    );
  }

  async function loadRemoteSettings(deviceId, { forceReset = false } = {}) {
    if (!deviceId) return;
    try {
      const res = await requestJson(`/api/remote/settings?deviceId=${encodeURIComponent(deviceId)}`, {
        method: 'GET',
      });
      if (res?.ok) {
        state.remoteSettingsData = res;
        state.remoteSettingsDeviceId = deviceId;
        if (state.dashboard) {
          renderRemoteSettingsPane(state.dashboard, forceReset);
        }
      }
    } catch {
      // Ignore transient remote read errors; keep UI responsive
    }
  }

  function renderRemoteSettingsPane(data, forceReset) {
    const dict = t();
    const remoteDev = data.activeRemoteDevice || null;
    const remoteStatus = data.remoteMirrorStatus || null;
    const statusBadge = document.getElementById('remote-page-status');
    const devIdTag = document.getElementById('remote-page-device-id');
    const unmirroredBox = document.getElementById('remote-unmirrored-box');
    const remoteForm = document.getElementById('remote-settings-form');
    const collectorBox = document.getElementById('remote-collector-box');
    const diag = document.getElementById('remote-settings-diag');

    if (statusBadge) {
      statusBadge.className = remoteDev ? 'tag accent' : 'tag';
      statusBadge.textContent = remoteDev ? dict.remoteConnectedBadge : dict.remoteUnmirroredBadge;
    }
    if (devIdTag) {
      devIdTag.textContent = remoteDev?.deviceId || remoteStatus?.hostAlias || remoteStatus?.remoteName || '--';
    }

    if (!remoteDev) {
      if (unmirroredBox) {
        unmirroredBox.hidden = !remoteStatus?.isRemote;
        if (remoteStatus?.isRemote) {
          unmirroredBox.textContent = dict.remoteStatusDesc(remoteStatus);
        }
      }
      if (remoteForm) remoteForm.hidden = true;
      if (collectorBox) collectorBox.hidden = true;
    } else {
      if (unmirroredBox) unmirroredBox.hidden = true;
      if (remoteForm) remoteForm.hidden = false;

      const remoteCfg =
        state.remoteSettingsDeviceId === remoteDev.deviceId ? state.remoteSettingsData : null;
      const rSettings = remoteCfg?.settings || {};

      const passInput = document.getElementById('input-remote-dav-pass');
      const passHint = document.getElementById('remote-dav-pass-hint');
      const clearPassBtn = document.getElementById('btn-remote-clear-davpass');
      const hasSavedPass = Boolean(rSettings.webdav?.hasPassword) && !state.remoteClearPassword;
      if (passInput) passInput.placeholder = hasSavedPass ? dict.passPlaceholderSaved : dict.passPlaceholderNew;
      if (clearPassBtn) clearPassBtn.hidden = !hasSavedPass;
      if (passHint) {
        if (state.remoteClearPassword) {
          passHint.hidden = false;
          passHint.textContent = dict.passClearedMsg;
        } else if (hasSavedPass) {
          passHint.hidden = false;
          passHint.textContent = dict.passSavedHint;
        } else {
          passHint.hidden = true;
        }
      }

      const activeInRemoteForm =
        document.activeElement && remoteForm?.contains(document.activeElement);
      if ((!state.remoteSettingsDirty && !activeInRemoteForm) || forceReset) {
        applyRemoteSyncModeUi(
          rSettings.syncMode || (rSettings.syncDir ? 'folder' : 'local-only')
        );
        const setVal = (id, v) => {
          const n = document.getElementById(id);
          if (n) n.value = v;
        };
        setVal('input-remote-syncdir', rSettings.syncDir || '');
        setVal('input-remote-dav-url', rSettings.webdav?.url || '');
        setVal('input-remote-dav-path', rSettings.webdav?.remotePath || '/agy-sync-dashboard');
        setVal('input-remote-dav-user', rSettings.webdav?.username || '');
        setVal('input-remote-dav-pass', '');
        setVal('input-remote-devicename', rSettings.deviceName || remoteDev.deviceName || '');
        setVal(
          'input-remote-interval',
          String(Math.max(3, Math.round(Number(rSettings.syncIntervalMs || 600000) / 1000)))
        );
      }

      if (collectorBox) {
        collectorBox.hidden = false;
        const badge = document.getElementById('remote-collector-badge');
        const hint = document.getElementById('remote-collector-hint');
        const cmdInput = document.getElementById('input-remote-collector-cmd');
        const hasTimer = Boolean(remoteCfg?.hasSystemdTimer);
        if (badge) {
          badge.className = hasTimer ? 'tag accent' : 'tag';
          badge.textContent = hasTimer ? dict.remoteCollectorInstalled : dict.remoteCollectorMissing;
        }
        if (hint) {
          hint.textContent = hasTimer ? dict.remoteCollectorHintInstalled : dict.remoteCollectorHintMissing;
        }
        if (cmdInput) {
          const safeName = (rSettings.deviceName || remoteDev.deviceName || remoteDev.hostname || 'remote').replace(/"/g, '');
          const mode = state.selectedRemoteSyncMode || 'webdav';
          cmdInput.value = `./scripts/install-remote-collector.sh --device-name "${safeName}" --sync-mode ${mode === 'local-only' ? 'webdav' : mode}`;
        }
      }
    }

    if (diag) {
      diag.textContent = '';
      if (remoteDev) {
        const metaLine = [
          remoteDev.deviceId,
          remoteDev.platform ? `${remoteDev.platform}${remoteDev.arch ? `/${remoteDev.arch}` : ''}` : '',
          `${remoteDev.conversationCount || 0} ${dict.convs}`,
          remoteDev.totalTokens > 0 ? fmtTokens(remoteDev.totalTokens) : '',
        ]
          .filter(Boolean)
          .join(' · ');
        diag.appendChild(el('div', { text: `${dict.diagRemoteDevice}: ${remoteDev.deviceName} (${metaLine})` }));
        if (remoteDev.remoteHome) {
          diag.appendChild(el('div', { text: `${dict.diagRemoteHome}: ${remoteDev.remoteHome}/.gemini/antigravity` }));
        }
        if (state.remoteSettingsDeviceId === remoteDev.deviceId && state.remoteSettingsData?.configPath) {
          diag.appendChild(el('div', { text: `${dict.diagRemoteConfig}: ${state.remoteSettingsData.configPath}` }));
        }
        if (remoteDev.syncedAt) {
          diag.appendChild(el('div', { text: `${dict.diagRemoteSync}: ${fmtRelative(remoteDev.syncedAt)}` }));
        }
      } else if (remoteStatus?.isRemote) {
        const host = remoteStatus.hostAlias || remoteStatus.remoteName || 'SSH';
        const detail = remoteStatus.remoteHome
          ? `${remoteStatus.reason || 'inactive'} (${remoteStatus.remoteHome})`
          : remoteStatus.error || remoteStatus.reason || 'inactive';
        diag.appendChild(el('div', { text: `${dict.diagRemoteStatus}: ${host} · ${detail}` }));
      }
    }
  }

  function classifyDraftWebDavTransport(rawUrl) {
    const raw = String(rawUrl || '').trim();
    if (!raw) return { kind: 'unconfigured', secure: false, warning: false };
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return { kind: 'invalid', secure: false, warning: true };
    }
    if (parsed.protocol === 'https:') return { kind: 'https', secure: true, warning: false };
    if (parsed.protocol !== 'http:') return { kind: 'invalid', secure: false, warning: true };
    const host = parsed.hostname.toLowerCase();
    const bareHost = host.replace(/^\[|\]$/g, '');
    if (bareHost === 'localhost' || bareHost === '127.0.0.1' || bareHost === '::1') {
      return { kind: 'loopback', secure: false, warning: false };
    }
    if (bareHost.endsWith('.ts.net') || bareHost.startsWith('fd7a:115c:a1e0:')) {
      return { kind: 'tailscale', secure: false, warning: false };
    }
    const ipv4 = bareHost.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
    if (ipv4) {
      const second = Number(ipv4[2]);
      if (Number(ipv4[1]) === 100 && second >= 64 && second <= 127) {
        return { kind: 'tailscale', secure: false, warning: false };
      }
    }
    return { kind: 'http', secure: false, warning: true };
  }

  function updateWebDavSecurityHint(security, encryption) {
    const hint = document.getElementById('dav-security-hint');
    if (!hint) return;
    const dict = t();
    const kind = security?.kind || 'unconfigured';
    let text = dict.securityUnconfigured;
    let cls = 'field-hint';
    if (kind === 'https') {
      text = dict.securityHttps;
      cls += ' ok';
    } else if (kind === 'loopback') {
      text = dict.securityLoopback;
      cls += ' ok';
    } else if (kind === 'tailscale') {
      text = dict.securityTailscale;
      cls += ' ok';
    } else if (kind === 'invalid') {
      text = dict.securityInvalid;
      cls += ' danger';
    } else if (kind !== 'unconfigured') {
      text = dict.securityHttp;
      cls += ' warn';
    }
    text += encryption === 'off' ? ` · ${dict.encryptionOff}` : ` · ${dict.encryptionOn}`;
    hint.className = cls;
    hint.textContent = text;
    hint.hidden = false;
  }

  function renderSettings(data, forceReset) {
    const dict = t();
    const settings = data.settings || {};
    const remoteDev = data.activeRemoteDevice || null;
    const remoteStatus = data.remoteMirrorStatus || null;
    const hasRemoteContext = Boolean(remoteDev || remoteStatus?.isRemote);

    const scopeBar = document.getElementById('settings-scope-bar');
    const remoteDot = document.getElementById('scope-remote-dot');
    const remoteScopeLbl = document.getElementById('scope-remote-label');
    const localScopeLbl = document.getElementById('scope-local-label');
    if (scopeBar) {
      scopeBar.hidden = !hasRemoteContext;
      if (hasRemoteContext) {
        const rName = remoteDev?.deviceName || remoteStatus?.hostAlias || remoteStatus?.remoteName || 'SSH';
        const lName = settings.deviceName || data.device?.deviceName || data.device?.deviceId || dict.settingsLocalTag;
        if (remoteScopeLbl) remoteScopeLbl.textContent = `${dict.settingsRemoteTag}: ${rName}`;
        if (localScopeLbl) localScopeLbl.textContent = `${dict.settingsLocalTag}: ${lName}`;
        if (remoteDot) {
          remoteDot.className = `scope-dot ${remoteDev ? 'ok' : 'warn'}`;
        }
      }
    }

    if (!hasRemoteContext) {
      applySettingsScope('local');
    } else if (state.settingsScope === 'auto') {
      applySettingsScope('remote');
    } else {
      applySettingsScope(state.settingsScope);
    }

    if (remoteDev?.deviceId && state.remoteSettingsDeviceId !== remoteDev.deviceId) {
      void loadRemoteSettings(remoteDev.deviceId, { forceReset: true });
    }
    renderRemoteSettingsPane(data, forceReset);

    const localDevIdEl = document.getElementById('settings-device-id');
    if (localDevIdEl) {
      localDevIdEl.textContent = data.device?.deviceId || '--';
    }

    const verEl = document.getElementById('settings-version');
    if (verEl) {
      if (data.appVersion) {
        verEl.hidden = false;
        verEl.textContent = `v${data.appVersion}`;
      } else {
        verEl.hidden = true;
      }
    }

    const syncDirInput = document.getElementById('input-syncdir');
    const davUrlInput = document.getElementById('input-dav-url');
    const davPathInput = document.getElementById('input-dav-path');
    const davUserInput = document.getElementById('input-dav-user');
    const davPassInput = document.getElementById('input-dav-pass');
    const davPassHint = document.getElementById('dav-pass-hint');
    const clearPassBtn = document.getElementById('btn-clear-davpass');
    const devNameInput = document.getElementById('input-devicename');
    const intervalInput = document.getElementById('input-interval');
    const langSelect = document.getElementById('input-lang');
    const autoUpdateChk = document.getElementById('chk-auto-update-check');
    if (autoUpdateChk && !autoUpdateChk.disabled) {
      autoUpdateChk.checked = settings.checkUpdatesOnStartup !== false;
    }

    const hasSavedPass = Boolean(settings.webdav?.hasPassword) && !state.clearPassword;
    davPassInput.placeholder = hasSavedPass ? dict.passPlaceholderSaved : dict.passPlaceholderNew;
    clearPassBtn.hidden = !hasSavedPass;
    if (state.clearPassword) {
      davPassHint.hidden = false;
      davPassHint.textContent = dict.passClearedMsg;
    } else if (hasSavedPass) {
      davPassHint.hidden = false;
      davPassHint.textContent = dict.passSavedHint;
    } else {
      davPassHint.hidden = true;
    }

    const encryptionChk = document.getElementById('chk-dav-encryption');
    if (encryptionChk && (!state.settingsDirty || forceReset)) {
      encryptionChk.checked = settings.webdav?.encryption !== 'off';
    }
    updateWebDavSecurityHint(
      settings.security,
      encryptionChk && !encryptionChk.checked ? 'off' : 'auto'
    );

    const activeInSettingsForm =
      document.activeElement &&
      document.getElementById('settings-form')?.contains(document.activeElement);

    if ((!state.settingsDirty && !activeInSettingsForm) || forceReset) {
      applySyncModeUi(settings.syncMode || (settings.syncDir ? 'folder' : 'local-only'));
      syncDirInput.value = settings.syncDir || '';
      davUrlInput.value = settings.webdav?.url || '';
      davPathInput.value = settings.webdav?.remotePath || '/agy-sync-dashboard';
      davUserInput.value = settings.webdav?.username || '';
      davPassInput.value = '';
      devNameInput.value = settings.deviceName || '';
      intervalInput.value = String(Math.max(3, Math.round(Number(settings.syncIntervalMs || 30000) / 1000)));
      langSelect.value = settings.language || state.lang;
    }

    const diag = document.getElementById('settings-diag');
    diag.textContent = '';
    if (data.syncStatus?.syncDir) {
      diag.appendChild(el('div', { text: `${dict.diagSyncDir}: ${data.syncStatus.syncDir}` }));
    }
    if (data.syncStatus?.remoteDirUrl) {
      diag.appendChild(el('div', { text: `${dict.diagRemoteDir}: ${data.syncStatus.remoteDirUrl}` }));
    }
    if (data.syncStatus?.snapshotPath) {
      diag.appendChild(el('div', { text: `${dict.diagSnapshot}: ${data.syncStatus.snapshotPath}` }));
    }
    if (data.syncStatus?.error) {
      diag.appendChild(el('div', { text: `${dict.diagSyncError}: ${data.syncStatus.error}` }));
    }
    if (data.syncStatus?.transport?.kind) {
      const kind = data.syncStatus.transport.kind;
      const label =
        kind === 'https'
          ? dict.securityHttps
          : kind === 'loopback'
            ? dict.securityLoopback
            : kind === 'tailscale'
              ? dict.securityTailscale
              : kind === 'http'
                ? dict.securityHttp
                : kind === 'invalid'
                  ? dict.securityInvalid
                  : dict.securityUnconfigured;
      diag.appendChild(el('div', { text: `${dict.diagSecurity}: ${label}` }));
    }
    if (data.syncStatus?.encryption) {
      diag.appendChild(
        el('div', {
          text: `${dict.diagEncryption}: ${
            data.syncStatus.encryption === 'off' ? dict.encryptionOff : dict.encryptionOn
          }`,
        })
      );
    }
    if (data.syncStatus?.credentialStore?.kind) {
      const store = data.syncStatus.credentialStore;
      diag.appendChild(
        el('div', {
          text: `${dict.diagCredential}: ${store.label || store.kind}${store.secure ? '' : ` (${store.warning || ''})`}`,
        })
      );
      if (data.syncStatus?.credentialError) {
        diag.appendChild(
          el('div', {
            text: `${dict.credentialUnreadable}: ${data.syncStatus.credentialError}`,
          })
        );
      }
    }
    if (data.syncStatus?.traffic) {
      const t = data.syncStatus.traffic;
      diag.appendChild(
        el('div', {
          text: `${dict.diagTraffic}: ↑ ${fmtBytes(t.bytesOut)} · ↓ ${fmtBytes(t.bytesIn)} (${t.uploadCount || 0}/${t.downloadCount || 0})`,
        })
      );
    }
    if (data.syncStatus?.deviceConflict) {
      diag.appendChild(
        el('div', {
          text: `${dict.diagConflict}: ${data.syncStatus.deviceConflict.remoteInstanceId || '?'}`,
        })
      );
    }
    if (data.syncStatus?.invalidPeers?.length) {
      diag.appendChild(
        el('div', {
          text: `${dict.diagInvalidPeers}: ${data.syncStatus.invalidPeers.length}`,
        })
      );
    }
    diag.appendChild(el('div', { text: `${dict.diagLastSync}: ${fmtRelative(data.syncStatus?.lastSyncAt)}` }));
    if (data.appVersion || data.nodeVersion) {
      const verParts = [];
      if (data.appVersion) verParts.push(`v${data.appVersion}`);
      if (data.nodeVersion) verParts.push(`Node ${data.nodeVersion}`);
      diag.appendChild(el('div', { text: `${dict.diagVersion}: ${verParts.join(' · ')}` }));
    }
  }

  function scheduleFullRefreshTimer() {
    if (state.fullRefreshTimer) {
      clearInterval(state.fullRefreshTimer);
    }
    const intervalMs = Math.max(3000, Number(state.refreshIntervalMs || 30000));
    state.fullRefreshTimer = setInterval(() => {
      if (document.hidden) return;
      void loadDashboard({ force: false }).catch(() => {});
    }, intervalMs);
  }

  function contextSignature(sessionContext) {
    const list =
      Array.isArray(sessionContext?.activeConversations) && sessionContext.activeConversations.length
        ? sessionContext.activeConversations
        : sessionContext?.current?.conversationId
          ? [sessionContext.current]
          : [];
    if (!list.length) return '';
    return list
      .map(
        (c) =>
          `${c.conversationId}|${c.usedTokens || 0}|${c.maxContextTokens || 0}|${c.contextBreakdown?.rawTotalTokens || c.contextBreakdown?.totalTokens || 0}|${c.isRunning ? 1 : 0}`
      )
      .join(';');
  }

  async function runDeviceAction(endpoint, deviceId) {
    if (!deviceId || state.deviceActionPending) return false;
    state.deviceActionPending = deviceId;
    state.deviceActionError = '';
    if (state.dashboard) renderDevices(state.dashboard, { fromUserAction: true });
    try {
      const res = await requestJson(endpoint, {
        method: 'POST',
        body: JSON.stringify({ deviceId }),
      });
      if (res?.dashboard) {
        renderAll(res.dashboard);
      } else {
        await loadDashboard(true);
      }
      return true;
    } catch (err) {
      state.deviceActionError = err?.message || String(err);
      return false;
    } finally {
      state.deviceActionPending = '';
      if (state.dashboard) renderDevices(state.dashboard, { fromUserAction: true });
    }
  }

  function renderAll(data, opts) {
    state.dashboard = data;
    state.lastDashboardFetchAt = Date.now();
    if (typeof data?.revision === 'number') {
      state.lastRevision = data.revision;
    }
    state.lastContextSig = contextSignature(data?.sessionContext);
    const nextInterval = Math.max(3000, Number(data?.settings?.syncIntervalMs || 30000));
    if (nextInterval !== state.refreshIntervalMs || !state.fullRefreshTimer) {
      state.refreshIntervalMs = nextInterval;
      scheduleFullRefreshTimer();
    }
    syncHostTheme(data?.hostTheme);
    if ((!state.settingsDirty || opts?.forceSettingsReset) && data?.settings?.language && I18N[data.settings.language]) {
      state.lang = data.settings.language;
    }
    applyStaticLabels();
    renderTopStatus(data);
    renderOverview(data);
    renderDevices(data);
    renderModels(data);
    renderSettings(data, Boolean(opts?.forceSettingsReset));
  }

  async function loadDashboard(opts) {
    if (state.inFlightLoad && !opts?.force) {
      return state.inFlightLoad;
    }
    const q = new URLSearchParams();
    if (opts?.force) q.set('force', '1');
    const suffix = q.toString() ? `?${q.toString()}` : '';
    const pending = requestJson(`/api/dashboard${suffix}`, { method: 'GET' })
      .then((data) => {
        renderAll(data);
        if (!state.pricingRequested) {
          state.pricingRequested = true;
          void loadPricingTable();
        }
        return data;
      })
      .finally(() => {
        if (state.inFlightLoad === pending) {
          state.inFlightLoad = null;
        }
      });
    state.inFlightLoad = pending;
    return pending;
  }

  async function loadSessionContext(opts) {
    if (!state.dashboard || !state.sessionContextEndpointSupported) {
      return loadDashboard(opts);
    }
    if (state.inFlightContextLoad && !opts?.force) {
      return state.inFlightContextLoad;
    }
    const q = new URLSearchParams();
    if (opts?.force) q.set('force', '1');
    const suffix = q.toString() ? `?${q.toString()}` : '';
    const pending = apiFetch(`/api/session-context${suffix}`, { method: 'GET' })
      .then(async (res) => {
        if (res.status === 404) {
          state.sessionContextEndpointSupported = false;
          return loadDashboard(opts);
        }
        if (!res.ok) {
          return loadDashboard(opts);
        }
        const payload = await res.json();
        if (payload?.sessionContext && state.dashboard) {
          state.dashboard = {
            ...state.dashboard,
            sessionContext: payload.sessionContext,
          };
          state.lastContextSig = contextSignature(payload.sessionContext);
          renderOverview(state.dashboard);
        }
        if (typeof payload?.revision === 'number' && payload.revision !== state.lastRevision) {
          void loadDashboard().catch(() => {});
        }
        return payload;
      })
      .catch(() => loadDashboard(opts))
      .finally(() => {
        if (state.inFlightContextLoad === pending) {
          state.inFlightContextLoad = null;
        }
      });
    state.inFlightContextLoad = pending;
    return pending;
  }

  async function triggerSync() {
    if (state.syncing) return;
    const btn = document.getElementById('btn-sync');
    state.syncing = true;
    btn.disabled = true;
    document.documentElement.classList.add('agy-syncing');
    applyStaticLabels();
    try {
      const data = await requestJson('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      renderAll(data);
      showSnackbar(t().badgeSynced(data?.merged?.deviceCount || 1), { tone: 'good' });
    } catch (err) {
      showSnackbar(err?.message || t().badgeSyncErr, { tone: 'err' });
    } finally {
      state.syncing = false;
      btn.disabled = false;
      document.documentElement.classList.remove('agy-syncing');
      applyStaticLabels();
    }
  }

  function readDraftSettingsPayload() {
    const passVal = document.getElementById('input-dav-pass').value;
    return {
      syncMode: state.selectedSyncMode,
      syncDir: document.getElementById('input-syncdir').value.trim(),
      webdav: {
        url: document.getElementById('input-dav-url').value.trim(),
        remotePath: document.getElementById('input-dav-path').value.trim() || '/agy-sync-dashboard',
        username: document.getElementById('input-dav-user').value.trim(),
        ...(passVal ? { password: passVal } : {}),
        ...(state.clearPassword && !passVal ? { clearPassword: true } : {}),
        encryption: document.getElementById('chk-dav-encryption')?.checked === false ? 'off' : 'auto',
      },
      deviceName: document.getElementById('input-devicename').value.trim(),
      syncIntervalMs:
        Math.min(86400, Math.max(3, Math.round(Number(document.getElementById('input-interval').value) || 30))) * 1000,
      language: document.getElementById('input-lang').value,
    };
  }

  function readDraftRemoteSettingsPayload() {
    const passVal = document.getElementById('input-remote-dav-pass')?.value || '';
    const deviceId = state.dashboard?.activeRemoteDevice?.deviceId || state.remoteSettingsDeviceId || '';
    return {
      deviceId,
      syncMode: state.selectedRemoteSyncMode,
      syncDir: (document.getElementById('input-remote-syncdir')?.value || '').trim(),
      webdav: {
        url: (document.getElementById('input-remote-dav-url')?.value || '').trim(),
        remotePath: (document.getElementById('input-remote-dav-path')?.value || '').trim() || '/agy-sync-dashboard',
        username: (document.getElementById('input-remote-dav-user')?.value || '').trim(),
        ...(passVal ? { password: passVal } : {}),
        ...(state.remoteClearPassword && !passVal ? { clearPassword: true } : {}),
      },
      deviceName: (document.getElementById('input-remote-devicename')?.value || '').trim(),
      syncIntervalMs:
        Math.min(
          86400,
          Math.max(3, Math.round(Number(document.getElementById('input-remote-interval')?.value) || 600))
        ) * 1000,
    };
  }

  function showTestBoxIn(boxId, ok, message) {
    const box = document.getElementById(boxId);
    if (!box) return;
    box.hidden = false;
    box.className = `test-box ${ok ? 'ok' : 'err'}`;
    box.textContent = message;
  }

  function showTestBox(ok, message) {
    showTestBoxIn('test-result-box', ok, message);
  }

  function showRemoteTestBox(ok, message) {
    showTestBoxIn('remote-test-result-box', ok, message);
  }

  function safeExternalUrl(url) {
    return typeof url === 'string' && /^https:\/\//i.test(url) ? url : '';
  }

  function renderUpdateBox() {
    const dict = t();
    const u = state.updateState;
    const hasAvail = u?.kind === 'checked' && Boolean(u.info?.hasUpdate);
    const pill = document.getElementById('btn-update-pill');
    if (pill) {
      pill.hidden = !hasAvail;
      if (hasAvail) pill.textContent = dict.updateBadgeText(u.info.latestVersion);
    }
    const settingsTab = document.getElementById('tab-settings');
    if (settingsTab) {
      settingsTab.classList.toggle('has-update', hasAvail);
    }

    const box = document.getElementById('update-status-box');
    if (!box) return;
    if (!u) {
      box.hidden = true;
      box.textContent = '';
      return;
    }

    box.hidden = false;
    box.textContent = '';

    if (u.kind === 'error') {
      box.className = 'test-box update-box err';
      box.appendChild(el('div', { text: u.message }));
      return;
    }

    if (u.kind === 'applied') {
      box.className = 'test-box update-box ok';
      const msg = u.canReloadWindow
        ? dict.updateAppliedVscode(u.version)
        : dict.updateAppliedSidecar(u.version);
      box.appendChild(el('div', { text: msg }));
      if (u.canReloadWindow) {
        const actions = el('div', { class: 'update-actions' });
        const reloadBtn = el('button', { type: 'button', class: 'primary-btn', text: dict.reloadWindowBtn });
        reloadBtn.addEventListener('click', () => {
          void requestJson('/api/update/reload', { method: 'POST', body: '{}' }).catch(() => {});
        });
        actions.appendChild(reloadBtn);
        box.appendChild(actions);
      }
      return;
    }

    const info = u.info;
    if (!info.hasUpdate) {
      box.className = 'test-box update-box ok';
      box.appendChild(el('div', { text: dict.updateUpToDate(info.currentVersion || info.latestVersion) }));
      const href = safeExternalUrl(info.releaseUrl);
      if (href) {
        const actions = el('div', { class: 'update-actions' });
        actions.appendChild(
          el('a', {
            class: 'chip-btn update-link',
            href,
            target: '_blank',
            rel: 'noopener noreferrer',
            text: dict.releaseNotesLink,
          })
        );
        box.appendChild(actions);
      }
      return;
    }

    box.className = 'test-box update-box';
    box.appendChild(el('div', { text: dict.updateAvailable(info.latestVersion, info.currentVersion) }));
    if (info.notes) {
      box.appendChild(el('div', { class: 'update-notes', text: info.notes }));
    }
    if (info.isDevRepo) {
      box.appendChild(el('div', { class: 'field-hint', text: dict.updateDevRepoHint }));
    }

    const actions = el('div', { class: 'update-actions' });
    if (info.canSelfUpdate) {
      const applyBtn = el('button', {
        type: 'button',
        class: 'primary-btn',
        id: 'btn-apply-update',
        text: state.updating ? dict.updatingBtn : dict.applyUpdateBtn,
      });
      applyBtn.disabled = state.updating;
      applyBtn.addEventListener('click', () => {
        void runApplyUpdate();
      });
      actions.appendChild(applyBtn);
    }
    const href = safeExternalUrl(info.releaseUrl);
    if (href) {
      actions.appendChild(
        el('a', {
          class: 'chip-btn update-link',
          href,
          target: '_blank',
          rel: 'noopener noreferrer',
          text: dict.releaseNotesLink,
        })
      );
    }
    if (actions.childNodes.length > 0) {
      box.appendChild(actions);
    }
  }

  async function runCheckUpdates({ silent = false } = {}) {
    const checkUpdateBtn = document.getElementById('btn-check-update');
    if (!silent && checkUpdateBtn) {
      checkUpdateBtn.disabled = true;
      checkUpdateBtn.textContent = t().checkingUpdateBtn;
    }
    try {
      const info = await requestJson('/api/update/check', { method: 'GET' });
      if (!silent || info?.hasUpdate) {
        state.updateState = { kind: 'checked', info };
      }
    } catch (err) {
      if (!silent) {
        state.updateState = {
          kind: 'error',
          message: t().updateCheckFail(err?.message || 'Error'),
        };
      }
    } finally {
      if (!silent && checkUpdateBtn) {
        checkUpdateBtn.disabled = false;
        checkUpdateBtn.textContent = t().checkUpdateBtn;
      }
      renderUpdateBox();
    }
  }

  async function runApplyUpdate() {
    if (state.updating) return;
    state.updating = true;
    renderUpdateBox();
    try {
      const res = await requestJson('/api/update/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (res?.updated) {
        state.updateState = {
          kind: 'applied',
          version: res.version,
          canReloadWindow: Boolean(res.canReloadWindow),
        };
      } else if (res?.openedExternal) {
        state.updateState = {
          kind: 'error',
          message: t().updateApplyFail(res.error || 'Opened release page'),
        };
      } else {
        state.updateState = {
          kind: 'checked',
          info: {
            hasUpdate: false,
            currentVersion: res?.currentVersion || res?.version || '',
            latestVersion: res?.version || '',
            releaseUrl: res?.releaseUrl || '',
          },
        };
      }
    } catch (err) {
      state.updateState = {
        kind: 'error',
        message: t().updateApplyFail(err?.message || 'Error'),
      };
    } finally {
      state.updating = false;
      renderUpdateBox();
    }
  }

  function setupActions() {
    document.getElementById('btn-sync').addEventListener('click', () => {
      void triggerSync();
    });

    const settingsForm = document.getElementById('settings-form');
    settingsForm.addEventListener('input', () => {
      state.settingsDirty = true;
    });
    settingsForm.addEventListener('change', () => {
      state.settingsDirty = true;
    });

    document.getElementById('input-lang').addEventListener('change', (e) => {
      const nextLang = e.target.value;
      if (I18N[nextLang]) {
        state.lang = nextLang;
        applyStaticLabels();
        if (state.dashboard) {
          renderTopStatus(state.dashboard);
          renderOverview(state.dashboard);
          renderDevices(state.dashboard);
          renderModels(state.dashboard);
          renderSettings(state.dashboard, false);
        }
      }
    });

    document.querySelectorAll('#sync-mode-group .mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.settingsDirty = true;
        document.getElementById('test-result-box').hidden = true;
        applySyncModeUi(btn.dataset.mode);
      });
    });

    document.querySelectorAll('[data-dav-url]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.settingsDirty = true;
        const urlEl = document.getElementById('input-dav-url');
        urlEl.value = btn.dataset.davUrl || '';
        const pathEl = document.getElementById('input-dav-path');
        if (!pathEl.value.trim()) pathEl.value = '/agy-sync-dashboard';
        updateWebDavSecurityHint(
          classifyDraftWebDavTransport(urlEl.value),
          document.getElementById('chk-dav-encryption')?.checked === false ? 'off' : 'auto'
        );
        urlEl.focus();
      });
    });

    const davUrlInputEl = document.getElementById('input-dav-url');
    if (davUrlInputEl) {
      davUrlInputEl.addEventListener('input', () => {
        updateWebDavSecurityHint(
          classifyDraftWebDavTransport(davUrlInputEl.value),
          document.getElementById('chk-dav-encryption')?.checked === false ? 'off' : 'auto'
        );
      });
    }
    const encryptionChkEl = document.getElementById('chk-dav-encryption');
    if (encryptionChkEl) {
      encryptionChkEl.addEventListener('change', () => {
        state.settingsDirty = true;
        updateWebDavSecurityHint(
          classifyDraftWebDavTransport(davUrlInputEl?.value || ''),
          encryptionChkEl.checked ? 'auto' : 'off'
        );
      });
    }

    document.getElementById('btn-clear-davpass').addEventListener('click', () => {
      state.settingsDirty = true;
      state.clearPassword = true;
      const passEl = document.getElementById('input-dav-pass');
      passEl.value = '';
      if (state.dashboard) renderSettings(state.dashboard, false);
    });

    document.getElementById('btn-pick-folder').addEventListener('click', async () => {
      const btn = document.getElementById('btn-pick-folder');
      btn.disabled = true;
      btn.textContent = t().pickingBtn;
      try {
        const res = await requestJson('/api/settings/pick-folder', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            initialDir: document.getElementById('input-syncdir').value.trim(),
            language: state.lang,
          }),
        });
        if (!res?.cancelled && res?.path) {
          document.getElementById('input-syncdir').value = res.path;
          state.settingsDirty = true;
        } else if (
          res?.unsupported ||
          (res?.error && /zenity|kdialog|no native folder picker|folder dialog unavailable/i.test(res.error))
        ) {
          showTestBox(false, t().folderPickerUnsupported);
          document.getElementById('input-syncdir')?.focus();
        } else if (res?.error) {
          showTestBox(false, res.error);
        }
      } catch (err) {
        showTestBox(false, err?.message || 'Error');
      } finally {
        btn.disabled = false;
        btn.textContent = t().pickFolderBtn;
      }
    });

    const runTest = async (target, btnEl, defaultText) => {
      btnEl.disabled = true;
      btnEl.textContent = t().testingBtn;
      try {
        const res = await requestJson('/api/settings/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...readDraftSettingsPayload(), target }),
        });
        if (target === 'folder') {
          if (res?.folder?.ok) {
            showTestBox(true, t().testFolderOk(res.folder.deviceFiles || []));
          } else {
            showTestBox(false, t().testFail(res?.folder?.error || 'Unknown error'));
          }
        } else {
          if (res?.webdav?.ok) {
            showTestBox(
              true,
              t().testWebdavOk(res.webdav.latencyMs || 0, res.webdav.deviceFiles || [], res.webdav.remoteDirUrl || '')
            );
          } else {
            showTestBox(false, t().testFail(res?.webdav?.error || 'Unknown error'));
          }
        }
      } catch (err) {
        showTestBox(false, t().testFail(err?.message || 'Error'));
      } finally {
        btnEl.disabled = false;
        btnEl.textContent = defaultText;
      }
    };

    document.getElementById('btn-test-folder').addEventListener('click', (e) => {
      void runTest('folder', e.currentTarget, t().testFolderBtn);
    });
    document.getElementById('btn-test-webdav').addEventListener('click', (e) => {
      void runTest('webdav', e.currentTarget, t().testWebdavBtn);
    });

    const checkUpdateBtn = document.getElementById('btn-check-update');
    if (checkUpdateBtn) {
      checkUpdateBtn.addEventListener('click', () => {
        void runCheckUpdates({ silent: false });
      });
    }

    const autoUpdateChk = document.getElementById('chk-auto-update-check');
    if (autoUpdateChk) {
      autoUpdateChk.addEventListener('change', async () => {
        const nextVal = Boolean(autoUpdateChk.checked);
        autoUpdateChk.disabled = true;
        try {
          const res = await requestJson('/api/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ checkUpdatesOnStartup: nextVal }),
          });
          if (state.dashboard?.settings) {
            state.dashboard.settings.checkUpdatesOnStartup =
              res?.settings?.checkUpdatesOnStartup ?? nextVal;
          }
          if (nextVal && !state.startupUpdateChecked) {
            state.startupUpdateChecked = true;
            void runCheckUpdates({ silent: true });
          }
        } catch {
          autoUpdateChk.checked = !nextVal;
        } finally {
          autoUpdateChk.disabled = false;
        }
      });
    }

    const updatePill = document.getElementById('btn-update-pill');
    if (updatePill) {
      updatePill.addEventListener('click', () => {
        document.getElementById('tab-settings')?.click();
        document.getElementById('update-section')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }

    settingsForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const saveBtn = document.getElementById('btn-save-settings');
      const feedback = document.getElementById('settings-feedback');
      const payload = readDraftSettingsPayload();
      saveBtn.disabled = true;
      saveBtn.textContent = t().savingBtn;
      feedback.textContent = '';

      try {
        const res = await requestJson('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        state.settingsDirty = false;
        state.clearPassword = false;
        if (res?.dashboard) {
          renderAll(res.dashboard, { forceSettingsReset: true });
        } else {
          await loadDashboard({ force: true });
        }
        feedback.textContent = t().savedMsg;
        showSnackbar(t().savedMsg, { tone: 'good' });
        setTimeout(() => {
          feedback.textContent = '';
        }, 3000);
      } catch (err) {
        const msg = err?.message || 'Error';
        feedback.textContent = msg;
        showSnackbar(msg, { tone: 'err' });
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = t().saveBtn;
      }
    });

    document.getElementById('scope-btn-remote')?.addEventListener('click', () => {
      applySettingsScope('remote');
    });
    document.getElementById('scope-btn-local')?.addEventListener('click', () => {
      applySettingsScope('local');
    });

    const remoteForm = document.getElementById('remote-settings-form');
    if (remoteForm) {
      remoteForm.addEventListener('input', () => {
        state.remoteSettingsDirty = true;
      });
      remoteForm.addEventListener('change', () => {
        state.remoteSettingsDirty = true;
      });

      document.querySelectorAll('#remote-sync-mode-group .mode-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.remoteSettingsDirty = true;
          const tBox = document.getElementById('remote-test-result-box');
          if (tBox) tBox.hidden = true;
          applyRemoteSyncModeUi(btn.dataset.mode);
          if (state.dashboard) renderRemoteSettingsPane(state.dashboard, false);
        });
      });

      document.querySelectorAll('[data-remote-dav-url]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.remoteSettingsDirty = true;
          const urlEl = document.getElementById('input-remote-dav-url');
          if (urlEl) {
            urlEl.value = btn.dataset.remoteDavUrl || '';
            const pathEl = document.getElementById('input-remote-dav-path');
            if (pathEl && !pathEl.value.trim()) pathEl.value = '/agy-sync-dashboard';
            urlEl.focus();
          }
        });
      });

      document.getElementById('btn-remote-clear-davpass')?.addEventListener('click', () => {
        state.remoteSettingsDirty = true;
        state.remoteClearPassword = true;
        const passEl = document.getElementById('input-remote-dav-pass');
        if (passEl) passEl.value = '';
        if (state.dashboard) renderRemoteSettingsPane(state.dashboard, false);
      });

      document.getElementById('btn-remote-pick-folder')?.addEventListener('click', async () => {
        const btn = document.getElementById('btn-remote-pick-folder');
        btn.disabled = true;
        btn.textContent = t().pickingBtn;
        try {
          const res = await requestJson('/api/remote/settings/pick-folder', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              deviceId: state.dashboard?.activeRemoteDevice?.deviceId || state.remoteSettingsDeviceId || '',
              initialDir: (document.getElementById('input-remote-syncdir')?.value || '').trim(),
            }),
          });
          if (!res?.cancelled && res?.path) {
            const input = document.getElementById('input-remote-syncdir');
            if (input) input.value = res.path;
            state.remoteSettingsDirty = true;
          }
        } catch (err) {
          showRemoteTestBox(false, err?.message || 'Error');
        } finally {
          btn.disabled = false;
          btn.textContent = t().pickFolderBtn;
        }
      });

      const runRemoteTest = async (target, btnEl, defaultText) => {
        btnEl.disabled = true;
        btnEl.textContent = t().testingBtn;
        try {
          const res = await requestJson('/api/remote/settings/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...readDraftRemoteSettingsPayload(), target }),
          });
          if (target === 'folder') {
            if (res?.folder?.ok) {
              showRemoteTestBox(true, t().testFolderOk(res.folder.deviceFiles || []));
            } else {
              showRemoteTestBox(false, t().testFail(res?.folder?.error || 'Unknown error'));
            }
          } else {
            if (res?.webdav?.ok) {
              showRemoteTestBox(
                true,
                t().testWebdavOk(
                  res.webdav.latencyMs || 0,
                  res.webdav.deviceFiles || [],
                  res.webdav.remoteDirUrl || ''
                )
              );
            } else {
              showRemoteTestBox(false, t().testFail(res?.webdav?.error || 'Unknown error'));
            }
          }
        } catch (err) {
          showRemoteTestBox(false, t().testFail(err?.message || 'Error'));
        } finally {
          btnEl.disabled = false;
          btnEl.textContent = defaultText;
        }
      };

      document.getElementById('btn-remote-test-folder')?.addEventListener('click', (e) => {
        void runRemoteTest('folder', e.currentTarget, t().testFolderBtn);
      });
      document.getElementById('btn-remote-test-webdav')?.addEventListener('click', (e) => {
        void runRemoteTest('webdav', e.currentTarget, t().testWebdavBtn);
      });

      remoteForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const saveBtn = document.getElementById('btn-save-remote-settings');
        const feedback = document.getElementById('remote-settings-feedback');
        const payload = readDraftRemoteSettingsPayload();
        saveBtn.disabled = true;
        saveBtn.textContent = t().savingBtn;
        feedback.textContent = '';

        try {
          const res = await requestJson('/api/remote/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          state.remoteSettingsDirty = false;
          state.remoteClearPassword = false;
          if (res?.ok) {
            state.remoteSettingsData = res;
            state.remoteSettingsDeviceId = res.deviceId || payload.deviceId;
          }
          await loadDashboard({ force: true });
          if (state.dashboard) renderRemoteSettingsPane(state.dashboard, true);
          feedback.textContent = t().remoteSavedMsg;
          showSnackbar(t().remoteSavedMsg, { tone: 'good' });
          setTimeout(() => {
            feedback.textContent = '';
          }, 3000);
        } catch (err) {
          const msg = err?.message || 'Error';
          feedback.textContent = msg;
          showSnackbar(msg, { tone: 'err' });
        } finally {
          saveBtn.disabled = false;
          saveBtn.textContent = t().remoteSaveBtn;
        }
      });
    }

    document.getElementById('btn-copy-remote-cmd')?.addEventListener('click', async () => {
      const cmd = document.getElementById('input-remote-collector-cmd')?.value || '';
      const btn = document.getElementById('btn-copy-remote-cmd');
      if (!cmd || !btn) return;
      try {
        await navigator.clipboard?.writeText(cmd);
        btn.textContent = t().copiedCmdBtn;
        showSnackbar(t().copiedCmdBtn, { tone: 'good' });
        setTimeout(() => {
          btn.textContent = t().copyCmdBtn;
        }, 2000);
      } catch {
        document.getElementById('input-remote-collector-cmd')?.select();
      }
    });
  }

  function startAutoRefresh() {
    scheduleFullRefreshTimer();
    let inFlightVersionCheck = false;

    const checkForUpdates = async () => {
      if (document.hidden || state.syncing || inFlightVersionCheck) return;
      if (!state.versionEndpointSupported) {
        if (!state.inFlightLoad && Date.now() - state.lastDashboardFetchAt >= 5000) {
          await loadDashboard().catch(() => {});
        }
        return;
      }
      inFlightVersionCheck = true;
      try {
        const res = await apiFetch('/api/version', { method: 'GET' });
        if (res.status === 404) {
          state.versionEndpointSupported = false;
          return;
        }
        if (!res.ok) return;
        const ver = await res.json();
        const revChanged = typeof ver?.revision === 'number' && ver.revision !== state.lastRevision;
        const verSessions =
          Array.isArray(ver?.activeSessions) && ver.activeSessions.length
            ? ver.activeSessions
            : ver?.activeConvId
              ? [
                  {
                    conversationId: ver.activeConvId,
                    usedTokens: ver.activeUsedTokens || 0,
                    maxContextTokens: ver.activeMaxContextTokens || 0,
                    isRunning: Boolean(ver.activeIsRunning),
                  },
                ]
              : [];
        const hasBreakdownField = verSessions.some((c) => Object.prototype.hasOwnProperty.call(c, 'breakdownTokens'));
        const verCtxSig = verSessions
          .map((c) =>
            hasBreakdownField
              ? `${c.conversationId}|${c.usedTokens || 0}|${c.maxContextTokens || 0}|${c.breakdownTokens || 0}|${c.isRunning ? 1 : 0}`
              : `${c.conversationId}|${c.usedTokens || 0}|${c.maxContextTokens || 0}|${c.isRunning ? 1 : 0}`
          )
          .join(';');
        const compareLastSig = hasBreakdownField
          ? state.lastContextSig
          : state.lastContextSig
              .split(';')
              .filter(Boolean)
              .map((part) => {
                const segs = part.split('|');
                return segs.length === 5 ? `${segs[0]}|${segs[1]}|${segs[2]}|${segs[4]}` : part;
              })
              .join(';');
        const ctxChanged = Boolean(verCtxSig && verCtxSig !== compareLastSig);
        hasActiveRunning = Boolean(ver?.runningCount > 0 || ver?.activeIsRunning);
        if (revChanged) {
          if (!state.inFlightLoad) {
            await loadDashboard().catch(() => {});
          }
        } else if (ctxChanged) {
          await loadSessionContext().catch(() => {});
        }
      } catch {
        // Ignore transient network errors during sidecar reload
      } finally {
        inFlightVersionCheck = false;
      }
    };

    let hasActiveRunning = false;
    const scheduleVersionPoll = () => {
      const delayMs = hasActiveRunning ? 1000 : 3000;
      setTimeout(async () => {
        await checkForUpdates();
        scheduleVersionPoll();
      }, delayMs);
    };
    scheduleVersionPoll();

    setInterval(() => {
      if (document.hidden || !state.dashboard || state.inFlightLoad) return;
      renderAll(state.dashboard);
    }, 60000);

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        if (state.dashboard) void loadSessionContext({ force: true }).catch(() => {});
        void loadDashboard({ force: true }).catch(() => {});
      }
    });

    window.addEventListener('focus', () => {
      if (state.dashboard) void loadSessionContext({ force: true }).catch(() => {});
      if (Date.now() - state.lastDashboardFetchAt > 2500) {
        void loadDashboard().catch(() => {});
      }
    });
  }

  watchHostTheme();
  setupThemeMenu();
  setupDeviceRangePopover();
  setupTopbarScroll();
  setupPasswordToggles();
  setupTabs();
  setupActions();
  startAutoRefresh();
  void loadDashboard()
    .then((data) => {
      if (!state.startupUpdateChecked && data?.settings?.checkUpdatesOnStartup !== false) {
        state.startupUpdateChecked = true;
        void runCheckUpdates({ silent: true });
      }
    })
    .catch((err) => {
    const root = document.getElementById('overview-root');
    root.textContent = '';
    root.appendChild(
      el('article', { className: 'card' }, [
        el('p', { className: 'empty-note', text: err?.message || t().loadFailed }),
      ])
    );
  });
})();
