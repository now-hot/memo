using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace MemoV2
{
    // Encrypted media keep their original application URLs. Only their authenticated
    // ciphertext lives on disk. Names are bound to each file's authentication key.
    internal sealed class FolderMediaFiles
    {
        readonly object keyLock = new object();
        byte[] master;

        public void SetKey(string encoded)
        {
            byte[] next = string.IsNullOrEmpty(encoded) ? null : Convert.FromBase64String(encoded);
            if (next != null && next.Length != 32) throw new CryptographicException("附件密钥无效。");
            lock (keyLock)
            {
                if (master != null) Array.Clear(master, 0, master.Length);
                master = next;
            }
        }

        byte[] Derive(string purpose)
        {
            byte[] snapshot;
            lock (keyLock)
            {
                if (master == null) throw new InvalidOperationException("请先解锁文件夹。");
                snapshot = (byte[])master.Clone();
            }
            try
            {
                using (HMACSHA256 hmac = new HMACSHA256(snapshot))
                    return hmac.ComputeHash(Encoding.UTF8.GetBytes("memo-folder-media/v1/" + purpose));
            }
            finally
            {
                Array.Clear(snapshot, 0, snapshot.Length);
            }
        }

        public static bool IsValidMediaName(string name)
        {
            return Regex.IsMatch(name ?? "", StoragePaths.MediaNamePattern);
        }

        public static string PlainPath(string directory, string name)
        {
            if (!IsValidMediaName(name))
                throw new InvalidDataException("本地附件名称无效。");
            return Path.Combine(directory, name);
        }

        public static string SealedFileName(string name)
        {
            if (!IsValidMediaName(name))
                throw new InvalidDataException("本地附件名称无效。");
            using (SHA256 hash = SHA256.Create())
            {
                byte[] id = hash.ComputeHash(Encoding.UTF8.GetBytes(name.ToLowerInvariant()));
                return BitConverter.ToString(id).Replace("-", "").ToLowerInvariant() + ".memoenc";
            }
        }

        public static string SealedPath(string directory, string name)
        {
            return Path.Combine(directory, SealedFileName(name));
        }

        public void Write(string directory, string name, Stream source, bool protect)
        {
            string destination = protect ? SealedPath(directory, name) : PlainPath(directory, name);
            string temp = destination + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (FileStream output = new FileStream(temp, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None))
                {
                    if (protect)
                    {
                        byte[] macKey = Derive("mac/" + name.ToLowerInvariant());
                        byte[] encKey = Derive("encryption");
                        try
                        {
                            using (Aes aes = Aes.Create())
                            using (HMACSHA256 mac = new HMACSHA256(macKey))
                            {
                                aes.Key = encKey;
                                aes.GenerateIV();
                                output.Write(new byte[32], 0, 32);
                                output.Write(aes.IV, 0, aes.IV.Length);
                                using (CryptoStream cipher = new CryptoStream(output, aes.CreateEncryptor(), CryptoStreamMode.Write, true))
                                {
                                    source.CopyTo(cipher);
                                    cipher.FlushFinalBlock();
                                }
                                output.Position = 32;
                                byte[] tag = mac.ComputeHash(output);
                                output.Position = 0;
                                output.Write(tag, 0, tag.Length);
                            }
                        }
                        finally
                        {
                            Array.Clear(macKey, 0, macKey.Length);
                            Array.Clear(encKey, 0, encKey.Length);
                        }
                    }
                    else source.CopyTo(output);
                    output.Flush(true);
                }
                if (File.Exists(destination)) File.Replace(temp, destination, null);
                else File.Move(temp, destination);
            }
            finally { if (File.Exists(temp)) try { File.Delete(temp); } catch { } }
        }

        // Verify before releasing any clear bytes. The file stays read-only from
        // verification through decryption, including when supplied to WebView2.
        Stream OpenSealed(string directory, string name)
        {
            string path = SealedPath(directory, name);
            FileStream file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
            byte[] macKey = null;
            byte[] encKey = null;
            try
            {
                macKey = Derive("mac/" + name.ToLowerInvariant());
                encKey = Derive("encryption");
                using (HMACSHA256 mac = new HMACSHA256(macKey))
                using (Aes aes = Aes.Create())
                {
                    byte[] tag = new byte[32], iv = new byte[16];
                    if (file.Read(tag, 0, tag.Length) != tag.Length) throw new InvalidDataException("附件已损坏。");
                    byte[] expected = mac.ComputeHash(file);
                    int difference = 0;
                    for (int i = 0; i < tag.Length; i++) difference |= tag[i] ^ expected[i];
                    if (difference != 0) throw new CryptographicException("附件校验失败。");
                    file.Position = tag.Length;
                    if (file.Read(iv, 0, iv.Length) != iv.Length) throw new InvalidDataException("附件已损坏。");
                    aes.Key = encKey;
                    return new CryptoStream(file, aes.CreateDecryptor(aes.Key, iv), CryptoStreamMode.Read);
                }
            }
            catch { file.Dispose(); throw; }
            finally
            {
                if (macKey != null) Array.Clear(macKey, 0, macKey.Length);
                if (encKey != null) Array.Clear(encKey, 0, encKey.Length);
            }
        }

        public void Prepare(string directory, string name)
        {
            string plain = PlainPath(directory, name);
            Stream input;
            try { input = File.OpenRead(plain); }
            catch (FileNotFoundException) { return; } // Already sealed or a pre-existing broken link.
            using (input) Write(directory, name, input, true);
        }

        public void FinishPrivate(string directory, string name)
        {
            string plain = PlainPath(directory, name);
            FileStream source;
            try { source = File.Open(plain, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete); }
            catch (FileNotFoundException) { return; }
            using (source)
            using (SHA256 hash = SHA256.Create())
            using (Stream encryptedCopy = OpenSealed(directory, name))
            {
                if (!Convert.ToBase64String(hash.ComputeHash(source)).Equals(Convert.ToBase64String(hash.ComputeHash(encryptedCopy))))
                    throw new IOException("附件在加密期间发生变化，请重试。");
                File.Delete(plain);
            }
        }

        public void FinishPublic(string directory, string name)
        {
            if (File.Exists(PlainPath(directory, name)) || !File.Exists(SealedPath(directory, name))) return;
            using (Stream input = OpenSealed(directory, name)) Write(directory, name, input, false);
        }

        public Stream Read(string directory, string name)
        {
            string plain = PlainPath(directory, name);
            if (File.Exists(plain)) return File.Open(plain, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
            return OpenSealed(directory, name);
        }

        public byte[] ReadAllBytes(string directory, string name)
        {
            using (Stream s = Read(directory, name))
            using (MemoryStream ms = new MemoryStream())
            {
                s.CopyTo(ms);
                return ms.ToArray();
            }
        }

        public Dictionary<string, object> CleanupOrphans(string directory, IEnumerable<string> referencedNames, TimeSpan gracePeriod)
        {
            HashSet<string> keepPlain = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            HashSet<string> keepSealed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            if (referencedNames != null)
            {
                foreach (string raw in referencedNames)
                {
                    if (!IsValidMediaName(raw)) continue;
                    keepPlain.Add(raw);
                    keepSealed.Add(SealedFileName(raw));
                }
            }

            int deletedCount = 0;
            long freedBytes = 0;
            DateTime cutoffUtc = DateTime.UtcNow - gracePeriod;

            if (Directory.Exists(directory))
            {
                foreach (string file in Directory.GetFiles(directory))
                {
                    string fn = Path.GetFileName(file);
                    if (!StoragePaths.IsMediaFile(fn) || keepPlain.Contains(fn) || keepSealed.Contains(fn)) continue;

                    try
                    {
                        FileInfo fi = new FileInfo(file);
                        if (gracePeriod > TimeSpan.Zero && fi.LastWriteTimeUtc > cutoffUtc) continue;
                        long len = fi.Length;
                        File.Delete(file);
                        deletedCount++;
                        freedBytes += len;
                    }
                    catch { }
                }
            }

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["deletedCount"] = deletedCount;
            result["freedBytes"] = freedBytes;
            return result;
        }
    }
}
