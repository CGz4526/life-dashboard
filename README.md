# Aura Sanctuary · 个人生活总控台 (`home.gtworkout.top`)

将 **健身记录 (`gtworkout.top`)**、**随手记 (`money.gtworkout.top`)** 与 **念记 Todo (`todo.gtworkout.top`)** 三路自建服务汇聚于一屏的 **2.5D 半透明液态玻璃仪表盘**。

## 核心特性
- **零侵入只读聚合**：
  - 健身 PostgreSQL：强制会话级 `SET default_transaction_read_only = on;`，默认绑定主账号 `cangyue（香布布）`，支持顶栏一键切换 `wky0610（笨一二）`。
  - 随手记 & 念记：按文件 `mtimeMs` 增量只读缓存 `store.json`，零改动原系统代码。
- **全程零 npm 依赖 + 双机无缝协同**：
  - 无 `node_modules`、无需构建打包、不依赖任何海外 CDN；
  - 当在本地开发电脑运行且不存在服务器数据库时，`DATA_MODE=auto` 自动回退至高仿真 Mock 数据集，随时预览调试前端效果。
- **React Bits 2.5D 液态玻璃美学 (`reactbits.js`)**：
  - `Aurora` WebGL 极光着色器背景 + 浅色模式 `DotGrid` 动态点阵
  - `BlurText` 聚焦标题、`ShinyText` 微光徽章、`GradientText` 渐变数字、`CountUp` 等宽滚动计数
  - `GlassSurface` 液态磨砂层、`MagicBento` 边缘追光网格、`SpotlightCard` 领域聚光卡、`TiltedCard` + `GlareHover` 2.5D 倾斜直达磁贴、`StarBorder` 星轨流光卡、`AnimatedList` 交错列表、`Dock` 悬浮放大坞、`PillNav` 滑动胶囊与 `ClickSpark` 点击火花。
- **原生 PWA WebPush & AI 自动复盘**：
  - 纯 Node 内置 `crypto` 实现 RFC 8291/8188 浏览器/主屏幕 App 原生系统通知，无需接入任何第三方推送；
  - 每周日 `21:00` / 每月 1 日 `09:00` 自动汇总三域指标生成周报/月报（支持智谱 BigModel / OpenAI 兼容接口 + 本地结构化复盘双引擎）。

---

## 双机协同开发指南

### 在另一台新电脑首次拉取
```bash
git clone https://github.com/CGz4526/life-dashboard.git
cd life-dashboard
cp .env.example .env
# 本地调试可将 APP_PASSWORD 留空，直接启动（自动使用内置高仿真 Mock 数据）：
node server.js
# 浏览器打开 http://127.0.0.1:3003
```

### 两台电脑日常交替开发流程
1. **每次开工前先拉取最新代码**：
   ```bash
   git pull --rebase origin main
   ```
2. **修改代码并本地验证后推送**：
   ```bash
   git status
   git add -A
   git commit -m "feat: 描述你的修改"
   git push origin main
   ```
3. **同步到百度云服务器生效**：
   ```bash
   ssh root@<你的服务器IP> "cd /var/www/life-dashboard && git pull && systemctl restart life-dashboard"
   ```

## 目录结构
```text
life-dashboard/
├── server.js              # 零依赖 HTTP 服务、鉴权、AI 复盘与定时调度
├── adapters.js            # 三路只读数据适配器、Mock 引擎与 365 天生活脉搏聚合
├── webpush.js             # 原生 RFC 8291/8188 VAPID WebPush 加密推送
├── index.html             # PWA 应用壳与 2.5D Bento 语义结构
├── styles.css             # Obsidian Liquid Glass / Alabaster Frosted 双主题设计系统
├── reactbits.js           # 自包含 React Bits WebGL/Canvas/物理动效组件库
├── app.js                 # 状态管理、三元同心极光环、SVG 图表、抽屉与推送交互
├── sw.js                  # PWA 离线缓存与原生 WebPush 系统通知弹窗处理
├── manifest.webmanifest   # iOS / 桌面 Standalone PWA 清单
├── icons/                 # 方案 B「极光同心圆环」2.5D 半透明全尺寸图标集
└── deploy/                # systemd、Nginx 配置与部署手册
```
