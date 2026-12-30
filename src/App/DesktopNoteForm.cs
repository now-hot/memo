using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MemoV2
{
    internal sealed class DesktopNoteLayout
    {
        public string Monitor = "";
        public bool Right = true;
        public double Fraction = 0.25;
        public bool HasPos;
        public double XRatio = 0.96;
        public double YRatio = 0.08;
        public int Width = 360;
        public int Height = 400;
    }

    internal sealed class DesktopNoteForm : Form
    {
        delegate void WinEventDelegate(IntPtr hWinEventHook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint dwEventThread, uint dwmsEventTime);

        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr child);
        [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int cmd);
        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")]
        static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
        [DllImport("user32.dll")]
        static extern IntPtr SetWinEventHook(uint eventMin, uint eventMax, IntPtr hmodWinEventProc, WinEventDelegate lpfnWinEventProc, uint idProcess, uint idThread, uint dwFlags);
        [DllImport("user32.dll")]
        static extern bool UnhookWinEvent(IntPtr hWinEventHook);
        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

        const uint EVENT_SYSTEM_FOREGROUND = 0x0003;
        const uint EVENT_SYSTEM_MINIMIZESTART = 0x0016;
        const uint EVENT_SYSTEM_MINIMIZEEND = 0x0017;
        const uint WINEVENT_OUTOFCONTEXT = 0x0000;
        const uint GW_OWNER = 4;
        const int WM_DPICHANGED = 0x02E0;

        public const string PageUrl = "https://app.memo/sticky.html";
        const int HeaderHeight = 38; // matches .st-bar in sticky.css
        const int EdgeWidth = 14;
        const int EdgeHeight = 76;
        const int DefaultWidth = 360;
        const int DefaultHeight = 400;
        const int MinWidth = 296;
        const int MaxWidth = 720;
        const int MinHeight = 232;
        const int MaxHeight = 820;

        float scale;
        readonly CoreWebView2Environment environment;
        readonly Action<CoreWebView2> setupView;
        readonly Action<Dictionary<string, object>> pageAction;
        readonly Action<DesktopNoteLayout> layoutChanged;
        readonly Panel edge;
        readonly Panel card;
        readonly WebView2 view;
        readonly ToolTip tips = new ToolTip();
        readonly Timer fallbackTimer = new Timer { Interval = 1000 };
        readonly Timer dragTimer = new Timer { Interval = 16 };
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        // Keep delegates rooted so GC never collects WinEvent callbacks while hooks are active.
        readonly WinEventDelegate winEventCallback;
        IntPtr fgHook = IntPtr.Zero;
        IntPtr minHook = IntPtr.Zero;

        bool expanded, pinnedOnTop, right = true, dark, pageReady;
        bool webDrag, webResize, edgeHovered;
        string resizeDir = "";
        string stateMessage;
        string themeColor = "auto";
        string themeStyle = "pure-white";
        string themeAccent = "sage";
        string noteTitle = "";
        int todoPending = 0;
        string monitor = "";
        double fraction = .22;
        bool hasPos;
        double xRatio = .96, yRatio = .08;
        int cardWidth = DefaultWidth, cardHeight = DefaultHeight;
        int lastEdgeW = -1, lastEdgeH = -1;
        bool lastEdgeRight = true;
        IntPtr lastForeground, returnFocus;
        Control dragSource;
        Point press, offset, lastDragMouse;
        Rectangle startBounds;
        bool moved;

        int S(int value) { return (int)Math.Round(value * scale); }
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams p = base.CreateParams;
                p.ExStyle |= 0x80 | 0x08; // WS_EX_TOOLWINDOW | WS_EX_TOPMOST
                p.ClassStyle |= 0x20000; // CS_DROPSHADOW
                return p;
            }
        }

        public DesktopNoteForm(
            float dpiScale,
            CoreWebView2Environment environment,
            Action<CoreWebView2> setupView,
            Action<Dictionary<string, object>> pageAction,
            Action<DesktopNoteLayout> layoutChanged)
        {
            scale = dpiScale;
            this.environment = environment;
            this.setupView = setupView;
            this.pageAction = pageAction;
            this.layoutChanged = layoutChanged;
            this.winEventCallback = OnWinEvent;

            Text = "桌面便利贴";
            FormBorderStyle = FormBorderStyle.None;
            MinimumSize = new Size(1, 1);
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
            DoubleBuffered = true;
            Padding = new Padding(1);

            edge = new DoubleBufferedPanel
            {
                Dock = DockStyle.Fill,
                Cursor = Cursors.Hand,
                AccessibleName = "展开桌面便利贴"
            };
            edge.Paint += PaintEdge;
            edge.MouseEnter += delegate { edgeHovered = true; edge.Invalidate(); };
            edge.MouseLeave += delegate { edgeHovered = false; edge.Invalidate(); };
            edge.Click += delegate {
                if (moved) return;
                IntPtr fg = GetForegroundWindow();
                if (!IsOwnWindow(fg)) returnFocus = fg;
                SetExpanded(true, true);
            };
            tips.SetToolTip(edge, "点击展开便利贴 · 拖动可调整位置");
            BindEdgeDrag(edge);

            card = new Panel { Dock = DockStyle.Fill };
            view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.White };
            card.Controls.Add(view);
            Controls.Add(card);
            Controls.Add(edge);
            ApplyColors();

            fallbackTimer.Tick += delegate { FollowDesktop(); };
            dragTimer.Tick += delegate { FollowPointerOp(); };
        }

        sealed class DoubleBufferedPanel : Panel
        {
            public DoubleBufferedPanel()
            {
                DoubleBuffered = true;
                ResizeRedraw = true;
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            int round = 2; // DWMWCP_ROUND on Windows 11; ignored on older systems.
            DwmSetWindowAttribute(Handle, 33, ref round, sizeof(int));
        }

        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            InitView();
        }

        void InstallWindowHooks()
        {
            if (fgHook == IntPtr.Zero)
            {
                fgHook = SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, winEventCallback, 0, 0, WINEVENT_OUTOFCONTEXT);
            }
            if (minHook == IntPtr.Zero)
            {
                minHook = SetWinEventHook(EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND, IntPtr.Zero, winEventCallback, 0, 0, WINEVENT_OUTOFCONTEXT);
            }
            // Only fall back to polling if OS hooks failed to install.
            if (fgHook == IntPtr.Zero && !fallbackTimer.Enabled) fallbackTimer.Start();
        }

        void UninstallWindowHooks()
        {
            if (fgHook != IntPtr.Zero) { UnhookWinEvent(fgHook); fgHook = IntPtr.Zero; }
            if (minHook != IntPtr.Zero) { UnhookWinEvent(minHook); minHook = IntPtr.Zero; }
            fallbackTimer.Stop();
        }

        void OnWinEvent(IntPtr hWinEventHook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint dwEventThread, uint dwmsEventTime)
        {
            if (IsDisposed || !IsHandleCreated) return;
            FollowDesktop();
        }

        async void InitView()
        {
            try
            {
                IntPtr unused = view.Handle;
                await view.EnsureCoreWebView2Async(environment);
            }
            catch (Exception) { return; }
            if (IsDisposed || view.CoreWebView2 == null) return;
            CoreWebView2 core = view.CoreWebView2;
            core.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e) {
                if (e.Uri != PageUrl) e.Cancel = true;
                else pageReady = false;
            };
            core.ProcessFailed += delegate(object sender, CoreWebView2ProcessFailedEventArgs e) {
                pageReady = false;
                if (PageGone != null) PageGone();
                if (!IsDisposed && view.CoreWebView2 != null)
                {
                    try { view.CoreWebView2.Reload(); } catch { }
                }
            };
            core.WebMessageReceived += OnPageMessage;
            setupView(core);
        }

        void OnPageMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (e.Source != PageUrl) return;
            Dictionary<string, object> m;
            try { m = json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson); }
            catch (ArgumentException) { return; }
            catch (InvalidOperationException) { return; }
            if (m == null || !m.ContainsKey("type")) return;
            string type = Convert.ToString(m["type"]);
            switch (type)
            {
                case "ready":
                    pageReady = true;
                    PostTheme();
                    PostViewState();
                    if (stateMessage != null) Post(stateMessage);
                    break;
                case "dragStart":
                    StartWebDrag();
                    break;
                case "dragEnd":
                    EndPointerOp();
                    break;
                case "resizeStart":
                    StartWebResize(m.ContainsKey("dir") ? Convert.ToString(m["dir"]) : "br");
                    break;
                case "resizeEnd":
                    EndPointerOp();
                    break;
                case "dismiss":
                    Dismiss(true);
                    break;
                case "escape":
                    Dismiss(false);
                    break;
                case "activate":
                    ActivateForm();
                    break;
                default:
                    pageAction(m);
                    break;
            }
        }

        internal static bool IsSameOrOwnedWindow(IntPtr selfHandle, IntPtr candidate)
        {
            if (selfHandle == IntPtr.Zero || candidate == IntPtr.Zero) return false;
            IntPtr cur = candidate;
            for (int depth = 0; depth < 8 && cur != IntPtr.Zero; depth++)
            {
                if (cur == selfHandle || IsChild(selfHandle, cur)) return true;
                cur = GetWindow(cur, GW_OWNER);
            }
            return false;
        }

        bool IsOwnWindow(IntPtr hwnd)
        {
            return IsHandleCreated && IsSameOrOwnedWindow(Handle, hwnd);
        }

        void ActivateForm()
        {
            if (!IsHandleCreated || IsDisposed) return;
            SetForegroundWindow(Handle);
            lastForeground = GetForegroundWindow();
        }

        void Post(string message)
        {
            if (pageReady && !IsDisposed && view.CoreWebView2 != null) view.CoreWebView2.PostWebMessageAsJson(message);
        }

        void PostTheme()
        {
            Post(json.Serialize(new Dictionary<string, object> {
                { "type", "theme" },
                { "dark", dark },
                { "style", themeStyle },
                { "accent", themeAccent }
            }));
        }

        void PostViewState()
        {
            Post(json.Serialize(new Dictionary<string, object> {
                { "type", "viewState" },
                { "expanded", expanded },
                { "pinned", pinnedOnTop }
            }));
        }

        public void PostRawMessage(string messageJson)
        {
            if (!string.IsNullOrEmpty(messageJson)) Post(messageJson);
        }

        // 渲染进程退出时通知宿主，避免宿主一直等待已经不会到来的 closePrepared。
        public event Action PageGone;

        public bool PrepareClose(int request)
        {
            if (!pageReady || IsDisposed || view.CoreWebView2 == null) return false;
            Post(json.Serialize(new { type = "prepareClose", request = request }));
            return true;
        }

        void UpdateEdgeTooltip()
        {
            string label = string.IsNullOrEmpty(noteTitle) ? "桌面便利贴" : noteTitle;
            if (label.Length > 24) label = label.Substring(0, 24) + "…";
            string text = todoPending > 0
                ? string.Format("{0}（{1} 项待办）· 点击展开 / 拖动调位置", label, todoPending)
                : string.Format("{0} · 点击展开 / 拖动调位置", label);
            tips.SetToolTip(edge, text);
        }

        public void SetState(string message, string color, int pendingTodos, bool pinned, string title)
        {
            stateMessage = message;
            bool tipChanged = false;
            string nextTitle = title ?? "";
            if (nextTitle != noteTitle)
            {
                noteTitle = nextTitle;
                tipChanged = true;
            }
            if (!string.IsNullOrEmpty(color) && color != themeColor)
            {
                themeColor = color;
                ApplyColors();
            }
            if (pendingTodos != todoPending)
            {
                todoPending = pendingTodos;
                edge.Invalidate();
                tipChanged = true;
            }
            if (tipChanged) UpdateEdgeTooltip();
            if (pinned != pinnedOnTop)
            {
                pinnedOnTop = pinned;
                if (pinnedOnTop) expanded = true;
                Arrange();
                PostViewState();
            }
            Post(message);
        }

        public void SetSaveStatus(bool saved, int seq, string noteId)
        {
            Post(json.Serialize(new { type = "status", saved, seq, noteId }));
        }

        public void SetTheme(bool darkTheme, string style = null, string accent = null)
        {
            dark = darkTheme;
            if (!string.IsNullOrEmpty(style)) themeStyle = style;
            if (!string.IsNullOrEmpty(accent)) themeAccent = accent;
            ApplyColors();
            PostTheme();
        }

        void GetAutoSyncedPalette(out Color borderColor, out Color bgColor, out Color tabBg, out Color tabInk)
        {
            if (dark)
            {
                switch (themeStyle)
                {
                    case "stationery":
                        bgColor = Color.FromArgb(40, 44, 39);
                        borderColor = Color.FromArgb(70, 76, 68);
                        break;
                    case "sage":
                        bgColor = Color.FromArgb(36, 46, 37);
                        borderColor = Color.FromArgb(64, 78, 66);
                        break;
                    case "warm-paper":
                        bgColor = Color.FromArgb(44, 41, 37);
                        borderColor = Color.FromArgb(77, 72, 65);
                        break;
                    default:
                        bgColor = Color.FromArgb(30, 31, 33);
                        borderColor = Color.FromArgb(68, 70, 74);
                        break;
                }
                switch (themeAccent)
                {
                    case "sand":
                        tabBg = Color.FromArgb(219, 182, 110);
                        tabInk = Color.FromArgb(43, 31, 9);
                        break;
                    case "terracotta":
                        tabBg = Color.FromArgb(212, 108, 78);
                        tabInk = Color.FromArgb(30, 22, 20);
                        break;
                    case "slate":
                        tabBg = Color.FromArgb(123, 153, 173);
                        tabInk = Color.FromArgb(22, 28, 32);
                        break;
                    default:
                        tabBg = Color.FromArgb(133, 148, 131);
                        tabInk = Color.FromArgb(24, 28, 24);
                        break;
                }
                return;
            }
            switch (themeStyle)
            {
                case "stationery":
                    bgColor = Color.FromArgb(248, 245, 235);
                    borderColor = Color.FromArgb(214, 206, 188);
                    break;
                case "sage":
                    bgColor = Color.FromArgb(248, 245, 235);
                    borderColor = Color.FromArgb(189, 201, 186);
                    break;
                case "warm-paper":
                    bgColor = Color.FromArgb(253, 253, 251);
                    borderColor = Color.FromArgb(221, 218, 208);
                    break;
                default:
                    bgColor = Color.White;
                    borderColor = Color.FromArgb(213, 216, 218);
                    break;
            }
            switch (themeAccent)
            {
                case "sand":
                    tabBg = Color.FromArgb(229, 194, 125);
                    tabInk = Color.FromArgb(79, 56, 16);
                    break;
                case "terracotta":
                    tabBg = Color.FromArgb(200, 90, 59);
                    tabInk = Color.FromArgb(250, 248, 242);
                    break;
                case "slate":
                    tabBg = Color.FromArgb(110, 133, 148);
                    tabInk = Color.FromArgb(250, 248, 242);
                    break;
                default:
                    tabBg = Color.FromArgb(133, 148, 131);
                    tabInk = Color.White;
                    break;
            }
        }

        void GetStickyPalette(out Color borderColor, out Color bgColor, out Color tabBg, out Color tabInk)
        {
            if (SystemInformation.HighContrast)
            {
                borderColor = SystemColors.WindowText;
                bgColor = SystemColors.Window;
                tabBg = SystemColors.Highlight;
                tabInk = SystemColors.HighlightText;
                return;
            }
            if (string.IsNullOrEmpty(themeColor) || themeColor == "auto")
            {
                GetAutoSyncedPalette(out borderColor, out bgColor, out tabBg, out tabInk);
                return;
            }
            if (dark)
            {
                borderColor = Color.FromArgb(68, 72, 65);
                switch (themeColor)
                {
                    case "paper":
                        bgColor = Color.FromArgb(30, 31, 33);
                        tabBg = Color.FromArgb(133, 148, 131);
                        tabInk = Color.FromArgb(24, 30, 24);
                        break;
                    case "mint":
                        bgColor = Color.FromArgb(31, 40, 32);
                        tabBg = Color.FromArgb(141, 163, 138);
                        tabInk = Color.FromArgb(20, 32, 22);
                        break;
                    case "sky":
                        bgColor = Color.FromArgb(30, 39, 46);
                        tabBg = Color.FromArgb(135, 168, 190);
                        tabInk = Color.FromArgb(18, 34, 46);
                        break;
                    case "lavender":
                        bgColor = Color.FromArgb(38, 33, 44);
                        tabBg = Color.FromArgb(177, 154, 194);
                        tabInk = Color.FromArgb(36, 24, 48);
                        break;
                    case "rose":
                        bgColor = Color.FromArgb(45, 32, 29);
                        tabBg = Color.FromArgb(214, 118, 91);
                        tabInk = Color.FromArgb(48, 22, 16);
                        break;
                    default:
                        bgColor = Color.FromArgb(43, 38, 28);
                        tabBg = Color.FromArgb(219, 182, 110);
                        tabInk = Color.FromArgb(52, 38, 12);
                        break;
                }
                return;
            }
            switch (themeColor)
            {
                case "paper":
                    borderColor = Color.FromArgb(216, 220, 215);
                    bgColor = Color.White;
                    tabBg = Color.FromArgb(133, 148, 131);
                    tabInk = Color.White;
                    break;
                case "mint":
                    borderColor = Color.FromArgb(188, 202, 186);
                    bgColor = Color.FromArgb(239, 243, 238);
                    tabBg = Color.FromArgb(133, 148, 131);
                    tabInk = Color.FromArgb(248, 245, 235);
                    break;
                case "sky":
                    borderColor = Color.FromArgb(186, 204, 216);
                    bgColor = Color.FromArgb(239, 244, 247);
                    tabBg = Color.FromArgb(123, 150, 168);
                    tabInk = Color.FromArgb(250, 248, 242);
                    break;
                case "lavender":
                    borderColor = Color.FromArgb(204, 194, 214);
                    bgColor = Color.FromArgb(244, 240, 247);
                    tabBg = Color.FromArgb(155, 132, 173);
                    tabInk = Color.FromArgb(250, 248, 242);
                    break;
                case "rose":
                    borderColor = Color.FromArgb(224, 192, 182);
                    bgColor = Color.FromArgb(250, 240, 236);
                    tabBg = Color.FromArgb(200, 90, 59);
                    tabInk = Color.FromArgb(250, 248, 242);
                    break;
                default:
                    borderColor = Color.FromArgb(219, 182, 110);
                    bgColor = Color.FromArgb(250, 242, 220);
                    tabBg = Color.FromArgb(229, 194, 125);
                    tabInk = Color.FromArgb(88, 62, 18);
                    break;
            }
        }

        void ApplyColors()
        {
            Color borderColor, bgColor, tabBg, tabInk;
            GetStickyPalette(out borderColor, out bgColor, out tabBg, out tabInk);
            BackColor = borderColor;
            card.BackColor = bgColor;
            view.DefaultBackgroundColor = bgColor;
            edge.BackColor = tabBg;
            edge.ForeColor = tabInk;
            edge.Invalidate();
        }

        void PaintEdge(object sender, PaintEventArgs e)
        {
            Color borderColor, bgColor, tabBg, tabInk;
            GetStickyPalette(out borderColor, out bgColor, out tabBg, out tabInk);
            if (edgeHovered && !SystemInformation.HighContrast)
            {
                tabBg = ControlPaint.Light(tabBg, dark ? 0.14f : 0.18f);
            }
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(tabBg);

            int w = edge.ClientSize.Width;
            int h = edge.ClientSize.Height;
            int cx = w / 2;
            int cy = h / 2;

            using (Pen rim = new Pen(Color.FromArgb(55, tabInk), 1f))
            {
                int rimX = right ? 0 : w - 1;
                g.DrawLine(rim, rimX, S(6), rimX, h - S(6));
            }

            int dotR = Math.Max(2, S(2));
            int gap = S(7);
            using (SolidBrush br = new SolidBrush(Color.FromArgb(210, tabInk)))
            {
                for (int i = -1; i <= 1; i++)
                {
                    g.FillEllipse(br, cx - dotR / 2f, cy + i * gap - dotR / 2f, dotR, dotR);
                }
            }
            if (todoPending > 0)
            {
                int badgeD = Math.Max(4, S(4));
                using (SolidBrush badgeBr = new SolidBrush(tabInk))
                {
                    g.FillEllipse(badgeBr, cx - badgeD / 2f, S(10), badgeD, badgeD);
                }
            }
        }

        GraphicsPath BuildEdgePath(int w, int h)
        {
            int r = S(8);
            int d = Math.Min(r * 2, Math.Min(w * 2, h));
            GraphicsPath path = new GraphicsPath();
            if (right)
            {
                path.AddArc(0, 0, d, d, 180, 90);
                path.AddLine(d / 2, 0, w, 0);
                path.AddLine(w, 0, w, h);
                path.AddLine(w, h, d / 2, h);
                path.AddArc(0, h - d, d, d, 90, 90);
            }
            else
            {
                path.AddLine(0, 0, w - d / 2, 0);
                path.AddArc(w - d, 0, d, d, 270, 90);
                path.AddArc(w - d, h - d, d, d, 0, 90);
                path.AddLine(w - d / 2, h, 0, h);
            }
            path.CloseFigure();
            return path;
        }

        void UpdateEdgeRegion(bool showCard)
        {
            if (showCard)
            {
                lastEdgeW = -1;
                lastEdgeH = -1;
                if (Region != null)
                {
                    Region old = Region;
                    Region = null;
                    old.Dispose();
                }
                return;
            }
            if (Region != null && Width == lastEdgeW && Height == lastEdgeH && right == lastEdgeRight) return;
            lastEdgeW = Width;
            lastEdgeH = Height;
            lastEdgeRight = right;
            using (GraphicsPath path = BuildEdgePath(Width, Height))
            {
                Region old = Region;
                Region = new Region(path);
                if (old != null) old.Dispose();
            }
        }

        public void Present(DesktopNoteLayout layout, bool pinned)
        {
            if (layout != null)
            {
                monitor = layout.Monitor ?? "";
                right = layout.Right;
                fraction = double.IsNaN(layout.Fraction) ? .22 : Math.Max(0, Math.Min(1, layout.Fraction));
                hasPos = layout.HasPos;
                xRatio = double.IsNaN(layout.XRatio) ? .96 : Math.Max(0, Math.Min(1, layout.XRatio));
                yRatio = double.IsNaN(layout.YRatio) ? .08 : Math.Max(0, Math.Min(1, layout.YRatio));
                cardWidth = Math.Max(MinWidth, Math.Min(MaxWidth, layout.Width > 0 ? layout.Width : DefaultWidth));
                cardHeight = Math.Max(MinHeight, Math.Min(MaxHeight, layout.Height > 0 ? layout.Height : DefaultHeight));
            }
            pinnedOnTop = pinned;
            expanded = pinned;
            lastForeground = GetForegroundWindow();
            if (!IsOwnWindow(lastForeground)) returnFocus = lastForeground;
            Arrange();
            if (!Visible) Show();
            InstallWindowHooks();
            PostViewState();
        }

        void FollowDesktop()
        {
            if (IsDisposed || !IsHandleCreated || dragSource != null || webDrag || webResize) return;
            IntPtr fg = GetForegroundWindow();
            if (fg != IntPtr.Zero && fg != lastForeground)
            {
                lastForeground = fg;
                if (!IsOwnWindow(fg))
                {
                    returnFocus = fg;
                    if (expanded && !pinnedOnTop) SetExpanded(false, false);
                }
            }
            if (IsIconic(Handle) || !IsWindowVisible(Handle))
            {
                ShowWindow(Handle, 4); // SW_SHOWNOACTIVATE restores the sticky after Show Desktop.
                Arrange();
            }
        }

        void SetExpanded(bool open, bool activate)
        {
            if (expanded == open)
            {
                if (open && activate) ActivateForm();
                return;
            }
            expanded = open;
            Arrange();
            PostViewState();
            if ((expanded || pinnedOnTop) && IsHandleCreated)
            {
                SetWindowPos(Handle, new IntPtr(-1), 0, 0, 0, 0,
                    activate ? (uint)0x0003 : (uint)0x0013);
                if (activate) ActivateForm();
            }
        }

        Screen ActiveScreen()
        {
            return Array.Find(Screen.AllScreens, s => s.DeviceName == monitor) ?? Screen.PrimaryScreen;
        }

        void Arrange()
        {
            bool showCard = expanded || pinnedOnTop;
            if ((dragSource != null || webDrag || webResize) && moved)
            {
                Padding = showCard ? new Padding(1) : Padding.Empty;
                card.Visible = showCard;
                edge.Visible = !showCard;
                return;
            }
            Screen screen = ActiveScreen();
            Rectangle area = screen.WorkingArea;
            SuspendLayout();
            try
            {
                if (!showCard)
                {
                    int ew = Math.Min(area.Width, S(EdgeWidth));
                    int eh = Math.Min(area.Height, S(EdgeHeight));
                    int ex = right ? area.Right - ew : area.Left;
                    int ey = area.Top + (int)Math.Round(fraction * Math.Max(0, area.Height - eh));
                    Rectangle target = new Rectangle(ex, ey, ew, eh);
                    // Hide card before shrinking so WebView2 does not flash or reflow at edge size.
                    card.Visible = false;
                    Padding = Padding.Empty;
                    if (Bounds != target) Bounds = target;
                    UpdateEdgeRegion(false);
                    edge.Visible = true;
                    return;
                }
                int w = Math.Min(area.Width, S(cardWidth));
                int h = Math.Min(area.Height, S(cardHeight));
                int x, y;
                if (hasPos)
                {
                    x = area.Left + (int)Math.Round(xRatio * Math.Max(0, area.Width - w));
                    y = area.Top + (int)Math.Round(yRatio * Math.Max(0, area.Height - h));
                }
                else
                {
                    int margin = S(20);
                    x = right ? Math.Max(area.Left, area.Right - w - margin) : Math.Min(area.Right - w, area.Left + margin);
                    y = Math.Min(area.Bottom - h, area.Top + S(44));
                }
                Rectangle cardRect = new Rectangle(x, y, w, h);
                // Unclip and resize before revealing card to avoid a clipped frame or double WebView2 resize.
                edge.Visible = false;
                UpdateEdgeRegion(true);
                Padding = new Padding(1);
                if (Bounds != cardRect) Bounds = cardRect;
                card.Visible = true;
            }
            finally
            {
                ResumeLayout(true);
            }
        }

        DesktopNoteLayout BuildLayout()
        {
            DesktopNoteLayout l = new DesktopNoteLayout();
            l.Monitor = monitor;
            l.Right = right;
            l.Fraction = fraction;
            l.HasPos = hasPos;
            l.XRatio = xRatio;
            l.YRatio = yRatio;
            l.Width = cardWidth;
            l.Height = cardHeight;
            return l;
        }

        void CommitCardGeometry(Point anchorPoint)
        {
            Screen screen = Screen.FromPoint(anchorPoint);
            Rectangle area = screen.WorkingArea;
            monitor = screen.DeviceName;
            int w = Math.Max(S(MinWidth), Math.Min(area.Width, Width));
            int h = Math.Max(S(MinHeight), Math.Min(area.Height, Height));
            int x = Math.Max(area.Left, Math.Min(area.Right - w, Left));
            int y = Math.Max(area.Top, Math.Min(area.Bottom - h, Top));
            int snap = S(16);
            if (Math.Abs(x - area.Left) <= snap) x = area.Left;
            else if (Math.Abs((area.Right - w) - x) <= snap) x = area.Right - w;
            if (Math.Abs(y - area.Top) <= snap) y = area.Top;
            else if (Math.Abs((area.Bottom - h) - y) <= snap) y = area.Bottom - h;

            cardWidth = Math.Max(MinWidth, Math.Min(MaxWidth, (int)Math.Round(w / scale)));
            cardHeight = Math.Max(MinHeight, Math.Min(MaxHeight, (int)Math.Round(h / scale)));
            hasPos = true;
            xRatio = Math.Max(0, Math.Min(1, (double)(x - area.Left) / Math.Max(1, area.Width - w)));
            yRatio = Math.Max(0, Math.Min(1, (double)(y - area.Top) / Math.Max(1, area.Height - h)));
            right = (x + w / 2) >= (area.Left + area.Width / 2);
            fraction = yRatio;
            Arrange();
            layoutChanged(BuildLayout());
        }

        void FinishEdgeDrag(Point mouse)
        {
            Screen screen = Screen.FromPoint(mouse);
            Rectangle area = screen.WorkingArea;
            monitor = screen.DeviceName;
            right = mouse.X >= area.Left + area.Width / 2;
            fraction = Math.Max(0, Math.Min(1, (double)(Top - area.Top) / Math.Max(1, area.Height - Height)));
            Arrange();
            layoutChanged(BuildLayout());
        }

        void StartWebDrag()
        {
            if (dragSource != null || webDrag || webResize) return;
            webDrag = true;
            moved = false;
            press = Cursor.Position;
            lastDragMouse = press;
            offset = new Point(press.X - Left, press.Y - Top);
            dragTimer.Start();
        }

        void StartWebResize(string dir)
        {
            if (dragSource != null || webDrag || webResize) return;
            webResize = true;
            resizeDir = dir ?? "br";
            moved = false;
            press = Cursor.Position;
            lastDragMouse = press;
            startBounds = Bounds;
            dragTimer.Start();
        }

        void EndPointerOp()
        {
            if (!webDrag && !webResize) return;
            bool wasDrag = webDrag;
            bool wasResize = webResize;
            dragTimer.Stop();
            webDrag = false;
            webResize = false;
            if (moved && (wasResize || wasDrag))
                CommitCardGeometry(Cursor.Position);
            moved = false;
        }

        void FollowPointerOp()
        {
            bool down = (GetAsyncKeyState(SystemInformation.MouseButtonsSwapped ? 0x02 : 0x01) & 0x8000) != 0;
            Point mouse = Cursor.Position;
            Size threshold = SystemInformation.DragSize;
            if (!moved && (Math.Abs(mouse.X - press.X) >= threshold.Width / 2 || Math.Abs(mouse.Y - press.Y) >= threshold.Height / 2))
                moved = true;

            if (moved && mouse != lastDragMouse)
            {
                lastDragMouse = mouse;
                if (webDrag)
                {
                    SetWindowPos(Handle, IntPtr.Zero, mouse.X - offset.X, mouse.Y - offset.Y, 0, 0, 0x0015);
                }
                else if (webResize)
                {
                    int dx = mouse.X - press.X;
                    int dy = mouse.Y - press.Y;
                    int minW = S(MinWidth), maxW = S(MaxWidth);
                    int minH = S(MinHeight), maxH = S(MaxHeight);
                    int left = startBounds.Left, top = startBounds.Top, width = startBounds.Width, height = startBounds.Height;
                    if (resizeDir.IndexOf('r') >= 0)
                    {
                        width = Math.Max(minW, Math.Min(maxW, startBounds.Width + dx));
                    }
                    else if (resizeDir.IndexOf('l') >= 0)
                    {
                        int newW = Math.Max(minW, Math.Min(maxW, startBounds.Width - dx));
                        left = startBounds.Right - newW;
                        width = newW;
                    }
                    if (resizeDir.IndexOf('b') >= 0)
                    {
                        height = Math.Max(minH, Math.Min(maxH, startBounds.Height + dy));
                    }
                    else if (resizeDir.IndexOf('t') >= 0)
                    {
                        int newH = Math.Max(minH, Math.Min(maxH, startBounds.Height - dy));
                        top = startBounds.Bottom - newH;
                        height = newH;
                    }
                    SetWindowPos(Handle, IntPtr.Zero, left, top, width, height, 0x0014);
                }
            }

            if (down) return;
            EndPointerOp();
        }

        void BindEdgeDrag(Control handle)
        {
            handle.MouseDown += delegate(object sender, MouseEventArgs e) {
                if (e.Button != MouseButtons.Left || webDrag || webResize) return;
                moved = false;
                dragSource = handle;
                press = handle.PointToScreen(e.Location);
                offset = new Point(press.X - Left, press.Y - Top);
                handle.Capture = true;
            };
            handle.MouseMove += delegate(object sender, MouseEventArgs e) {
                if (dragSource != handle || e.Button != MouseButtons.Left) return;
                Point mouse = handle.PointToScreen(e.Location);
                Size threshold = SystemInformation.DragSize;
                if (!moved && Math.Abs(mouse.X - press.X) < threshold.Width / 2 &&
                    Math.Abs(mouse.Y - press.Y) < threshold.Height / 2) return;
                moved = true;
                Location = new Point(mouse.X - offset.X, mouse.Y - offset.Y);
            };
            handle.MouseUp += delegate(object sender, MouseEventArgs e) {
                if (dragSource != handle || e.Button != MouseButtons.Left) return;
                dragSource = null;
                handle.Capture = false;
                if (!moved) return;
                FinishEdgeDrag(handle.PointToScreen(e.Location));
                BeginInvoke((Action)(() => moved = false));
            };
            handle.MouseCaptureChanged += delegate {
                if (dragSource != handle || handle.Capture || !IsHandleCreated) return;
                BeginInvoke((Action)delegate {
                    if (dragSource != handle || handle.Capture) return;
                    dragSource = null;
                    moved = false;
                    Arrange();
                });
            };
        }

        void Dismiss(bool forceCollapse)
        {
            if (forceCollapse && pinnedOnTop)
            {
                pinnedOnTop = false;
                pageAction(new Dictionary<string, object> { { "type", "togglePinOnTop" }, { "pinned", false } });
            }
            SetExpanded(false, false);
            if (IsOwnWindow(GetForegroundWindow()) && returnFocus != IntPtr.Zero && IsWindowVisible(returnFocus) && !IsIconic(returnFocus))
                SetForegroundWindow(returnFocus);
            lastForeground = GetForegroundWindow();
        }

        protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
        {
            if (keyData == Keys.Escape)
            {
                Dismiss(false);
                return true;
            }
            return base.ProcessCmdKey(ref msg, keyData);
        }

        bool AcceptsFocusAt(Point point)
        {
            if (card == null || !card.Visible) return false;
            Rectangle area = card.RectangleToScreen(card.ClientRectangle);
            return area.Contains(point);
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x0021 && !AcceptsFocusAt(Cursor.Position))
            {
                m.Result = new IntPtr(3); // MA_NOACTIVATE
                return;
            }
            if (m.Msg == WM_DPICHANGED)
            {
                int newDpi = (int)(m.WParam.ToInt64() & 0xFFFF);
                if (newDpi >= 96)
                {
                    scale = newDpi / 96f;
                    if (IsHandleCreated && !Disposing && !IsDisposed)
                        BeginInvoke((Action)delegate { if (!IsDisposed) Arrange(); });
                }
            }
            base.WndProc(ref m);
            if ((m.Msg == 0x007E || m.Msg == 0x001A) && IsHandleCreated && !Disposing && !IsDisposed)
                BeginInvoke((Action)delegate { if (!IsDisposed) { ApplyColors(); Arrange(); } });
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            base.OnFormClosing(e);
            if (e.CloseReason != CloseReason.UserClosing) return;
            e.Cancel = true;
            Dismiss(true);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                UninstallWindowHooks();
                fallbackTimer.Dispose();
                dragTimer.Dispose();
                tips.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
