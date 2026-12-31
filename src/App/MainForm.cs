using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MemoV2
{
    internal sealed class MainForm : Form
    {
        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("user32.dll")]
        static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

        [DllImport("user32.dll")]
        static extern bool UnregisterHotKey(IntPtr hWnd, int id);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern bool ShutdownBlockReasonCreate(IntPtr hWnd, string reason);

        [DllImport("user32.dll")]
        static extern bool ShutdownBlockReasonDestroy(IntPtr hWnd);

        const int WM_QUERYENDSESSION = 0x0011;
        const int WM_ENDSESSION = 0x0016;
        const string MainPageUrl = "https://app.memo/index.html";
        const int HOTKEY_ID = 9001;
        const int WM_HOTKEY = 0x0312;
        const int WM_DPICHANGED = 0x02E0;
        const uint MOD_ALT = 0x0001;
        const uint MOD_CONTROL = 0x0002;
        const uint MOD_SHIFT = 0x0004;
        const uint MOD_WIN = 0x0008;

        readonly string baseDir;
        readonly string uiDir;
        readonly bool allowDevTools;

        readonly StoreRepository storeRepo;
        readonly FolderMediaFiles folderMedia = new FolderMediaFiles();
        readonly MediaServer mediaServer;
        readonly AppleNotesImporter importer;

        readonly WebView2 webView;
        readonly NotifyIcon trayIcon;
        readonly TrayMenuRenderer trayRenderer = new TrayMenuRenderer();
        readonly System.Windows.Forms.Timer closeSaveTimeout = new System.Windows.Forms.Timer { Interval = 5000 };

        QuickNoteForm quickForm;
        DesktopNoteForm desktopNote;
        DesktopNoteLayout desktopLayout = new DesktopNoteLayout();
        bool desktopPinned;
        bool uiReady;
        bool quickNoteRequested;
        int quickNoteSequence;
        bool updateBusy;
        bool updateStarted;
        bool awaitingCloseSave;
        bool awaitingDesktopFlush;
        bool forcedExit;
        // Windows 正在关机或注销（收到 WM_QUERYENDSESSION）。Environment.HasShutdownStarted 只表示 CLR 卸载，关机时是 false。
        bool sessionEnding;
        int closeSaveRequest;
        bool closeSaveComplete;
        ReleaseUpdate pendingUpdate;
        string updateInstaller;

        float dpiScale = 1.0f;
        bool closeToTray = true;
        CoreWebView2Environment webEnv;
        bool darkTheme;
        string themeStyle = "pure-white";
        string themeAccent = "sage";
        bool allowRealExit = false;
        bool draftExitConfirmed = false;
        bool hotkeyRegistered = false;
        string activeHotkeySpec = "ctrl+alt+n";

        static JavaScriptSerializer NewJson()
        {
            return new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        }

        public MainForm(string baseDir, string appBinDir, bool allowDevTools)
        {
            this.baseDir = baseDir;
            this.uiDir = Path.Combine(appBinDir, "ui");
            this.allowDevTools = allowDevTools;

            this.storeRepo = new StoreRepository(baseDir, appBinDir);
            this.mediaServer = new MediaServer(this.folderMedia, delegate { return this.storeRepo.MediaDir; });
            this.importer = new AppleNotesImporter(this.mediaServer, this.folderMedia, delegate { return this.storeRepo.MediaDir; });

            using (Graphics g = CreateGraphics())
            {
                this.dpiScale = g.DpiX / 96f;
            }

            this.Text = Program.AppTitle;
            this.MinimumSize = new Size(Scale(800), Scale(500));
            this.Size = new Size(Scale(1180), Scale(750));
            this.StartPosition = FormStartPosition.CenterScreen;
            this.BackColor = Color.White;

            Icon appIcon = null;
            try { appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); this.Icon = appIcon; } catch { }

            this.storeRepo.RestoreWindowBounds(this, desktopLayout);

            ContextMenuStrip trayMenu = new TrayMenu(Scale(6))
            {
                Renderer = this.trayRenderer,
                Font = SystemFonts.MenuFont,
                ShowItemToolTips = false,
                ShowImageMargin = false,
                AutoSize = false
            };
            ToolStripMenuItem miQuick = new ToolStripMenuItem("快速记一笔", null, delegate { ShowQuickNotePopup(); }) { Name = "quick" };
            ToolStripMenuItem miShow = new ToolStripMenuItem("打开备忘录", null, delegate { RestoreMainWindow(); });
            ToolStripMenuItem miDesktop = new ToolStripMenuItem("显示桌面便利贴", null, delegate {
                SendHostEvent("desktopNoteEnabled", new Dictionary<string, object> { { "enabled", desktopNote == null } });
            }) { Name = "desktop" };
            ToolStripMenuItem miExit = new ToolStripMenuItem("退出备忘录", null, delegate { ExitApplication(); }) { Name = "exit" };
            ToolStripSeparator divider = new ToolStripSeparator();
            trayMenu.Items.AddRange(new ToolStripItem[] { miQuick, miShow, miDesktop, divider, miExit });
            trayMenu.Opening += delegate {
                miDesktop.Enabled = uiReady;
                miDesktop.Text = desktopNote == null ? "显示桌面便利贴" : "隐藏桌面便利贴";
                miQuick.ShortcutKeyDisplayString = hotkeyRegistered
                    ? System.Globalization.CultureInfo.InvariantCulture.TextInfo.ToTitleCase(activeHotkeySpec)
                    : "";
                int width = Scale(224);
                foreach (ToolStripItem item in trayMenu.Items)
                {
                    if (item is ToolStripSeparator) continue;
                    int lw = TextRenderer.MeasureText(item.Text, trayMenu.Font).Width;
                    ToolStripMenuItem mi = item as ToolStripMenuItem;
                    if (mi != null && !string.IsNullOrEmpty(mi.ShortcutKeyDisplayString))
                        width = Math.Max(width, lw + TextRenderer.MeasureText(mi.ShortcutKeyDisplayString, trayMenu.Font).Width + Scale(86));
                    else
                        width = Math.Max(width, lw + Scale(62));
                }
                int rowHeight = Math.Max(Scale(34), trayMenu.Font.Height + Scale(10));
                int height = trayMenu.Padding.Vertical;
                foreach (ToolStripItem item in trayMenu.Items)
                {
                    int row = item == divider ? Scale(9) : item == miExit ? rowHeight - Scale(2) : rowHeight;
                    item.AutoSize = false;
                    item.Margin = Padding.Empty;
                    item.Size = new Size(width - trayMenu.Padding.Horizontal, row);
                    height += row;
                }
                trayMenu.Size = new Size(width, height);
            };

            this.trayIcon = new NotifyIcon
            {
                Text = "备忘录 · 双击打开，右键显示菜单",
                Icon = appIcon ?? SystemIcons.Application,
                ContextMenuStrip = trayMenu,
                Visible = true
            };
            this.trayIcon.DoubleClick += delegate { RestoreMainWindow(); };

            this.webView = new WebView2();
            this.webView.Dock = DockStyle.Fill;
            this.webView.DefaultBackgroundColor = Color.White;
            this.Controls.Add(this.webView);

            this.closeSaveTimeout.Tick += OnCloseSaveTimeout;
            this.Load += OnFormLoad;
            this.FormClosing += OnFormClosingHandler;
        }

        protected override void WndProc(ref Message m)
        {
            // 要在 base.WndProc 之前记下：WinForms 会在处理 WM_QUERYENDSESSION 时触发 FormClosing。
            if (m.Msg == WM_QUERYENDSESSION) sessionEnding = true;
            else if (m.Msg == WM_ENDSESSION && m.WParam == IntPtr.Zero)
            {
                // 关机被取消，恢复普通退出流程。
                sessionEnding = false;
                ReleaseShutdownBlock();
            }
            if (m.Msg == WM_HOTKEY && m.WParam.ToInt32() == HOTKEY_ID)
            {
                ShowQuickNotePopup();
                return;
            }
            if (m.Msg == Program.WM_SHOWMAIN)
            {
                RestoreMainWindow();
                return;
            }
            if (m.Msg == Program.WM_GRACEFUL_EXIT)
            {
                forcedExit = true;
                ExitApplication();
                return;
            }
            if (m.Msg == WM_DPICHANGED)
            {
                int newDpi = (int)(m.WParam.ToInt64() & 0xFFFF);
                if (newDpi >= 96)
                {
                    this.dpiScale = newDpi / 96f;
                    this.MinimumSize = new Size(Scale(800), Scale(500));
                }
            }
            base.WndProc(ref m);
        }

        public void RestoreMainWindow()
        {
            if (!this.Visible) this.Show();
            if (this.WindowState == FormWindowState.Minimized) this.WindowState = FormWindowState.Normal;
            this.Activate();
            if (this.Enabled && Form.ActiveForm != this) Program.SetForegroundWindow(this.Handle);
        }

        void ExitApplication()
        {
            this.allowRealExit = true;
            this.Close();
        }

        void ReleaseShutdownBlock()
        {
            try { if (IsHandleCreated) ShutdownBlockReasonDestroy(this.Handle); } catch { }
        }

        void CancelCloseSave(bool restoreMain = true)
        {
            ReleaseShutdownBlock();
            closeSaveTimeout.Stop();
            awaitingCloseSave = awaitingDesktopFlush = closeSaveComplete = false;
            allowRealExit = draftExitConfirmed = forcedExit = false;
            // Either WebView may already be unavailable; still release the other one.
            try
            {
                if (desktopNote != null)
                    desktopNote.PostRawMessage(NewJson().Serialize(new { type = "cancelCloseSave", request = closeSaveRequest }));
            }
            catch (InvalidOperationException) { }
            catch (COMException) { }
            try { if (uiReady) SendHostEvent("cancelCloseSave", new { request = closeSaveRequest }); }
            catch (InvalidOperationException) { }
            catch (COMException) { }
            if (restoreMain) RestoreMainWindow();
        }

        // 便利贴渲染进程崩溃或被关闭时，不再等它的 closePrepared 回复，直接继续保存主窗口。
        void OnDesktopNoteGone()
        {
            if (!awaitingCloseSave || !awaitingDesktopFlush) return;
            awaitingDesktopFlush = false;
            try { SendHostEvent("beforeClose", new { request = closeSaveRequest }); }
            catch (InvalidOperationException) { CancelCloseSave(); }
            catch (COMException) { CancelCloseSave(); }
        }

        void OnCloseSaveTimeout(object sender, EventArgs e)
        {
            closeSaveTimeout.Stop();
            if (!awaitingCloseSave) return;
            awaitingCloseSave = false;
            if (sessionEnding)
            {
                closeSaveComplete = true;
                ExitApplication();
                return;
            }
            DialogResult res = MessageBox.Show(
                "保存笔记超时，强制退出可能丢失未保存的内容。\r\n选择「是」强制退出，选择「否」返回应用重试。",
                Program.AppTitle,
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
            if (res == DialogResult.Yes)
            {
                closeSaveComplete = true;
                ExitApplication();
            }
            else CancelCloseSave();
        }

        void ApplyQuickNoteHotkey(string spec)
        {
            if (this.hotkeyRegistered)
            {
                try { UnregisterHotKey(this.Handle, HOTKEY_ID); } catch { }
                this.hotkeyRegistered = false;
            }
            this.activeHotkeySpec = string.IsNullOrEmpty(spec) ? "off" : spec.ToLowerInvariant();
            if (this.activeHotkeySpec == "off") return;

            uint mod = 0;
            uint vk = 0x4E;
            if (this.activeHotkeySpec == "win+alt+n") { mod = MOD_WIN | MOD_ALT; vk = 0x4E; }
            else if (this.activeHotkeySpec == "ctrl+alt+n") { mod = MOD_CONTROL | MOD_ALT; vk = 0x4E; }
            else if (this.activeHotkeySpec == "ctrl+shift+space") { mod = MOD_CONTROL | MOD_SHIFT; vk = 0x20; }
            else if (this.activeHotkeySpec == "alt+q") { mod = MOD_ALT; vk = 0x51; }
            else return;

            try { this.hotkeyRegistered = RegisterHotKey(this.Handle, HOTKEY_ID, mod, vk); }
            catch { }
        }

        void ShowQuickNotePopup()
        {
            if (awaitingCloseSave) return;
            if (!uiReady)
            {
                quickNoteRequested = true;
                return;
            }
            if (this.quickForm == null || this.quickForm.IsDisposed)
            {
                this.quickForm = new QuickNoteForm(this.dpiScale, this.Icon, delegate(string text, bool openInMain)
                {
                    SendHostEvent("quickNote", new Dictionary<string, object>
                    {
                        { "content", text },
                        { "openInMain", openInMain },
                        { "sequence", ++quickNoteSequence }
                    });
                    if (openInMain) RestoreMainWindow();
                });
            }
            this.quickForm.SetTheme(darkTheme, themeStyle, themeAccent);
            this.quickForm.PopupAtCorner();
        }

        void SendHostEvent(string eventName, object data)
        {
            if (this.IsDisposed || this.webView.CoreWebView2 == null) return;
            Dictionary<string, object> ev = new Dictionary<string, object>();
            ev["event"] = eventName;
            ev["data"] = data;
            this.webView.CoreWebView2.PostWebMessageAsJson(NewJson().Serialize(ev));
        }

        void MarshalToUi(Action action)
        {
            if (this.IsDisposed || !this.IsHandleCreated) return;
            if (this.InvokeRequired)
            {
                try { this.BeginInvoke(action); } catch { }
            }
            else
            {
                action();
            }
        }

        void SetDesktopNote(bool enabled)
        {
            if (enabled == (desktopNote != null)) return;
            if (!enabled)
            {
                desktopNote.Dispose();
                desktopNote = null;
                OnDesktopNoteGone();
                return;
            }
            if (webEnv == null) throw new IOException("界面引擎尚未就绪，请稍后再试。");
            DesktopNoteForm form = new DesktopNoteForm(dpiScale, webEnv, delegate(CoreWebView2 core) {
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsZoomControlEnabled = false;
                core.Settings.AreDevToolsEnabled = this.allowDevTools;
                if (!this.allowDevTools) core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                core.SetVirtualHostNameToFolderMapping("app.memo", this.uiDir, CoreWebView2HostResourceAccessKind.Allow);
                core.AddWebResourceRequestedFilter("https://media.memo/*", CoreWebView2WebResourceContext.All);
                core.WebResourceRequested += delegate(object s1, CoreWebView2WebResourceRequestedEventArgs ev1) {
                    mediaServer.HandleWebResourceRequested(ev1, webEnv, MarshalToUi);
                };
                core.NewWindowRequested += delegate(object s2, CoreWebView2NewWindowRequestedEventArgs ev) {
                    ev.Handled = true;
                    OpenSafeExternalUrl(ev.Uri);
                };
                core.Navigate(DesktopNoteForm.PageUrl);
            }, delegate(Dictionary<string, object> msg) {
                string type = msg.ContainsKey("type") ? Convert.ToString(msg["type"]) : "";
                if (type == "closePrepared")
                {
                    if (!awaitingCloseSave || !awaitingDesktopFlush || !msg.ContainsKey("request") ||
                        Convert.ToInt32(msg["request"]) != closeSaveRequest) return;
                    awaitingDesktopFlush = false;
                    bool stickyOk = msg.ContainsKey("ok") && Convert.ToBoolean(msg["ok"]);
                    // 关机或安装器请求退出时不能被便利贴挡住：跳过便利贴，继续保存主窗口内容。
                    if (stickyOk) SendHostEvent("beforeClose", msg);
                    else if (sessionEnding || forcedExit) SendHostEvent("beforeClose", new { request = closeSaveRequest });
                    else CancelCloseSave(false);
                    return;
                }
                if (type == "openExternal")
                {
                    if (msg.ContainsKey("url")) OpenSafeExternalUrl(Convert.ToString(msg["url"]));
                    return;
                }
                if (type == "open") RestoreMainWindow();
                if (type == "togglePinOnTop")
                    desktopPinned = msg.ContainsKey("pinned") && Convert.ToBoolean(msg["pinned"]);
                SendHostEvent("desktopNoteAction", msg);
            }, delegate(DesktopNoteLayout layout) {
                desktopLayout = layout ?? new DesktopNoteLayout();
                storeRepo.SaveWindowBounds(this, desktopLayout);
            });
            try
            {
                form.PageGone += delegate { if (desktopNote == form) BeginInvoke(new Action(OnDesktopNoteGone)); };
                form.SetTheme(darkTheme, themeStyle, themeAccent);
                form.Present(desktopLayout, desktopPinned);
                desktopNote = form;
            }
            catch { form.Dispose(); throw; }
        }

        int Scale(int px)
        {
            return (int)Math.Round(px * this.dpiScale);
        }

        async void OnFormLoad(object sender, EventArgs e)
        {
            ApplyQuickNoteHotkey(this.activeHotkeySpec);
            try
            {
                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string profileDir = Path.Combine(localAppData, "KeleMemoApp", "ebwebview");
                Directory.CreateDirectory(profileDir);

                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, profileDir, null);
                webEnv = env;
                await this.webView.EnsureCoreWebView2Async(env);

                CoreWebView2 core = this.webView.CoreWebView2;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsZoomControlEnabled = false;
                core.Settings.AreDevToolsEnabled = this.allowDevTools;
                if (!this.allowDevTools)
                {
                    core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                }

                core.SetVirtualHostNameToFolderMapping("app.memo", this.uiDir, CoreWebView2HostResourceAccessKind.Allow);
                core.AddWebResourceRequestedFilter("https://media.memo/*", CoreWebView2WebResourceContext.All);
                core.WebResourceRequested += delegate(object s1, CoreWebView2WebResourceRequestedEventArgs ev1)
                {
                    mediaServer.HandleWebResourceRequested(ev1, webEnv, MarshalToUi);
                };

                // Lock main WebView2 navigation strictly to the local app entry page.
                core.NavigationStarting += delegate(object sNav, CoreWebView2NavigationStartingEventArgs evNav)
                {
                    Uri target;
                    if (!Uri.TryCreate(evNav.Uri, UriKind.Absolute, out target) ||
                        !string.Equals(target.GetLeftPart(UriPartial.Path), MainPageUrl, StringComparison.OrdinalIgnoreCase))
                    {
                        evNav.Cancel = true;
                        OpenSafeExternalUrl(evNav.Uri);
                    }
                };

                core.ProcessFailed += OnWebViewProcessFailed;

                core.NewWindowRequested += delegate(object s2, CoreWebView2NewWindowRequestedEventArgs ev)
                {
                    ev.Handled = true;
                    OpenSafeExternalUrl(ev.Uri);
                };

                core.WebMessageReceived += OnWebMessageReceived;
                core.Navigate(MainPageUrl);
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "无法初始化界面引擎 (Microsoft Edge WebView2)：\r\n" + ex.Message,
                    Program.AppTitle,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
        }

        void OnWebViewProcessFailed(object sender, CoreWebView2ProcessFailedEventArgs e)
        {
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited ||
                e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited ||
                e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)
            {
                bool unresponsive = e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessUnresponsive;
                bool saveInterrupted = awaitingCloseSave;
                // An unresponsive renderer may recover and still acknowledge the pending save.
                if (!unresponsive)
                {
                    uiReady = false;
                    if (quickForm != null && !quickForm.IsDisposed) quickForm.FinishSave(false);
                }
                if (saveInterrupted) CancelCloseSave();
                DialogResult retry = MessageBox.Show(
                    (saveInterrupted ? "尚未确认笔记已保存，已取消退出。\r\n" : "") +
                    (unresponsive ? "备忘录界面暂时无响应。" : "备忘录界面意外中断。") +
                    "重新加载可能丢失未保存的内容，是否重新加载？",
                    Program.AppTitle,
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Warning, unresponsive ? MessageBoxDefaultButton.Button2 : MessageBoxDefaultButton.Button1);
                if (retry == DialogResult.Yes && !IsDisposed)
                {
                    if (unresponsive)
                    {
                        uiReady = false;
                        if (quickForm != null && !quickForm.IsDisposed) quickForm.FinishSave(false);
                    }
                    try { webView.Reload(); }
                    catch { MessageBox.Show("界面无法重新加载，请保留速记草稿并重新启动备忘录。", Program.AppTitle); }
                }
            }
        }

        async void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            int reqId = 0;
            try
            {
                Uri source;
                if (!Uri.TryCreate(e.Source, UriKind.Absolute, out source) ||
                    source.GetLeftPart(UriPartial.Path) != MainPageUrl) return;
                string raw = e.TryGetWebMessageAsString();
                if (string.IsNullOrEmpty(raw)) return;

                // Parse JSON on background thread to prevent multi-MB store payloads from stalling the UI thread.
                Dictionary<string, object> msg = await Task.Run(delegate { return NewJson().Deserialize<Dictionary<string, object>>(raw); });
                if (msg == null) return;

                if (msg.ContainsKey("reqId") && msg["reqId"] != null)
                {
                    reqId = Convert.ToInt32(msg["reqId"]);
                }
                string cmd = msg.ContainsKey("cmd") && msg["cmd"] != null ? Convert.ToString(msg["cmd"]) : "";
                Dictionary<string, object> payload = msg.ContainsKey("payload") ? (msg["payload"] as Dictionary<string, object>) : null;
                if (payload == null) payload = new Dictionary<string, object>();

                object result = await DispatchCommandAsync(cmd, payload);
                SendReply(reqId, true, result, null);
            }
            catch (Exception ex)
            {
                if (reqId != 0) SendReply(reqId, false, null, ex.Message);
            }
        }

        static bool IsPrivateMedia(Dictionary<string, object> p)
        {
            return p.ContainsKey("privateMedia") && Convert.ToBoolean(p["privateMedia"]);
        }

        static List<string> ExtractStringList(Dictionary<string, object> p, string key)
        {
            List<string> list = new List<string>();
            if (p != null && p.ContainsKey(key) && p[key] is IEnumerable)
            {
                foreach (object item in (IEnumerable)p[key])
                {
                    if (item != null) list.Add(Convert.ToString(item));
                }
            }
            return list;
        }

        async Task<object> DispatchCommandAsync(string cmd, Dictionary<string, object> p)
        {
            switch (cmd)
            {
                case "fetchUrlMeta":
                {
                    string url = p.ContainsKey("url") ? Convert.ToString(p["url"]) : "";
                    return await Task.Run(delegate { return UrlMetadataFetcher.Fetch(url); });
                }

                case "checkUpdate":
                case "downloadUpdate":
                case "installUpdate":
                {
                    if (updateBusy) throw new InvalidOperationException("正在处理更新，请稍候。");
                    updateBusy = true;
                    try
                    {
                        return await HandleUpdateAsync(cmd, p);
                    }
                    finally
                    {
                        updateBusy = false;
                        if (updateStarted) BeginInvoke(new Action(ExitApplication));
                    }
                }

                case "loadStore":
                {
                    bool backup = p.ContainsKey("backup") && Convert.ToBoolean(p["backup"]);
                    return await storeRepo.RunWriteAsync(delegate { return storeRepo.LoadStore(backup); });
                }

                case "saveStore":
                {
                    string content = p.ContainsKey("json") ? Convert.ToString(p["json"]) : "";
                    bool secureBackup = p.ContainsKey("secureBackup") && Convert.ToBoolean(p["secureBackup"]);
                    bool preserveBackup = p.ContainsKey("preserveBackup") && Convert.ToBoolean(p["preserveBackup"]);
                    return await storeRepo.RunWriteAsync(delegate { return storeRepo.SaveStore(content, secureBackup, preserveBackup); });
                }

                case "saveMedia":
                {
                    string ext = p.ContainsKey("ext") ? Convert.ToString(p["ext"]) : "png";
                    string b64 = p.ContainsKey("base64") ? Convert.ToString(p["base64"]) : "";
                    bool sketch = p.ContainsKey("sketch") && Convert.ToBoolean(p["sketch"]);
                    bool priv = IsPrivateMedia(p);
                    return await storeRepo.RunWriteAsync(delegate { return mediaServer.SaveImageBase64(ext, b64, sketch, priv); });
                }

                case "saveFile":
                {
                    string origName = p.ContainsKey("origName") ? Convert.ToString(p["origName"]) : "attachment.bin";
                    string b64 = p.ContainsKey("base64") ? Convert.ToString(p["base64"]) : "";
                    bool priv = IsPrivateMedia(p);
                    return await storeRepo.RunWriteAsync(delegate { return mediaServer.SaveFileBase64(origName, b64, priv); });
                }

                case "folderMediaSession":
                    folderMedia.SetKey(p.ContainsKey("key") ? Convert.ToString(p["key"]) : null);
                    return null;

                case "prepareFolderMedia":
                {
                    List<string> names = ExtractStringList(p, "names");
                    bool hasPlain = await storeRepo.RunWriteAsync(delegate
                    {
                        string dir = storeRepo.MediaDir;
                        foreach (string name in names)
                        {
                            if (File.Exists(FolderMediaFiles.PlainPath(dir, name))) return true;
                        }
                        return false;
                    });
                    if (hasPlain && webView.CoreWebView2 != null)
                        await webView.CoreWebView2.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.DiskCache);
                    await storeRepo.RunWriteAsync(delegate
                    {
                        string dir = storeRepo.MediaDir;
                        foreach (string name in names) folderMedia.Prepare(dir, name);
                    });
                    return null;
                }

                case "finishFolderMedia":
                {
                    List<string> publicNames = ExtractStringList(p, "publicNames");
                    List<string> privateNames = ExtractStringList(p, "names");
                    await storeRepo.RunWriteAsync(delegate
                    {
                        string dir = storeRepo.MediaDir;
                        foreach (string name in publicNames) folderMedia.FinishPublic(dir, name);
                        foreach (string name in privateNames) folderMedia.FinishPrivate(dir, name);
                    });
                    return null;
                }

                case "readMediaDataUris":
                {
                    List<string> names = ExtractStringList(p, "names");
                    return await Task.Run(delegate { return mediaServer.ReadAsDataUris(names); });
                }

                case "cleanupOrphanMedia":
                {
                    List<string> keepNames = ExtractStringList(p, "keepNames");
                    bool force = p.ContainsKey("force") && Convert.ToBoolean(p["force"]);
                    TimeSpan grace = force ? TimeSpan.Zero : TimeSpan.FromHours(24);
                    return await storeRepo.RunWriteAsync(delegate { return folderMedia.CleanupOrphans(storeRepo.MediaDir, keepNames, grace); });
                }

                case "pickImages":
                    return await CmdPickImagesAsync(IsPrivateMedia(p));

                case "pickFiles":
                    return await CmdPickFilesAsync(IsPrivateMedia(p));

                case "openMediaFile":
                    return await CmdOpenMediaFileAsync(p, false);

                case "revealMediaFile":
                    return await CmdOpenMediaFileAsync(p, true);

                case "saveMediaAs":
                    return await CmdSaveMediaAsAsync(p);

                case "copyMediaImage":
                    return await CmdCopyMediaImageAsync(p);

                case "importMarkdown":
                    return await CmdImportAppleNotesAsync("files", IsPrivateMedia(p));

                case "importAppleNotes":
                {
                    string mode = p.ContainsKey("mode") ? Convert.ToString(p["mode"]) : "files";
                    return await CmdImportAppleNotesAsync(mode, IsPrivateMedia(p));
                }

                case "exportFile":
                    return await CmdExportFileAsync(p);

                case "openDataFolder":
                    Process.Start("explorer.exe", "\"" + storeRepo.DataDir + "\"");
                    return new Dictionary<string, object>();

                case "changeDataFolder":
                    return await CmdChangeDataFolderAsync();

                case "openExternal":
                    if (p.ContainsKey("url")) OpenSafeExternalUrl(Convert.ToString(p["url"]));
                    return new Dictionary<string, object>();

                case "print":
                    if (this.webView.CoreWebView2 != null)
                        await this.webView.CoreWebView2.ExecuteScriptAsync("window.print();");
                    return new Dictionary<string, object>();

                case "setTheme":
                {
                    bool dark = p.ContainsKey("dark") && Convert.ToBoolean(p["dark"]);
                    string style = p.ContainsKey("style") && p["style"] != null ? Convert.ToString(p["style"]) : themeStyle;
                    string accent = p.ContainsKey("accent") && p["accent"] != null ? Convert.ToString(p["accent"]) : themeAccent;
                    if (string.IsNullOrEmpty(style)) style = "pure-white";
                    if (string.IsNullOrEmpty(accent)) accent = "sage";
                    darkTheme = dark;
                    themeStyle = style;
                    themeAccent = accent;
                    ApplyWindowTheme(dark, style, accent);
                    trayRenderer.SetTheme(dark, style, accent);
                    if (desktopNote != null) desktopNote.SetTheme(dark, style, accent);
                    if (quickForm != null && !quickForm.IsDisposed) quickForm.SetTheme(dark, style, accent);
                    return new Dictionary<string, object>();
                }

                case "setDesktopNote":
                {
                    if (p.ContainsKey("pinned")) desktopPinned = Convert.ToBoolean(p["pinned"]);
                    string stickyError = null;
                    try { SetDesktopNote(p.ContainsKey("enabled") && Convert.ToBoolean(p["enabled"])); }
                    catch (IOException ex) { stickyError = ex.Message; }
                    catch (UnauthorizedAccessException ex) { stickyError = ex.Message; }
                    string legacyDraft = null;
                    try { if (desktopNote != null) legacyDraft = storeRepo.ReadLegacyDesktopDraft(); }
                    catch (IOException) { }
                    catch (UnauthorizedAccessException) { }
                    catch (DecoderFallbackException) { stickyError = "旧版桌面便利贴文件无法解码，已保留在数据目录中。"; }
                    return new { enabled = desktopNote != null, error = stickyError, legacyDraft = legacyDraft };
                }

                case "setDesktopNoteState":
                {
                    if (desktopNote != null && p.ContainsKey("stateJson"))
                    {
                        string stateJson = Convert.ToString(p["stateJson"]);
                        string color = p.ContainsKey("color") ? Convert.ToString(p["color"]) : "auto";
                        int todoPending = p.ContainsKey("todoPending") ? Convert.ToInt32(p["todoPending"]) : 0;
                        bool pinned = p.ContainsKey("pinned") && Convert.ToBoolean(p["pinned"]);
                        string title = p.ContainsKey("title") ? Convert.ToString(p["title"]) : "";
                        desktopPinned = pinned;
                        desktopNote.SetState(stateJson, color, todoPending, pinned, title);
                    }
                    return null;
                }

                case "postDesktopNoteMessage":
                    if (desktopNote != null && p.ContainsKey("messageJson"))
                        desktopNote.PostRawMessage(Convert.ToString(p["messageJson"]));
                    return null;

                case "setDesktopNoteStatus":
                    if (desktopNote != null)
                        desktopNote.SetSaveStatus(p.ContainsKey("saved") && Convert.ToBoolean(p["saved"]),
                            p.ContainsKey("seq") ? Convert.ToInt32(p["seq"]) : 0,
                            p.ContainsKey("noteId") ? p["noteId"] as string : null);
                    return null;

                case "retireDesktopDraft":
                    await storeRepo.RunWriteAsync(delegate { storeRepo.RetireLegacyDesktopDraft(); });
                    return null;

                case "setTrayConfig":
                {
                    uiReady = true;
                    if (quickNoteRequested)
                    {
                        quickNoteRequested = false;
                        ShowQuickNotePopup();
                    }
                    if (p.ContainsKey("closeToTray")) this.closeToTray = Convert.ToBoolean(p["closeToTray"]);
                    if (p.ContainsKey("hotkey")) ApplyQuickNoteHotkey(Convert.ToString(p["hotkey"]));
                    Dictionary<string, object> tr = new Dictionary<string, object>();
                    tr["hotkeyActive"] = this.hotkeyRegistered;
                    tr["hotkeySpec"] = this.activeHotkeySpec;
                    return tr;
                }

                case "finishCloseSave":
                {
                    if (awaitingCloseSave && !awaitingDesktopFlush && p.ContainsKey("request") && Convert.ToInt32(p["request"]) == closeSaveRequest)
                    {
                        closeSaveTimeout.Stop();
                        awaitingCloseSave = false;
                        closeSaveComplete = p.ContainsKey("ok") && Convert.ToBoolean(p["ok"]) &&
                            p.ContainsKey("sequence") && Convert.ToInt32(p["sequence"]) == quickNoteSequence;
                        if (closeSaveComplete) BeginInvoke(new Action(ExitApplication));
                        // 关机时保存失败也不能挡住关机：返回界面没有意义，进程马上会被结束。
                        else if (sessionEnding) { closeSaveComplete = true; BeginInvoke(new Action(ExitApplication)); }
                        else CancelCloseSave();
                    }
                    return null;
                }

                case "showMainWindow":
                    RestoreMainWindow();
                    return null;

                case "finishQuickNote":
                    if (quickForm != null && !quickForm.IsDisposed && p.ContainsKey("sequence") &&
                        Convert.ToInt32(p["sequence"]) == quickNoteSequence)
                        quickForm.FinishSave(p.ContainsKey("saved") && Convert.ToBoolean(p["saved"]));
                    return null;

                case "openQuickNote":
                    ShowQuickNotePopup();
                    return new Dictionary<string, object>();

                default:
                    return new Dictionary<string, object>();
            }
        }

        async Task<object> HandleUpdateAsync(string cmd, Dictionary<string, object> payload)
        {
            if (cmd == "checkUpdate")
            {
                DiscardUpdateInstaller();
                pendingUpdate = null;
                pendingUpdate = await Task.Run(delegate { return ReleaseUpdate.Check(BuildVersion.Current); });
                return new { available = pendingUpdate != null, version = pendingUpdate == null ? null : pendingUpdate.Version };
            }
            if (pendingUpdate == null) throw new InvalidOperationException("请先检查更新。");
            if (cmd == "downloadUpdate")
            {
                DiscardUpdateInstaller();
                updateInstaller = await Task.Run(delegate { return pendingUpdate.Download(); });
                FileVersionInfo info = FileVersionInfo.GetVersionInfo(updateInstaller);
                if (info.ProductVersion != pendingUpdate.Version ||
                    (info.Comments ?? "").IndexOf("MemoUpdate/1", StringComparison.Ordinal) < 0)
                {
                    DiscardUpdateInstaller();
                    throw new InvalidDataException("这个版本的安装包不支持应用内更新，请通过 GitHub Releases 手动升级。");
                }
                return new { version = pendingUpdate.Version };
            }
            if (updateInstaller == null) return new { downloadRequired = true };
            if (quickForm != null && !quickForm.IsDisposed && quickForm.HasDraft)
            {
                quickForm.PopupAtCorner();
                throw new InvalidOperationException("速记窗口还有草稿，请先保存或清空草稿，再重试更新。");
            }
            if (!payload.ContainsKey("quickNoteSequence") || Convert.ToInt32(payload["quickNoteSequence"]) != quickNoteSequence)
                throw new InvalidOperationException("刚收到一条快速备忘录，请再次点击保存并更新。");

            FileStream verified;
            try { verified = pendingUpdate.OpenVerified(updateInstaller); }
            catch (FileNotFoundException) { return new { downloadRequired = true }; }
            catch (DirectoryNotFoundException) { return new { downloadRequired = true }; }
            catch (InvalidDataException) { DiscardUpdateInstaller(); return new { downloadRequired = true }; }
            using (verified)
            using (Process current = Process.GetCurrentProcess())
            {
                ProcessStartInfo start = new ProcessStartInfo(updateInstaller);
                start.Arguments = "/UPDATE /WAITPID=" + current.Id + " \"/INSTALLDIR=" + Path.Combine(baseDir, ".") + "\"";
                start.WorkingDirectory = Path.GetDirectoryName(updateInstaller);
                start.UseShellExecute = false;
                using (Process installer = Process.Start(start))
                {
                    if (installer == null) throw new IOException("无法启动更新程序，请重试。");
                }
            }
            updateStarted = true;
            updateInstaller = null;
            return new { started = true };
        }

        void DiscardUpdateInstaller()
        {
            if (updateInstaller == null) return;
            try
            {
                File.Delete(updateInstaller);
                Directory.Delete(Path.GetDirectoryName(updateInstaller));
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            updateInstaller = null;
        }

        void SendReply(int reqId, bool ok, object data, string error)
        {
            if (reqId == 0 || this.IsDisposed || this.webView.CoreWebView2 == null) return;
            if (this.InvokeRequired)
            {
                this.BeginInvoke(new Action<int, bool, object, string>(SendReply), reqId, ok, data, error);
                return;
            }
            Dictionary<string, object> res = new Dictionary<string, object>();
            res["reqId"] = reqId;
            res["ok"] = ok;
            res["data"] = data;
            if (error != null) res["error"] = error;
            this.webView.CoreWebView2.PostWebMessageAsJson(NewJson().Serialize(res));
        }

        async Task<object> CmdPickImagesAsync(bool privateMedia)
        {
            string[] selected = null;
            using (OpenFileDialog dlg = new OpenFileDialog())
            {
                dlg.Title = "选择要插入的图片";
                dlg.Filter = "图片文件 (*.png;*.jpg;*.jpeg;*.gif;*.webp;*.bmp)|*.png;*.jpg;*.jpeg;*.gif;*.webp;*.bmp|所有文件 (*.*)|*.*";
                dlg.Multiselect = true;
                if (dlg.ShowDialog(this) == DialogResult.OK) selected = dlg.FileNames;
            }
            if (selected == null || selected.Length == 0) return new List<Dictionary<string, object>>();
            return await storeRepo.RunWriteAsync(delegate
            {
                List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
                foreach (string src in selected)
                {
                    try { list.Add(mediaServer.CopyLocalFileToMedia(src, privateMedia)); } catch { }
                }
                return list;
            });
        }

        async Task<object> CmdPickFilesAsync(bool privateMedia)
        {
            string[] selected = null;
            using (OpenFileDialog dlg = new OpenFileDialog())
            {
                dlg.Title = "选择要插入的 PDF 或文件附件";
                dlg.Filter = "常用附件 (*.pdf;*.doc;*.docx;*.xls;*.xlsx;*.ppt;*.pptx;*.txt;*.md;*.csv;*.zip;*.7z;*.mp3;*.wav;*.m4a;*.mp4)|*.pdf;*.doc;*.docx;*.xls;*.xlsx;*.ppt;*.pptx;*.txt;*.md;*.csv;*.zip;*.7z;*.mp3;*.wav;*.m4a;*.mp4|PDF 文稿 (*.pdf)|*.pdf|所有文件 (*.*)|*.*";
                dlg.Multiselect = true;
                if (dlg.ShowDialog(this) == DialogResult.OK) selected = dlg.FileNames;
            }
            if (selected == null || selected.Length == 0) return new List<Dictionary<string, object>>();
            return await storeRepo.RunWriteAsync(delegate
            {
                List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
                foreach (string src in selected)
                {
                    try { list.Add(mediaServer.CopyLocalFileToMedia(src, privateMedia)); } catch { }
                }
                return list;
            });
        }

        IWin32Window GetDialogOwner()
        {
            if (this.Visible && this.WindowState != FormWindowState.Minimized) return this;
            if (desktopNote != null && !desktopNote.IsDisposed && desktopNote.Visible) return desktopNote;
            return null;
        }

        static readonly HashSet<string> ExecutableExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".exe", ".com", ".bat", ".cmd", ".msi", ".msp", ".mst", ".scr", ".pif", ".cpl", ".dll", ".sys",
            ".vbs", ".vbe", ".vb", ".js", ".jse", ".wsf", ".wsh", ".ws", ".wsc", ".hta", ".ps1", ".psm1", ".psd1",
            ".lnk", ".url", ".reg", ".jar", ".msc", ".scf", ".inf", ".chm", ".gadget", ".application", ".appx",
            ".msix", ".appxbundle", ".msixbundle", ".appinstaller", ".settingcontentms", ".libraryms", ".searchms", ".searchconnectorms"
            // SafeExt 会去掉扩展名里的 "-"，所以 .settingcontent-ms 等存盘后是 .settingcontentms。
        };

        internal static bool IsExecutableExtension(string ext)
        {
            return !string.IsNullOrEmpty(ext) && ExecutableExtensions.Contains(ext);
        }

        async Task<object> CmdOpenMediaFileAsync(Dictionary<string, object> p, bool revealInExplorer)
        {
            string fn = p.ContainsKey("fileName") ? Path.GetFileName(Convert.ToString(p["fileName"])) : "";
            if (string.IsNullOrEmpty(fn) || !FolderMediaFiles.IsValidMediaName(fn))
                throw new InvalidOperationException("无效的附件文件名。");

            string mediaDir = storeRepo.MediaDir;
            string full = FolderMediaFiles.PlainPath(mediaDir, fn);
            if (!File.Exists(full) && File.Exists(FolderMediaFiles.SealedPath(mediaDir, fn)))
            {
                string exportTarget = null;
                using (SaveFileDialog dlg = new SaveFileDialog())
                {
                    dlg.Title = "选择解密副本的保存位置";
                    string suggested = p.ContainsKey("name") ? Path.GetFileName(Convert.ToString(p["name"])) : fn;
                    dlg.FileName = string.IsNullOrWhiteSpace(suggested) ? fn : suggested;
                    IWin32Window owner = GetDialogOwner();
                    DialogResult dr = owner != null ? dlg.ShowDialog(owner) : dlg.ShowDialog();
                    if (dr != DialogResult.OK) return new Dictionary<string, object>();
                    exportTarget = Path.GetFullPath(dlg.FileName);
                    if (exportTarget.StartsWith(Program.NormalizeDir(storeRepo.DataDir) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("请将解密副本导出到笔记数据目录之外。");
                }
                await Task.Run(delegate
                {
                    using (Stream clear = folderMedia.Read(mediaDir, fn))
                    using (Stream output = File.Create(exportTarget)) clear.CopyTo(output);
                });
                full = exportTarget;
            }
            if (!File.Exists(full))
                throw new FileNotFoundException("本地附件文件不存在或已被移除。");

            if (revealInExplorer) Process.Start("explorer.exe", "/select,\"" + full + "\"");
            else
            {
                // 附件复制进 media 时没有下载来源标记，SmartScreen 不会拦截。程序和脚本类附件不直接运行。
                if (IsExecutableExtension(Path.GetExtension(full)))
                    throw new InvalidOperationException("这个附件可能是程序或脚本，为安全起见不直接打开。可以用“在文件夹中显示”找到它，确认来源可信后再手动打开。");
                Process.Start(new ProcessStartInfo(full) { UseShellExecute = true });
            }
            return new Dictionary<string, object>();
        }

        async Task<object> CmdSaveMediaAsAsync(Dictionary<string, object> p)
        {
            string fn = p.ContainsKey("fileName") ? Path.GetFileName(Convert.ToString(p["fileName"])) : "";
            string b64 = p.ContainsKey("base64") ? Convert.ToString(p["base64"]) : "";
            bool hasFile = !string.IsNullOrEmpty(fn) && FolderMediaFiles.IsValidMediaName(fn);
            Dictionary<string, object> res = new Dictionary<string, object>();
            if (!hasFile && string.IsNullOrEmpty(b64))
            {
                res["saved"] = false;
                return res;
            }
            string displayName = p.ContainsKey("name") ? Convert.ToString(p["name"]) : (hasFile ? fn : "image.png");
            if (string.IsNullOrWhiteSpace(displayName)) displayName = hasFile ? fn : "image.png";
            foreach (char bad in Path.GetInvalidFileNameChars()) displayName = displayName.Replace(bad, '_');
            string ext = Path.GetExtension(displayName);
            if (string.IsNullOrEmpty(ext))
            {
                ext = hasFile ? Path.GetExtension(fn) : ".png";
                if (!string.IsNullOrEmpty(ext)) displayName += ext;
            }
            string filter = !string.IsNullOrEmpty(ext)
                ? string.Format("{0} 文件 (*{1})|*{1}|所有文件 (*.*)|*.*", ext.TrimStart('.').ToUpperInvariant(), ext)
                : "所有文件 (*.*)|*.*";

            string destPath = null;
            using (SaveFileDialog dlg = new SaveFileDialog())
            {
                dlg.Title = "另存为";
                dlg.FileName = displayName;
                dlg.Filter = filter;
                IWin32Window owner = GetDialogOwner();
                DialogResult dr = owner != null ? dlg.ShowDialog(owner) : dlg.ShowDialog();
                if (dr == DialogResult.OK) destPath = dlg.FileName;
            }
            if (string.IsNullOrEmpty(destPath))
            {
                res["saved"] = false;
                return res;
            }
            if (hasFile)
            {
                string mediaDir = storeRepo.MediaDir;
                bool isSealed = File.Exists(Path.Combine(mediaDir, FolderMediaFiles.SealedFileName(fn)));
                if (isSealed)
                {
                    string normDest = Path.GetFullPath(destPath);
                    if (normDest.StartsWith(Program.NormalizeDir(storeRepo.DataDir) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("请将加密附件副本导出到笔记数据目录之外。");
                }
                await Task.Run(delegate { mediaServer.SaveMediaAs(fn, destPath); });
            }
            else
            {
                byte[] raw = Convert.FromBase64String(b64);
                await Task.Run(delegate { File.WriteAllBytes(destPath, raw); });
            }
            res["saved"] = true;
            res["path"] = destPath;
            return res;
        }

        internal static void BuildClipboardImagePayload(byte[] bytes, out Bitmap opaqueBmp, out MemoryStream pngStream)
        {
            using (MemoryStream rawMs = new MemoryStream(bytes))
            using (Image src = Image.FromStream(rawMs))
            using (Bitmap alphaBmp = new Bitmap(src.Width, src.Height, PixelFormat.Format32bppArgb))
            {
                using (Graphics g = Graphics.FromImage(alphaBmp))
                {
                    g.DrawImage(src, 0, 0, src.Width, src.Height);
                }
                pngStream = new MemoryStream();
                alphaBmp.Save(pngStream, ImageFormat.Png);
                pngStream.Position = 0;

                // Composite onto white for CF_BITMAP/DIB consumers (Paint/WeChat/Word) so transparent PNGs do not turn black.
                opaqueBmp = new Bitmap(src.Width, src.Height, PixelFormat.Format24bppRgb);
                using (Graphics g2 = Graphics.FromImage(opaqueBmp))
                {
                    g2.Clear(Color.White);
                    g2.DrawImage(alphaBmp, 0, 0, src.Width, src.Height);
                }
            }
        }

        async Task<object> CmdCopyMediaImageAsync(Dictionary<string, object> p)
        {
            string fn = p.ContainsKey("fileName") ? Path.GetFileName(Convert.ToString(p["fileName"])) : "";
            string b64 = p.ContainsKey("base64") ? Convert.ToString(p["base64"]) : "";
            byte[] bytes = null;
            if (!string.IsNullOrEmpty(b64))
            {
                bytes = Convert.FromBase64String(b64);
            }
            else if (!string.IsNullOrEmpty(fn) && FolderMediaFiles.IsValidMediaName(fn))
            {
                bytes = await Task.Run(delegate { return mediaServer.ReadMediaBytes(fn); });
            }
            if (bytes == null || bytes.Length == 0)
                throw new InvalidOperationException("没有可复制的图片数据。");
            if (bytes.Length > 30 * 1024 * 1024)
                throw new InvalidOperationException("图片超过 30 MB 限制，无法复制到剪贴板。");

            // Write both CF_BITMAP (opaque white-backed for Word/WeChat/Paint) and lossless PNG stream (alpha for browsers/Memo) on STA UI thread.
            Bitmap opaqueBmp = null;
            MemoryStream pngStream = null;
            try
            {
                BuildClipboardImagePayload(bytes, out opaqueBmp, out pngStream);
                DataObject dataObj = new DataObject();
                dataObj.SetData(DataFormats.Bitmap, true, opaqueBmp);
                dataObj.SetData("PNG", false, pngStream);
                Clipboard.SetDataObject(dataObj, true, 5, 40);
            }
            finally
            {
                if (pngStream != null) pngStream.Dispose();
                if (opaqueBmp != null) opaqueBmp.Dispose();
            }
            Dictionary<string, object> res = new Dictionary<string, object>();
            res["copied"] = true;
            return res;
        }

        async Task<object> CmdImportAppleNotesAsync(string mode, bool privateMedia)
        {
            if (string.Equals(mode, "zip", StringComparison.OrdinalIgnoreCase))
            {
                string picked = null;
                using (OpenFileDialog dlg = new OpenFileDialog())
                {
                    dlg.Title = "选择 Apple 备忘录导出的 ZIP 压缩包（如 privacy.apple.com 导出包）";
                    dlg.Filter = "ZIP 压缩包 (*.zip)|*.zip|所有文件 (*.*)|*.*";
                    if (dlg.ShowDialog(this) == DialogResult.OK) picked = dlg.FileName;
                }
                if (string.IsNullOrEmpty(picked)) return new List<Dictionary<string, object>>();
                return await storeRepo.RunWriteAsync(delegate { return importer.ImportZip(picked, privateMedia); });
            }
            if (string.Equals(mode, "folder", StringComparison.OrdinalIgnoreCase))
            {
                string picked = null;
                using (FolderBrowserDialog dlg = new FolderBrowserDialog())
                {
                    dlg.Description = "选择导出的 Apple 备忘录文件夹或 .rtfd 包目录";
                    if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.SelectedPath))
                        picked = dlg.SelectedPath;
                }
                if (string.IsNullOrEmpty(picked)) return new List<Dictionary<string, object>>();
                return await storeRepo.RunWriteAsync(delegate { return importer.ImportFolder(picked, privateMedia); });
            }
            string[] pickedFiles = null;
            using (OpenFileDialog dlg = new OpenFileDialog())
            {
                dlg.Title = "导入备忘录（支持 Apple HTML / Markdown / RTF / TXT / ZIP）";
                dlg.Filter = "所有支持的备忘录格式 (*.md;*.markdown;*.html;*.htm;*.rtf;*.txt;*.zip)|*.md;*.markdown;*.html;*.htm;*.rtf;*.txt;*.zip|所有文件 (*.*)|*.*";
                dlg.Multiselect = true;
                if (dlg.ShowDialog(this) == DialogResult.OK) pickedFiles = dlg.FileNames;
            }
            if (pickedFiles == null || pickedFiles.Length == 0) return new List<Dictionary<string, object>>();
            return await storeRepo.RunWriteAsync(delegate { return importer.ImportFiles(pickedFiles, privateMedia); });
        }

        async Task<object> CmdExportFileAsync(Dictionary<string, object> p)
        {
            string defaultName = p.ContainsKey("defaultName") ? Convert.ToString(p["defaultName"]) : "备忘录.md";
            foreach (char bad in Path.GetInvalidFileNameChars()) defaultName = defaultName.Replace(bad, '_');
            string content = p.ContainsKey("content") ? Convert.ToString(p["content"]) : "";
            string filter = p.ContainsKey("filter") ? Convert.ToString(p["filter"]) : "Markdown 文件 (*.md)|*.md|所有文件 (*.*)|*.*";

            string destPath = null;
            using (SaveFileDialog dlg = new SaveFileDialog())
            {
                dlg.Title = "导出备忘录";
                dlg.FileName = defaultName;
                dlg.Filter = filter;
                if (dlg.ShowDialog(this) == DialogResult.OK) destPath = dlg.FileName;
            }
            Dictionary<string, object> res = new Dictionary<string, object>();
            if (string.IsNullOrEmpty(destPath))
            {
                res["saved"] = false;
                return res;
            }
            await Task.Run(delegate { File.WriteAllText(destPath, content, new UTF8Encoding(false)); });
            res["saved"] = true;
            res["path"] = destPath;
            return res;
        }

        async Task<object> CmdChangeDataFolderAsync()
        {
            Dictionary<string, object> res = new Dictionary<string, object>();
            string newDir = null;
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = "选择备忘录数据存储文件夹（现有备忘录与附件将自动迁移至新位置）";
                dlg.SelectedPath = storeRepo.DataDir;
                dlg.ShowNewFolderButton = true;
                if (dlg.ShowDialog(this) != DialogResult.OK || string.IsNullOrWhiteSpace(dlg.SelectedPath))
                {
                    res["changed"] = false;
                    return res;
                }
                newDir = Program.NormalizeDir(dlg.SelectedPath);
                if (string.Equals(newDir, storeRepo.DataDir, StringComparison.OrdinalIgnoreCase))
                {
                    res["changed"] = false;
                    return res;
                }
            }

            await storeRepo.RunWriteAsync(delegate { storeRepo.MigrateDataDir(newDir); });

            res["changed"] = true;
            res["dataPath"] = storeRepo.DataDir;
            return res;
        }

        static void OpenSafeExternalUrl(string url)
        {
            if (string.IsNullOrEmpty(url)) return;
            if (url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                url.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
                url.StartsWith("mailto:", StringComparison.OrdinalIgnoreCase))
            {
                try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
                catch { }
            }
        }

        static int ToColorRef(Color c)
        {
            return c.R | (c.G << 8) | (c.B << 16);
        }

        void ApplyWindowTheme(bool dark, string style, string accent)
        {
            try
            {
                int val = dark ? 1 : 0;
                if (DwmSetWindowAttribute(this.Handle, 20, ref val, sizeof(int)) != 0)
                    DwmSetWindowAttribute(this.Handle, 19, ref val, sizeof(int));

                Color bg;
                Color captionBg;
                Color captionFg;
                if (dark)
                {
                    if (style == "pure-white")
                    {
                        bg = Color.FromArgb(30, 31, 33);
                        captionBg = Color.FromArgb(27, 28, 29);
                    }
                    else if (style == "sage")
                    {
                        bg = Color.FromArgb(36, 46, 37);
                        captionBg = Color.FromArgb(25, 33, 26);
                    }
                    else if (style == "warm-paper")
                    {
                        bg = Color.FromArgb(44, 41, 37);
                        captionBg = Color.FromArgb(34, 32, 29);
                    }
                    else
                    {
                        bg = Color.FromArgb(40, 44, 39);
                        captionBg = Color.FromArgb(29, 33, 29);
                    }
                    captionFg = Color.FromArgb(239, 236, 226);
                }
                else
                {
                    if (style == "pure-white")
                    {
                        bg = Color.White;
                        captionBg = Color.FromArgb(245, 246, 247);
                    }
                    else if (style == "sage")
                    {
                        bg = Color.FromArgb(248, 245, 235);
                        captionBg = Color.FromArgb(223, 229, 220);
                    }
                    else if (style == "warm-paper")
                    {
                        bg = Color.FromArgb(253, 253, 251);
                        captionBg = Color.FromArgb(243, 242, 238);
                    }
                    else
                    {
                        bg = Color.FromArgb(248, 245, 235);
                        captionBg = Color.FromArgb(236, 232, 221);
                    }
                    captionFg = Color.FromArgb(43, 46, 42);
                }

                if (!SystemInformation.HighContrast)
                {
                    int capRef = ToColorRef(captionBg);
                    int txtRef = ToColorRef(captionFg);
                    DwmSetWindowAttribute(this.Handle, 35, ref capRef, sizeof(int));
                    DwmSetWindowAttribute(this.Handle, 36, ref txtRef, sizeof(int));
                }

                this.BackColor = bg;
                this.webView.DefaultBackgroundColor = Color.FromArgb(255, bg.R, bg.G, bg.B);
            }
            catch { }
        }

        void OnFormClosingHandler(object sender, FormClosingEventArgs e)
        {
            if (e.CloseReason == CloseReason.UserClosing && this.closeToTray && !this.allowRealExit)
            {
                e.Cancel = true;
                storeRepo.SaveWindowBounds(this, desktopLayout);
                this.Hide();
                return;
            }
            if (e.CloseReason == CloseReason.UserClosing && !updateStarted && !draftExitConfirmed && !closeSaveComplete && quickForm != null && !quickForm.IsDisposed && quickForm.HasDraft)
            {
                DialogResult keep = MessageBox.Show(
                    "「快速备忘录」中还有未保存的草稿，退出后将会丢失。\r\n选择「是」返回查看草稿，选择「否」放弃草稿并退出。",
                    Program.AppTitle,
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Warning);
                if (keep == DialogResult.Yes)
                {
                    e.Cancel = true;
                    allowRealExit = false;
                    quickForm.PopupAtCorner();
                    return;
                }
                draftExitConfirmed = true;
            }
            if (uiReady && (e.CloseReason == CloseReason.UserClosing || e.CloseReason == CloseReason.WindowsShutDown) && !updateStarted && !closeSaveComplete)
            {
                e.Cancel = true;
                if (!awaitingCloseSave)
                {
                    // 关机时先拦下，保存完再退出。告诉 Windows 原因，关机界面会显示它，而不是"未响应"。
                    if (sessionEnding) { try { ShutdownBlockReasonCreate(this.Handle, "正在保存笔记…"); } catch { } }
                    awaitingCloseSave = true;
                    closeSaveTimeout.Start();
                    ++closeSaveRequest;
                    // The sticky WebView can still have a debounced edit when the tray requests exit.
                    awaitingDesktopFlush = desktopNote != null && desktopNote.PrepareClose(closeSaveRequest);
                    if (!awaitingDesktopFlush) SendHostEvent("beforeClose", new { request = closeSaveRequest });
                }
                return;
            }
            storeRepo.SaveWindowBounds(this, desktopLayout, true);
            storeRepo.FlushSnapshot();
            closeSaveTimeout.Stop();
            if (this.hotkeyRegistered)
            {
                try { UnregisterHotKey(this.Handle, HOTKEY_ID); } catch { }
                this.hotkeyRegistered = false;
            }
            DiscardUpdateInstaller();
            if (quickForm != null && !quickForm.IsDisposed) quickForm.Dispose();
            if (desktopNote != null) desktopNote.Dispose();
            this.trayIcon.Visible = false;
            this.trayIcon.ContextMenuStrip.Dispose();
            this.trayIcon.Dispose();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                closeSaveTimeout.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
