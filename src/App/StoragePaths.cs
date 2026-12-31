using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace MemoV2
{
    // Compiled into the app, Setup and Uninstall. Validate before creating or removing anything.
    internal static class StoragePaths
    {
        internal const string DesktopDraftFile = "desktop-sticky.txt";
        internal const string MediaNamePattern = @"\A(?:sketch_)?[0-9]{8}_[0-9]{6}_[a-fA-F0-9]{8}\.[a-zA-Z0-9]+\z";

        internal static string Normalize(string path)
        {
            if (string.IsNullOrWhiteSpace(path) || !Path.IsPathRooted(path) ||
                Path.GetPathRoot(path).Length < 3 || path.StartsWith(@"\\?\", StringComparison.Ordinal) ||
                path.StartsWith(@"\\.\", StringComparison.Ordinal))
                throw new IOException("请选择完整的文件夹路径。");
            string full = Path.GetFullPath(path);
            if (full.TrimEnd('\\').Equals(Path.GetPathRoot(full).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                throw new IOException("不能选择磁盘或共享位置的根目录。");
            return full.TrimEnd('\\');
        }

        internal static bool Overlaps(string a, string b)
        {
            return a.Equals(b, StringComparison.OrdinalIgnoreCase) ||
                a.StartsWith(b + "\\", StringComparison.OrdinalIgnoreCase) ||
                b.StartsWith(a + "\\", StringComparison.OrdinalIgnoreCase);
        }

        const uint IO_REPARSE_TAG_MOUNT_POINT = 0xA0000003;
        const uint IO_REPARSE_TAG_SYMLINK = 0xA000000C;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct WIN32_FIND_DATA
        {
            public uint dwFileAttributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME ftCreationTime;
            public System.Runtime.InteropServices.ComTypes.FILETIME ftLastAccessTime;
            public System.Runtime.InteropServices.ComTypes.FILETIME ftLastWriteTime;
            public uint nFileSizeHigh;
            public uint nFileSizeLow;
            public uint dwReserved0;
            public uint dwReserved1;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string cFileName;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string cAlternateFileName;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr FindFirstFile(string lpFileName, out WIN32_FIND_DATA lpFindFileData);

        [DllImport("kernel32.dll")]
        static extern bool FindClose(IntPtr hFindFile);

        // 只拦目录联接和符号链接。OneDrive 等云盘占位符也带 ReparsePoint 属性，但它们指向自身，不是重定向。
        internal static bool IsRedirect(string path)
        {
            FileAttributes attrs;
            try { attrs = File.GetAttributes(path); }
            catch (FileNotFoundException) { return false; }
            catch (DirectoryNotFoundException) { return false; }
            if ((attrs & FileAttributes.ReparsePoint) == 0) return false;
            WIN32_FIND_DATA data;
            IntPtr h = FindFirstFile(path, out data);
            // 读不到标记时按重定向处理，保持保守。
            if (h == new IntPtr(-1)) return true;
            FindClose(h);
            return data.dwReserved0 == IO_REPARSE_TAG_MOUNT_POINT || data.dwReserved0 == IO_REPARSE_TAG_SYMLINK;
        }

        internal static void RequireDirectPath(string path)
        {
            for (string p = path; p != null; p = Path.GetDirectoryName(p))
            {
                // 盘符根目录无法用 FindFirstFile 查询，本身也不可能是链接。
                if (Path.GetPathRoot(p).TrimEnd('\\').Equals(p.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) continue;
                if (IsRedirect(p)) throw new IOException("请勿使用链接或重定向路径：" + p);
            }
        }

        internal static void ValidateDataLocation(string installDir, string dataDir)
        {
            string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "KeleMemoApp");
            if (Overlaps(dataDir, Path.Combine(installDir, "app")) || Overlaps(dataDir, profile))
                throw new IOException("数据目录不能与程序组件或缓存目录重叠。请选择独立的文件夹。");
            RequireDirectPath(Path.Combine(dataDir, "media"));
        }

        internal static void ValidateMigration(string installDir, string currentDir, string destination)
        {
            ValidateDataLocation(installDir, destination);
            if (Overlaps(currentDir, destination))
                throw new IOException("新旧数据目录不能互相包含。请选择独立的空文件夹。");
            if (Directory.Exists(destination) && Directory.GetFileSystemEntries(destination).Length != 0)
                throw new IOException("目标目录不为空。请新建或选择空文件夹，以保留已有文件。");
        }

        internal static bool IsLibrary(string file)
        {
            if (!File.Exists(file)) return false;
            RequireDirectPath(file);
            try
            {
                var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                var content = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(file, new UTF8Encoding(false, true)));
                return content != null && content.ContainsKey("notes") && content["notes"] is System.Collections.IList &&
                    HasLibraryShape(content);
            }
            catch (ArgumentException) { return false; }
            catch (InvalidOperationException) { return false; }
        }

        static bool HasLibraryShape(Dictionary<string, object> content)
        {
            if (!content.ContainsKey("folders") || !(content["folders"] is System.Collections.IList) ||
                !content.ContainsKey("version") || !content.ContainsKey("settings")) return false;
            foreach (object raw in (System.Collections.IList)content["folders"])
            {
                var folder = raw as Dictionary<string, object>;
                if (folder != null && folder.ContainsKey("id") && object.Equals(folder["id"], "notes") &&
                    folder.ContainsKey("system") && object.Equals(folder["system"], true)) return true;
            }
            return false;
        }

        // 拆分存储：library/manifest.json + notes/<id>.json + vaults/<文件夹id>.<哈希>.json + deleted.json + snapshot.json
        internal const string LibraryDirName = "library";
        internal const int LibraryFormat = 1;
        const string EntryPattern = @"(?:=[a-f0-9]{40}|[a-z0-9_-]{1,64})";

        // 编号可能含大小写或特殊字符，不能直接当文件名（Windows 文件名不区分大小写），这类编号改用哈希。
        internal static string LibraryEntryName(string id)
        {
            if (Regex.IsMatch(id, @"\A[a-z0-9_-]{1,64}\z")) return id;
            using (var sha = System.Security.Cryptography.SHA256.Create())
                return "=" + BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(id))).Replace("-", "").ToLowerInvariant().Substring(0, 40);
        }

        internal static bool IsNoteFileName(string name)
        {
            return Regex.IsMatch(name, @"\A" + EntryPattern + @"\.json\z");
        }

        internal static bool IsVaultFileName(string name)
        {
            return Regex.IsMatch(name, @"\A" + EntryPattern + @"\.[a-f0-9]{16}\.json\z");
        }

        internal static bool IsLibraryTempName(string name)
        {
            return Regex.IsMatch(name, @"\A[^\\/]+\.json\.[a-f0-9]{32}\.tmp\z");
        }

        internal static bool IsSplitLibrary(string dataDir)
        {
            string manifest = Path.Combine(dataDir, LibraryDirName, "manifest.json");
            if (!File.Exists(manifest)) return false;
            RequireDirectPath(manifest);
            try
            {
                var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                var content = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(manifest, new UTF8Encoding(false, true)));
                if (content == null || !content.ContainsKey("memoLibrary") || !object.Equals(content["memoLibrary"], LibraryFormat) ||
                    !content.ContainsKey("noteIds") || !(content["noteIds"] is System.Collections.IList) ||
                    !content.ContainsKey("store")) return false;
                var store = content["store"] as Dictionary<string, object>;
                return store != null && HasLibraryShape(store);
            }
            catch (ArgumentException) { return false; }
            catch (InvalidOperationException) { return false; }
        }

        // 首次迁移时先写进这个临时目录，核对无误后再整体改名为 library。
        internal static bool IsLibraryTempDirName(string name)
        {
            return Regex.IsMatch(name, @"\Alibrary\.tmp-[a-f0-9]{32}\z");
        }

        // 列出拆分存储里应用自己写的文件，manifest 排第一。卸载按倒序删除，manifest 最后删，中途失败仍能识别。
        internal static void ListLibraryFiles(string library, List<string> files, bool includeTemps)
        {
            if (!Directory.Exists(library)) return;
            foreach (string name in new[] { "manifest.json", "snapshot.json", "deleted.json" })
            {
                string path = Path.Combine(library, name);
                if (File.Exists(path)) files.Add(path);
            }
            if (includeTemps)
            {
                foreach (string path in Directory.GetFiles(library))
                    if (IsLibraryTempName(Path.GetFileName(path))) files.Add(path);
            }
            foreach (string sub in new[] { "notes", "vaults" })
            {
                string dir = Path.Combine(library, sub);
                if (!Directory.Exists(dir)) continue;
                foreach (string path in Directory.GetFiles(dir))
                {
                    string name = Path.GetFileName(path);
                    if (sub == "notes" ? IsNoteFileName(name) : IsVaultFileName(name)) files.Add(path);
                    else if (includeTemps && IsLibraryTempName(name)) files.Add(path);
                }
            }
        }

        // 没有笔记库时，判断目录里是否只有应用自己写的文件：带便利贴布局字段的 window.json、
        // 便利贴草稿和空的 media 文件夹。出现任何其他条目都返回 false。
        internal static bool TryListAppOwnedFiles(string dataDir, out List<string> owned)
        {
            owned = new List<string>();
            if (!Directory.Exists(dataDir)) return true;
            foreach (string entry in Directory.GetFileSystemEntries(dataDir))
            {
                string name = Path.GetFileName(entry);
                if (Directory.Exists(entry))
                {
                    if (name.Equals("media", StringComparison.OrdinalIgnoreCase) &&
                        Directory.GetFileSystemEntries(entry).Length == 0) continue;
                    return false;
                }
                if (name.Equals("window.json", StringComparison.OrdinalIgnoreCase) && IsWindowState(entry)) { owned.Add(entry); continue; }
                if (name.Equals(DesktopDraftFile, StringComparison.OrdinalIgnoreCase) ||
                    Regex.IsMatch(name, @"\Adesktop-sticky\.migrated-[0-9]{14}\.txt\z", RegexOptions.IgnoreCase)) { owned.Add(entry); continue; }
                return false;
            }
            return true;
        }

        static bool IsWindowState(string file)
        {
            try
            {
                if (new FileInfo(file).Length > 65536) return false;
                var content = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(file));
                return content != null && content.ContainsKey("desktopMonitor") && content.ContainsKey("desktopHasPos");
            }
            catch (ArgumentException) { return false; }
            catch (InvalidOperationException) { return false; }
            catch (IOException) { return false; }
        }

        internal static bool IsMediaFile(string name)
        {
            return Regex.IsMatch(name, MediaNamePattern) ||
                Regex.IsMatch(name, @"\A[a-f0-9]{64}\.memoenc\z", RegexOptions.IgnoreCase);
        }
    }
}
