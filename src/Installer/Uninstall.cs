using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using MemoV2;

#if !HOST_TESTS
[assembly: AssemblyTitle("卸载 备忘录")]
[assembly: AssemblyProduct("备忘录")]
#endif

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
            bool registered = IsRegisteredHere(installDir);
            string dataDir = registered ? ReadRegValue("DataDir") : "";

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
                try
                {
                    if (registered != IsRegisteredHere(installDir) || (registered &&
                        !dataDir.Equals(ReadRegValue("DataDir"), StringComparison.OrdinalIgnoreCase)))
                        throw new IOException("安装或数据目录已经变更，请重新启动卸载程序。");
                    PerformUninstall(installDir, dataDir, registered, deleteData, silent);
                }
                catch (Exception ex)
                {
                    if (!silent) MessageBox.Show("卸载未完成：" + ex.Message, AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return 1;
                }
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

        static bool IsRegisteredHere(string installDir)
        {
            try { return installDir.Equals(StoragePaths.Normalize(ReadRegValue("InstallDir")), StringComparison.OrdinalIgnoreCase); }
            catch { return false; }
        }

        static void PerformUninstall(string installDir, string dataDir, bool registered, bool deleteData, bool silent)
        {
            StoragePaths.RequireDirectPath(StoragePaths.Normalize(installDir));
            using (Stream manifest = Assembly.GetExecutingAssembly().GetManifestResourceStream("program-files.txt"))
            {
                if (manifest == null) throw new IOException("无法确认程序文件清单，已停止卸载。");
                if (deleteData)
                {
                    if (!registered) throw new IOException("此程序不是当前注册的安装副本，未删除数据。");
                    DeleteLibrary(installDir, dataDir);
                }
                using (StreamReader reader = new StreamReader(manifest, Encoding.UTF8))
                    DeleteProgramFiles(installDir, reader);
            }

            if (registered)
            {
                string config = Path.Combine(installDir, "app", "storage.json");
                var cfg = ReadConfig(config);
                if (cfg != null && cfg.Count == 1 && cfg.ContainsKey("dataDir") &&
                    dataDir.Equals(Convert.ToString(cfg["dataDir"]), StringComparison.OrdinalIgnoreCase))
                    File.Delete(config);
                RemoveEmptyDirectory(Path.Combine(installDir, "app"));
                string mainExe = Path.Combine(installDir, AppTitle + ".exe");
                DeleteShortcut(Environment.SpecialFolder.DesktopDirectory, mainExe);
                DeleteShortcut(Environment.SpecialFolder.Programs, mainExe);
                Registry.CurrentUser.DeleteSubKeyTree(RegUninstallKey, false);
                Registry.CurrentUser.DeleteSubKeyTree(RegAppKey, false);
            }

            if (!silent)
            {
                MessageBox.Show("「备忘录」已成功从您的电脑卸载。", "卸载完成", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }

            // 7. 通过独立临时脚本仅删除自身 Uninstall.exe，并仅当安装目录已完全为空时移除空目录（无 /s）
            ScheduleSelfCleanup(Application.ExecutablePath, IsSafeDirToDelete(installDir) ? installDir : null);
        }

        static Dictionary<string, object> ReadConfig(string path)
        {
            if (!File.Exists(path)) return null;
            StoragePaths.RequireDirectPath(path);
            try
            {
                if (new FileInfo(path).Length > 65536) return null;
                return new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(path));
            }
            catch (ArgumentException) { return null; }
            catch (InvalidOperationException) { return null; }
        }

        internal static void DeleteLibrary(string installDir, string dataDir)
        {
            dataDir = StoragePaths.Normalize(dataDir);
            if (!IsSafeDirToDelete(dataDir)) throw new IOException("数据目录受保护，未删除数据。");
            StoragePaths.ValidateDataLocation(installDir, dataDir);
            if (!Directory.Exists(dataDir)) return;
            var files = new List<string>();
            string library = Path.Combine(dataDir, StoragePaths.LibraryDirName);
            // 拆分存储的 manifest 排在最前，倒序删除时最后删，中途失败下次仍能识别。
            bool split = StoragePaths.IsSplitLibrary(dataDir);
            if (split) StoragePaths.ListLibraryFiles(library, files, true);
            foreach (string name in new[] { "store.json", "store.backup.json" })
            {
                string path = Path.Combine(dataDir, name);
                if (StoragePaths.IsLibrary(path)) files.Add(path);
            }
            var tempLibraries = new List<string>();
            if (files.Count > 0)
            {
                foreach (string dir in Directory.GetDirectories(dataDir))
                {
                    if (!StoragePaths.IsLibraryTempDirName(Path.GetFileName(dir))) continue;
                    StoragePaths.ListLibraryFiles(dir, files, true);
                    tempLibraries.Add(dir);
                }
            }
            string media = Path.Combine(dataDir, "media");
            if (files.Count == 0)
            {
                // 打开过但还没保存笔记时，目录里只有应用自己的窗口状态和便利贴草稿。
                List<string> owned;
                if (!StoragePaths.TryListAppOwnedFiles(dataDir, out owned))
                    throw new IOException("无法确认此目录包含备忘录数据，未删除文件。请取消勾选删除个人数据后重试。");
                foreach (string path in owned) StoragePaths.RequireDirectPath(path);
                foreach (string path in owned) File.Delete(path);
                RemoveEmptyDirectory(media);
                RemoveEmptyDirectory(dataDir);
                return;
            }
            if (Directory.Exists(media))
            {
                foreach (string path in Directory.GetFiles(media))
                    if (StoragePaths.IsMediaFile(Path.GetFileName(path))) files.Add(path);
            }
            string window = Path.Combine(dataDir, "window.json");
            var state = ReadConfig(window);
            if (state != null && state.ContainsKey("desktopMonitor") && state.ContainsKey("desktopHasPos"))
                files.Add(window);
            foreach (string path in Directory.GetFiles(dataDir, "desktop-sticky*.txt"))
            {
                string name = Path.GetFileName(path);
                if (name.Equals(StoragePaths.DesktopDraftFile, StringComparison.OrdinalIgnoreCase) ||
                    Regex.IsMatch(name, @"\Adesktop-sticky\.migrated-[0-9]{14}\.txt\z", RegexOptions.IgnoreCase))
                    files.Add(path);
            }
            foreach (string path in files) StoragePaths.RequireDirectPath(path);
            // Keep the identifying store until its attachments have been removed.
            for (int i = files.Count - 1; i >= 0; i--) File.Delete(files[i]);
            tempLibraries.Add(library);
            foreach (string dir in tempLibraries)
            {
                RemoveEmptyDirectory(Path.Combine(dir, "notes"));
                RemoveEmptyDirectory(Path.Combine(dir, "vaults"));
                RemoveEmptyDirectory(dir);
            }
            RemoveEmptyDirectory(media);
            RemoveEmptyDirectory(dataDir);
        }

        internal static void DeleteProgramFiles(string installDir, TextReader manifest)
        {
            var dirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            string line;
            while ((line = manifest.ReadLine()) != null)
            {
                if (line.Length < 66 || line[64] != '\t') throw new IOException("无法读取程序文件清单。");
                string path = Path.GetFullPath(Path.Combine(installDir, line.Substring(65)));
                if (!path.StartsWith(installDir + "\\", StringComparison.OrdinalIgnoreCase))
                    throw new IOException("程序文件清单路径无效。");
                if (!File.Exists(path)) continue;
                StoragePaths.RequireDirectPath(path);
                using (SHA256 sha = SHA256.Create())
                using (Stream input = File.OpenRead(path))
                {
                    string hash = BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "");
                    if (!hash.Equals(line.Substring(0, 64), StringComparison.OrdinalIgnoreCase)) continue;
                }
                File.Delete(path);
                for (string dir = Path.GetDirectoryName(path); dir != null && dir.Length > installDir.Length; dir = Path.GetDirectoryName(dir))
                    dirs.Add(dir);
            }
            var ordered = new List<string>(dirs);
            ordered.Sort((a, b) => b.Length.CompareTo(a.Length));
            foreach (string dir in ordered) RemoveEmptyDirectory(dir);
        }

        static void RemoveEmptyDirectory(string dir)
        {
            try
            {
                StoragePaths.RequireDirectPath(dir);
                Directory.Delete(dir);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        static void DeleteShortcut(Environment.SpecialFolder folder, string target)
        {
            object shell = null, shortcut = null;
            try
            {
                string path = Path.Combine(Environment.GetFolderPath(folder), AppTitle + ".lnk");
                if (!File.Exists(path)) return;
                StoragePaths.RequireDirectPath(path);
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                shell = Activator.CreateInstance(shellType);
                shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { path });
                object current = shortcut.GetType().InvokeMember("TargetPath", BindingFlags.GetProperty, null, shortcut, null);
                if (target.Equals(Convert.ToString(current), StringComparison.OrdinalIgnoreCase)) File.Delete(path);
            }
            catch { }
            finally
            {
                if (shortcut != null && Marshal.IsComObject(shortcut)) Marshal.ReleaseComObject(shortcut);
                if (shell != null && Marshal.IsComObject(shell)) Marshal.ReleaseComObject(shell);
            }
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

            bool showData = !string.IsNullOrEmpty(dataDir) && Directory.Exists(dataDir);
            chkData = new CheckBox
            {
                Text = "同时删除个人备忘录数据",
                ForeColor = Color.FromArgb(179, 72, 50),
                Location = new Point(S(26), S(108)),
                AutoSize = true,
                Checked = false,
                Visible = showData
            };

            // 路径单独一行显示，避免长路径把复选框文字折成两行导致与勾选框错位。
            Label dataPath = new Label
            {
                Text = dataDir ?? "",
                ForeColor = Color.FromArgb(128, 132, 124),
                Font = new Font("Microsoft YaHei UI", 8.5f),
                Location = new Point(S(44), S(134)),
                Size = new Size(S(372), S(20)),
                AutoEllipsis = true,
                Visible = showData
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
            Controls.AddRange(new Control[] { title, sub, chkData, dataPath, btnCancel, btnOk });
        }
    }
}
