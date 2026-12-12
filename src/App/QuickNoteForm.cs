using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace MemoV2
{
    /* ---------------- 悬浮迷你「快速备忘录」窗口 (Quick Note) ---------------- */
    internal sealed class QuickNoteForm : Form
    {
        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("user32.dll")]
        static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        readonly TextBox txtBox;
        readonly Label placeholder;
        readonly Panel accentBar;
        readonly Panel bottomBar;
        readonly Label tip;
        readonly Button btnOpenMain;
        readonly Button btnSave;
        readonly Action<string, bool> onSave;
        readonly Timer saveGuardTimer = new Timer { Interval = 10000 };
        float s;
        bool dark;
        bool hasCustomLocation;
        bool positioning;
        string styleName = "pure-white";
        string accentName = "sage";

        const int WM_DPICHANGED = 0x02E0;
        const int WM_SETTINGCHANGE = 0x001A;

        string pendingContent = null;
        // 正在保存中的内容不算未保存草稿；保存期间又改动过的内容仍算草稿。
        public bool HasDraft
        {
            get
            {
                if (string.IsNullOrWhiteSpace(txtBox.Text)) return false;
                return pendingContent == null || txtBox.Text.Trim() != pendingContent;
            }
        }

        int S(int v) { return (int)Math.Round(v * s); }

        public QuickNoteForm(float dpiScale, Icon icon, Action<string, bool> onSave)
        {
            this.s = dpiScale;
            this.onSave = onSave;

            AutoScaleMode = AutoScaleMode.None;
            Text = "快速备忘录";
            FormBorderStyle = FormBorderStyle.SizableToolWindow;
            TopMost = true;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            MinimumSize = new Size(S(310), S(200));
            ClientSize = new Size(S(380), S(250));
            BackColor = Color.FromArgb(248, 245, 235);
            Font = new Font("Microsoft YaHei UI", 10f);
            KeyPreview = true;
            if (icon != null) Icon = icon;

            this.accentBar = new Panel
            {
                Dock = DockStyle.Top,
                Height = S(4),
                BackColor = Color.FromArgb(133, 148, 131)
            };

            this.bottomBar = new Panel
            {
                Dock = DockStyle.Bottom,
                Height = S(42),
                BackColor = Color.FromArgb(236, 232, 221),
                Padding = new Padding(S(10), S(6), S(10), S(6))
            };

            this.tip = new Label
            {
                Text = "Ctrl+Enter 保存 · Esc 隐藏",
                ForeColor = Color.FromArgb(108, 112, 104),
                Font = new Font("Microsoft YaHei UI", 8.5f),
                Dock = DockStyle.Fill,
                AutoSize = false,
                AutoEllipsis = true,
                TextAlign = ContentAlignment.MiddleLeft
            };

            this.btnOpenMain = new Button
            {
                Text = "主窗口编辑",
                Dock = DockStyle.Right,
                Width = S(84),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(250, 248, 240),
                ForeColor = Color.FromArgb(43, 46, 42),
                Font = new Font("Microsoft YaHei UI", 8.5f),
                Cursor = Cursors.Hand
            };
            btnOpenMain.FlatAppearance.BorderColor = Color.FromArgb(212, 206, 192);
            btnOpenMain.Click += delegate { CommitNote(true); };

            Panel gap = new Panel { Dock = DockStyle.Right, Width = S(6) };

            this.btnSave = new Button
            {
                Text = "保存",
                Dock = DockStyle.Right,
                Width = S(68),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(100, 119, 98),
                ForeColor = Color.FromArgb(250, 248, 242),
                Font = new Font("Microsoft YaHei UI", 9f, FontStyle.Bold),
                Cursor = Cursors.Hand
            };
            btnSave.FlatAppearance.BorderSize = 0;
            btnSave.Click += delegate { CommitNote(false); };

            bottomBar.Controls.Add(tip);
            bottomBar.Controls.Add(btnOpenMain);
            bottomBar.Controls.Add(gap);
            bottomBar.Controls.Add(btnSave);

            Panel bodyWrap = new Panel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(S(14), S(10), S(14), S(8))
            };

            this.txtBox = new TextBox
            {
                Multiline = true,
                AcceptsReturn = true,
                WordWrap = true,
                BorderStyle = BorderStyle.None,
                BackColor = Color.FromArgb(248, 245, 235),
                ForeColor = Color.FromArgb(43, 46, 42),
                Font = new Font("Microsoft YaHei UI", 10.5f),
                ScrollBars = ScrollBars.Vertical,
                Dock = DockStyle.Fill
            };
            this.placeholder = new Label
            {
                Text = "快速记录灵感、待办或临时片段…",
                ForeColor = Color.FromArgb(138, 142, 134),
                Font = new Font("Microsoft YaHei UI", 10f),
                AutoSize = true,
                Location = new Point(S(16), S(11)),
                Cursor = Cursors.IBeam
            };
            this.placeholder.Click += delegate { this.txtBox.Focus(); };
            this.txtBox.TextChanged += delegate { this.placeholder.Visible = string.IsNullOrEmpty(this.txtBox.Text); };
            bodyWrap.Controls.Add(this.txtBox);
            bodyWrap.Controls.Add(this.placeholder);
            this.placeholder.BringToFront();

            Controls.Add(bodyWrap);
            Controls.Add(bottomBar);
            Controls.Add(accentBar);
            ApplyTheme();

            saveGuardTimer.Tick += delegate
            {
                saveGuardTimer.Stop();
                if (txtBox.ReadOnly) txtBox.ReadOnly = false;
            };

            this.Move += delegate
            {
                if (!positioning && Visible) hasCustomLocation = true;
            };

            this.KeyDown += delegate(object sender, KeyEventArgs e)
            {
                if (e.Control && e.KeyCode == Keys.Enter)
                {
                    e.SuppressKeyPress = true;
                    CommitNote(e.Shift);
                }
                else if (e.Control && !e.Shift && !e.Alt && e.KeyCode == Keys.S)
                {
                    e.SuppressKeyPress = true;
                    CommitNote(false);
                }
                else if (e.Control && !e.Shift && !e.Alt && e.KeyCode == Keys.A)
                {
                    e.SuppressKeyPress = true;
                    txtBox.SelectAll();
                }
                else if (e.Control && !e.Shift && !e.Alt && e.KeyCode == Keys.Back)
                {
                    e.SuppressKeyPress = true;
                    DeletePreviousWord();
                }
                else if (e.KeyCode == Keys.Escape)
                {
                    e.SuppressKeyPress = true;
                    this.Hide();
                }
            };

            this.FormClosing += delegate(object sender, FormClosingEventArgs e)
            {
                if (e.CloseReason == CloseReason.UserClosing)
                {
                    e.Cancel = true;
                    this.Hide();
                }
            };
        }

        void DeletePreviousWord()
        {
            if (txtBox.ReadOnly) return;
            int pos = txtBox.SelectionStart;
            int len = txtBox.SelectionLength;
            string t = txtBox.Text;
            if (len > 0)
            {
                txtBox.Text = t.Remove(pos, len);
                txtBox.SelectionStart = pos;
                return;
            }
            if (pos <= 0) return;
            int start = pos - 1;
            while (start > 0 && char.IsWhiteSpace(t[start])) start--;
            while (start > 0 && !char.IsWhiteSpace(t[start - 1])) start--;
            txtBox.Text = t.Remove(start, pos - start);
            txtBox.SelectionStart = start;
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_DPICHANGED)
            {
                int newDpi = (int)(m.WParam.ToInt64() & 0xFFFF);
                if (newDpi >= 96)
                {
                    s = newDpi / 96f;
                    MinimumSize = new Size(S(310), S(200));
                    accentBar.Height = S(4);
                    bottomBar.Height = S(42);
                    btnOpenMain.Width = S(84);
                    btnSave.Width = S(68);
                }
            }
            else if (m.Msg == WM_SETTINGCHANGE && IsHandleCreated)
            {
                BeginInvoke((Action)delegate { if (!IsDisposed) { ApplyTheme(); ApplyTitleBarTheme(); } });
            }
            base.WndProc(ref m);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            ApplyTitleBarTheme();
        }

        public void SetTheme(bool darkTheme, string style = "pure-white", string accent = "sage")
        {
            this.dark = darkTheme;
            if (!string.IsNullOrEmpty(style)) this.styleName = style;
            if (!string.IsNullOrEmpty(accent)) this.accentName = accent;
            ApplyTheme();
            if (IsHandleCreated) ApplyTitleBarTheme();
        }

        void ApplyTitleBarTheme()
        {
            try
            {
                int val = dark ? 1 : 0;
                if (DwmSetWindowAttribute(Handle, 20, ref val, sizeof(int)) != 0)
                    DwmSetWindowAttribute(Handle, 19, ref val, sizeof(int));
                int round = 2;
                DwmSetWindowAttribute(Handle, 33, ref round, sizeof(int));
                if (!SystemInformation.HighContrast)
                {
                    Color cap;
                    if (dark)
                    {
                        cap = styleName == "stationery" ? Color.FromArgb(29, 33, 29)
                            : styleName == "sage" ? Color.FromArgb(25, 33, 26)
                            : styleName == "warm-paper" ? Color.FromArgb(34, 32, 29)
                            : Color.FromArgb(27, 28, 29);
                    }
                    else
                    {
                        cap = styleName == "stationery" ? Color.FromArgb(236, 232, 221)
                            : styleName == "sage" ? Color.FromArgb(223, 229, 220)
                            : styleName == "warm-paper" ? Color.FromArgb(243, 242, 238)
                            : Color.FromArgb(245, 246, 247);
                    }
                    Color txt = dark ? Color.FromArgb(239, 236, 226) : Color.FromArgb(43, 46, 42);
                    int capRef = cap.R | (cap.G << 8) | (cap.B << 16);
                    int txtRef = txt.R | (txt.G << 8) | (txt.B << 16);
                    DwmSetWindowAttribute(Handle, 35, ref capRef, sizeof(int));
                    DwmSetWindowAttribute(Handle, 36, ref txtRef, sizeof(int));
                }
            }
            catch { }
        }

        void ResolveAccent(out Color accentBg, out Color accentFg)
        {
            if (dark)
            {
                switch (accentName)
                {
                    case "sand":
                        accentBg = Color.FromArgb(219, 182, 110);
                        accentFg = Color.FromArgb(34, 29, 19);
                        return;
                    case "terracotta":
                        accentBg = Color.FromArgb(212, 108, 78);
                        accentFg = Color.FromArgb(30, 22, 20);
                        return;
                    case "slate":
                        accentBg = Color.FromArgb(123, 153, 173);
                        accentFg = Color.FromArgb(22, 28, 32);
                        return;
                    default:
                        accentBg = Color.FromArgb(133, 148, 131);
                        accentFg = Color.FromArgb(24, 28, 24);
                        return;
                }
            }
            switch (accentName)
            {
                case "sand":
                    accentBg = Color.FromArgb(229, 194, 125);
                    accentFg = Color.FromArgb(43, 46, 42);
                    return;
                case "terracotta":
                    accentBg = Color.FromArgb(186, 80, 51);
                    accentFg = Color.FromArgb(250, 248, 242);
                    return;
                case "slate":
                    accentBg = Color.FromArgb(91, 118, 135);
                    accentFg = Color.FromArgb(250, 248, 242);
                    return;
                default:
                    accentBg = Color.FromArgb(100, 119, 98);
                    accentFg = Color.FromArgb(250, 248, 242);
                    return;
            }
        }

        void ApplyTheme()
        {
            if (SystemInformation.HighContrast)
            {
                BackColor = SystemColors.Window;
                txtBox.BackColor = SystemColors.Window;
                txtBox.ForeColor = SystemColors.WindowText;
                bottomBar.BackColor = SystemColors.Control;
                tip.ForeColor = SystemColors.GrayText;
                btnOpenMain.BackColor = SystemColors.ButtonFace;
                btnOpenMain.ForeColor = SystemColors.ControlText;
                btnOpenMain.FlatAppearance.BorderColor = SystemColors.WindowFrame;
                accentBar.BackColor = SystemColors.Highlight;
                btnSave.BackColor = SystemColors.Highlight;
                btnSave.ForeColor = SystemColors.HighlightText;
                return;
            }
            Color bg;
            Color barBg;
            if (dark)
            {
                bg = styleName == "stationery" ? Color.FromArgb(40, 44, 39)
                    : styleName == "sage" ? Color.FromArgb(36, 46, 37)
                    : styleName == "warm-paper" ? Color.FromArgb(44, 41, 37)
                    : Color.FromArgb(30, 31, 33);
                barBg = styleName == "stationery" ? Color.FromArgb(31, 35, 30)
                    : styleName == "sage" ? Color.FromArgb(27, 35, 28)
                    : styleName == "warm-paper" ? Color.FromArgb(36, 33, 30)
                    : Color.FromArgb(27, 28, 29);
            }
            else
            {
                bg = styleName == "stationery" || styleName == "sage" ? Color.FromArgb(248, 245, 235)
                    : styleName == "warm-paper" ? Color.FromArgb(253, 253, 251)
                    : Color.White;
                barBg = styleName == "stationery" ? Color.FromArgb(236, 232, 221)
                    : styleName == "sage" ? Color.FromArgb(223, 229, 220)
                    : styleName == "warm-paper" ? Color.FromArgb(243, 242, 238)
                    : Color.FromArgb(245, 246, 247);
            }
            Color fg = dark ? Color.FromArgb(240, 239, 234) : Color.FromArgb(35, 38, 36);
            Color accentBg, accentFg;
            ResolveAccent(out accentBg, out accentFg);
            BackColor = bg;
            txtBox.BackColor = bg;
            txtBox.ForeColor = fg;
            placeholder.BackColor = bg;
            placeholder.ForeColor = dark ? Color.FromArgb(135, 140, 134) : Color.FromArgb(140, 144, 138);
            bottomBar.BackColor = barBg;
            tip.ForeColor = dark ? Color.FromArgb(153, 158, 148) : Color.FromArgb(108, 112, 104);
            accentBar.BackColor = accentBg;
            btnSave.BackColor = accentBg;
            btnSave.ForeColor = accentFg;
            btnOpenMain.BackColor = dark ? Color.FromArgb(48, 52, 50) : (styleName == "pure-white" ? Color.White : Color.FromArgb(250, 248, 240));
            btnOpenMain.ForeColor = dark ? Color.FromArgb(225, 224, 214) : Color.FromArgb(58, 62, 56);
            btnOpenMain.FlatAppearance.BorderColor = dark ? Color.FromArgb(74, 80, 76) : Color.FromArgb(210, 212, 210);
        }

        public void PopupAtCorner()
        {
            Rectangle wa = Screen.FromPoint(Cursor.Position).WorkingArea;
            positioning = true;
            try
            {
                if (!hasCustomLocation || !wa.IntersectsWith(new Rectangle(this.Location, this.Size)))
                {
                    this.Location = new Point(wa.Right - this.Width - S(18), wa.Bottom - this.Height - S(18));
                }
            }
            finally { positioning = false; }
            if (!this.Visible) this.Show();
            this.Activate();
            this.txtBox.Focus();
        }

        void CommitNote(bool openInMain)
        {
            if (txtBox.ReadOnly) return;
            string content = this.txtBox.Text.Trim();
            if (string.IsNullOrEmpty(content))
            {
                this.Hide();
                if (openInMain && this.onSave != null) this.onSave("", true);
                return;
            }
            if (pendingContent == content)
            {
                DialogResult retry = MessageBox.Show(this,
                    "上次保存还未收到确认。再次提交可能产生重复笔记，是否重试？", Program.AppTitle,
                    MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
                // A late save acknowledgement can clear the draft while the dialog is open.
                if (retry != DialogResult.Yes || txtBox.Text.Trim() != content) return;
            }
            pendingContent = content;
            this.txtBox.ReadOnly = true;
            saveGuardTimer.Stop();
            saveGuardTimer.Start();
            this.Hide();
            if (this.onSave != null) this.onSave(content, openInMain);
        }

        public void FinishSave(bool saved)
        {
            saveGuardTimer.Stop();
            string committed = pendingContent;
            if (committed == null) return;
            pendingContent = null;
            txtBox.ReadOnly = false;
            // 保存超过 10 秒时输入框已提前解锁；只有内容未被再次编辑时才清空，避免误删新输入。
            if (saved)
            {
                if (txtBox.Text.Trim() == committed) txtBox.Clear();
            }
            else PopupAtCorner();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) saveGuardTimer.Dispose();
            base.Dispose(disposing);
        }
    }
}
