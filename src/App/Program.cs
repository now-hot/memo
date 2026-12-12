using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("备忘录")]
[assembly: AssemblyProduct("备忘录")]
[assembly: AssemblyCompany("Local Memo")]

namespace MemoV2
{
    static class Program
    {
        public const string AppTitle = "备忘录";
        public const string RegKeyPath = @"Software\KeleMemoApp";
        public const int WM_SHOWMAIN = 0x0400 + 101;
        public const int WM_GRACEFUL_EXIT = 0x0400 + 102;

        [DllImport("user32.dll")]
        static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("user32.dll")]
        static extern bool SetProcessDPIAware();

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool SetDllDirectory(string lpPathName);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

        [DllImport("user32.dll")]
        static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        static extern bool PostMessage(IntPtr hWnd, int Msg, IntPtr wParam, IntPtr lParam);

        delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
        [DllImport("user32.dll")]
        static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        static string BaseDir;
        static string AppBinDir;

        static void EnableBestDpiAwareness()
        {
            try
            {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (HANDLE)-4 (Windows 10 1703+)
                if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
            }
            catch { }
            try { SetProcessDPIAware(); } catch { }
        }

        static void ActivateExistingInstance()
        {
            string selfExe = Application.ExecutablePath;
            int selfPid = Process.GetCurrentProcess().Id;
            bool signaled = false;

            Process[] all = Process.GetProcesses();
            foreach (Process p in all)
            {
                try
                {
                    if (p.Id == selfPid) continue;
                    if (!string.Equals(p.MainModule.FileName, selfExe, StringComparison.OrdinalIgnoreCase)) continue;
                    uint targetPid = (uint)p.Id;
                    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
                    {
                        uint winPid;
                        GetWindowThreadProcessId(hWnd, out winPid);
                        if (winPid == targetPid)
                        {
                            PostMessage(hWnd, WM_SHOWMAIN, IntPtr.Zero, IntPtr.Zero);
                            signaled = true;
                        }
                        return true;
                    }, IntPtr.Zero);
                }
                catch { }
                finally { try { p.Dispose(); } catch { } }
            }

            if (!signaled)
            {
                IntPtr h = FindWindow(null, AppTitle);
                if (h != IntPtr.Zero)
                {
                    PostMessage(h, WM_SHOWMAIN, IntPtr.Zero, IntPtr.Zero);
                    if (IsIconic(h)) ShowWindow(h, 9);
                    SetForegroundWindow(h);
                }
            }
        }

        [STAThread]
        static void Main(string[] args)
        {
            bool createdNew;
            using (Mutex mutex = new Mutex(true, "Local\\KeleMemoApp_SingleInstance", out createdNew))
            {
                if (!createdNew)
                {
                    ActivateExistingInstance();
                    return;
                }

                BaseDir = NormalizeDir(AppDomain.CurrentDomain.BaseDirectory);
                AppBinDir = Path.Combine(BaseDir, "app");
                if (Directory.Exists(AppBinDir))
                {
                    try { SetDllDirectory(AppBinDir); } catch { }
                }

                AppDomain.CurrentDomain.AssemblyResolve += OnAssemblyResolve;

                EnableBestDpiAwareness();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.ThreadException += delegate(object s, ThreadExceptionEventArgs e)
                {
                    MessageBox.Show("运行出错：" + e.Exception.Message, AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
                };

                StartApp(args);
            }
        }

        public static string NormalizeDir(string p)
        {
            if (string.IsNullOrEmpty(p)) return "";
            string full = Path.GetFullPath(p);
            string root = Path.GetPathRoot(full);
            return full.Length == root.Length ? root : full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        }

        static Assembly OnAssemblyResolve(object sender, ResolveEventArgs args)
        {
            try
            {
                string simpleName = new AssemblyName(args.Name).Name + ".dll";
                string candidate = Path.Combine(AppBinDir, simpleName);
                if (File.Exists(candidate)) return Assembly.LoadFrom(candidate);
            }
            catch { }
            return null;
        }

        static void StartApp(string[] args)
        {
            bool allowDevTools = false;
            if (args != null)
            {
                foreach (string a in args)
                {
                    if (string.Equals(a, "--devtools", StringComparison.OrdinalIgnoreCase)) allowDevTools = true;
                }
            }
            Application.Run(new MainForm(BaseDir, AppBinDir, allowDevTools));
        }
    }
}
