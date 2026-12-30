using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace MemoV2
{
    internal sealed class StoreRepository
    {
        public const string DesktopDraftFile = StoragePaths.DesktopDraftFile;

        readonly string baseDir;
        readonly string storageCfgPath;
        readonly object ioLock = new object();
        int windowStateRevision;
        readonly SemaphoreSlim writeGate = new SemaphoreSlim(1, 1);

        public string DataDir { get; private set; }
        public string MediaDir { get; private set; }
        public string StorePath { get; private set; }
        public string BackupPath { get; private set; }
        public string WinStatePath { get; private set; }

        public StoreRepository(string baseDir, string appBinDir)
        {
            this.baseDir = baseDir;
            this.storageCfgPath = Path.Combine(appBinDir, "storage.json");
            string initialDir = ResolveConfiguredDataDir();
            try { Directory.CreateDirectory(initialDir); }
            catch
            {
                initialDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "备忘录数据");
            }
            Directory.CreateDirectory(Path.Combine(initialDir, "media"));
            SetActiveDataDir(initialDir);
        }

        static JavaScriptSerializer NewJson()
        {
            return new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        }

        string ResolveConfiguredDataDir()
        {
            try
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(Program.RegKeyPath, false))
                {
                    if (k != null)
                    {
                        string inst = Program.NormalizeDir(Convert.ToString(k.GetValue("InstallDir", "")));
                        string regData = Convert.ToString(k.GetValue("DataDir", ""));
                        if (!string.IsNullOrEmpty(regData) && string.Equals(inst, this.baseDir, StringComparison.OrdinalIgnoreCase))
                        {
                            return Program.NormalizeDir(regData);
                        }
                    }
                }
            }
            catch { }

            try
            {
                if (File.Exists(this.storageCfgPath))
                {
                    Dictionary<string, object> cfg = NewJson().Deserialize<Dictionary<string, object>>(File.ReadAllText(this.storageCfgPath, Encoding.UTF8));
                    if (cfg != null && cfg.ContainsKey("dataDir"))
                    {
                        string d = Convert.ToString(cfg["dataDir"]);
                        if (!string.IsNullOrWhiteSpace(d)) return Program.NormalizeDir(d);
                    }
                }
            }
            catch { }

            return Path.Combine(this.baseDir, "data");
        }

        void SetActiveDataDir(string dir)
        {
            DataDir = dir;
            MediaDir = Path.Combine(dir, "media");
            StorePath = Path.Combine(dir, "store.json");
            BackupPath = Path.Combine(dir, "store.backup.json");
            WinStatePath = Path.Combine(dir, "window.json");
        }

        static void WriteAllTextDurable(string path, string content)
        {
            byte[] bytes = new UTF8Encoding(false).GetBytes(content);
            using (FileStream fs = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                fs.Write(bytes, 0, bytes.Length);
                fs.Flush(true);
            }
        }

        // Resolve MediaDir inside the operation, never before waiting for a migration.
        internal async Task<T> RunWriteAsync<T>(Func<T> operation)
        {
            await writeGate.WaitAsync().ConfigureAwait(false);
            try { return await Task.Run(operation).ConfigureAwait(false); }
            finally { writeGate.Release(); }
        }

        internal Task RunWriteAsync(Action operation)
        {
            return RunWriteAsync(delegate { operation(); return true; });
        }

        void SaveConfiguredDataDir(string newDir)
        {
            bool registered = false;
            using (RegistryKey k = Registry.CurrentUser.OpenSubKey(Program.RegKeyPath))
            {
                registered = k != null && string.Equals(Program.NormalizeDir(Convert.ToString(k.GetValue("InstallDir", ""))),
                    this.baseDir, StringComparison.OrdinalIgnoreCase);
            }
            // Installed copies read HKCU first. If this write fails, the directory must not switch.
            if (registered)
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(Program.RegKeyPath, true))
                {
                    if (k == null) throw new IOException("未能保存数据目录设置，请重试。");
                    k.SetValue("DataDir", newDir, RegistryValueKind.String);
                }
            }

            string temp = this.storageCfgPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                StoragePaths.RequireDirectPath(storageCfgPath);
                Dictionary<string, object> cfg = new Dictionary<string, object>();
                cfg["dataDir"] = newDir;
                WriteAllTextDurable(temp, NewJson().Serialize(cfg));
                if (File.Exists(this.storageCfgPath)) File.Replace(temp, this.storageCfgPath, null);
                else File.Move(temp, this.storageCfgPath);
            }
            catch (IOException) { if (!registered) throw; }
            catch (UnauthorizedAccessException) { if (!registered) throw; }
            catch (System.Security.SecurityException) { if (!registered) throw; }
            finally { try { if (File.Exists(temp)) File.Delete(temp); } catch { } }
        }

        public Dictionary<string, object> LoadStore(bool backup)
        {
            lock (ioLock)
            {
                string storeJson = null;
                // Only a missing file means a new library. Read errors must reach the caller.
                try { storeJson = File.ReadAllText(backup ? BackupPath : StorePath, new UTF8Encoding(false, true)); }
                catch (FileNotFoundException) { }

                List<Dictionary<string, object>> migrated = new List<Dictionary<string, object>>();
                if (backup && storeJson == null)
                {
                    string oldNotesDir = Path.Combine(this.baseDir, "notes");
                    if (Directory.Exists(oldNotesDir))
                    {
                        CollectLegacyTxtNotes(oldNotesDir, false, migrated);
                        string oldTrashDir = Path.Combine(oldNotesDir, "已删除");
                        if (Directory.Exists(oldTrashDir))
                        {
                            CollectLegacyTxtNotes(oldTrashDir, true, migrated);
                        }
                    }
                }

                Dictionary<string, object> res = new Dictionary<string, object>();
                res["storeJson"] = storeJson;
                res["migratedNotes"] = migrated;
                res["dataPath"] = DataDir;
                res["appVersion"] = BuildVersion.Current;
                return res;
            }
        }

        static void CollectLegacyTxtNotes(string dir, bool trashed, List<Dictionary<string, object>> list)
        {
            DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            foreach (string file in Directory.GetFiles(dir, "*.txt"))
            {
                try
                {
                    string content = File.ReadAllText(file, Encoding.UTF8);
                    if (string.IsNullOrWhiteSpace(content)) continue;
                    long ts = (long)(File.GetLastWriteTimeUtc(file) - epoch).TotalMilliseconds;
                    Dictionary<string, object> item = new Dictionary<string, object>();
                    item["content"] = content;
                    item["modified"] = ts;
                    item["trashed"] = trashed;
                    list.Add(item);
                }
                catch { }
            }
        }

        public Dictionary<string, object> SaveStore(string content, bool secureBackup, bool preserveBackup)
        {
            if (string.IsNullOrEmpty(content)) return new Dictionary<string, object>();
            lock (ioLock)
            {
                string nonce = Guid.NewGuid().ToString("N");
                string tmp = StorePath + "." + nonce + ".tmp";
                string backupTmp = BackupPath + "." + nonce + ".tmp";
                try
                {
                    WriteAllTextDurable(tmp, content);
                    // Keep a handle to the old backup, not a plaintext rollback file on disk.
                    // Windows preserves the old bytes through replacement until we close it.
                    using (FileStream previous = secureBackup && File.Exists(BackupPath)
                        ? new FileStream(BackupPath, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete)
                        : null)
                    {
                        if (secureBackup)
                        {
                            WriteAllTextDurable(backupTmp, content);
                            if (previous != null) File.Replace(backupTmp, BackupPath, null, true);
                            else File.Move(backupTmp, BackupPath);
                        }
                        try
                        {
                            if (File.Exists(StorePath)) File.Replace(tmp, StorePath, secureBackup || preserveBackup ? null : BackupPath, true);
                            else File.Move(tmp, StorePath);
                        }
                        catch (Exception saveError)
                        {
                            if (!secureBackup) throw;
                            try
                            {
                                // Free the failed candidate's space before restoring the recovery copy.
                                File.Delete(tmp);
                                if (previous == null) File.Delete(BackupPath);
                                else
                                {
                                    using (var output = new FileStream(backupTmp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                                    {
                                        previous.CopyTo(output);
                                        output.Flush(true);
                                    }
                                    File.Replace(backupTmp, BackupPath, null, true);
                                }
                            }
                            catch (Exception rollbackError)
                            {
                                throw new IOException("主库保存失败，自动备份也未能还原：" + rollbackError.Message, saveError);
                            }
                            throw;
                        }
                    }
                }
                finally
                {
                    try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
                    try { if (File.Exists(backupTmp)) File.Delete(backupTmp); } catch { }
                }
            }
            Dictionary<string, object> res = new Dictionary<string, object>();
            res["ok"] = true;
            return res;
        }

        public void MigrateDataDir(string newDir)
        {
            lock (ioLock)
            {
                newDir = StoragePaths.Normalize(newDir);
                StoragePaths.ValidateMigration(baseDir, DataDir, newDir);
                StoragePaths.RequireDirectPath(MediaDir);
                string newMedia = Path.Combine(newDir, "media");
                Directory.CreateDirectory(newMedia);
                List<string> copied = new List<string>();
                string temp = Path.Combine(newDir, ".memo-migration-" + Guid.NewGuid().ToString("N") + ".tmp");
                try
                {
                    List<string> sources = new List<string>();
                    // Enumerate rather than treating inaccessible files as missing.
                    foreach (string path in Directory.GetFiles(MediaDir))
                        if (StoragePaths.IsMediaFile(Path.GetFileName(path))) sources.Add(path);
                    foreach (string path in Directory.GetFiles(DataDir))
                    {
                        string name = Path.GetFileName(path);
                        if (name.Equals("store.json", StringComparison.OrdinalIgnoreCase) ||
                            name.Equals("store.backup.json", StringComparison.OrdinalIgnoreCase) ||
                            name.Equals("window.json", StringComparison.OrdinalIgnoreCase) ||
                            name.Equals(DesktopDraftFile, StringComparison.OrdinalIgnoreCase))
                            sources.Add(path);
                    }

                    foreach (string source in sources)
                    {
                        StoragePaths.RequireDirectPath(source);
                        string parent = string.Equals(Path.GetDirectoryName(source), MediaDir, StringComparison.OrdinalIgnoreCase)
                            ? newMedia : newDir;
                        string destination = Path.Combine(parent, Path.GetFileName(source));
                        using (Stream input = File.OpenRead(source))
                        using (FileStream output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                        {
                            input.CopyTo(output);
                            output.Flush(true);
                        }
                        File.Move(temp, destination);
                        copied.Add(destination);
                    }
                    SaveConfiguredDataDir(newDir);
                }
                catch
                {
                    foreach (string path in copied)
                    {
                        try { if (File.Exists(path)) File.Delete(path); } catch { }
                    }
                    try { Directory.Delete(newMedia); } catch { }
                    throw;
                }
                finally
                {
                    try { if (File.Exists(temp)) File.Delete(temp); } catch { }
                }
                SetActiveDataDir(newDir);
            }
        }

        public string ReadLegacyDesktopDraft()
        {
            try { return File.ReadAllText(Path.Combine(DataDir, DesktopDraftFile), new UTF8Encoding(false, true)); }
            catch (FileNotFoundException) { return null; }
            catch (DirectoryNotFoundException) { return null; }
        }

        public void RetireLegacyDesktopDraft()
        {
            lock (ioLock)
            {
                string path = Path.Combine(DataDir, DesktopDraftFile);
                if (!File.Exists(path)) return;
                string target = Path.Combine(DataDir, "desktop-sticky.migrated-" + DateTime.Now.ToString("yyyyMMddHHmmss") + ".txt");
                File.Move(path, target);
            }
        }

        public void RestoreWindowBounds(Form form, DesktopNoteLayout desktopLayout)
        {
            try
            {
                if (!File.Exists(WinStatePath)) return;
                Dictionary<string, object> s = NewJson().Deserialize<Dictionary<string, object>>(File.ReadAllText(WinStatePath, Encoding.UTF8));
                if (s == null) return;
                if (s.ContainsKey("desktopMonitor")) desktopLayout.Monitor = Convert.ToString(s["desktopMonitor"]);
                if (s.ContainsKey("desktopRight")) desktopLayout.Right = Convert.ToBoolean(s["desktopRight"]);
                if (s.ContainsKey("desktopFraction"))
                    desktopLayout.Fraction = Math.Max(0, Math.Min(1, Convert.ToDouble(s["desktopFraction"])));
                if (s.ContainsKey("desktopHasPos")) desktopLayout.HasPos = Convert.ToBoolean(s["desktopHasPos"]);
                if (s.ContainsKey("desktopXRatio"))
                    desktopLayout.XRatio = Math.Max(0, Math.Min(1, Convert.ToDouble(s["desktopXRatio"])));
                if (s.ContainsKey("desktopYRatio"))
                    desktopLayout.YRatio = Math.Max(0, Math.Min(1, Convert.ToDouble(s["desktopYRatio"])));
                if (s.ContainsKey("desktopWidth")) desktopLayout.Width = Convert.ToInt32(s["desktopWidth"]);
                if (s.ContainsKey("desktopHeight")) desktopLayout.Height = Convert.ToInt32(s["desktopHeight"]);
                if (!s.ContainsKey("x") || !s.ContainsKey("y") || !s.ContainsKey("w") || !s.ContainsKey("h")) return;
                int x = Convert.ToInt32(s["x"]);
                int y = Convert.ToInt32(s["y"]);
                int w = Convert.ToInt32(s["w"]);
                int h = Convert.ToInt32(s["h"]);
                bool max = s.ContainsKey("max") && Convert.ToBoolean(s["max"]);
                Rectangle rect = new Rectangle(x, y, w, h);
                Rectangle titleGrab = new Rectangle(x + Math.Min(80, Math.Max(0, w / 4)), y, Math.Min(160, Math.Max(80, w / 2)), 36);
                bool visibleOnScreen = false;
                foreach (Screen sc in Screen.AllScreens)
                {
                    Rectangle inter = Rectangle.Intersect(sc.WorkingArea, titleGrab);
                    if (inter.Width >= 80 && inter.Height >= 24) { visibleOnScreen = true; break; }
                }
                if (visibleOnScreen && w >= 600 && h >= 400)
                {
                    form.StartPosition = FormStartPosition.Manual;
                    form.Bounds = rect;
                }
                if (max) form.WindowState = FormWindowState.Maximized;
            }
            catch { }
        }

        public void SaveWindowBounds(Form form, DesktopNoteLayout desktopLayout, bool flush = false)
        {
            try
            {
                Rectangle b = form.WindowState == FormWindowState.Normal ? form.Bounds : form.RestoreBounds;
                Dictionary<string, object> s = new Dictionary<string, object>();
                if (b.Width >= 400 && b.Height >= 300)
                {
                    s["x"] = b.X;
                    s["y"] = b.Y;
                    s["w"] = b.Width;
                    s["h"] = b.Height;
                }
                s["max"] = (form.WindowState == FormWindowState.Maximized);
                s["desktopMonitor"] = desktopLayout.Monitor;
                s["desktopRight"] = desktopLayout.Right;
                s["desktopFraction"] = desktopLayout.Fraction;
                s["desktopHasPos"] = desktopLayout.HasPos;
                s["desktopXRatio"] = desktopLayout.XRatio;
                s["desktopYRatio"] = desktopLayout.YRatio;
                s["desktopWidth"] = desktopLayout.Width;
                s["desktopHeight"] = desktopLayout.Height;
                // Capture WinForms state on the UI thread; never pass controls to the worker.
                int revision = Interlocked.Increment(ref windowStateRevision);
                if (flush) WriteWindowState(s, revision, true);
                else Task.Delay(250).ContinueWith(delegate { WriteWindowState(s, revision, false); }, TaskScheduler.Default);
            }
            catch (ObjectDisposedException) { }
        }

        void WriteWindowState(Dictionary<string, object> s, int revision, bool flush)
        {
            // A forced exit must not wait indefinitely for a stalled library save.
            if (revision != Volatile.Read(ref windowStateRevision) ||
                !Monitor.TryEnter(ioLock, flush ? 300 : Timeout.Infinite)) return;
            try
            {
                if (revision != Volatile.Read(ref windowStateRevision)) return;
                if (!s.ContainsKey("x") && File.Exists(WinStatePath))
                {
                    try
                    {
                        var prev = NewJson().Deserialize<Dictionary<string, object>>(File.ReadAllText(WinStatePath, Encoding.UTF8));
                        if (prev != null && prev.ContainsKey("x") && prev.ContainsKey("y") && prev.ContainsKey("w") && prev.ContainsKey("h"))
                        {
                            s["x"] = prev["x"]; s["y"] = prev["y"]; s["w"] = prev["w"]; s["h"] = prev["h"];
                        }
                    }
                    catch { }
                }
                string tmp = WinStatePath + "." + Guid.NewGuid().ToString("N") + ".tmp";
                try
                {
                    WriteAllTextDurable(tmp, NewJson().Serialize(s));
                    if (File.Exists(WinStatePath)) File.Replace(tmp, WinStatePath, null, true);
                    else File.Move(tmp, WinStatePath);
                }
                finally { try { if (File.Exists(tmp)) File.Delete(tmp); } catch { } }
            }
            catch { }
            finally { Monitor.Exit(ioLock); }
        }
    }
}
