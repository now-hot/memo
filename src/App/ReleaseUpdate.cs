using System;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace MemoV2
{
    internal sealed class ReleaseUpdate
    {
        const string Repository = "now-hot/memo";
        const string LatestReleaseUrl = "https://api.github.com/repos/" + Repository + "/releases/latest";

        sealed class Release
        {
            public string tag_name { get; set; }
            public bool draft { get; set; }
            public bool prerelease { get; set; }
            public string body { get; set; }
            public Asset[] assets { get; set; }
        }

        sealed class Asset
        {
            public string name { get; set; }
            public string digest { get; set; }
            public long size { get; set; }
        }

        readonly string fileName;
        readonly string expectedHash;
        readonly long expectedSize;
        public string Version { get; private set; }

        ReleaseUpdate(string version, Asset asset, string hash)
        {
            Version = version;
            fileName = asset.name;
            expectedSize = asset.size;
            expectedHash = hash;
        }

        static HttpWebResponse GetResponse(string url, bool download)
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url);
            request.UserAgent = "Memo-for-Windows-Updater";
            request.Accept = download ? "application/octet-stream" : "application/vnd.github+json";
            request.Timeout = request.ReadWriteTimeout = 20000;
            request.AllowAutoRedirect = download;
            HttpWebResponse response = (HttpWebResponse)request.GetResponse();
            if (response.StatusCode == HttpStatusCode.OK && response.ResponseUri.Scheme == Uri.UriSchemeHttps)
                return response;
            response.Dispose();
            throw new IOException("GitHub 返回了意外响应，请稍后重试。");
        }

        public static ReleaseUpdate Check(string currentVersion)
        {
            Release release;
            try
            {
                using (HttpWebResponse response = GetResponse(LatestReleaseUrl, false))
                using (StreamReader reader = new StreamReader(response.GetResponseStream()))
                    release = new JavaScriptSerializer().Deserialize<Release>(reader.ReadToEnd());
            }
            catch (WebException ex)
            {
                using (HttpWebResponse response = ex.Response as HttpWebResponse)
                {
                    if (response != null && response.StatusCode == HttpStatusCode.NotFound) return null;
                    if (response != null && (response.StatusCode == HttpStatusCode.Forbidden || (int)response.StatusCode == 429))
                        throw new IOException("GitHub 暂时限制了更新检查，请稍后再试。", ex);
                }
                throw new IOException("无法连接 GitHub 检查更新，请检查网络后重试。", ex);
            }
            if (release == null) throw new InvalidDataException("GitHub 版本信息为空。");
            if (release.draft || release.prerelease) return null;
            System.Version latest;
            string tag = release.tag_name ?? "";
            if (!tag.StartsWith("v", StringComparison.Ordinal) ||
                !System.Version.TryParse(tag.Substring(1), out latest) || latest.Build < 0 ||
                latest.Revision >= 0 || tag != "v" + latest.ToString())
                throw new InvalidDataException("GitHub 上的版本号格式无法识别。");

            if (latest <= new System.Version(currentVersion)) return null;
            string expectedName = "Memo-Windows-Setup-" + tag + ".exe";
            Asset asset = Array.Find(release.assets ?? new Asset[0],
                item => item != null && item.name == expectedName);
            if (asset == null || asset.size <= 0)
                throw new InvalidDataException("新版安装包尚未就绪，请稍后再试。");

            string hash;
            if (!string.IsNullOrEmpty(asset.digest))
            {
                Match digest = Regex.Match(asset.digest, @"\Asha256:([0-9a-fA-F]{64})\z");
                hash = digest.Groups[1].Value;
            }
            else
            {
                string pattern = @"(?m)^([0-9a-fA-F]{64})[ \t]+\*?" + Regex.Escape(expectedName) + @"[ \t\r]*$";
                hash = Regex.Match(release.body ?? "", pattern).Groups[1].Value;
            }
            if (hash.Length == 0) throw new InvalidDataException("新版安装包缺少有效的 SHA-256 校验值。");
            return new ReleaseUpdate(latest.ToString(), asset, hash);
        }

        public string Download()
        {
            string directory = Path.Combine(Path.GetTempPath(), "MemoUpdate-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(directory);
            string path = Path.Combine(directory, fileName);
            bool verified = false;
            try
            {
                string url = "https://github.com/" + Repository + "/releases/download/v" + Version + "/" + fileName;
                using (HttpWebResponse response = GetResponse(url, true))
                using (Stream source = response.GetResponseStream())
                using (FileStream output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    byte[] buffer = new byte[81920];
                    int count;
                    while ((count = source.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        if (output.Length + count > expectedSize) throw new InvalidDataException("下载的安装包大小与发布信息不符。");
                        output.Write(buffer, 0, count);
                    }
                }
                using (OpenVerified(path)) { verified = true; }
                return path;
            }
            catch (WebException ex)
            {
                if (ex.Response != null) ex.Response.Dispose();
                throw new IOException("下载安装包失败，请检查网络后重试。", ex);
            }
            finally
            {
                if (!verified)
                {
                    try { File.Delete(path); Directory.Delete(directory); } catch (IOException) { } catch (UnauthorizedAccessException) { }
                }
            }
        }

        // Keep this handle open until the installer starts so the verified file cannot be replaced.
        public FileStream OpenVerified(string installerPath)
        {
            FileStream file = new FileStream(installerPath, FileMode.Open, FileAccess.Read, FileShare.Read);
            try
            {
                if (file.Length != expectedSize) throw new InvalidDataException("安装包不完整，请重新下载。");
                using (SHA256 sha = SHA256.Create())
                {
                    string hash = BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "");
                    if (!string.Equals(hash, expectedHash, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("安装包的 SHA-256 校验失败，请重新下载。");
                }
                file.Position = 0;
                return file;
            }
            catch { file.Dispose(); throw; }
        }
    }
}
