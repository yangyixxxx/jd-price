<!-- newmax-app:app-f4170032-ece1-4533-bebd-15c7857b19fb:start -->
# 京东查价工作台

[built by newmax](https://newmax.ai)

通过八爪鱼按 SKU 查询京东划线价和店铺类型，导入 Excel，保留查询记录并另存结果。

## 功能 / Features

- 依据本轮RPA京东查价V3附件优化，移除截图；保留独立窗口及既有品牌和数据。
- 适配11\.23爬价测试\.xlsx：RZ码映射为业务编码，优先选择含商品链接的工作表；不从无链接页猜测SKU。
- 任务创建时按全量、分批或原始行号范围设置更新计划和应用内提醒频率。
- 读取xlsx/xls，按原始行预检与映射，保留无效和重复SKU业务行。
- 新任务使用八爪鱼京东划线价 tools\.jd\.item\_origin\_price，通过宿主逐项授权，不自动重试或回退。
- 现价原值按匹配SKU独立展示导出，保留旧V3历史；不据现价推断划线价或自营。
- 持久保存任务与费用证据，结果另存，不覆盖源文件；明确批量与准确性缺口。

## 源码 / Source

- [浏览应用源码 / Browse source](newmax-apps/app-f4170032-ece1-4533-bebd-15c7857b19fb/)
- [应用原始文档 / App documentation](newmax-apps/app-f4170032-ece1-4533-bebd-15c7857b19fb/README.md)
- 版本 / Version: 0\.0\.1
- NewMax runtime: ^1\.0\.0
- 权限 / Permissions: data\.kv, files\.appData, connectors\.managed
- [本次发布 / Release](https://github.com/yangyixxxx/jd-price/releases/tag/app-a787699d-3387-4f2b-9897-ce139bbdc7e6)

## 安装 / Install

1. 安装并打开 / Install and open [NewMax](https://newmax.ai).
2. 本地应用 → 激活应用。 / Local apps → Activate app.
3. 粘贴下方完整口令，等待下载校验。 / Paste the full code below and wait for verification.
4. 检查来源与权限后，点击「信任并安装」。 / Review the publisher and permissions, then choose Trust and install.

```text
NEWMAX-APP:1:yangyixxxx/jd-price/app-a787699d-3387-4f2b-9897-ce139bbdc7e6:1f48e72b69e0db9c544c64de28fb798a64c1a68f156580905c54f13e55e03a1c
```

无需 GitHub 登录；安装后需手动打开应用。口令对应此版本，旧口令不会自动升级。
No GitHub sign-in is required. Open the app manually after installation. Each code installs a fixed snapshot.

## 使用说明 / Notes

这是依赖 NewMax 的应用源码，不是独立系统安装程序。个人数据、账号密钥与开发对话不随包分发；外部服务、连接器和依赖可能需要自行配置。
This app requires NewMax. Personal data, credentials and development chats are not included. External services, connectors and dependencies may need separate setup.

许可证请查看源码中的 LICENSE 或原始文档；此发布流程不会自动添加或修改许可。
See the source LICENSE or original documentation for licensing. Publishing does not assign or change a license.
<!-- newmax-app:app-f4170032-ece1-4533-bebd-15c7857b19fb:end -->

# jd-price
Public NewMax app shares
