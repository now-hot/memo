using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace MemoV2
{
    static class HostSelfTests
    {
        static int passed = 0;

        [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
        static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        static extern bool PostMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        static void Assert(bool cond, string msg)
        {
            if (!cond) throw new Exception("Assertion failed: " + msg);
        }

        static void Run(string name, Action body)
        {
            body();
            passed++;
            Console.WriteLine("PASS: " + name);
        }

        static int Main(string[] args)
        {
            try
            {
                Run("FolderMediaFiles encrypt/decrypt, tamper detection, and orphan cleanup", TestFolderMediaFiles);
                Run("UrlMetadataFetcher SSRF protection and meta/GBK decoding", TestUrlMetadataFetcher);
                Run("AppleNotesImporter Zip Slip defense and local asset boundary", TestAppleNotesImporter);
                Run("StoreRepository durable save, secureBackup, and empty-store migration", TestStoreRepository);
                Run("Rejected password saves leave the primary and recovery copies unchanged", TestSecureBackupRollback);
                Run("Split library migration, crash points, corrupt files, data move and uninstall", TestSplitLibrary);
                Run("Install and migration reject mixed, nested and redirected targets", delegate { TestDirectoryBoundaries(args[0]); });
                Run("Uninstall preserves unrelated files and removes only identified library files", TestUninstall);
                Run("Attachment writes wait across migration and failed configuration changes roll back", TestMigrationQueue);
                Run("MediaServer data URI export for plain and encrypted images", TestMediaServer);
                Run("DesktopNoteForm ownership keeps child controls and owned modal dialogs matched", TestDesktopNoteOwnership);
                Run("Second launch selects a hidden main window by process and exact title", TestMainWindowTarget);
                Run("Window position writes follow migration and preserve the final UI snapshot", TestWindowState);
                Run("Device id is created once, reused, and regenerated when corrupt", TestDeviceId);
                Run("Snapshot restore keeps note files newer than the snapshot", TestSnapshotRestoreKeepsNewerNotes);
                Console.WriteLine("ALL HOST TESTS PASSED (" + passed + ")");
                return 0;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("HOST TEST FAILED: " + ex);
                return 1;
            }
        }

        static string NewTempDir()
        {
            string d = Path.Combine(Path.GetTempPath(), "memo_host_test_" + Guid.NewGuid().ToString("N").Substring(0, 8));
            Directory.CreateDirectory(d);
            return d;
        }

        static void TestDeviceId()
        {
            string dir = NewTempDir();
            try
            {
                string path = Path.Combine(dir, "sub", "device.json");
                string first = StoreRepository.LoadOrCreateDeviceId(path);
                Guid g;
                Assert(first != null && Guid.TryParseExact(first, "N", out g), "device id must be generated");
                Assert(StoreRepository.LoadOrCreateDeviceId(path) == first, "device id must be reused");
                File.WriteAllText(path, "{broken");
                string second = StoreRepository.LoadOrCreateDeviceId(path);
                Assert(second != null && second != first, "corrupt device file must be regenerated");
                Assert(StoreRepository.LoadOrCreateDeviceId(path) == second, "regenerated id must persist");
                Assert(Directory.GetFiles(Path.Combine(dir, "sub")).Length == 1, "no temp files left behind");
            }
            finally { try { Directory.Delete(dir, true); } catch { } }
        }

        static void TestFolderMediaFiles()
        {
            string dir = NewTempDir();
            try
            {
                FolderMediaFiles fm = new FolderMediaFiles();
                byte[] key = new byte[32];
                for (int i = 0; i < 32; i++) key[i] = (byte)(i + 1);
                fm.SetKey(Convert.ToBase64String(key));

                string n1 = "20261207_120000_aabbccdd.png";
                string n2 = "20261207_120001_11223344.png";
                string orphanPlain = "20261207_120002_deadbeef.png";
                string orphanSealed = "20261207_120003_cafebabe.png";
                byte[] payload = Encoding.UTF8.GetBytes("fake-png-bytes-1234567890");

                using (MemoryStream ms = new MemoryStream(payload)) fm.Write(dir, n1, ms, true);
                Assert(!File.Exists(FolderMediaFiles.PlainPath(dir, n1)), "encrypted file must not exist as plain");
                Assert(File.Exists(FolderMediaFiles.SealedPath(dir, n1)), "encrypted file must exist as .memoenc");
                byte[] roundtrip = fm.ReadAllBytes(dir, n1);
                Assert(Convert.ToBase64String(roundtrip) == Convert.ToBase64String(payload), "roundtrip bytes must match");

                // Tamper ciphertext and expect CryptographicException
                string sealedPath = FolderMediaFiles.SealedPath(dir, n1);
                byte[] raw = File.ReadAllBytes(sealedPath);
                raw[raw.Length - 1] ^= 0xFF;
                File.WriteAllBytes(sealedPath, raw);
                bool tamperCaught = false;
                try { fm.ReadAllBytes(dir, n1); } catch (CryptographicException) { tamperCaught = true; }
                Assert(tamperCaught, "tampered .memoenc must throw CryptographicException");

                // Restore valid n1, write n2 plain, plus two orphans
                using (MemoryStream ms = new MemoryStream(payload)) fm.Write(dir, n1, ms, true);
                using (MemoryStream ms = new MemoryStream(payload)) fm.Write(dir, n2, ms, false);
                using (MemoryStream ms = new MemoryStream(payload)) fm.Write(dir, orphanPlain, ms, false);
                using (MemoryStream ms = new MemoryStream(payload)) fm.Write(dir, orphanSealed, ms, true);

                Dictionary<string, object> gc = fm.CleanupOrphans(dir, new string[] { n1, n2 }, TimeSpan.Zero);
                Assert(Convert.ToInt32(gc["deletedCount"]) == 2, "must delete exactly 2 orphan files");
                Assert(File.Exists(FolderMediaFiles.SealedPath(dir, n1)), "referenced sealed file must remain");
                Assert(File.Exists(FolderMediaFiles.PlainPath(dir, n2)), "referenced plain file must remain");
                Assert(!File.Exists(FolderMediaFiles.PlainPath(dir, orphanPlain)), "orphan plain must be deleted");
                Assert(!File.Exists(FolderMediaFiles.SealedPath(dir, orphanSealed)), "orphan sealed must be deleted");
            }
            finally { try { Directory.Delete(dir, true); } catch { } }
        }

        static void TestUrlMetadataFetcher()
        {
            Assert(UrlMetadataFetcher.IsBlockedIp(IPAddress.Parse("127.0.0.1")), "block loopback");
            Assert(UrlMetadataFetcher.IsBlockedIp(IPAddress.Parse("10.0.0.5")), "block 10/8");
            Assert(UrlMetadataFetcher.IsBlockedIp(IPAddress.Parse("172.16.1.1")), "block 172.16/12");
            Assert(UrlMetadataFetcher.IsBlockedIp(IPAddress.Parse("192.168.1.1")), "block 192.168/16");
            Assert(UrlMetadataFetcher.IsBlockedIp(IPAddress.Parse("169.254.169.254")), "block cloud metadata IP");
            Assert(UrlMetadataFetcher.IsBlockedIp(IPAddress.IPv6Loopback), "block ::1");
            Assert(!UrlMetadataFetcher.IsBlockedIp(IPAddress.Parse("93.184.216.34")), "allow public IP");

            Assert(!UrlMetadataFetcher.IsSafePublicHttpUri(new Uri("file:///C:/Windows/win.ini")), "block file://");
            Assert(!UrlMetadataFetcher.IsSafePublicHttpUri(new Uri("http://localhost:8080/")), "block localhost");
            Assert(!UrlMetadataFetcher.IsSafePublicHttpUri(new Uri("http://127.0.0.1/admin")), "block 127.0.0.1");

            // Test reversed attribute order in <meta> and GB18030 decoding
            string gbkHtml = "<html><head><meta charset=\"gbk\"><meta content=\"反序标题\" property=\"og:title\"><meta content=\"中文简介\" name=\"description\"></head></html>";
            byte[] gbkBytes = Encoding.GetEncoding("gb18030").GetBytes(gbkHtml);
            string decoded = UrlMetadataFetcher.DecodeHtmlBytes(gbkBytes, gbkBytes.Length, null);
            Dictionary<string, object> meta = new Dictionary<string, object>();
            UrlMetadataFetcher.ExtractHtmlMeta(decoded, meta);
            Assert(Convert.ToString(meta["title"]) == "反序标题", "reversed og:title must parse");
            Assert(Convert.ToString(meta["desc"]) == "中文简介", "GBK meta description must decode cleanly");
        }

        static void TestAppleNotesImporter()
        {
            string dir = NewTempDir();
            try
            {
                // Zip Slip payload test
                string badZip = Path.Combine(dir, "evil.zip");
                using (FileStream fs = File.Create(badZip))
                using (ZipArchive za = new ZipArchive(fs, ZipArchiveMode.Create))
                {
                    ZipArchiveEntry entry = za.CreateEntry("../../pwned.txt");
                    using (StreamWriter sw = new StreamWriter(entry.Open())) sw.Write("evil");
                }
                string outDir = Path.Combine(dir, "extract");
                bool zipSlipBlocked = false;
                try { AppleNotesImporter.SafeExtractZip(badZip, outDir); }
                catch (InvalidDataException) { zipSlipBlocked = true; }
                Assert(zipSlipBlocked, "Zip Slip must be rejected");
                Assert(!File.Exists(Path.Combine(dir, "pwned.txt")), "Escaped file must not exist");

                // Safe local asset resolution boundary test
                string importRoot = Path.Combine(dir, "notes");
                string sub = Path.Combine(importRoot, "attachments");
                Directory.CreateDirectory(sub);
                string okImg = Path.Combine(sub, "pic.png");
                string outsideSecret = Path.Combine(dir, "secret.png");
                File.WriteAllText(okImg, "ok");
                File.WriteAllText(outsideSecret, "secret");

                Assert(AppleNotesImporter.ResolveSafeLocalAsset("attachments/pic.png", importRoot, importRoot) == okImg, "in-tree relative asset allowed");
                Assert(AppleNotesImporter.ResolveSafeLocalAsset("../secret.png", importRoot, importRoot) == null, "parent traversal blocked");
                Assert(AppleNotesImporter.ResolveSafeLocalAsset("file:///" + outsideSecret.Replace('\\', '/'), importRoot, importRoot) == null, "file:// URL blocked");
            }
            finally { try { Directory.Delete(dir, true); } catch { } }
        }

        static void TestStoreRepository()
        {
            string baseDir = NewTempDir();
            string appDir = Path.Combine(baseDir, "app");
            string targetDir = NewTempDir();
            Directory.CreateDirectory(appDir);
            try
            {
                StoreRepository repo = new StoreRepository(baseDir, appDir);
                // Migration before any store.json is created must succeed
                repo.MigrateDataDir(targetDir);
                Assert(string.Equals(repo.DataDir, Program.NormalizeDir(targetDir), StringComparison.OrdinalIgnoreCase), "dataDir updated after empty migration");

                string lib = repo.LibraryDir;
                repo.SaveStore(Lib(Note("a", "one")), false, false);
                Assert(File.Exists(Path.Combine(lib, "manifest.json")) && File.Exists(Path.Combine(lib, "notes", "a.json")), "new library is split");
                Assert(!File.Exists(repo.StorePath), "store.json is no longer written");
                Assert(LoadedHtml(repo, "a") == "one", "split library reads back");

                // 只重写有变化的文件
                repo.SaveStore(Lib(Note("a", "one"), Note("b", "two")), false, false);
                DateTime aTime = File.GetLastWriteTimeUtc(Path.Combine(lib, "notes", "a.json"));
                System.Threading.Thread.Sleep(30);
                repo.SaveStore(Lib(Note("a", "one"), Note("b", "two!")), false, false);
                Assert(File.GetLastWriteTimeUtc(Path.Combine(lib, "notes", "a.json")) == aTime, "unchanged note file not rewritten");
                Assert(LoadedHtml(repo, "b") == "two!", "changed note rewritten");

                // 删除后进入删除记录，文件被移除
                repo.SaveStore(Lib(Note("b", "two!")), false, false);
                Assert(!File.Exists(Path.Combine(lib, "notes", "a.json")), "deleted note file removed");
                Assert(File.ReadAllText(Path.Combine(lib, "manifest.json")).Contains("\"a\":"), "deletion recorded in manifest");

                // 隐私变更时快照立即改写
                repo.SaveStore(Lib(Note("b", "secret-cipher")), true, false);
                Assert(File.ReadAllText(repo.SnapshotPath).Contains("secret-cipher") && !File.ReadAllText(repo.SnapshotPath).Contains("two!"),
                    "secureBackup must rewrite snapshot");
                RejectPath(() => repo.SaveStore("{\"v\":1}", false, false), "invalid library must not be saved");
            }
            finally
            {
                try { Directory.Delete(baseDir, true); } catch { }
                try { Directory.Delete(targetDir, true); } catch { }
            }
        }

        const string SampleLibrary = "{\"version\":2,\"settings\":{},\"notes\":[],\"folders\":[{\"id\":\"notes\",\"system\":true}]}";

        static string Note(string id, string html)
        {
            return "{\"id\":\"" + id + "\",\"folderId\":\"notes\",\"html\":\"" + html + "\",\"modified\":1}";
        }

        static string Lib(params string[] notes)
        {
            return "{\"version\":2,\"settings\":{},\"notes\":[" + string.Join(",", notes) +
                "],\"folders\":[{\"id\":\"notes\",\"system\":true}],\"smartFolders\":[],\"lockConfig\":null}";
        }

        static Dictionary<string, object> LoadParsed(StoreRepository repo, bool backup = false)
        {
            string json = (string)repo.LoadStore(backup)["storeJson"];
            return json == null ? null : new System.Web.Script.Serialization.JavaScriptSerializer { MaxJsonLength = int.MaxValue }.Deserialize<Dictionary<string, object>>(json);
        }

        static string LoadedHtml(StoreRepository repo, string id)
        {
            foreach (object raw in (System.Collections.IList)LoadParsed(repo)["notes"])
            {
                var n = (Dictionary<string, object>)raw;
                if ((string)n["id"] == id) return (string)n["html"];
            }
            return null;
        }

        static void TestSnapshotRestoreKeepsNewerNotes()
        {
            string root = NewTempDir();
            try
            {
                string app = Directory.CreateDirectory(Path.Combine(root, "app")).FullName;
                var repo = new StoreRepository(root, app);
                repo.SaveStore(Lib(Note("a", "old"), Note("b", "keep")), false, false);
                // 60 秒内的第二次保存不改写快照，快照落后于笔记文件
                repo.SaveStore(Lib("{\"id\":\"a\",\"folderId\":\"notes\",\"html\":\"new\",\"modified\":5}", Note("b", "keep"),
                    "{\"id\":\"c\",\"folderId\":\"notes\",\"html\":\"added\",\"modified\":5}"), false, false);
                Assert(!File.ReadAllText(repo.SnapshotPath).Contains("\"new\""), "precondition: snapshot is stale");
                File.WriteAllText(Path.Combine(repo.LibraryDir, "manifest.json"), "{broken");

                var restored = new StoreRepository(root, app);
                bool failed = false;
                try { restored.LoadStore(false); } catch (IOException) { failed = true; }
                Assert(failed, "corrupt manifest must fail the primary read");
                var notes = new Dictionary<string, string>();
                foreach (object raw in (System.Collections.IList)LoadParsed(restored, true)["notes"])
                {
                    var n = (Dictionary<string, object>)raw;
                    notes[(string)n["id"]] = (string)n["html"];
                }
                Assert(notes.ContainsKey("a") && notes["a"] == "new", "newer note file wins over stale snapshot");
                Assert(notes.ContainsKey("b") && notes["b"] == "keep", "unchanged note kept");
                Assert(notes.ContainsKey("c") && notes["c"] == "added", "note missing from snapshot is not lost");
            }
            finally { try { Directory.Delete(root, true); } catch { } }
        }

        static void TestSecureBackupRollback()
        {
            string root = NewTempDir();
            try
            {
                var repo = new StoreRepository(root, Directory.CreateDirectory(Path.Combine(root, "app")).FullName);
                repo.SaveStore(Lib(Note("a", "plain")), false, false);
                string manifest = Path.Combine(repo.LibraryDir, "manifest.json");
                string before = File.ReadAllText(manifest);
                using (File.Open(Path.Combine(repo.LibraryDir, "notes", "a.json"), FileMode.Open, FileAccess.Read, FileShare.Read))
                    RejectPath(() => repo.SaveStore(Lib(Note("a", "cipher")), true, false), "locked note file must fail the save");
                Assert(File.ReadAllText(manifest) == before, "manifest must not change after a failed save");
                Assert(LoadedHtml(repo, "a") == "plain", "previous content still readable");
                repo.SaveStore(Lib(Note("a", "cipher")), true, false);
                Assert(LoadedHtml(repo, "a") == "cipher" && !File.ReadAllText(repo.SnapshotPath).Contains("plain"), "retry commits note and snapshot");
            }
            finally { Directory.Delete(root, true); }
        }

        static void TestSplitLibrary()
        {
            string root = NewTempDir();
            try
            {
                string app = Directory.CreateDirectory(Path.Combine(root, "app")).FullName;
                var repo = new StoreRepository(root, app);
                string legacy = Lib(Note("a", "one"), Note("b", "two"), Note("Upper-ID", "three"));
                File.WriteAllText(repo.StorePath, legacy);
                File.WriteAllText(repo.BackupPath, legacy);

                // 首次迁移：内容一致，store.json 原样保留
                var loaded = LoadParsed(repo);
                Assert(((System.Collections.IList)loaded["notes"]).Count == 3, "migration keeps every note");
                Assert(File.ReadAllText(repo.StorePath) == legacy, "store.json untouched by migration");
                Assert(Directory.GetDirectories(repo.DataDir, "library.tmp-*").Length == 0, "migration temp dir renamed");
                Assert(LoadedHtml(repo, "Upper-ID") == "three", "mixed-case id stored under hashed name");
                Assert(StoragePaths.IsSplitLibrary(repo.DataDir), "installer recognizes split library");

                // 中断留下的临时目录下次启动清理
                string stale = Directory.CreateDirectory(Path.Combine(repo.DataDir, "library.tmp-" + Guid.NewGuid().ToString("N"), "notes")).Parent.FullName;
                File.WriteAllText(Path.Combine(stale, "notes", "x.json"), Note("x", "partial"));
                new StoreRepository(root, app).LoadStore(false);
                Assert(!Directory.Exists(stale), "stale migration dir removed");

                // 崩溃点：笔记已写、manifest 未更新 -> 新笔记仍出现
                File.WriteAllText(Path.Combine(repo.LibraryDir, "notes", "c.json"), Note("c", "orphan"));
                Assert(LoadedHtml(new StoreRepository(root, app), "c") == "orphan", "note written before manifest is not lost");

                // 崩溃点：manifest 已记删除、文件未删 -> 不再出现，下次保存补删
                var fresh = new StoreRepository(root, app);
                fresh.LoadStore(false);
                fresh.SaveStore(Lib(Note("a", "one"), Note("b", "two"), Note("Upper-ID", "three")), false, false);
                File.WriteAllText(Path.Combine(fresh.LibraryDir, "notes", "c.json"), Note("c", "orphan"));
                var again = new StoreRepository(root, app);
                Assert(LoadedHtml(again, "c") == null, "deleted note stays deleted when its file survives");
                again.SaveStore(Lib(Note("a", "one"), Note("b", "two"), Note("Upper-ID", "three")), false, false);
                Assert(!File.Exists(Path.Combine(again.LibraryDir, "notes", "c.json")), "leftover deleted file removed on next save");

                // 单条笔记损坏只影响它自己
                string bPath = Path.Combine(again.LibraryDir, "notes", "b.json");
                File.WriteAllText(bPath, "{broken");
                var damaged = new StoreRepository(root, app);
                var res = damaged.LoadStore(false);
                Assert(Convert.ToInt32(res["unreadableNotes"]) == 1 && LoadedHtml(damaged, "a") == "one", "one corrupt note is skipped");
                damaged.SaveStore(Lib(Note("a", "one"), Note("Upper-ID", "three")), false, false);
                Assert(File.ReadAllText(bPath) == "{broken", "unreadable file is never deleted or overwritten");

                // manifest 损坏 -> 主库读取报错，备份读快照
                File.WriteAllText(Path.Combine(damaged.LibraryDir, "manifest.json"), "{oops");
                bool failed = false;
                try { new StoreRepository(root, app).LoadStore(false); } catch (IOException) { failed = true; }
                Assert(failed, "corrupt manifest must surface as a read error");
                Assert(LoadParsed(new StoreRepository(root, app), true) != null, "snapshot serves as recovery copy");

                // 隐私变更删除迁移前的明文 store.json
                var secure = new StoreRepository(root, app);
                secure.SaveStore(Lib(Note("a", "one")), true, false);
                Assert(!File.Exists(secure.StorePath) && !File.Exists(secure.BackupPath), "secureBackup retires legacy plaintext");

                // 数据目录迁移带上 library
                string target = Path.Combine(root, "moved");
                secure.MigrateDataDir(target);
                Assert(LoadedHtml(new StoreRepository(root, app), "a") == "one", "library copied with data dir migration");

                // 卸载删除拆分存储，保留陌生文件
                string personal = Path.Combine(target, StoragePaths.LibraryDirName, "notes", "mine.txt");
                File.WriteAllText(personal, "keep");
                MemoUninstaller.Program.DeleteLibrary(root, target);
                Assert(File.Exists(personal) && !File.Exists(Path.Combine(target, StoragePaths.LibraryDirName, "manifest.json")),
                    "uninstall removes split library but keeps unknown files");
            }
            finally { Directory.Delete(root, true); }
        }

        static void RejectPath(Action operation, string message)
        {
            try { operation(); }
            catch (IOException) { return; }
            throw new Exception(message);
        }

        static void TestDirectoryBoundaries(string junction)
        {
            string root = NewTempDir();
            try
            {
                string app = Path.Combine(root, "app");
                Directory.CreateDirectory(app);
                StoreRepository repo = new StoreRepository(root, app);
                string dest = Directory.CreateDirectory(Path.Combine(root, "other")).FullName;
                string sentinel = Path.Combine(dest, "personal.txt");
                File.WriteAllText(sentinel, "preserve");
                RejectPath(() => repo.MigrateDataDir(dest), "nonempty destination must not be accepted");
                RejectPath(() => repo.MigrateDataDir(Path.Combine(repo.DataDir, "child")), "nested library must not be accepted");
                RejectPath(() => repo.MigrateDataDir(Path.Combine(app, "child")), "program-owned target must not be accepted");
                RejectPath(() => repo.MigrateDataDir(Path.Combine(junction, "child")), "redirected ancestor must not be accepted");
                RejectPath(() => StoragePaths.Normalize(Path.GetPathRoot(root)), "drive root must not be accepted");
                string install = Path.Combine(root, "install");
                RejectPath(() => MemoInstaller.InstallEngine.ValidateInstall(install, dest), "setup must refuse mixed data folder");
                RejectPath(() => MemoInstaller.InstallEngine.ValidateInstall(dest, install), "setup must refuse mixed program folder");
                RejectPath(() => MemoInstaller.InstallEngine.ValidateInstall(install, Path.Combine(install, "app", "library")), "setup must refuse app subtree");
                Assert(!Directory.Exists(Path.Combine(dest, "media")) && File.ReadAllText(sentinel) == "preserve", "validation must not mutate destination");
                MemoInstaller.InstallEngine.ValidateInstall(install, Path.Combine(install, "data"));
                File.WriteAllText(repo.StorePath, SampleLibrary);
                MemoInstaller.InstallEngine.ValidateInstall(install, repo.DataDir);
            }
            finally { Directory.Delete(root, true); }
        }

        static void TestUninstall()
        {
            string root = NewTempDir();
            try
            {
                string app = Directory.CreateDirectory(Path.Combine(root, "app", "ui")).FullName;
                string doc = Path.Combine(app, "index.html");
                string legacy = Path.Combine(app, "store.json");
                string changed = Path.Combine(app, "user.txt");
                File.WriteAllText(doc, "owned");
                File.WriteAllText(legacy, SampleLibrary);
                File.WriteAllText(changed, "user-edited");
                string hash;
                using (SHA256 sha = SHA256.Create())
                    hash = BitConverter.ToString(sha.ComputeHash(File.ReadAllBytes(doc))).Replace("-", "");
                using (var manifest = new StringReader(hash + "\tapp\\ui\\index.html\n" + hash + "\tapp\\ui\\user.txt"))
                    MemoUninstaller.Program.DeleteProgramFiles(root, manifest);
                Assert(!File.Exists(doc) && File.Exists(legacy) && File.Exists(changed), "program cleanup must keep nested data and modified files");
                RejectPath(() => MemoUninstaller.Program.DeleteLibrary(root, app), "unsafe legacy layout must fail closed");
                string data = Path.Combine(root, "data");
                string media = Directory.CreateDirectory(Path.Combine(data, "media")).FullName;
                string primary = Path.Combine(data, "store.json");
                string[] personal = {
                    Path.Combine(data, "store-private.json"), Path.Combine(data, "window.json"),
                    Path.Combine(data, "desktop-sticky-personal.txt"), Path.Combine(media, "personal.png"),
                    Path.Combine(data, "store.backup.json")
                };
                foreach (string path in personal) File.WriteAllText(path, "{}");
                File.WriteAllText(primary, "{\"version\":2,\"settings\":{},\"notes\":[],\"folders\":[]}");
                RejectPath(() => MemoUninstaller.Program.DeleteLibrary(root, data), "unrecognized store must be preserved");
                File.WriteAllText(primary, SampleLibrary);
                string photo = Path.Combine(media, "20261207_130000_01020304.png");
                string sealedPhoto = Path.Combine(media, FolderMediaFiles.SealedFileName(Path.GetFileName(photo)));
                File.WriteAllText(photo, "ours");
                File.WriteAllText(sealedPhoto, "ours");
                MemoUninstaller.Program.DeleteLibrary(root, data);
                Assert(!File.Exists(primary) && !File.Exists(photo) && !File.Exists(sealedPhoto), "only known data files removed");
                foreach (string path in personal) Assert(File.ReadAllText(path) == "{}", "unrelated file retained: " + path);
                string empty = Directory.CreateDirectory(Path.Combine(root, "removable")).FullName;
                File.WriteAllText(Path.Combine(empty, "store.json"), SampleLibrary);
                MemoUninstaller.Program.DeleteLibrary(root, empty);
                Assert(!Directory.Exists(empty), "empty directory removed");
                Directory.CreateDirectory(Path.Combine(empty, "media"));
                MemoUninstaller.Program.DeleteLibrary(root, empty);
                Assert(!Directory.Exists(empty), "no first-launch store needed for empty installation");

                // 打开过但还没保存：只有 window.json、便利贴草稿和空 media，卸载应清理干净。
                string firstRun = Directory.CreateDirectory(Path.Combine(root, "first-run", "media")).Parent.FullName;
                File.WriteAllText(Path.Combine(firstRun, "window.json"), "{\"desktopMonitor\":\"\",\"desktopHasPos\":false}");
                File.WriteAllText(Path.Combine(firstRun, StoragePaths.DesktopDraftFile), "draft");
                MemoInstaller.InstallEngine.ValidateInstall(Path.Combine(root, "install"), firstRun);
                MemoUninstaller.Program.DeleteLibrary(root, firstRun);
                Assert(!Directory.Exists(firstRun), "first-run data folder must be removed");

                // 同样的目录里只要多出一个陌生文件，就必须保留并报错。
                string mixed = Directory.CreateDirectory(Path.Combine(root, "mixed")).FullName;
                File.WriteAllText(Path.Combine(mixed, "window.json"), "{\"desktopMonitor\":\"\",\"desktopHasPos\":false}");
                File.WriteAllText(Path.Combine(mixed, "notes.docx"), "mine");
                RejectPath(() => MemoUninstaller.Program.DeleteLibrary(root, mixed), "unknown file must block deletion");
                Assert(File.Exists(Path.Combine(mixed, "notes.docx")) && File.Exists(Path.Combine(mixed, "window.json")), "mixed folder untouched");
                Assert(!StoragePaths.IsRedirect(mixed), "plain folder is not a redirect");
            }
            finally { Directory.Delete(root, true); }
        }

        static void TestMigrationQueue()
        {
            string root = NewTempDir();
            try
            {
                string app = Directory.CreateDirectory(Path.Combine(root, "app")).FullName;
                string target = Path.Combine(root, "new-data");
                var repo = new StoreRepository(root, app);
                string originalMedia = repo.MediaDir;
                var server = new MediaServer(new FolderMediaFiles(), () => repo.MediaDir);
                repo.SaveStore(SampleLibrary, false, false);
                File.WriteAllText(Path.Combine(originalMedia, "personal.txt"), "private");
                using (var started = new ManualResetEventSlim(false))
                using (var resume = new ManualResetEventSlim(false))
                {
                    var before = repo.RunWriteAsync(delegate {
                        started.Set();
                        Assert(resume.Wait(5000), "test gate release");
                        return server.SaveImageBase64("png", "AQID", false, false);
                    });
                    Assert(started.Wait(5000), "first writer started");
                    var migrate = repo.RunWriteAsync(() => repo.MigrateDataDir(target));
                    var after = repo.RunWriteAsync(() => server.SaveFileBase64("after.txt", "AQID", false));
                    Assert(!migrate.IsCompleted && !after.IsCompleted, "queued operations must wait");
                    resume.Set();
                    Assert(Task.WaitAll(new Task[] { before, migrate, after }, 10000), "queued operations must finish");
                    string first = (string)before.Result["fileName"];
                    string second = (string)after.Result["fileName"];
                    Assert(File.Exists(Path.Combine(originalMedia, first)) && File.Exists(Path.Combine(repo.MediaDir, first)), "in-flight image copied");
                    Assert(!File.Exists(Path.Combine(originalMedia, second)) && File.Exists(Path.Combine(repo.MediaDir, second)), "later attachment saved in new directory only");
                    Assert(!File.Exists(Path.Combine(repo.MediaDir, "personal.txt")) && File.Exists(Path.Combine(originalMedia, "personal.txt")), "unrelated files left in place");
                }
                Assert(new StoreRepository(root, app).DataDir == target, "portable restart uses new location");
                string blocked = Path.Combine(root, "blocked");
                string cfg = Path.Combine(app, "storage.json");
                using (FileStream hold = File.Open(cfg, FileMode.Open, FileAccess.Read, FileShare.Read))
                    RejectPath(() => repo.MigrateDataDir(blocked), "migration must fail on configuration write error");
                Assert(repo.DataDir == target && new StoreRepository(root, app).DataDir == target, "failure preserves original configuration");
                Assert(Directory.GetFileSystemEntries(blocked).Length == 0, "only newly copied files removed after failure");
            }
            finally { Directory.Delete(root, true); }
        }

        static void TestMediaServer()
        {
            string dir = NewTempDir();
            try
            {
                FolderMediaFiles fm = new FolderMediaFiles();
                byte[] key = new byte[32];
                for (int i = 0; i < 32; i++) key[i] = 7;
                fm.SetKey(Convert.ToBase64String(key));
                MediaServer server = new MediaServer(fm, delegate { return dir; });

                string imgName = "20261207_130000_01020304.png";
                byte[] bytes = new byte[] { 137, 80, 78, 71 };
                using (MemoryStream ms = new MemoryStream(bytes)) fm.Write(dir, imgName, ms, true);

                Dictionary<string, string> uris = server.ReadAsDataUris(new string[] { imgName });
                Assert(uris.ContainsKey(imgName) && uris[imgName].StartsWith("data:image/png;base64,"), "encrypted image should export as data URI");

                // Safe MIME allowlist & XSS-safe fallback for executable web types
                Assert(MediaServer.GetMimeType("song.ogg") == "audio/ogg", "ogg mime");
                Assert(MediaServer.GetMimeType("clip.webm") == "video/webm", "webm mime");
                Assert(MediaServer.GetMimeType("data.csv") == "text/plain; charset=utf-8", "csv served as safe text/plain");
                Assert(MediaServer.GetMimeType("evil.html") == "application/octet-stream", "html must not be served as text/html");
                Assert(MediaServer.GetMimeType("evil.svg") == "application/octet-stream", "svg must not be served as image/svg+xml");

                // SaveMediaAs decrypts sealed media cleanly
                string exported = Path.Combine(dir, "exported.png");
                server.SaveMediaAs(imgName, exported);
                byte[] outBytes = File.ReadAllBytes(exported);
                Assert(outBytes.Length == bytes.Length && outBytes[0] == 137 && outBytes[3] == 71, "SaveMediaAs decrypted bytes match");

                // ReadMediaBytes + BuildClipboardImagePayload produces valid opaque Bitmap + lossless PNG stream from encrypted PNG
                byte[] realPng;
                using (Bitmap sample = new Bitmap(8, 6, PixelFormat.Format32bppArgb))
                using (MemoryStream ms = new MemoryStream())
                {
                    sample.SetPixel(0, 0, Color.FromArgb(0, 0, 0, 0));
                    sample.SetPixel(1, 1, Color.FromArgb(255, 20, 120, 240));
                    sample.Save(ms, ImageFormat.Png);
                    realPng = ms.ToArray();
                }
                string sealedPngName = "20261208_000100_aabbccdd.png";
                using (MemoryStream ms = new MemoryStream(realPng)) fm.Write(dir, sealedPngName, ms, true);
                byte[] decrypted = server.ReadMediaBytes(sealedPngName);
                Bitmap clipBmp = null;
                MemoryStream clipPng = null;
                try
                {
                    MainForm.BuildClipboardImagePayload(decrypted, out clipBmp, out clipPng);
                    Assert(clipBmp != null && clipBmp.Width == 8 && clipBmp.Height == 6, "clipboard bitmap dimensions match");
                    Assert(clipBmp.GetPixel(0, 0).R == 255 && clipBmp.GetPixel(0, 0).G == 255 && clipBmp.GetPixel(0, 0).B == 255, "transparent pixel composited onto white for CF_BITMAP");
                    Assert(clipPng != null && clipPng.Length > 8, "lossless PNG clipboard stream generated");
                }
                finally
                {
                    if (clipPng != null) clipPng.Dispose();
                    if (clipBmp != null) clipBmp.Dispose();
                }
            }
            finally { try { Directory.Delete(dir, true); } catch { } }
        }

        static void TestDesktopNoteOwnership()
        {
            using (Form sticky = new Form { ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual, Location = new Point(-32000, -32000), Size = new Size(10, 10) })
            using (Panel childPanel = new Panel { Dock = DockStyle.Fill })
            using (Form ownedDlg = new Form { ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual, Location = new Point(-32000, -32000), Size = new Size(10, 10) })
            using (Form nestedDlg = new Form { ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual, Location = new Point(-32000, -32000), Size = new Size(10, 10) })
            using (Form otherWin = new Form { ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual, Location = new Point(-32000, -32000), Size = new Size(10, 10) })
            {
                sticky.Controls.Add(childPanel);
                IntPtr stickyHandle = sticky.Handle;
                IntPtr childHandle = childPanel.Handle;
                ownedDlg.Owner = sticky;
                IntPtr ownedHandle = ownedDlg.Handle;
                nestedDlg.Owner = ownedDlg;
                IntPtr nestedHandle = nestedDlg.Handle;
                IntPtr otherHandle = otherWin.Handle;

                Assert(DesktopNoteForm.IsSameOrOwnedWindow(stickyHandle, stickyHandle), "self handle must match");
                Assert(DesktopNoteForm.IsSameOrOwnedWindow(stickyHandle, childHandle), "child control handle must match");
                Assert(DesktopNoteForm.IsSameOrOwnedWindow(stickyHandle, ownedHandle), "owned modal dialog must match");
                Assert(DesktopNoteForm.IsSameOrOwnedWindow(stickyHandle, nestedHandle), "nested owned prompt must match");
                Assert(!DesktopNoteForm.IsSameOrOwnedWindow(stickyHandle, otherHandle), "unrelated window must not match");
                Assert(!DesktopNoteForm.IsSameOrOwnedWindow(stickyHandle, IntPtr.Zero), "zero handle must not match");
            }
        }

        static void TestMainWindowTarget()
        {
            using (var process = System.Diagnostics.Process.GetCurrentProcess())
            using (var form = new Form { ShowInTaskbar = false, Text = Program.AppTitle })
            {
                uint pid = (uint)process.Id;
                Assert(!form.Visible && Program.IsMainWindow(form.Handle, pid), "hidden main window must be found");
                Assert(!Program.IsMainWindow(form.Handle, pid + 1), "must ignore windows from another process");
                form.Text += " - another window";
                Assert(!Program.IsMainWindow(form.Handle, pid), "must not match a title prefix");
            }
            // 系统对话框（#32770）标题同为“备忘录”时不能当成主窗口。
            using (var process = System.Diagnostics.Process.GetCurrentProcess())
            {
                uint pid = (uint)process.Id;
                IntPtr dialog = IntPtr.Zero;
                var t = new System.Threading.Thread(() => MessageBox.Show("test", Program.AppTitle));
                t.SetApartmentState(System.Threading.ApartmentState.STA);
                t.IsBackground = true;
                t.Start();
                for (int i = 0; i < 100 && dialog == IntPtr.Zero; i++)
                {
                    System.Threading.Thread.Sleep(30);
                    dialog = FindWindow("#32770", Program.AppTitle);
                }
                Assert(dialog != IntPtr.Zero, "test dialog should appear");
                Assert(!Program.IsMainWindow(dialog, pid), "message box with the app title must not match");
                PostMessage(dialog, 0x0010, IntPtr.Zero, IntPtr.Zero);
                t.Join(2000);
            }
        }

        static void TestWindowState()
        {
            string root = NewTempDir();
            string target = NewTempDir();
            try
            {
                string app = Directory.CreateDirectory(Path.Combine(root, "app")).FullName;
                var repo = new StoreRepository(root, app);
                using (var form = new Form { Size = new Size(960, 640) })
                {
                    var layout = new DesktopNoteLayout { Width = 401 };
                    repo.SaveWindowBounds(form, layout);
                    layout.Width = 402;
                    repo.SaveWindowBounds(form, layout);
                    layout.Width = 403;
                    repo.MigrateDataDir(target);
                    var restored = new DesktopNoteLayout();
                    Assert(System.Threading.SpinWait.SpinUntil(delegate {
                        if (!File.Exists(repo.WinStatePath)) return false;
                        repo.RestoreWindowBounds(form, restored);
                        return restored.Width == 402;
                    }, 4000), "last queued snapshot must be saved in the active directory");
                    repo.SaveWindowBounds(form, layout);
                    layout.Width = 404;
                    repo.SaveWindowBounds(form, layout, true);
                    repo.RestoreWindowBounds(form, restored);
                    Assert(restored.Width == 404, "final flush must be immediately visible");
                    System.Threading.Thread.Sleep(350);
                    repo.RestoreWindowBounds(form, restored);
                    Assert(restored.Width == 404, "a stale deferred write must not replace the final flush");
                }
            }
            finally
            {
                try { Directory.Delete(root, true); } catch { }
                try { Directory.Delete(target, true); } catch { }
            }
        }
    }
}
