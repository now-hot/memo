using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;
using MemoV2;

#if !HOST_TESTS
[assembly: AssemblyTitle("备忘录 安装程序")]
[assembly: AssemblyDescription("备忘录 一键安装程序 (MemoUpdate/1)")]
[assembly: AssemblyProduct("备忘录")]
#endif

namespace MemoInstaller
{
    static class Program
    {
        public const string AppTitle = "备忘录";
        public const string AppVersion = BuildVersion.Current;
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

            InstallOptions opts = ParseArgs(args);
            if (opts.Update)
            {
                try
                {
                    InstallEngine.RunUpdate(opts);
                    return 0;
                }
                catch (Exception ex)
                {
                    MessageBox.Show(ex.Message, "备忘录更新", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return 1;
                }
            }
            if (opts.Silent)
            {
                try
                {
                    InstallEngine.RunInstall(opts, null);
                    return 0;
                }
                catch (Exception ex)
                {
                    Console.Error.WriteLine(ex.Message);
                    return 1;
                }
            }

            Application.Run(new SetupForm(opts));
            return 0;
        }

        public static InstallOptions ParseArgs(string[] args)
        {
            string defaultInstall = ReadReg("InstallDir");
            if (string.IsNullOrWhiteSpace(defaultInstall))
            {
                defaultInstall = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", AppTitle);
            }

            string defaultData = ReadReg("DataDir");
            if (string.IsNullOrWhiteSpace(defaultData))
            {
                defaultData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), AppTitle + "数据");
            }

            bool filesOnly = args != null && Array.Exists(args, a => string.Equals(a, "/UPDATEFILES", StringComparison.OrdinalIgnoreCase));
            bool update = filesOnly || (args != null && Array.Exists(args, a => string.Equals(a, "/UPDATE", StringComparison.OrdinalIgnoreCase)));
            InstallOptions o = new InstallOptions
            {
                Update = update,
                UpdateFilesOnly = filesOnly,
                InstallDir = update ? null : defaultInstall,
                DataDir = defaultData,
                DesktopShortcut = true,
                StartMenuShortcut = true,
                LaunchAfter = true,
                Silent = false
            };

            if (args != null)
            {
                foreach (string a in args)
                {
                    if (string.Equals(a, "/S", StringComparison.OrdinalIgnoreCase)) o.Silent = true;
                    else if (a.StartsWith("/WAITPID=", StringComparison.OrdinalIgnoreCase)) int.TryParse(a.Substring(9), out o.WaitPid);
                    else if (string.Equals(a, "/NOLAUNCH", StringComparison.OrdinalIgnoreCase)) o.LaunchAfter = false;
                    else if (string.Equals(a, "/NODESKTOP", StringComparison.OrdinalIgnoreCase)) o.DesktopShortcut = false;
                    else if (string.Equals(a, "/NOSTARTMENU", StringComparison.OrdinalIgnoreCase)) o.StartMenuShortcut = false;
                    else if (a.StartsWith("/INSTALLDIR=", StringComparison.OrdinalIgnoreCase)) o.InstallDir = a.Substring(12).Trim('"');
                    else if (a.StartsWith("/DATADIR=", StringComparison.OrdinalIgnoreCase)) o.DataDir = a.Substring(9).Trim('"');
                }
            }
            return o;
        }

        static string ReadReg(string name)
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
    }

    sealed class InstallOptions
    {
        public string InstallDir;
        public string DataDir;
        public bool DesktopShortcut;
        public bool StartMenuShortcut;
        public bool LaunchAfter;
        public bool Silent;
        public bool Update;
        public bool UpdateFilesOnly;
        public int WaitPid;
    }

    static class InstallEngine
    {
        public static bool IsWebView2Installed()
        {
            string[] keys = new string[]
            {
                @"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
                @"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
            };
            foreach (string kp in keys)
            {
                try
                {
                    using (RegistryKey k = Registry.LocalMachine.OpenSubKey(kp, false))
                    {
                        if (k != null && !string.IsNullOrEmpty(Convert.ToString(k.GetValue("pv", "")))) return true;
                    }
                }
                catch { }
                try
                {
                    using (RegistryKey k = Registry.CurrentUser.OpenSubKey(kp, false))
                    {
                        if (k != null && !string.IsNullOrEmpty(Convert.ToString(k.GetValue("pv", "")))) return true;
                    }
                }
                catch { }
            }
            return false;
        }

        public static void EnsureWebView2(Action<int, string> report)
        {
            if (IsWebView2Installed()) return;
            if (report != null) report(10, "正在下载 Microsoft Edge WebView2 运行时组件…");
            string tmpExe = Path.Combine(Path.GetTempPath(), "MicrosoftEdgeWebview2Setup_" + Guid.NewGuid().ToString("N") + ".exe");
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            try
            {
                using (WebClient wc = new WebClient())
                {
                    wc.DownloadFile("https://go.microsoft.com/fwlink/p/?LinkId=2124703", tmpExe);
                }
                if (report != null) report(20, "正在安装 WebView2 运行时组件…");
                using (Process p = Process.Start(new ProcessStartInfo(tmpExe, "/silent /install") { UseShellExecute = true }))
                {
                    if (p != null) p.WaitForExit();
                }
                if (!IsWebView2Installed())
                {
                    throw new IOException("Microsoft Edge WebView2 运行时安装未完成，请手动安装后重试。");
                }
            }
            finally
            {
                try { if (File.Exists(tmpExe)) File.Delete(tmpExe); } catch { }
            }
        }

        public static string NormalizePath(string p)
        {
            return StoragePaths.Normalize(p.Trim());
        }

        public static void RunUpdate(InstallOptions opts)
        {
            if ((!opts.UpdateFilesOnly && opts.WaitPid <= 0) || string.IsNullOrWhiteSpace(opts.InstallDir) || !Path.IsPathRooted(opts.InstallDir))
                throw new InvalidOperationException("缺少更新所需的进程编号或程序目录。请从备忘录设置中重新检查更新。");
            // 旧版安装器允许装在盘符根目录（如 D:\）。更新只替换已存在的程序文件，因此不套用新安装的根目录限制。
            string installDir = Path.GetFullPath(opts.InstallDir.Trim());
            if (!installDir.Equals(Path.GetPathRoot(installDir), StringComparison.OrdinalIgnoreCase)) installDir = installDir.TrimEnd('\\');
            StoragePaths.RequireDirectPath(installDir);
            string targetExe = Path.Combine(installDir, Program.AppTitle + ".exe");
            if (!File.Exists(targetExe)) throw new FileNotFoundException("在指定目录中找不到要更新的备忘录程序。", targetExe);
            if (opts.UpdateFilesOnly)
            {
                ReplaceProgramFiles(installDir);
                return;
            }

            Process host = null;
            try { host = Process.GetProcessById(opts.WaitPid); } catch (ArgumentException) { }
            if (host != null)
            {
                using (host)
                {
                    if (!host.WaitForExit(30000)) throw new IOException("备忘录尚未退出。请回到应用后重试更新。");
                }
            }

            // 与主程序共用单实例锁，避免替换进行到一半时再次打开应用。
            bool ownsMutex;
            bool canceled = false;
            using (Mutex mutex = new Mutex(true, @"Local\KeleMemoApp_SingleInstance", out ownsMutex))
            {
                if (!ownsMutex) throw new IOException("另一个备忘录实例已打开。请关闭后重试更新。");
                try { ReplaceProgramFiles(installDir); }
                catch (UnauthorizedAccessException)
                {
                    string workerArgs = "/UPDATEFILES \"/INSTALLDIR=" + Path.Combine(installDir, ".") + "\"";
                    ProcessStartInfo start = new ProcessStartInfo(Application.ExecutablePath, workerArgs)
                    {
                        UseShellExecute = true,
                        Verb = "runas"
                    };
                    try
                    {
                        using (Process worker = Process.Start(start))
                        {
                            worker.WaitForExit();
                            if (worker.ExitCode != 0) throw new IOException("管理员更新未完成。");
                        }
                    }
                    catch (Win32Exception ex)
                    {
                        if (ex.NativeErrorCode != 1223) throw;
                        canceled = true;
                    }
                }
                if (!canceled)
                {
                    UpdateRegisteredVersion(Program.RegAppKey, "InstallDir", "Version", installDir);
                    UpdateRegisteredVersion(Program.RegUninstallKey, "InstallLocation", "DisplayVersion", installDir);
                }
            }
            if (canceled) MessageBox.Show("更新已取消，当前版本仍可使用。", "备忘录更新", MessageBoxButtons.OK, MessageBoxIcon.Information);
            if (opts.LaunchAfter)
            {
                try { Process.Start(new ProcessStartInfo(targetExe) { WorkingDirectory = installDir, UseShellExecute = true }); }
                catch (Exception ex) { throw new IOException("请手动打开备忘录。\r\n" + ex.Message, ex); }
            }
        }

        static void UpdateRegisteredVersion(string key, string locationValue, string versionValue, string installDir)
        {
            try
            {
                using (RegistryKey reg = Registry.CurrentUser.OpenSubKey(key, true))
                {
                    if (reg == null) return;
                    string location = Convert.ToString(reg.GetValue(locationValue));
                    if (!string.IsNullOrWhiteSpace(location) &&
                        string.Equals(Path.GetFullPath(location.Trim()).TrimEnd('\\'), installDir.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                        reg.SetValue(versionValue, Program.AppVersion, RegistryValueKind.String);
                }
            }
            catch (System.Security.SecurityException) { }
            catch (UnauthorizedAccessException) { }
            catch (IOException) { }
        }

        static void ReplaceProgramFiles(string installDir)
        {
            string workDir = Path.Combine(installDir, ".memo-update-" + Guid.NewGuid().ToString("N"));
            string staged = Path.Combine(workDir, "new");
            string backups = Path.Combine(workDir, "old");
            List<string> files = new List<string>();
            List<string> changed = new List<string>();
            bool keepBackups = false;
            Directory.CreateDirectory(staged);
            try
            {
                using (Stream resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
                {
                    if (resource == null) throw new IOException("安装包缺少更新文件。");
                    using (ZipArchive zip = new ZipArchive(resource, ZipArchiveMode.Read))
                    {
                        foreach (ZipArchiveEntry entry in zip.Entries)
                        {
                            if (string.IsNullOrEmpty(entry.Name)) continue;
                            string relative = entry.FullName.Replace('/', '\\');
                            string path = Path.GetFullPath(Path.Combine(staged, relative));
                            if (!path.StartsWith(staged + "\\", StringComparison.OrdinalIgnoreCase) ||
                                !string.Equals(relative, path.Substring(staged.Length + 1), StringComparison.Ordinal))
                                throw new IOException("更新包中含有无效的文件路径。");
                            // 更新包只管理可执行文件、运行库和界面资源。自定义数据和 storage.json 由用户保留。
                            if (!(relative.Equals(Program.AppTitle + ".exe", StringComparison.OrdinalIgnoreCase) ||
                                  relative.Equals("Uninstall.exe", StringComparison.OrdinalIgnoreCase) ||
                                  relative.StartsWith(@"app\ui\", StringComparison.OrdinalIgnoreCase) ||
                                  (string.Equals(Path.GetDirectoryName(relative), "app", StringComparison.OrdinalIgnoreCase) &&
                                   string.Equals(Path.GetExtension(relative), ".dll", StringComparison.OrdinalIgnoreCase))))
                                continue;
                            Directory.CreateDirectory(Path.GetDirectoryName(path));
                            entry.ExtractToFile(path);
                            files.Add(relative);
                        }
                    }
                }
                if (!File.Exists(Path.Combine(staged, Program.AppTitle + ".exe")) || !File.Exists(Path.Combine(staged, @"app\ui\index.html")))
                    throw new IOException("安装包中的程序文件不完整。");

                foreach (string relative in files)
                {
                    string target = Path.Combine(installDir, relative);
                    DirectoryInfo parentDir = new FileInfo(target).Directory;
                    while (parentDir != null)
                    {
                        if (parentDir.Exists && StoragePaths.IsRedirect(parentDir.FullName))
                            throw new IOException("更新目录中存在重定向路径，请手动更新：" + parentDir.FullName);
                        // 不用 NormalizePath：它拒绝盘符根目录，而旧版允许装在 D:\ 这类位置。
                        if (string.Equals(parentDir.FullName.TrimEnd('\\'), installDir.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) break;
                        parentDir = parentDir.Parent;
                    }
                    if (File.Exists(target))
                    {
                        string backup = Path.Combine(backups, relative);
                        Directory.CreateDirectory(Path.GetDirectoryName(backup));
                        File.Move(target, backup);
                    }
                    else Directory.CreateDirectory(Path.GetDirectoryName(target));
                    changed.Add(relative);
                    File.Move(Path.Combine(staged, relative), target);
                }
            }
            catch (Exception ex)
            {
                for (int i = changed.Count - 1; i >= 0; i--)
                {
                    string target = Path.Combine(installDir, changed[i]);
                    string backup = Path.Combine(backups, changed[i]);
                    try
                    {
                        // 暂存文件仍存在时，此文件的替换尚未完成。
                        if (!File.Exists(Path.Combine(staged, changed[i]))) File.Delete(target);
                        if (File.Exists(backup)) File.Move(backup, target);
                    }
                    catch (Exception) { keepBackups = true; }
                }
                if (ex is UnauthorizedAccessException && !keepBackups) throw;
                string message = keepBackups ? "更新中断，原程序文件的备份位于 " + backups : "更新失败，原版本仍可使用。";
                throw new IOException(message + "\r\n" + ex.Message, ex);
            }
            finally
            {
                if (!keepBackups)
                {
                    try { Directory.Delete(workDir, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
                }
            }
        }

        public static void RunInstall(InstallOptions opts, Action<int, string> report)
        {
            string installDir = NormalizePath(opts.InstallDir);
            string targetExe = Path.Combine(installDir, Program.AppTitle + ".exe");
            // Older versions may discard drafts on an installer exit request.
            bool created;
            using (new Mutex(false, @"Local\KeleMemoApp_SingleInstance", out created))
            {
                if (!created) throw new IOException("备忘录正在运行。请保存草稿，从系统托盘退出备忘录后重试安装。");
                InstallFiles(opts, report, installDir, targetExe);
            }
            if (opts.LaunchAfter && File.Exists(targetExe))
                Process.Start(new ProcessStartInfo(targetExe) { WorkingDirectory = installDir, UseShellExecute = true });
        }

        internal static void ValidateInstall(string installDir, string dataDir)
        {
            StoragePaths.RequireDirectPath(installDir);
            StoragePaths.RequireDirectPath(Path.Combine(installDir, "app", "storage.json"));
            StoragePaths.ValidateDataLocation(installDir, dataDir);
            if (Directory.Exists(installDir))
            {
                string[] entries = Directory.GetFileSystemEntries(installDir);
                bool reinstall = File.Exists(Path.Combine(installDir, Program.AppTitle + ".exe")) &&
                    File.Exists(Path.Combine(installDir, "app", "ui", "index.html"));
                if (!reinstall && entries.Length != 0 &&
                    !(entries.Length == 1 && entries[0].Equals(dataDir, StringComparison.OrdinalIgnoreCase)))
                    throw new IOException("安装目录已有其他文件，请新建文件夹或选择原备忘录安装目录。");
            }
            if (!Directory.Exists(dataDir)) return;
            string[] existing = Directory.GetFileSystemEntries(dataDir);
            if (existing.Length == 0) return;
            string media = Path.Combine(dataDir, "media");
            if (existing.Length == 1 && Directory.Exists(media) && Directory.GetFileSystemEntries(media).Length == 0)
                return;
            string primary = Path.Combine(dataDir, "store.json");
            string backup = Path.Combine(dataDir, "store.backup.json");
            StoragePaths.RequireDirectPath(primary);
            StoragePaths.RequireDirectPath(backup);
            StoragePaths.RequireDirectPath(Path.Combine(dataDir, "window.json"));
            StoragePaths.RequireDirectPath(Path.Combine(dataDir, StoragePaths.DesktopDraftFile));
            StoragePaths.RequireDirectPath(Path.Combine(dataDir, StoragePaths.LibraryDirName));
            List<string> owned;
            if (!StoragePaths.IsSplitLibrary(dataDir) && !StoragePaths.IsLibrary(primary) && !StoragePaths.IsLibrary(backup) &&
                !StoragePaths.TryListAppOwnedFiles(dataDir, out owned))
                throw new IOException("数据目录已有其他文件，请新建空文件夹或选择原备忘录数据目录。");
        }

        static void InstallFiles(InstallOptions opts, Action<int, string> report, string installDir, string targetExe)
        {
            string dataDir = NormalizePath(opts.DataDir);
            if (string.Equals(installDir, dataDir, StringComparison.OrdinalIgnoreCase))
            {
                dataDir = Path.Combine(dataDir, "data");
            }

            ValidateInstall(installDir, dataDir);
            opts.DataDir = dataDir;
            EnsureWebView2(report);

            if (report != null) report(30, "正在准备安装目录…");
            Directory.CreateDirectory(installDir);
            Directory.CreateDirectory(dataDir);
            Directory.CreateDirectory(Path.Combine(dataDir, "media"));

            // 解压内嵌 payload.zip
            if (report != null) report(55, "正在释放程序文件…");
            string installPrefix = installDir.EndsWith("\\", StringComparison.Ordinal) ? installDir : (installDir + "\\");
            using (Stream resStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            {
                if (resStream == null) throw new Exception("安装包内部资源缺失 (payload.zip)");
                using (ZipArchive zip = new ZipArchive(resStream, ZipArchiveMode.Read))
                {
                    int total = zip.Entries.Count;
                    int idx = 0;
                    foreach (ZipArchiveEntry entry in zip.Entries)
                    {
                        idx++;
                        string fullDest = Path.GetFullPath(Path.Combine(installDir, entry.FullName));
                        if (!fullDest.StartsWith(installPrefix, StringComparison.OrdinalIgnoreCase)) continue;
                        StoragePaths.RequireDirectPath(fullDest);

                        if (string.IsNullOrEmpty(entry.Name))
                        {
                            Directory.CreateDirectory(fullDest);
                            continue;
                        }
                        Directory.CreateDirectory(Path.GetDirectoryName(fullDest));
                        entry.ExtractToFile(fullDest, true);
                        if (report != null) report(55 + (idx * 25 / Math.Max(1, total)), "正在复制：" + entry.Name);
                    }
                }
            }

            // 写入数据存储配置文件 app\storage.json
            if (report != null) report(84, "正在配置数据存储路径…");
            string storageCfg = Path.Combine(installDir, "app", "storage.json");
            Directory.CreateDirectory(Path.GetDirectoryName(storageCfg));
            string escapedData = dataDir.Replace("\\", "\\\\").Replace("\"", "\\\"");
            File.WriteAllText(storageCfg, "{\"dataDir\":\"" + escapedData + "\"}", new UTF8Encoding(false));

            // 写入注册表与系统“已安装的应用”卸载信息
            if (report != null) report(90, "正在注册系统应用信息…");
            using (RegistryKey k = Registry.CurrentUser.CreateSubKey(Program.RegAppKey))
            {
                if (k != null)
                {
                    k.SetValue("InstallDir", installDir, RegistryValueKind.String);
                    k.SetValue("DataDir", dataDir, RegistryValueKind.String);
                    k.SetValue("Version", Program.AppVersion, RegistryValueKind.String);
                }
            }

            string uninstExe = Path.Combine(installDir, "Uninstall.exe");
            using (RegistryKey uk = Registry.CurrentUser.CreateSubKey(Program.RegUninstallKey))
            {
                if (uk != null)
                {
                    uk.SetValue("DisplayName", Program.AppTitle, RegistryValueKind.String);
                    uk.SetValue("DisplayVersion", Program.AppVersion, RegistryValueKind.String);
                    uk.SetValue("Publisher", "Local Memo", RegistryValueKind.String);
                    uk.SetValue("DisplayIcon", targetExe + ",0", RegistryValueKind.String);
                    uk.SetValue("InstallLocation", installDir, RegistryValueKind.String);
                    uk.SetValue("UninstallString", "\"" + uninstExe + "\"", RegistryValueKind.String);
                    uk.SetValue("QuietUninstallString", "\"" + uninstExe + "\" /S", RegistryValueKind.String);
                    uk.SetValue("EstimatedSize", 1520, RegistryValueKind.DWord);
                    uk.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    uk.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                }
            }

            // 创建快捷方式
            if (report != null) report(95, "正在创建快捷方式…");
            if (opts.DesktopShortcut)
            {
                string deskLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), Program.AppTitle + ".lnk");
                CreateShortcut(deskLnk, targetExe, installDir, "打开备忘录");
            }
            if (opts.StartMenuShortcut)
            {
                string startLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), Program.AppTitle + ".lnk");
                CreateShortcut(startLnk, targetExe, installDir, "打开备忘录");
            }

            if (report != null) report(100, "安装完成！");
        }

        static void CreateShortcut(string lnkPath, string targetExe, string workDir, string desc)
        {
            object shell = null;
            object sc = null;
            try
            {
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                shell = Activator.CreateInstance(shellType);
                sc = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                Type scType = sc.GetType();
                scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, sc, new object[] { targetExe });
                scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, sc, new object[] { workDir });
                scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { targetExe + ",0" });
                scType.InvokeMember("Description", BindingFlags.SetProperty, null, sc, new object[] { desc });
                scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, null);
            }
            finally
            {
                if (sc != null && Marshal.IsComObject(sc)) try { Marshal.ReleaseComObject(sc); } catch { }
                if (shell != null && Marshal.IsComObject(shell)) try { Marshal.ReleaseComObject(shell); } catch { }
            }
        }
    }

    sealed class SetupForm : Form
    {
        readonly TextBox txtInstall;
        readonly TextBox txtData;
        readonly CheckBox chkDesktop;
        readonly CheckBox chkStartMenu;
        readonly CheckBox chkLaunch;
        readonly ProgressBar progressBar;
        readonly Label lblStatus;
        readonly Button btnInstall;
        readonly Button btnCancel;
        readonly Button btnBrowseInstall;
        readonly Button btnBrowseData;
        float s = 1f;
        bool installing = false;

        int S(int v) { return (int)Math.Round(v * s); }

        public SetupForm(InstallOptions defaults)
        {
            using (Graphics g = CreateGraphics()) s = g.DpiX / 96f;

            Text = "安装 备忘录 v" + Program.AppVersion;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(S(540), S(452));
            BackColor = Color.FromArgb(242, 238, 227);
            Font = new Font("Microsoft YaHei UI", 9.5f);

            Icon appIcon = null;
            try { appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); Icon = appIcon; } catch { }

            // ---------- 顶部奶油米白品牌栏 ----------
            Panel header = new Panel
            {
                Dock = DockStyle.Top,
                Height = S(82),
                BackColor = Color.FromArgb(248, 245, 235)
            };
            if (appIcon != null)
            {
                PictureBox pic = new PictureBox
                {
                    Location = new Point(S(24), S(17)),
                    Size = new Size(S(48), S(48)),
                    SizeMode = PictureBoxSizeMode.Zoom,
                    Image = appIcon.ToBitmap()
                };
                header.Controls.Add(pic);
            }
            Label lblTitle = new Label
            {
                Text = "安装 备忘录",
                Font = new Font("Microsoft YaHei UI", 15f, FontStyle.Bold),
                ForeColor = Color.FromArgb(43, 46, 42),
                Location = new Point(S(84), S(16)),
                AutoSize = true
            };
            Label lblSub = new Label
            {
                Text = "v" + Program.AppVersion + " · 纯本地离线手账备忘录（富文本 / 便利贴 / 智能文件夹 / AES-256 锁定）",
                ForeColor = Color.FromArgb(91, 96, 89),
                Location = new Point(S(86), S(47)),
                AutoSize = true
            };
            Panel hdrLine = new Panel { Dock = DockStyle.Bottom, Height = 1, BackColor = Color.FromArgb(216, 210, 196) };
            header.Controls.AddRange(new Control[] { lblTitle, lblSub, hdrLine });

            // ---------- 1. 程序安装目录 ----------
            Label lblInst = new Label
            {
                Text = "程序安装目录",
                Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold),
                ForeColor = Color.FromArgb(43, 46, 42),
                Location = new Point(S(26), S(100)),
                AutoSize = true
            };
            txtInstall = new TextBox
            {
                Text = defaults.InstallDir,
                Location = new Point(S(26), S(125)),
                Size = new Size(S(400), S(28)),
                BackColor = Color.FromArgb(250, 248, 240),
                ForeColor = Color.FromArgb(43, 46, 42),
                Font = new Font("Microsoft YaHei UI", 9.5f)
            };
            btnBrowseInstall = MakeSecondaryBtn("浏览…", S(434), S(123), S(80), S(30));
            btnBrowseInstall.Click += delegate { BrowseFolder(txtInstall, Program.AppTitle, "选择程序安装目录"); };

            // ---------- 2. 数据存储路径 ----------
            Label lblData = new Label
            {
                Text = "数据存储路径（笔记正文与图片独立保存，重装或升级不会丢失）",
                Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold),
                ForeColor = Color.FromArgb(43, 46, 42),
                Location = new Point(S(26), S(172)),
                AutoSize = true
            };
            txtData = new TextBox
            {
                Text = defaults.DataDir,
                Location = new Point(S(26), S(197)),
                Size = new Size(S(400), S(28)),
                BackColor = Color.FromArgb(250, 248, 240),
                ForeColor = Color.FromArgb(43, 46, 42),
                Font = new Font("Microsoft YaHei UI", 9.5f)
            };
            btnBrowseData = MakeSecondaryBtn("浏览…", S(434), S(195), S(80), S(30));
            btnBrowseData.Click += delegate { BrowseFolder(txtData, Program.AppTitle + "数据", "选择个人备忘录数据存储目录"); };

            // ---------- 3. 选项复选框 ----------
            chkDesktop = new CheckBox
            {
                Text = "创建桌面快捷方式",
                Checked = defaults.DesktopShortcut,
                Location = new Point(S(28), S(246)),
                AutoSize = true
            };
            chkStartMenu = new CheckBox
            {
                Text = "创建开始菜单快捷方式",
                Checked = defaults.StartMenuShortcut,
                Location = new Point(S(210), S(246)),
                AutoSize = true
            };
            chkLaunch = new CheckBox
            {
                Text = "安装完成后立即打开备忘录",
                Checked = defaults.LaunchAfter,
                Location = new Point(S(28), S(278)),
                AutoSize = true
            };

            // ---------- 进度条 ----------
            lblStatus = new Label
            {
                Text = "准备就绪 · 所需磁盘空间约 1.5 MB",
                ForeColor = Color.FromArgb(91, 96, 89),
                Location = new Point(S(26), S(320)),
                Size = new Size(S(488), S(22))
            };
            progressBar = new ProgressBar
            {
                Location = new Point(S(26), S(345)),
                Size = new Size(S(488), S(16)),
                Minimum = 0,
                Maximum = 100,
                Value = 0
            };

            // ---------- 底部按钮栏 ----------
            Panel footerLine = new Panel
            {
                Location = new Point(0, S(382)),
                Size = new Size(S(540), 1),
                BackColor = Color.FromArgb(216, 210, 196)
            };

            btnCancel = MakeSecondaryBtn("取消", S(306), S(398), S(88), S(36));
            btnCancel.Click += delegate { if (!installing) Close(); };

            btnInstall = new Button
            {
                Text = "一键安装",
                Location = new Point(S(404), S(398)),
                Size = new Size(S(110), S(36)),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(100, 119, 98),
                ForeColor = Color.FromArgb(250, 248, 242),
                Font = new Font("Microsoft YaHei UI", 10f, FontStyle.Bold),
                Cursor = Cursors.Hand
            };
            btnInstall.FlatAppearance.BorderSize = 0;
            btnInstall.FlatAppearance.MouseOverBackColor = Color.FromArgb(85, 103, 83);
            btnInstall.Click += OnInstallClick;

            AcceptButton = btnInstall;
            CancelButton = btnCancel;

            Controls.AddRange(new Control[]
            {
                header, lblInst, txtInstall, btnBrowseInstall,
                lblData, txtData, btnBrowseData,
                chkDesktop, chkStartMenu, chkLaunch,
                lblStatus, progressBar, footerLine, btnCancel, btnInstall
            });
        }

        static Button MakeSecondaryBtn(string text, int x, int y, int w, int h)
        {
            Button b = new Button
            {
                Text = text,
                Location = new Point(x, y),
                Size = new Size(w, h),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(250, 248, 240),
                ForeColor = Color.FromArgb(43, 46, 42),
                Cursor = Cursors.Hand
            };
            b.FlatAppearance.BorderColor = Color.FromArgb(206, 200, 184);
            b.FlatAppearance.BorderSize = 1;
            return b;
        }

        void BrowseFolder(TextBox targetBox, string autoSubName, string description)
        {
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = description;
                dlg.ShowNewFolderButton = true;
                if (Directory.Exists(targetBox.Text)) dlg.SelectedPath = targetBox.Text;
                if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.SelectedPath))
                {
                    string picked = dlg.SelectedPath.TrimEnd('\\');
                    bool endsWithSub = picked.EndsWith("\\" + autoSubName, StringComparison.OrdinalIgnoreCase) ||
                                       picked.EndsWith("\\" + Program.AppTitle, StringComparison.OrdinalIgnoreCase);
                    // 如果选中的是盘符根目录或非空已有目录，自动追加专属子文件夹名（仍可手动修改）
                    bool nonEmpty = Directory.Exists(picked) && Directory.GetFileSystemEntries(picked).Length > 0;
                    if (!endsWithSub && (picked.Length <= 3 || nonEmpty))
                    {
                        picked = Path.Combine(picked, autoSubName);
                    }
                    targetBox.Text = picked;
                }
            }
        }

        async void OnInstallClick(object sender, EventArgs e)
        {
            if (installing) return;
            string inst = txtInstall.Text.Trim();
            string data = txtData.Text.Trim();
            if (string.IsNullOrEmpty(inst) || string.IsNullOrEmpty(data))
            {
                MessageBox.Show("请填写完整的安装目录与数据存储路径。", Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            try
            {
                Path.GetFullPath(inst);
                Path.GetFullPath(data);
            }
            catch
            {
                MessageBox.Show("所填路径格式不合法，请检查后重试。", Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            SetUiBusy(true);
            InstallOptions opts = new InstallOptions
            {
                InstallDir = inst,
                DataDir = data,
                DesktopShortcut = chkDesktop.Checked,
                StartMenuShortcut = chkStartMenu.Checked,
                LaunchAfter = chkLaunch.Checked,
                Silent = false
            };

            try
            {
                await Task.Run(delegate
                {
                    InstallEngine.RunInstall(opts, ReportProgress);
                });
                if (!opts.LaunchAfter)
                {
                    MessageBox.Show("「备忘录」已成功安装！\r\n\r\n安装位置：" + opts.InstallDir + "\r\n数据位置：" + opts.DataDir,
                        "安装完成", MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
                Close();
            }
            catch (UnauthorizedAccessException)
            {
                DialogResult r = MessageBox.Show("所选目录需要管理员权限才能写入，是否以管理员身份继续安装？",
                    Program.AppTitle, MessageBoxButtons.YesNo, MessageBoxIcon.Question);
                if (r == DialogResult.Yes && TryElevate(opts))
                {
                    Close();
                    return;
                }
                SetUiBusy(false);
            }
            catch (Exception ex)
            {
                MessageBox.Show("安装失败：\r\n" + ex.Message, Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
                SetUiBusy(false);
            }
        }

        static bool TryElevate(InstallOptions o)
        {
            try
            {
                StringBuilder sb = new StringBuilder("/S");
                sb.Append(" \"/INSTALLDIR=").Append(Path.Combine(InstallEngine.NormalizePath(o.InstallDir), ".")).Append("\"");
                sb.Append(" \"/DATADIR=").Append(Path.Combine(InstallEngine.NormalizePath(o.DataDir), ".")).Append("\"");
                if (!o.DesktopShortcut) sb.Append(" /NODESKTOP");
                if (!o.StartMenuShortcut) sb.Append(" /NOSTARTMENU");
                if (!o.LaunchAfter) sb.Append(" /NOLAUNCH");

                ProcessStartInfo psi = new ProcessStartInfo(Application.ExecutablePath, sb.ToString())
                {
                    UseShellExecute = true,
                    Verb = "runas"
                };
                Process.Start(psi);
                return true;
            }
            catch { return false; }
        }

        void ReportProgress(int pct, string msg)
        {
            if (IsDisposed) return;
            if (InvokeRequired)
            {
                BeginInvoke(new Action<int, string>(ReportProgress), pct, msg);
                return;
            }
            progressBar.Value = Math.Max(0, Math.Min(100, pct));
            lblStatus.Text = msg;
        }

        void SetUiBusy(bool busy)
        {
            installing = busy;
            txtInstall.Enabled = !busy;
            txtData.Enabled = !busy;
            btnBrowseInstall.Enabled = !busy;
            btnBrowseData.Enabled = !busy;
            chkDesktop.Enabled = !busy;
            chkStartMenu.Enabled = !busy;
            chkLaunch.Enabled = !busy;
            btnInstall.Enabled = !busy;
            btnCancel.Enabled = !busy;
            ControlBox = !busy;
        }
    }
}
