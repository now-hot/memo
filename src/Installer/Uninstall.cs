using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("卸载 备忘录")]
[assembly: AssemblyProduct("备忘录")]

namespace MemoUninstaller
{
    static class Program
    {
        public const string AppTitle = "备忘录";
        public const string RegAppKey = @"Software\KeleMemoApp";
        public const string RegUninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\KeleMemoApp";

        [DllImport("user32.dll")]
        static extern bool SetProcessDPIAware();

        [STAThread]
        static int Main(string[] args)
        {
            try { SetProcessDPIAware(); } catch { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool silent = false;
            bool deleteData = false;
            if (args != null)
            {
                foreach (string a in args)
                {
                    if (string.Equals(a, "/S", StringComparison.OrdinalIgnoreCase) || string.Equals(a, "--silent", StringComparison.OrdinalIgnoreCase))
                        silent = true;
                    if (string.Equals(a, "/DELETEDATA", StringComparison.OrdinalIgnoreCase))
                        deleteData = true;
                }
            }

            string installDir = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd('\\');
            string dataDir = ReadRegValue("DataDir");

            if (!silent)
            {
                using (UninstallForm form = new UninstallForm(installDir, dataDir))
                {
                    if (form.ShowDialog() != DialogResult.OK) return 0;
                    deleteData = form.DeleteUserData;
                }
            }

            bool created;
            using (new System.Threading.Mutex(false, @"Local\KeleMemoApp_SingleInstance", out created))
            {
                if (!created)
                {
                    if (!silent) MessageBox.Show("备忘录正在运行。请保存草稿，从系统托盘退出备忘录后重试卸载。",
                        AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return 1;
                }
                PerformUninstall(installDir, dataDir, deleteData, silent);
            }
            return 0;
        }

        static string ReadRegValue(string name)
        {
            try
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(RegAppKey, false))
                {
                    if (k != null) return Convert.ToString(k.GetValue(name, ""));
                }
            }
            catch { }
            return "";
        }

        static void PerformUninstall(string installDir, string dataDir, bool deleteData, bool silent)
        {
            string mainExe = Path.Combine(installDir, AppTitle + ".exe");

            // 2. 删除桌面和开始菜单快捷方式
            TryDeleteFile(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), AppTitle + ".lnk"));
            TryDeleteFile(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), AppTitle + ".lnk"));

            // 3. 清理 WebView2 缓存目录
            string cacheDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "KeleMemoApp");
            TryDeleteDir(cacheDir);

            // 4. 若用户明确勾选删除个人数据，且目录安全，则删除数据文件夹
            if (deleteData && !string.IsNullOrWhiteSpace(dataDir) && IsSafeDirToDelete(dataDir))
            {
                TryDeleteDir(dataDir);
            }

            // 5. 清理注册表项
            try { Registry.CurrentUser.DeleteSubKeyTree(RegUninstallKey, false); } catch { }
            try { Registry.CurrentUser.DeleteSubKeyTree(RegAppKey, false); } catch { }

            // 6. 仅精准删除本应用的文件与 app 子目录；绝不对用户自定义安装目录执行递归 rmdir /s
            TryDeleteDir(Path.Combine(installDir, "app"));
            TryDeleteFile(mainExe);

            if (!silent)
            {
                MessageBox.Show("「备忘录」已成功从您的电脑卸载。", "卸载完成", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }

            // 7. 通过独立临时脚本仅删除自身 Uninstall.exe，并仅当安装目录已完全为空时移除空目录（无 /s）
            ScheduleSelfCleanup(Application.ExecutablePath, IsSafeDirToDelete(installDir) ? installDir : null);
        }

        static void ScheduleSelfCleanup(string selfExe, string emptyDirCandidate)
        {
            try
            {
                string batPath = Path.Combine(Path.GetTempPath(), "memo_uninst_" + Guid.NewGuid().ToString("N") + ".cmd");
                StringBuilder sb = new StringBuilder();
                sb.AppendLine("@echo off");
                sb.AppendLine("chcp 65001 > nul");
                sb.AppendLine("ping 127.0.0.1 -n 2 > nul");
                sb.Append("del /f /q ").Append(QuoteCmdPath(selfExe)).AppendLine(" > nul 2>&1");
                if (!string.IsNullOrEmpty(emptyDirCandidate))
                {
                    // rmdir without /s only removes the directory if it is completely empty.
                    sb.Append("rmdir ").Append(QuoteCmdPath(emptyDirCandidate)).AppendLine(" > nul 2>&1");
                }
                sb.AppendLine("del /f /q \"%~f0\" > nul 2>&1");
                File.WriteAllText(batPath, sb.ToString(), new UTF8Encoding(false));

                ProcessStartInfo psi = new ProcessStartInfo("cmd.exe", "/c \"" + batPath + "\"");
                psi.CreateNoWindow = true;
                psi.UseShellExecute = false;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(psi);
            }
            catch { }
        }

        static string QuoteCmdPath(string path)
        {
            return "\"" + (path ?? "").Replace("\"", "").Replace("%", "%%") + "\"";
        }

        static bool IsSafeDirToDelete(string dir)
        {
            try
            {
                string full = Path.GetFullPath(dir).TrimEnd('\\');
                if (full.Length <= 4) return false; // 绝不删除盘符根目录
                string[] protectedDirs = new string[]
                {
                    Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                    Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
                    Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                    Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                    Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                    Environment.GetFolderPath(Environment.SpecialFolder.Windows)
                };
                foreach (string pd in protectedDirs)
                {
                    if (!string.IsNullOrEmpty(pd) && string.Equals(full, pd.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                        return false;
                }
                return true;
            }
            catch { return false; }
        }

        static void TryDeleteFile(string p) { try { if (File.Exists(p)) File.Delete(p); } catch { } }
        static void TryDeleteDir(string d) { try { if (Directory.Exists(d)) Directory.Delete(d, true); } catch { } }
    }

    sealed class UninstallForm : Form
    {
        public bool DeleteUserData { get; private set; }
        readonly CheckBox chkData;
        float s = 1f;

        int S(int v) { return (int)Math.Round(v * s); }

        public UninstallForm(string installDir, string dataDir)
        {
            using (Graphics g = CreateGraphics()) s = g.DpiX / 96f;

            Text = "卸载 备忘录";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(S(440), S(215));
            BackColor = Color.FromArgb(248, 245, 235);
            Font = new Font("Microsoft YaHei UI", 9.5f);
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            Label title = new Label
            {
                Text = "确定要卸载「备忘录」吗？",
                Font = new Font("Microsoft YaHei UI", 12f, FontStyle.Bold),
                ForeColor = Color.FromArgb(43, 46, 42),
                Location = new Point(S(24), S(22)),
                AutoSize = true
            };

            Label sub = new Label
            {
                Text = "卸载将移除桌面与开始菜单快捷方式及程序文件。\r\n默认情况下，您记录的所有备忘录和图片都会安全保留。",
                ForeColor = Color.FromArgb(91, 96, 89),
                Location = new Point(S(24), S(56)),
                Size = new Size(S(392), S(44))
            };

            chkData = new CheckBox
            {
                Text = string.IsNullOrEmpty(dataDir) ? "同时删除个人备忘录数据" : ("同时删除个人备忘录数据 (" + dataDir + ")"),
                ForeColor = Color.FromArgb(179, 72, 50),
                Location = new Point(S(26), S(112)),
                Size = new Size(S(390), S(36)),
                Checked = false,
                Visible = !string.IsNullOrEmpty(dataDir) && Directory.Exists(dataDir)
            };

            Button btnCancel = new Button
            {
                Text = "取消",
                Location = new Point(S(236), S(162)),
                Size = new Size(S(84), S(34)),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(250, 248, 240),
                ForeColor = Color.FromArgb(43, 46, 42),
                Cursor = Cursors.Hand,
                DialogResult = DialogResult.Cancel
            };
            btnCancel.FlatAppearance.BorderColor = Color.FromArgb(206, 200, 184);

            Button btnOk = new Button
            {
                Text = "立即卸载",
                Location = new Point(S(330), S(162)),
                Size = new Size(S(88), S(34)),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(194, 83, 56),
                ForeColor = Color.FromArgb(250, 248, 242),
                Cursor = Cursors.Hand,
                Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold)
            };
            btnOk.FlatAppearance.BorderSize = 0;
            btnOk.FlatAppearance.MouseOverBackColor = Color.FromArgb(172, 68, 44);
            btnOk.Click += delegate
            {
                if (chkData.Checked)
                {
                    DialogResult r = MessageBox.Show("您勾选了删除个人备忘录数据，删除后无法恢复！\r\n确定要连同笔记数据一起彻底删除吗？", "确认删除数据", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
                    if (r != DialogResult.Yes) return;
                }
                DeleteUserData = chkData.Checked;
                DialogResult = DialogResult.OK;
            };

            CancelButton = btnCancel;
            Controls.AddRange(new Control[] { title, sub, chkData, btnCancel, btnOk });
        }
    }
}
