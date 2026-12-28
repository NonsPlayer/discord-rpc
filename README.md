# Discord RPC

在 Discord 个人资料上显示 NonsPlayer 当前正在播放的歌曲、歌手、专辑封面和进度。插件只连接本机 Discord Desktop RPC，不需要 Discord 登录凭据或 Bot Token。

## 功能

- 通过 `discord-ipc-*` 在 Windows、macOS 和 Linux 上连接本机 Discord Desktop
- 显示即听状态：歌名、歌手、专辑封面临时预览、播放进度与剩余时间
- 暂停、缓冲或停止时按配置清除状态
- 曲目或播放状态变化时更新；相同状态每 15 秒保活；每条更新间隔至少 4 秒
- 未启动 Discord 时每 30 秒重试，Discord 重启后可自动恢复
- 不发起任何 HTTP 请求，不读取账号、Cookie 或本地文件

## 安装

1. 在 NonsPlayer 的「设置 → 插件」中安装 `discord-rpc-1.0.0.zip` 并启用。
2. 保持 Discord Desktop 与 NonsPlayer 同时运行。

插件固定使用 NonsPlayer 的 Discord Application ID `1586978960212893749`，不提供修改入口。用户不需要创建 Discord 应用。

## 配置

- **暂停时仍显示**：默认关闭；开启后显示「已暂停」「缓冲中」等状态，但不显示进度

## 行为与限制

- 需要桌面版 NonsPlayer 与插件 API `3.2.0` 或更高版本；移动端不提供插件功能。
- Discord 必须运行在同一台电脑上；网页版 Discord 不支持本机 RPC。
- 只有音乐来源提供可公开访问的 HTTPS 封面时才会显示封面；HTTP、本机地址和带凭据的 URL 会被忽略。
- Nons 的公开播放信息不包含通用歌曲网页地址，因此当前版本不提供 Discord 按钮。
- Discord 对状态更新有限流，快速切歌时最多延迟数秒显示最终曲目。
- 停用插件、退出 NonsPlayer 或退出 Discord 后，本地连接关闭，Discord 状态随之清除。

## 权限与隐私

插件申请以下最小权限：

- `player:read`：读取当前播放曲目、播放状态与进度
- `ipc:connect`：连接清单中列出的 Discord 本机通道
- `config`：读取暂停显示开关
- `ui`：宿主加载任意插件前端入口 `ui.mjs` 所要求的基础权限；本插件不贡献页面、导航或可见界面

插件不申请网络、文件、账号或子进程权限，也不包含 WASM 后端。

## 开发与构建

开发依赖使用 npm 远程包 `@nonsplayer/plugin-sdk@3.2.0`，构建与 Manifest 校验均使用该包提供的 `nons-plugin` CLI。

```powershell
pnpm install
pnpm test
pnpm build
```

构建后生成：

- `dist/`：直接安装目录
- `discord-rpc-1.0.0.zip`：NonsPlayer 可安装压缩包

## 许可证

GPL-3.0-only，详见 `LICENSE`。
