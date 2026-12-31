using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Security.Cryptography;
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
        public string LibraryDir { get; private set; }
        public string SnapshotPath { get; private set; }
        // 本机设备 id，存在 %LOCALAPPDATA%\KeleMemoApp，不进数据目录，换数据目录或同步都不会带走。读写失败时为 null。
        public string DeviceId { get; private set; }

        const int DeletedRetentionDays = 90;
        static readonly TimeSpan SnapshotInterval = TimeSpan.FromSeconds(60);
        static readonly DateTime Epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

        // 记住每个文件上次写入（或读到）的内容哈希，只重写有变化的文件。键是相对 library 的路径。
        readonly Dictionary<string, string> writtenHashes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        string pendingSnapshot;
        DateTime lastSnapshotUtc = DateTime.MinValue;
        // 上次读到或写入的未加锁笔记（文件名 -> 编号）。只删除这里记过的文件，读不了的文件永远不碰。
        Dictionary<string, string> knownNotes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        // 删除记录：编号 -> 删除时间（毫秒）。写在 manifest 里，和笔记列表一起原子提交。
        Dictionary<string, object> deletedNotes = new Dictionary<string, object>(StringComparer.Ordinal);
        // 已提交删除但文件还没删掉的笔记（相对 library 的路径），下次保存时补删。
        HashSet<string> pendingRemovals = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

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
            DeviceId = LoadOrCreateDeviceId(Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "KeleMemoApp", "device.json"));
        }

        // 读取本机设备 id，没有或损坏时生成新的。用临时文件 + Move 写入，已存在时改读现有文件，不覆盖。
        internal static string LoadOrCreateDeviceId(string path)
        {
            try
            {
                for (int attempt = 0; attempt < 2; attempt++)
                {
                    string text = ReadTextOrNull(path);
                    if (text != null)
                    {
                        string id = null;
                        try
                        {
                            var cfg = NewJson().Deserialize<Dictionary<string, object>>(text);
                            if (cfg != null && cfg.ContainsKey("deviceId")) id = cfg["deviceId"] as string;
                        }
                        catch (ArgumentException) { }
                        catch (InvalidOperationException) { }
                        Guid parsed;
                        if (id != null && Guid.TryParseExact(id, "N", out parsed)) return id;
                        File.Delete(path);
                    }

                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    var data = new Dictionary<string, object>();
                    data["deviceId"] = Guid.NewGuid().ToString("N");
                    string tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
                    try
                    {
                        WriteAllTextDurable(tmp, NewJson().Serialize(data));
                        File.Move(tmp, path);
                        return (string)data["deviceId"];
                    }
                    catch (IOException) { if (!File.Exists(path)) throw; }
                    finally { try { if (File.Exists(tmp)) File.Delete(tmp); } catch { } }
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (System.Security.SecurityException) { }
            return null;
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
            LibraryDir = Path.Combine(dir, StoragePaths.LibraryDirName);
            SnapshotPath = Path.Combine(LibraryDir, "snapshot.json");
            // 切换数据目录时 library 原样复制过去，记录的文件状态仍然有效，不清空。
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

        static string ReadTextOrNull(string path)
        {
            // Only a missing file means a new library. Read errors must reach the caller.
            try { return File.ReadAllText(path, new UTF8Encoding(false, true)); }
            catch (FileNotFoundException) { return null; }
            catch (DirectoryNotFoundException) { return null; }
        }

        static string Sha1Hex(string content)
        {
            using (SHA1 sha = SHA1.Create())
                return BitConverter.ToString(sha.ComputeHash(new UTF8Encoding(false).GetBytes(content))).Replace("-", "").ToLowerInvariant();
        }

        static long NowMs()
        {
            return (long)(DateTime.UtcNow - Epoch).TotalMilliseconds;
        }

        static void WriteFileAtomic(string path, string content)
        {
            string tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                WriteAllTextDurable(tmp, content);
                if (File.Exists(path)) File.Replace(tmp, path, null, true);
                else File.Move(tmp, path);
            }
            finally { try { if (File.Exists(tmp)) File.Delete(tmp); } catch { } }
        }

        static bool IsRecordList(object value)
        {
            IList list = value as IList;
            if (list == null) return false;
            foreach (object item in list)
            {
                var record = item as Dictionary<string, object>;
                if (record == null || !record.ContainsKey("id") || !(record["id"] is string) || ((string)record["id"]).Length == 0) return false;
            }
            return true;
        }

        // 与 WebUI loadLibrary 的校验一致：notes 必须是带字符串 id 的记录，folders/smartFolders 可以缺省。
        static Dictionary<string, object> ParseLibrary(string json)
        {
            try
            {
                var store = NewJson().Deserialize<Dictionary<string, object>>(json);
                if (store == null || !store.ContainsKey("notes") || !IsRecordList(store["notes"])) return null;
                if (store.ContainsKey("folders") && store["folders"] != null && !IsRecordList(store["folders"])) return null;
                if (store.ContainsKey("smartFolders") && store["smartFolders"] != null && !IsRecordList(store["smartFolders"])) return null;
                return store;
            }
            catch (ArgumentException) { return null; }
            catch (InvalidOperationException) { return null; }
        }

        // 读取拆分存储并拼回整库。manifest 或密文文件读不了时抛错，让 WebUI 改读 snapshot.json；
        // 单条笔记读不了只跳过它，文件原样保留。track 为 true 时记下各文件哈希，供之后只写变化的文件。
        Dictionary<string, object> ReadLibrary(string dir, bool track, out int unreadable)
        {
            unreadable = 0;
            var json = NewJson();
            var hashes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            var known = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            var removals = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            string manifestText = File.ReadAllText(Path.Combine(dir, "manifest.json"), new UTF8Encoding(false, true));
            Dictionary<string, object> manifest;
            try { manifest = json.Deserialize<Dictionary<string, object>>(manifestText); }
            catch (ArgumentException) { manifest = null; }
            catch (InvalidOperationException) { manifest = null; }
            Dictionary<string, object> store = manifest != null && manifest.ContainsKey("store") ? manifest["store"] as Dictionary<string, object> : null;
            if (store == null || !object.Equals(manifest["memoLibrary"], StoragePaths.LibraryFormat) ||
                !manifest.ContainsKey("noteIds") || !(manifest["noteIds"] is IList))
                throw new IOException("笔记库索引文件已损坏。");
            hashes["manifest.json"] = Sha1Hex(manifestText);

            var vaults = manifest.ContainsKey("vaults") ? manifest["vaults"] as Dictionary<string, object> : null;
            IList folders = store.ContainsKey("folders") ? store["folders"] as IList : null;
            if (vaults != null && vaults.Count > 0)
            {
                foreach (object raw in folders ?? new ArrayList())
                {
                    var folder = raw as Dictionary<string, object>;
                    if (folder == null || !folder.ContainsKey("id") || !(folder["id"] is string) || !vaults.ContainsKey((string)folder["id"])) continue;
                    string file = Convert.ToString(vaults[(string)folder["id"]]);
                    if (!StoragePaths.IsVaultFileName(file)) throw new IOException("加锁文件夹的数据文件名无效。");
                    string rel = Path.Combine("vaults", file);
                    string text = File.ReadAllText(Path.Combine(dir, rel), new UTF8Encoding(false, true));
                    object vault;
                    try { vault = json.DeserializeObject(text); }
                    catch (ArgumentException) { throw new IOException("加锁文件夹的数据已损坏。"); }
                    if (!(vault is Dictionary<string, object>)) throw new IOException("加锁文件夹的数据已损坏。");
                    folder["vault"] = vault;
                    hashes[rel] = Sha1Hex(text);
                }
            }

            // 删除记录和笔记列表在同一个 manifest 里，一起原子提交。
            var deleted = manifest.ContainsKey("deleted") ? manifest["deleted"] as Dictionary<string, object> : null;
            if (deleted == null) deleted = new Dictionary<string, object>(StringComparer.Ordinal);
            string vaultsDir = Path.Combine(dir, "vaults");
            if (Directory.Exists(vaultsDir))
            {
                foreach (string path in Directory.GetFiles(vaultsDir))
                {
                    // 写好但没来得及被 manifest 引用的密文，或已被新密文取代的旧文件，下次保存时删除。
                    string rel = Path.Combine("vaults", Path.GetFileName(path));
                    if (StoragePaths.IsVaultFileName(Path.GetFileName(path)) && !hashes.ContainsKey(rel)) removals.Add(rel);
                }
            }

            var byId = new Dictionary<string, Dictionary<string, object>>(StringComparer.Ordinal);
            var fileOrder = new List<string>();
            string notesDir = Path.Combine(dir, "notes");
            if (Directory.Exists(notesDir))
            {
                string[] files = Directory.GetFiles(notesDir);
                Array.Sort(files, StringComparer.OrdinalIgnoreCase);
                foreach (string path in files)
                {
                    string name = Path.GetFileName(path);
                    if (!StoragePaths.IsNoteFileName(name)) continue;
                    string rel = Path.Combine("notes", name);
                    try
                    {
                        string text = File.ReadAllText(path, new UTF8Encoding(false, true));
                        var note = json.Deserialize<Dictionary<string, object>>(text);
                        string id = note != null && note.ContainsKey("id") ? note["id"] as string : null;
                        if (string.IsNullOrEmpty(id) || !(StoragePaths.LibraryEntryName(id) + ".json").Equals(name, StringComparison.OrdinalIgnoreCase))
                        {
                            unreadable++;
                            continue;
                        }
                        if (deleted.ContainsKey(id))
                        {
                            // 删除记录已写入，但上次保存没来得及删掉文件。下次保存时补删。
                            removals.Add(rel);
                            continue;
                        }
                        byId[id] = note;
                        fileOrder.Add(id);
                        hashes[rel] = Sha1Hex(text);
                        known[StoragePaths.LibraryEntryName(id)] = id;
                    }
                    catch (IOException) { unreadable++; }
                    catch (UnauthorizedAccessException) { unreadable++; }
                    catch (ArgumentException) { unreadable++; }
                    catch (InvalidOperationException) { unreadable++; }
                }
            }

            var notes = new ArrayList();
            foreach (object raw in (IList)manifest["noteIds"])
            {
                string id = raw as string;
                Dictionary<string, object> note;
                if (id != null && byId.TryGetValue(id, out note)) { notes.Add(note); byId.Remove(id); }
            }
            // 已写入但 manifest 还没更新的新笔记排在后面，不丢弃。
            foreach (string id in fileOrder)
                if (byId.ContainsKey(id)) notes.Add(byId[id]);
            store["notes"] = notes;

            if (track)
            {
                writtenHashes.Clear();
                foreach (var kv in hashes) writtenHashes[kv.Key] = kv.Value;
                knownNotes = known;
                deletedNotes = deleted;
                pendingRemovals = removals;
            }
            return store;
        }

        // 删除应用自己写的 library 临时目录：只删白名单内的文件，再删空目录。
        static void DeleteLibraryTree(string dir)
        {
            var files = new List<string>();
            try { StoragePaths.ListLibraryFiles(dir, files, true); } catch { }
            foreach (string path in files) { try { File.Delete(path); } catch { } }
            foreach (string sub in new[] { "notes", "vaults" })
            {
                try { Directory.Delete(Path.Combine(dir, sub)); } catch { }
            }
            try { Directory.Delete(dir); } catch { }
        }

        void CleanupLibraryLeftovers()
        {
            try
            {
                foreach (string dir in Directory.GetDirectories(DataDir))
                    if (StoragePaths.IsLibraryTempDirName(Path.GetFileName(dir))) DeleteLibraryTree(dir);
                foreach (string sub in new[] { "", "notes", "vaults" })
                {
                    string dir = sub.Length == 0 ? LibraryDir : Path.Combine(LibraryDir, sub);
                    if (!Directory.Exists(dir)) continue;
                    foreach (string path in Directory.GetFiles(dir))
                        if (StoragePaths.IsLibraryTempName(Path.GetFileName(path))) { try { File.Delete(path); } catch { } }
                }
            }
            catch { }
        }

        public Dictionary<string, object> LoadStore(bool backup)
        {
            lock (ioLock)
            {
                string storeJson = null;
                int unreadable = 0;
                CleanupLibraryLeftovers();
                if (File.Exists(Path.Combine(LibraryDir, "manifest.json")))
                {
                    if (backup) storeJson = MergeNewerNoteFiles(ReadTextOrNull(SnapshotPath));
                    else
                    {
                        // OneDrive 或杀毒软件可能短暂占用 manifest。先重试几次，别把临时占用当成损坏去读旧快照。
                        for (int attempt = 0; ; attempt++)
                        {
                            try { storeJson = NewJson().Serialize(ReadLibrary(LibraryDir, true, out unreadable)); break; }
                            catch (IOException) { if (attempt >= 2) throw; Thread.Sleep(150); }
                        }
                    }
                }
                else if (Directory.Exists(LibraryDir))
                {
                    // library 只在完整写好、核对过之后才出现。索引丢了就让 WebUI 改读快照。
                    if (!backup) throw new IOException("笔记库索引文件丢失。");
                    storeJson = MergeNewerNoteFiles(ReadTextOrNull(SnapshotPath) ?? ReadTextOrNull(BackupPath));
                }
                else
                {
                    // 首次迁移：store.json 原样保留。迁移失败时仍按旧文件打开，下次保存会再建 library。
                    storeJson = ReadTextOrNull(backup ? BackupPath : StorePath);
                    if (storeJson != null && ParseLibrary(storeJson) != null)
                    {
                        try
                        {
                            WriteLibrary(storeJson, false, false);
                            storeJson = NewJson().Serialize(ReadLibrary(LibraryDir, true, out unreadable));
                        }
                        catch (IOException) { }
                        catch (UnauthorizedAccessException) { }
                    }
                }

                List<Dictionary<string, object>> migrated = new List<Dictionary<string, object>>();
                if (backup && storeJson == null && !Directory.Exists(LibraryDir))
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
                if (unreadable > 0) res["unreadableNotes"] = unreadable;
                res["migratedNotes"] = migrated;
                res["dataPath"] = DataDir;
                res["appVersion"] = BuildVersion.Current;
                return res;
            }
        }

        // manifest 读不了、改用快照恢复时调用。快照最多晚 60 秒，notes/ 里比快照新的笔记以文件为准，
        // 快照里没有的笔记文件也带上：宁可让已删除的笔记重新出现，也不丢内容。属于加锁文件夹的笔记不并入。
        string MergeNewerNoteFiles(string snapshotJson)
        {
            Dictionary<string, object> store = snapshotJson == null ? null : ParseLibrary(snapshotJson);
            string notesDir = Path.Combine(LibraryDir, "notes");
            if (store == null || !Directory.Exists(notesDir)) return snapshotJson;
            var json = NewJson();

            var folders = new Dictionary<string, Dictionary<string, object>>(StringComparer.Ordinal);
            foreach (object raw in (store.ContainsKey("folders") ? store["folders"] as IList : null) ?? new ArrayList())
            {
                var folder = (Dictionary<string, object>)raw;
                folders[(string)folder["id"]] = folder;
            }
            Func<object, bool> inProtectedFolder = delegate(object folderId)
            {
                var seen = new HashSet<string>(StringComparer.Ordinal);
                for (string id = folderId as string; id != null && seen.Add(id); )
                {
                    Dictionary<string, object> f;
                    if (!folders.TryGetValue(id, out f)) return false;
                    if ((f.ContainsKey("vault") && f["vault"] != null) || (f.ContainsKey("protected") && object.Equals(f["protected"], true))) return true;
                    id = f.ContainsKey("parentId") ? f["parentId"] as string : null;
                }
                return false;
            };

            IList notes = (IList)store["notes"];
            var index = new Dictionary<string, int>(StringComparer.Ordinal);
            for (int i = 0; i < notes.Count; i++) index[(string)((Dictionary<string, object>)notes[i])["id"]] = i;
            bool changed = false;
            string[] files;
            try { files = Directory.GetFiles(notesDir); }
            catch (IOException) { return snapshotJson; }
            catch (UnauthorizedAccessException) { return snapshotJson; }
            Array.Sort(files, StringComparer.OrdinalIgnoreCase);
            foreach (string path in files)
            {
                string name = Path.GetFileName(path);
                if (!StoragePaths.IsNoteFileName(name)) continue;
                Dictionary<string, object> note;
                try { note = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(path, new UTF8Encoding(false, true))); }
                catch (IOException) { continue; }
                catch (UnauthorizedAccessException) { continue; }
                catch (ArgumentException) { continue; }
                catch (InvalidOperationException) { continue; }
                string id = note != null && note.ContainsKey("id") ? note["id"] as string : null;
                if (string.IsNullOrEmpty(id) || !(StoragePaths.LibraryEntryName(id) + ".json").Equals(name, StringComparison.OrdinalIgnoreCase)) continue;
                if (inProtectedFolder(note.ContainsKey("folderId") ? note["folderId"] : null)) continue;
                int at;
                if (!index.TryGetValue(id, out at))
                {
                    index[id] = notes.Count;
                    notes.Add(note);
                    changed = true;
                    continue;
                }
                var old = (Dictionary<string, object>)notes[at];
                long fileMs, snapMs;
                if (note.ContainsKey("modified") && TryReadMs(note["modified"], out fileMs) &&
                    (!old.ContainsKey("modified") || !TryReadMs(old["modified"], out snapMs) || fileMs > snapMs))
                {
                    notes[at] = note;
                    changed = true;
                }
            }
            return changed ? json.Serialize(store) : snapshotJson;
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
            lock (ioLock) return WriteLibrary(content, secureBackup, preserveBackup);
        }

        sealed class LibraryFiles
        {
            public readonly List<KeyValuePair<string, string>> Files = new List<KeyValuePair<string, string>>();
            public readonly Dictionary<string, string> Notes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            public readonly ArrayList NoteIds = new ArrayList();
            public readonly HashSet<string> Vaults = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            public readonly Dictionary<string, object> Manifest = new Dictionary<string, object>();
        }

        // 把整库拆成笔记文件和密文文件。密文文件名带内容哈希，新密文不会覆盖当前 manifest 引用的旧文件。
        static LibraryFiles SplitLibrary(Dictionary<string, object> store)
        {
            var json = NewJson();
            var result = new LibraryFiles();
            foreach (object raw in (IList)store["notes"])
            {
                var note = (Dictionary<string, object>)raw;
                string id = (string)note["id"];
                string entry = StoragePaths.LibraryEntryName(id);
                // 一个编号只能存一个文件。宁可保存失败，也不悄悄丢掉其中一条。
                if (result.Notes.ContainsKey(entry)) throw new IOException("笔记编号重复，未保存：" + id);
                result.Notes[entry] = id;
                result.NoteIds.Add(id);
                result.Files.Add(new KeyValuePair<string, string>(Path.Combine("notes", entry + ".json"), json.Serialize(note)));
            }

            var shell = new Dictionary<string, object>(store);
            shell.Remove("notes");
            var vaults = new Dictionary<string, object>();
            IList folders = store.ContainsKey("folders") ? store["folders"] as IList : null;
            if (folders != null)
            {
                var shellFolders = new ArrayList();
                foreach (object raw in folders)
                {
                    var folder = (Dictionary<string, object>)raw;
                    if (!folder.ContainsKey("vault") || folder["vault"] == null) { shellFolders.Add(folder); continue; }
                    string id = (string)folder["id"];
                    string text = json.Serialize(folder["vault"]);
                    string rel = Path.Combine("vaults", StoragePaths.LibraryEntryName(id) + "." + Sha1Hex(text).Substring(0, 16) + ".json");
                    vaults[id] = Path.GetFileName(rel);
                    result.Vaults.Add(rel);
                    result.Files.Add(new KeyValuePair<string, string>(rel, text));
                    var copy = new Dictionary<string, object>(folder);
                    copy.Remove("vault");
                    shellFolders.Add(copy);
                }
                shell["folders"] = shellFolders;
            }
            result.Manifest["memoLibrary"] = StoragePaths.LibraryFormat;
            result.Manifest["noteIds"] = result.NoteIds;
            result.Manifest["vaults"] = vaults;
            result.Manifest["store"] = shell;
            return result;
        }

        Dictionary<string, object> WriteLibrary(string content, bool secureBackup, bool preserveSnapshot)
        {
            Dictionary<string, object> store = ParseLibrary(content);
            if (store == null) throw new IOException("笔记库格式无效，未保存。");
            LibraryFiles files = SplitLibrary(store);
            StoragePaths.RequireDirectPath(LibraryDir);
            bool warning = false;
            if (!Directory.Exists(LibraryDir)) CreateLibrary(files, content);
            else
            {
                if (!CommitLibrary(files) && secureBackup) warning = true;
                if (!preserveSnapshot)
                {
                    pendingSnapshot = content;
                    if ((secureBackup || DateTime.UtcNow - lastSnapshotUtc >= SnapshotInterval) &&
                        !WriteSnapshot(content, secureBackup) && secureBackup) warning = true;
                }
            }
            if (secureBackup && !RetireLegacyStore()) warning = true;
            Dictionary<string, object> res = new Dictionary<string, object>();
            res["ok"] = true;
            // 主库已经提交，只是旧的恢复副本没能改写或删除。WebUI 按“备份未更新”提示。
            if (warning) res["backupWarning"] = true;
            return res;
        }

        void WriteLibraryFile(string rel, string text)
        {
            string hash = Sha1Hex(text);
            string path = Path.Combine(LibraryDir, rel);
            string known;
            if (writtenHashes.TryGetValue(rel, out known) && known == hash && File.Exists(path)) return;
            writtenHashes.Remove(rel);
            WriteFileAtomic(path, text);
            writtenHashes[rel] = hash;
        }

        static bool TryReadMs(object value, out long ms)
        {
            ms = 0;
            try { ms = Convert.ToInt64(value); return true; }
            catch (FormatException) { return false; }
            catch (InvalidCastException) { return false; }
            catch (OverflowException) { return false; }
        }

        // 写入顺序：先写有变化的笔记和密文，再原子替换 manifest（笔记列表、密文引用、删除记录一起生效），最后删除旧文件。
        // 任何一步中断，重新读取时最坏是已删除的笔记重新出现。返回 false 表示有旧文件没删掉，下次保存会重试。
        bool CommitLibrary(LibraryFiles files)
        {
            Directory.CreateDirectory(Path.Combine(LibraryDir, "notes"));
            Directory.CreateDirectory(Path.Combine(LibraryDir, "vaults"));
            foreach (var f in files.Files) WriteLibraryFile(f.Key, f.Value);

            long now = NowMs();
            long cutoff = now - DeletedRetentionDays * 86400000L;
            var deleted = new Dictionary<string, object>(StringComparer.Ordinal);
            foreach (var kv in deletedNotes)
            {
                long at;
                if (TryReadMs(kv.Value, out at) && at >= cutoff && !files.Notes.ContainsKey(StoragePaths.LibraryEntryName(kv.Key)))
                    deleted[kv.Key] = at;
            }
            var removals = new HashSet<string>(pendingRemovals, StringComparer.OrdinalIgnoreCase);
            // 移进加锁文件夹的笔记也会记成删除：它不再是公开笔记，内容在密文里。解除加锁后编号重新出现，记录随之去掉。
            foreach (var kv in knownNotes)
            {
                if (files.Notes.ContainsKey(kv.Key)) continue;
                deleted[kv.Value] = now;
                removals.Add(Path.Combine("notes", kv.Key + ".json"));
            }
            foreach (string entry in files.Notes.Keys) removals.Remove(Path.Combine("notes", entry + ".json"));
            foreach (string rel in writtenHashes.Keys)
            {
                if (rel.StartsWith("vaults" + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) && !files.Vaults.Contains(rel))
                    removals.Add(rel);
            }
            files.Manifest["deleted"] = deleted;
            WriteLibraryFile("manifest.json", NewJson().Serialize(files.Manifest));

            deletedNotes = deleted;
            knownNotes = new Dictionary<string, string>(files.Notes, StringComparer.OrdinalIgnoreCase);
            bool ok = true;
            foreach (string rel in removals)
            {
                try { File.Delete(Path.Combine(LibraryDir, rel)); writtenHashes.Remove(rel); }
                catch (IOException) { ok = false; }
                catch (UnauthorizedAccessException) { ok = false; }
            }
            removals.RemoveWhere(rel => !File.Exists(Path.Combine(LibraryDir, rel)));
            pendingRemovals = removals;
            return ok;
        }

        // 首次建库：完整写进临时目录，读回核对笔记数量和顺序后整体改名为 library。
        // 中途失败只留下临时目录（下次启动清理），原来的 store.json 不受影响。
        void CreateLibrary(LibraryFiles files, string content)
        {
            string temp = Path.Combine(DataDir, "library.tmp-" + Guid.NewGuid().ToString("N"));
            try
            {
                Directory.CreateDirectory(Path.Combine(temp, "notes"));
                Directory.CreateDirectory(Path.Combine(temp, "vaults"));
                foreach (var f in files.Files) WriteAllTextDurable(Path.Combine(temp, f.Key), f.Value);
                WriteAllTextDurable(Path.Combine(temp, "snapshot.json"), content);
                files.Manifest["deleted"] = new Dictionary<string, object>();
                WriteAllTextDurable(Path.Combine(temp, "manifest.json"), NewJson().Serialize(files.Manifest));
                int unreadable;
                IList check = (IList)ReadLibrary(temp, false, out unreadable)["notes"];
                bool same = unreadable == 0 && check.Count == files.NoteIds.Count;
                for (int i = 0; same && i < check.Count; i++)
                    same = object.Equals(((Dictionary<string, object>)check[i])["id"], files.NoteIds[i]);
                if (!same) throw new IOException("笔记库迁移核对失败，已保留原文件。");
                Directory.Move(temp, LibraryDir);
            }
            catch
            {
                DeleteLibraryTree(temp);
                throw;
            }
            int ignored;
            ReadLibrary(LibraryDir, true, out ignored);
            pendingSnapshot = null;
            lastSnapshotUtc = DateTime.UtcNow;
        }

        bool WriteSnapshot(string content, bool secureBackup)
        {
            try
            {
                WriteFileAtomic(SnapshotPath, content);
                pendingSnapshot = null;
                lastSnapshotUtc = DateTime.UtcNow;
                return true;
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            // 隐私变更后，改写失败也不能留下旧快照里的明文。
            if (secureBackup)
            {
                try { File.Delete(SnapshotPath); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
            return false;
        }

        // 迁移前的 store.json / store.backup.json 可能还有之后被加锁内容的明文。隐私变更后删除它们。
        bool RetireLegacyStore()
        {
            bool ok = true;
            foreach (string path in new[] { StorePath, BackupPath })
            {
                try { if (File.Exists(path)) File.Delete(path); }
                catch (IOException) { ok = false; }
                catch (UnauthorizedAccessException) { ok = false; }
            }
            return ok;
        }

        // 退出时把最近一次保存补写进快照。保存卡住时最多等 300 毫秒，不拖住退出。
        public void FlushSnapshot()
        {
            if (!Monitor.TryEnter(ioLock, 300)) return;
            try { if (pendingSnapshot != null && Directory.Exists(LibraryDir)) WriteSnapshot(pendingSnapshot, false); }
            finally { Monitor.Exit(ioLock); }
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

                    // 拆分存储按白名单复制，临时文件不带过去。
                    var libraryFiles = new List<string>();
                    StoragePaths.ListLibraryFiles(LibraryDir, libraryFiles, false);
                    sources.AddRange(libraryFiles);

                    foreach (string source in sources)
                    {
                        StoragePaths.RequireDirectPath(source);
                        string sourceDir = Path.GetDirectoryName(source);
                        string parent;
                        if (string.Equals(sourceDir, MediaDir, StringComparison.OrdinalIgnoreCase)) parent = newMedia;
                        else if (string.Equals(sourceDir, DataDir, StringComparison.OrdinalIgnoreCase)) parent = newDir;
                        else parent = Path.Combine(newDir, sourceDir.Substring(DataDir.Length + 1));
                        Directory.CreateDirectory(parent);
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
                    string newLibrary = Path.Combine(newDir, StoragePaths.LibraryDirName);
                    foreach (string sub in new[] { "notes", "vaults" })
                    {
                        try { Directory.Delete(Path.Combine(newLibrary, sub)); } catch { }
                    }
                    try { Directory.Delete(newLibrary); } catch { }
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
