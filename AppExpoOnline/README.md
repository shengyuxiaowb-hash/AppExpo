# AppExpo Online

AppExpo 的在线展示版：无后端、无数据库，用纯 JS Worker 实现 App Store 各区 Games 页「游戏推荐展位」的展示与定时采集。

## 结构

- `worker.js` —— XD Sites Worker 入口（页面 + API + 采集逻辑）
- `games.js` —— 白名单游戏清单（与本地 AppExpo Excel 白名单一致，58 个游戏）
- `config.json` / `games.json` —— 生成 `games.js` 与国家配置的源数据
- `dev/server.mjs` —— 本地 Node 预览服务器（仅开发用，部署不需要）

## 功能

- 展示 18 个国家/地区的 Games 页精选展位（顶部轮播 + 活动），含封面大图、App 图标、标题、副标题
- 支持按游戏名 / App ID 搜索，命中白名单的游戏会标记「白名单」徽章
- 定时采集：Worker 端每个国家 1 小时 TTL 缓存；页面开着时每 10 分钟自动刷新当前区域
- `强制刷新本区` 按钮立即绕过缓存重新采集

## API

- `GET /` 页面
- `GET /api/placements?country=CN` 当前展位数据（带 TTL 缓存；`&force=1` 强制刷新）
- `GET /api/refresh-all` 强制刷新全部 18 区（串行，较慢）
- `GET /api/status` 缓存状态
- `GET /api/games` 白名单游戏

## 本地预览

```bash
node dev/server.mjs        # http://localhost:8787
```

## 发布

通过 XD Sites 插件以 worker-only 方式部署（入口 `worker.js`）。
