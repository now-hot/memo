using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace MemoV2
{
    // The stock drop-down recalculates its padding for an image column, even when hidden.
    internal sealed class TrayMenu : ContextMenuStrip
    {
        readonly int verticalInset;
        public TrayMenu(int verticalInset)
        {
            this.verticalInset = verticalInset;
            Padding = DefaultPadding;
        }

        protected override Padding DefaultPadding { get { return new Padding(1, verticalInset, 1, verticalInset); } }
    }

    internal sealed class TrayMenuRenderer : ToolStripRenderer
    {
        bool dark;
        string styleName = "pure-white";
        string accentName = "sage";

        public void SetTheme(bool darkTheme, string style = "pure-white", string accent = "sage")
        {
            this.dark = darkTheme;
            if (!string.IsNullOrEmpty(style)) this.styleName = style;
            if (!string.IsNullOrEmpty(accent)) this.accentName = accent;
        }

        protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e)
        {
            Color bg;
            if (SystemInformation.HighContrast) bg = SystemColors.Menu;
            else if (dark)
            {
                bg = styleName == "stationery" ? Color.FromArgb(35, 39, 34)
                    : styleName == "sage" ? Color.FromArgb(31, 40, 32)
                    : styleName == "warm-paper" ? Color.FromArgb(38, 36, 32)
                    : Color.FromArgb(30, 31, 33);
            }
            else
            {
                bg = styleName == "stationery" || styleName == "sage" ? Color.FromArgb(248, 245, 235)
                    : styleName == "warm-paper" ? Color.FromArgb(253, 253, 251)
                    : Color.White;
            }
            e.Graphics.Clear(bg);
        }

        protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e)
        {
            Color edge = SystemInformation.HighContrast
                ? SystemColors.MenuText
                : (dark ? Color.FromArgb(62, 66, 64)
                    : (styleName == "pure-white" ? Color.FromArgb(216, 219, 221) : Color.FromArgb(214, 208, 192)));
            using (Pen pen = new Pen(edge))
                e.Graphics.DrawRectangle(pen, 0, 0, e.ToolStrip.Width - 1, e.ToolStrip.Height - 1);
        }

        static void RoundedBox(Graphics g, RectangleF rect, float radius, Color fill, Color edge)
        {
            float d = radius * 2;
            using (GraphicsPath path = new GraphicsPath())
            {
                path.AddArc(rect.Left, rect.Top, d, d, 180, 90);
                path.AddArc(rect.Right - d, rect.Top, d, d, 270, 90);
                path.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0, 90);
                path.AddArc(rect.Left, rect.Bottom - d, d, d, 90, 90);
                path.CloseFigure();
                using (SolidBrush brush = new SolidBrush(fill)) g.FillPath(brush, path);
                if (!edge.IsEmpty)
                    using (Pen pen = new Pen(edge)) g.DrawPath(pen, path);
            }
        }

        void ResolveAccentPalette(out Color hoverLight, out Color pressLight, out Color hoverDark, out Color pressDark, out Color iconLight, out Color iconDark)
        {
            switch (accentName)
            {
                case "sand":
                    hoverLight = Color.FromArgb(245, 236, 208); pressLight = Color.FromArgb(236, 222, 182);
                    hoverDark = Color.FromArgb(62, 55, 38); pressDark = Color.FromArgb(74, 65, 44);
                    iconLight = Color.FromArgb(148, 110, 38); iconDark = Color.FromArgb(229, 194, 125);
                    return;
                case "terracotta":
                    hoverLight = Color.FromArgb(246, 228, 222); pressLight = Color.FromArgb(238, 212, 203);
                    hoverDark = Color.FromArgb(64, 42, 37); pressDark = Color.FromArgb(78, 48, 42);
                    iconLight = Color.FromArgb(174, 76, 50); iconDark = Color.FromArgb(223, 122, 94);
                    return;
                case "slate":
                    hoverLight = Color.FromArgb(224, 232, 238); pressLight = Color.FromArgb(210, 222, 230);
                    hoverDark = Color.FromArgb(44, 54, 62); pressDark = Color.FromArgb(54, 66, 76);
                    iconLight = Color.FromArgb(82, 112, 132); iconDark = Color.FromArgb(142, 178, 199);
                    return;
                default:
                    hoverLight = Color.FromArgb(226, 232, 223); pressLight = Color.FromArgb(215, 223, 212);
                    hoverDark = Color.FromArgb(49, 57, 48); pressDark = Color.FromArgb(58, 68, 56);
                    iconLight = Color.FromArgb(88, 104, 86); iconDark = Color.FromArgb(169, 188, 166);
                    return;
            }
        }

        protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e)
        {
            if (!e.Item.Enabled) return;
            if (!e.Item.Selected && !e.Item.Pressed) return;
            Color hoverLight, pressLight, hoverDark, pressDark, iconLight, iconDark;
            ResolveAccentPalette(out hoverLight, out pressLight, out hoverDark, out pressDark, out iconLight, out iconDark);
            Color edge = Color.Empty, fill;
            bool pressed = e.Item.Pressed;
            if (SystemInformation.HighContrast) fill = SystemColors.Highlight;
            else if (dark)
            {
                if (e.Item.Name == "quick")
                {
                    fill = pressed ? Color.FromArgb(72, 63, 42) : Color.FromArgb(58, 52, 36);
                    edge = Color.FromArgb(108, 92, 56);
                }
                else if (e.Item.Name == "exit")
                    fill = pressed ? Color.FromArgb(76, 46, 39) : Color.FromArgb(62, 40, 35);
                else
                    fill = pressed ? pressDark : hoverDark;
            }
            else if (e.Item.Name == "quick")
            {
                fill = pressed ? Color.FromArgb(236, 218, 174) : Color.FromArgb(243, 230, 196);
                edge = Color.FromArgb(219, 182, 110);
            }
            else if (e.Item.Name == "exit") fill = pressed ? Color.FromArgb(240, 212, 203) : Color.FromArgb(247, 228, 221);
            else fill = pressed ? pressLight : hoverLight;

            Graphics g = e.Graphics;
            float s = g.DpiX / 96f;
            GraphicsState state = g.Save();
            g.SmoothingMode = SmoothingMode.AntiAlias;
            RoundedBox(g, new RectangleF(5 * s, s, e.Item.Width - 10 * s, e.Item.Height - 2 * s), 6 * s, fill, edge);
            g.Restore(state);
        }

        void DrawIcon(Graphics g, ToolStripItem item, Color ink, float scale)
        {
            GraphicsState state = g.Save();
            g.TranslateTransform(15 * scale, (item.Height - 16 * scale) / 2f);
            g.ScaleTransform(scale, scale);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (Pen pen = new Pen(ink, 1.4f))
            {
                pen.StartCap = pen.EndCap = LineCap.Round;
                pen.LineJoin = LineJoin.Round;
                if (item.Name == "exit")
                {
                    g.DrawLine(pen, 4, 4, 12, 12);
                    g.DrawLine(pen, 12, 4, 4, 12);
                }
                else if (item.Name == "quick")
                {
                    using (GraphicsPath sheet = new GraphicsPath())
                    {
                        sheet.AddLines(new PointF[] { new PointF(10,3), new PointF(3,3), new PointF(2,4),
                            new PointF(2,14), new PointF(3,15), new PointF(10,15), new PointF(13,12), new PointF(13,8) });
                        if (!SystemInformation.HighContrast)
                            using (SolidBrush tint = new SolidBrush(Color.FromArgb(44, ink))) g.FillPath(tint, sheet);
                        g.DrawPath(pen, sheet);
                    }
                    g.DrawLines(pen, new Point[] { new Point(10, 14), new Point(10, 12), new Point(12, 12) });
                    g.DrawLines(pen, new Point[] { new Point(9, 6), new Point(13, 2), new Point(15, 4), new Point(11, 8), new Point(8, 9), new Point(9, 6) });
                }
                else if (item.Name == "desktop")
                {
                    using (GraphicsPath card = new GraphicsPath())
                    {
                        card.AddLines(new PointF[] { new PointF(2.5f, 2), new PointF(13.5f, 2), new PointF(13.5f, 10.5f),
                            new PointF(9.5f, 14.5f), new PointF(2.5f, 14.5f) });
                        card.CloseFigure();
                        g.DrawPath(pen, card);
                    }
                    g.DrawLines(pen, new PointF[] { new PointF(9.5f, 14.5f), new PointF(9.5f, 10.5f), new PointF(13.5f, 10.5f) });
                }
                else
                {
                    RoundedBox(g, new RectangleF(2.5f, 1.5f, 11, 13), 2, Color.Transparent, ink);
                    g.DrawLine(pen, 5, 6, 11, 6);
                    g.DrawLine(pen, 5, 9.5f, 9, 9.5f);
                }
            }
            g.Restore(state);
        }

        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
        {
            if (e.Text != e.Item.Text) return;
            ToolStripMenuItem item = (ToolStripMenuItem)e.Item;
            Graphics g = e.Graphics;
            float s = g.DpiX / 96f;
            bool selected = item.Enabled && (item.Selected || item.Pressed);
            bool contrast = SystemInformation.HighContrast;
            Color hoverLight, pressLight, hoverDark, pressDark, iconLight, iconDark;
            ResolveAccentPalette(out hoverLight, out pressLight, out hoverDark, out pressDark, out iconLight, out iconDark);
            Color systemInk = !item.Enabled ? SystemColors.GrayText : (selected ? SystemColors.HighlightText : SystemColors.MenuText);
            Color ink = contrast ? systemInk : (!item.Enabled ? (dark ? Color.FromArgb(116, 120, 114) : Color.FromArgb(156, 160, 154)) : (dark ? Color.FromArgb(239, 236, 226) : Color.FromArgb(43, 46, 42)));
            Color icon = contrast ? systemInk : (!item.Enabled ? ink : (dark ? iconDark : iconLight));
            if (!contrast && item.Name == "quick") icon = dark ? Color.FromArgb(229, 194, 125) : Color.FromArgb(150, 108, 34);
            if (!contrast && item.Name == "exit")
            {
                ink = selected
                    ? (dark ? Color.FromArgb(226, 128, 107) : Color.FromArgb(179, 72, 50))
                    : (dark ? Color.FromArgb(176, 174, 166) : Color.FromArgb(100, 102, 96));
                icon = selected ? ink : (dark ? Color.FromArgb(156, 152, 144) : Color.FromArgb(124, 122, 114));
            }
            DrawIcon(g, item, icon, s);
            int right = item.Width - (int)Math.Round(13 * s);
            const TextFormatFlags flags = TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix |
                TextFormatFlags.SingleLine | TextFormatFlags.NoPadding;
            string shortcut = item.ShortcutKeyDisplayString;
            if (!string.IsNullOrEmpty(shortcut))
            {
                using (Font font = new Font("Segoe UI", Math.Max(8f, e.TextFont.SizeInPoints - 1)))
                {
                    Size text = TextRenderer.MeasureText(g, shortcut, font, Size.Empty, flags);
                    int width = text.Width + (int)Math.Ceiling(12 * s);
                    int height = Math.Max(text.Height, (int)Math.Round(18 * s));
                    Rectangle cap = new Rectangle(right - width, (item.Height - height) / 2, width, height);
                    Color fill = contrast ? Color.Transparent : dark
                        ? (selected ? Color.FromArgb(82, 72, 48) : Color.FromArgb(46, 51, 45))
                        : (selected ? Color.FromArgb(238, 220, 176) : Color.FromArgb(238, 234, 222));
                    Color edge = contrast ? systemInk : dark
                        ? (selected ? Color.FromArgb(128, 110, 68) : Color.FromArgb(72, 78, 70))
                        : (selected ? Color.FromArgb(208, 174, 106) : Color.FromArgb(214, 208, 192));
                    Color textColor = contrast ? systemInk : dark
                        ? (selected ? Color.FromArgb(229, 194, 125) : Color.FromArgb(182, 186, 176))
                        : (selected ? Color.FromArgb(120, 86, 26) : Color.FromArgb(92, 96, 89));
                    GraphicsState state = g.Save();
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    RoundedBox(g, cap, 4 * s, fill, edge);
                    g.Restore(state);
                    TextRenderer.DrawText(g, shortcut, font, cap, textColor, flags | TextFormatFlags.HorizontalCenter);
                    right = cap.Left - (int)Math.Round(20 * s);
                }
            }
            int left = (int)Math.Round(41 * s);
            TextRenderer.DrawText(g, e.Text, e.TextFont, Rectangle.FromLTRB(left, 0, right, item.Height), ink, flags);
        }

        protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e)
        {
            int inset = (int)Math.Round(14 * e.Graphics.DpiX / 96f);
            int y = e.Item.Height / 2;
            Color line = SystemInformation.HighContrast
                ? SystemColors.MenuText
                : (dark ? Color.FromArgb(58, 64, 56) : Color.FromArgb(224, 218, 204));
            using (Pen pen = new Pen(line))
                e.Graphics.DrawLine(pen, inset, y, e.Item.Width - inset, y);
        }
    }
}
