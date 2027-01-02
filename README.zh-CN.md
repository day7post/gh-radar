# gh-radar

[English](./README.md)

**终端里的 GitHub 通知分级处理台、跨仓库 Issue/PR 雷达与高赞解决方案挖掘器。**

零运行时依赖 · ETag（`304 Not Modified`）缓存 · 并发分页请求 · 可独立运行（`gh-radar`）或作为 `gh` CLI 扩展（`gh radar`）。

## 解决的三个 GitHub 长期痛点

1. **终端通知分级过滤（[`cli/cli#659`](https://github.com/cli/cli/issues/659)）**：`gh-radar inbox` 按紧急程度自动评分（安全告警 > Review 请求 > @提及 > CI 动态），支持过滤机器人（`--exclude-bots`）与安全的批量已读/退订（`--dry-run`）。
2. **跨仓库与组织级 Issue/PR 雷达（[`cli/cli#5317`](https://github.com/cli/cli/issues/5317)）**：`gh-radar scan` 并发扫描你的所有仓库或整个组织（`--org`），快速发现长期滞留 PR 与高赞 Issue。
3. **长评论串高赞方案挖掘（[`isaacs/github#908`](https://github.com/isaacs/github/issues/908)）**：`gh-radar mine` 并行拉取全部评论并按加权赞同度（`+1` / `❤️` / `🚀` / `🎉` 扣减 `-1`）、维护者身份与代码块方案排名。

## 开发与测试

```bash
npm ci
npm run lint
npm test
npm run bench
```

## 开源协议

[MIT](LICENSE)

## Cache and privacy / 缓存与隐私

缓存按凭证隔离，但包含 API 正文，可能包含私有仓库内容。敏感会话使用 `--no-cache`，使用 `gh-radar cache --clear` 清理旧缓存。不要分享缓存目录。
