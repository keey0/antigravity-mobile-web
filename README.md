# Antigravity Mobile Web (Android Termux)

<p align="center">
  <strong>专为 Android Termux 打造的 Antigravity CLI 移动端 PWA 工作台</strong><br>
  Mobile-first PWA Web Workbench for Antigravity CLI (<code>agy acp</code>) on Android Termux
</p>

<p align="center">
  <img alt="Platform" src="https://img.shields.io/badge/Platform-Android%20Termux-3DDC84?logo=android&logoColor=white">
  <img alt="Node" src="https://img.shields.io/badge/Node.js-%3E%3D22.5-339933?logo=nodedotjs&logoColor=white">
  <img alt="Dependencies" src="https://img.shields.io/badge/Dependencies-1%20(ws)-blue">
  <img alt="License" src="https://img.shields.io/badge/License-MIT-yellow">
</p>

> 非官方第三方移动端 Web UI，面向在 Android Termux 本地运行 `agy`（Antigravity CLI）的开发者。零前端构建步骤，仅依赖 1 个 npm 包（`ws`），手机浏览器即开即用。

---

## 视觉主题展示 · Curated Art Themes

内置 **4 套高定艺术主题**（材质、光场、圆角与默认强调色全链路联动）+ **6 套经典工程底座** + **8 款双模式强调色**：

| 莫兰迪哑光 · Morandi Matte | 北欧冷冽极简 · Nordic Minimal | 苹果液态玻璃 · Liquid Glass | 装饰艺术 · Art Deco |
| :---: | :---: | :---: | :---: |
| ![Morandi](screenshots/theme-morandi.png) | ![Nordic](screenshots/theme-nordic.png) | ![Liquid Glass](screenshots/theme-liquid-glass.png) | ![Art Deco](screenshots/theme-art-deco.png) |

---

## 核心特性 · Features

- **手机端原生手势与 PWA 体验**：支持 Chrome 添加到主屏幕独立运行、安全区适配、侧滑历史抽屉与分层设置面板。
- **ACP 本地桥与会话接管**：通过本地 Node.js 桥直连 `agy acp`（stdio NDJSON），支持流式输出、工具调用折叠、多会话历史检索、消息队列与上下文状态追踪。
- **文档与产物工作台侧栏**：实时读取会话产物（Artifacts）、项目文件与 Git Diff，支持 Markdown 渲染、图片预览与外部应用唤起。
- **Android Termux 深度适配**：内置 `termux-wake-lock` 防休眠、任务完成 `termux-notification` 系统推送通知，以及一键启停脚本。
- **极简轻量架构**：原生 ES Modules + CSS Design Tokens，无打包器、无重型框架，仅依赖 `ws` 一个外部 npm 包。

---

## 快速开始 · Quick Start (Android Termux)

### 前置条件
1. 在 Android 手机安装 [Termux](https://f-droid.org/packages/com.termux/)（推荐 F-Droid 版；如需系统通知请同时安装 `Termux:API`）。
2. Termux 中已安装：
   - **Node.js >= 22.5**（使用内置 `node:sqlite` 读取本地会话索引）
   - **Antigravity CLI**（`agy --version` 可正常运行并完成登录）

```bash
# 1. 克隆仓库并安装唯一依赖 ws
git clone https://github.com/keey0/antigravity-mobile-web.git
cd antigravity-mobile-web
npm install

# 2. 启动移动端工作台（默认监听 http://127.0.0.1:8080/）
./scripts/antigravity-mobile start
```

随后在手机 Chrome 打开 `http://127.0.0.1:8080/`，点击浏览器菜单中的 **「添加到主屏幕」** 即可作为本地独立 App 使用。

### 常用控制命令

```bash
./scripts/antigravity-mobile start     # 后台启动并尝试自动打开浏览器
./scripts/antigravity-mobile restart   # 重启本地 ACP 桥接服务
./scripts/antigravity-mobile status    # 查看服务健康状态
./scripts/antigravity-mobile stop      # 停止后台服务
npm start                              # 前台调试运行（查看实时日志）
```

---

## 环境变量配置 · Environment Variables

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `AGY_ACP_WEB_PORT` | `8080` | HTTP 静态页 + `/api/*` + `/acp` WebSocket 端口 |
| `AGY_ACP_WS_PORT` | `3000` | 独立 ACP WebSocket 兼容端口 |
| `AGY_ACP_DEFAULT_CWD` | `$HOME` | 新建对话时的默认工作区目录 |
| `AGY_WORKSPACES` | 空 | 额外快捷工作区路径，多个路径用 `:` 分隔 |
| `AGY_ACP_BIN` | 自动探测 `agy` | 自定义 `agy` 可执行文件路径 |
| `AGY_ACP_SKIP_PERMISSIONS` | `1` | 设为 `0` 时关闭 `--dangerously-skip-permissions` |
| `AGY_ACP_NO_OPEN` | `0` | 设为 `1` 时启动后不自动唤起浏览器 |

---

## 安全说明 · Security

- 桥接服务**默认仅绑定本机回环地址 `127.0.0.1`**，不向局域网或公网暴露。
- 本地凭据仅保留在用户设备的 `~/.gemini/antigravity-cli/` 中，本仓库不包含任何账号信息或令牌；文件浏览接口默认屏蔽 `.env`、私钥与凭据文件。
- 建议不要将本地端口直接暴露至不可信网络。

---

## 致谢与声明 · Credits & Disclaimer

- 本项目为社区开源的**非官方第三方前端**，与 Google / Antigravity 官方无隶属关系；相关商标与名称归原权利人所有。
- 模型与厂商矢量图标致谢开源图标项目 [LobeHub Icons](https://github.com/lobehub/lobe-hub)。

## License

[MIT](./LICENSE)
