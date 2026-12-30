<p align="center">
  <img src="assets/memo-icon.svg" width="80" alt="">
</p>
<h1 align="center">Memo for Windows</h1>

<p align="center"><strong>你的笔记，保存在自己的电脑上。</strong></p>
<p align="center">Windows 10 / 11 x64 · 无需注册 · 离线写作与搜索 · 桌面便利贴</p>

<p align="center">
  <a href="https://github.com/now-hot/memo/releases/latest"><strong>下载 Windows 版</strong></a> ·
  <a href="#安装与升级">安装与升级</a> ·
  <a href="#数据与隐私">数据与隐私</a> ·
  <a href="docs/releases/v0.1.0.md">v0.1.0 更新说明</a> ·
  <a href="CHANGELOG.md">更新日志</a> ·
  <a href="https://github.com/now-hot/memo/issues">反馈问题</a>
</p>

![Memo 三栏工作区：左侧按文件夹和标签整理，中间查看笔记列表，右侧编辑《城市漫步 · 选题会》的路线、清单与现场笔记。](docs/images/workspace.png)

## 一篇笔记，两种用法

<img align="right" src="docs/images/sticky.png" width="278" alt="桌面便利贴中打开同一篇选题会笔记，显示三项待办和完成进度">

在主窗口写会议记录，把接下来要做的事列成清单。点击工具栏的 **钉到桌面便利贴**，就能在看资料时勾掉待办。回到主窗口，进度也跟着更新。

- **随手记**：按 `Ctrl + Alt + N` 呼出速记窗口，无需切换当前应用。快捷键可在设置中修改。
- **放在手边**：点击屏幕边缘的把手展开便利贴，按 `Esc` 收起。需要一直对照时，点图钉保持置顶。
- **切换清单**：点击便利贴标题搜索并切换笔记，每篇都能单独选纸张颜色。

便利贴和主窗口编辑的是**同一台电脑上的同一篇笔记**，不需要复制，也不涉及跨设备云同步。加锁笔记和加密文件夹内的笔记不会显示在桌面上。

<br clear="right">

## 安装与升级

在 [最新发布页](https://github.com/now-hot/memo/releases/latest) 的 **Assets** 中选择一个文件：

| 用途 | 下载 | 启动方式 |
| --- | --- | --- |
| 日常使用 | `Memo-Windows-Setup-v*.exe` | 运行安装程序。程序和笔记可以放在不同目录。 |
| 免安装试用 | `Memo-Windows-Portable-v*.zip` | 完整解压到可写目录，运行 `备忘录.exe`。 |

**首次启动**需要 Microsoft Edge WebView2。安装版在缺少运行时时会联网下载，便携版请先确认系统已有该组件。日常记录和整理可以离线进行。

**升级前**建议先备份数据。可在「设置 → 软件更新」检查更新。项目迁移后，v0.0.13 及更早版本可能收不到提示。手动升级请先保存草稿，从系统托盘退出应用，再覆盖安装并沿用原数据目录，无需先卸载。

> **旧版卸载提醒**：使用 v0.1.0 及更早版本时，如果数据目录还放着其他文件，卸载时不要勾选「同时删除个人备忘录数据」。如果把笔记库放在安装目录的 `app` 子目录内，也请先备份到程序目录以外，再迁移到独立目录。

## 记录与查找

| 想做什么 | 可以这样用 |
| --- | --- |
| 整理长文 | 用标题划分章节，折叠暂时不看的部分。输入 `>>`，链接另一篇笔记或当前笔记的章节。 |
| 算一笔预算 | 单独一行输入 `单价 = 28`，下一行输入 `单价 * 12 =`，按 `Tab` 得到 `336`。修改单价，结果随之更新。 |
| 汇总一个项目 | 在正文写下 `#城市漫步` 或 `#采访`，点击标签筛选。把常用的标签组合存成智能文件夹，原笔记不搬家。 |
| 管理素材 | 粘贴截图、插入手绘草图或拖入文件。在「附件浏览」预览图片、PDF、音视频和文本，再跳回原笔记。 |
| 迁入或带走 | 在「更多」中导入 Apple 备忘录导出的 ZIP、目录、RTFD、RTF、HTML、Markdown 或纯文本。单篇可导出为 Markdown、纯文本或 HTML。 |

<details>
<summary><strong>常用快捷键</strong></summary>

| 操作 | 快捷键 |
| --- | --- |
| 全局呼出速记 | `Ctrl + Alt + N` |
| 新建笔记 / 保存 | `Ctrl + N` / `Ctrl + S` |
| 搜索所有文件夹 | `Ctrl + Shift + F` |
| 在编辑器内查找，或搜索当前列表、附件 | `Ctrl + F`，取决于焦点 |
| 篇内替换 / 下一个匹配 / 上一个匹配 | `Ctrl + H` / `F3` / `Shift + F3` |
| 切换待办清单 / 插入链接 | `Ctrl + Shift + L` / `Ctrl + K` |
| 撤销 / 重做 | `Ctrl + Z` / `Ctrl + Y` |
| 列表 / 画廊 | `Ctrl + 1` / `Ctrl + 2` |
| 立即锁定已解锁的内容 | `Ctrl + L` |
| 查看快捷键 | `Ctrl + /` |

</details>

## 数据与隐私

**笔记放在哪里？** Memo 不需要账号，也没有内置的云端笔记库。笔记和附件保存在「设置 → 隐私与存储」显示的数据目录。若该目录由 OneDrive 等工具同步，文件也会按这些工具的设置上传。

**什么时候会联网？** 写作、搜索和桌面便利贴都可离线使用。生成网页预览会访问对应网址；检查和下载更新会访问 GitHub；安装时若缺少 WebView2，安装程序会从微软下载运行时。

**如何备份或换电脑？** 保存并退出后，复制整个数据目录。只复制 `store.json` 会漏掉 `media/` 中的图片和附件。自动备份与原数据保存在同一目录，不能替代另一块磁盘上的备份。

**如何更换数据目录？** 在「设置 → 隐私与存储」中选择独立的本地空文件夹，避免与原目录互相包含，也不要选择程序组件、缓存目录或目录链接。迁移后请重新打开应用并核对笔记和附件，旧目录中的副本不会自动删除。

| 保护方式 | 保护范围 | 注意事项 |
| --- | --- | --- |
| 单篇加锁 | 使用 AES-256-GCM 加密正文 | 标题仍可见，加锁会清空该篇历史，独立附件不随正文加密。 |
| 加密文件夹 | 包含子文件夹、笔记、历史和专属附件 | 锁定后仍可见最外层文件夹名称。普通笔记也引用的附件可能保留明文副本。 |

- **离开电脑前**：按 `Ctrl + L` 立即锁定。默认空闲 15 分钟后自动锁定；关闭主窗口默认只隐藏到托盘。
- **误删或误改时**：「最近删除」保留已删除笔记 30 天；未单独加锁的笔记还可查看和恢复历史版本。
- **复制与分享**：在 Memo 内创建的加锁笔记副本仍然加锁。导出文件不受密码保护。修改密码不会改变过去导出的文件、手动备份或旧数据目录中的副本。当前开发版导出 HTML 或 Markdown 时，会把外部图片改为普通链接，避免打开导出文件时自动请求这些图片。

## 开发与验证

桌面宿主使用 C# WinForms，编辑器通过 WebView2 运行 HTML、CSS 和 JavaScript。在 Windows x64 上从仓库根目录执行以下 PowerShell 命令。首次构建会从 NuGet 下载并校验固定版本的 WebView2 SDK。

```powershell
# 编译并启动开发版
powershell -ExecutionPolicy Bypass -File .\scripts\build-dev.ps1 -Run

# 生成安装版和便携版，输出到 dist
powershell -ExecutionPolicy Bypass -File .\scripts\build-installer.ps1
```

<details>
<summary><strong>测试、调试与静默安装</strong></summary>

WebUI 测试使用 Node.js 22。浏览器回归另需 Playwright 和 Chrome 或 Chromium。将 `PLAYWRIGHT_PATH` 指向本机 Playwright 的 `index.mjs`；脚本找不到 Playwright 时会跳过测试。

```powershell
node --test tests/webui-unit.test.mjs
powershell -ExecutionPolicy Bypass -File .\tests\run-host-tests.ps1
node tests/e2e-browser.mjs
```

浏览器回归使用模拟笔记和宿主消息，覆盖编辑、搜索、便利贴、附件及大目录切换。它不替代 Windows 上的安装、升级和退出测试。

开发版加 `-DevTools` 可打开调试工具。版本号来自 [VERSION](VERSION)，可用 [bump-version.ps1](scripts/bump-version.ps1) 调整。[GitHub 发布流程](.github/workflows/build.yml) 以只读权限测试和打包；仅推送与 `VERSION` 一致的 `v主版本.次版本.修订号` 标签时，才由独立任务发布本次构建的安装包、便携包和 SHA-256 校验值。

静默安装示例，文件名请替换为实际版本：

```powershell
.\dist\Memo-Windows-Setup-v0.1.1.exe /S "/INSTALLDIR=D:\Apps\备忘录" "/DATADIR=D:\MemoData" /NOLAUNCH
```

</details>
