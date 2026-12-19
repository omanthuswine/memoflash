// MemoFlash – chặn app theo giờ (chạy ngầm, tự khởi động cùng Windows).
// MemoFlash (server.js) dịch file này bằng csc.exe có sẵn trong Windows; install.ps1 chép exe vào
// Program Files và tạo tác vụ chạy quyền admin khi đăng nhập (để đóng được cả game chạy quyền admin).
// Tham số: thư mục chứa config.txt (%LOCALAPPDATA%\MemoFlash\AppBlock). Chương trình không mở cổng mạng,
// không có cửa sổ: chỉ đọc config.txt khi file đổi, ngoài giờ chặn thì ngủ tới phút kế tiếp; enabled 0 → thoát.
//
// config.txt (UTF-8, mỗi dòng một mục):
//   enabled 1
//   app <tên tiến trình, không phân biệt hoa thường / dấu cách / đuôi .exe>\t<tên hiển thị>
//   win <ngày 0-6, 0 = CN, cách nhau dấu phẩy> <HH:MM> <HH:MM> <tên khung giờ>
//   (chỉ để thử nghiệm) grace <giây> · quiet 1
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class AppBlock
{
    class Win { public bool[] Days = new bool[7]; public int From, To; public string Name = ""; }

    static string dir, configPath, logPath;
    static DateTime configStamp = DateTime.MinValue;
    static bool enabled, quiet;
    static int graceSec = 60;
    static readonly Dictionary<string, string> apps = new Dictionary<string, string>(); // tên tiến trình → tên hiển thị
    static readonly List<Win> wins = new List<Win>();
    static readonly Dictionary<int, DateTime> deadline = new Dictionary<int, DateTime>(); // pid → lúc đóng
    static readonly HashSet<string> closedOnce = new HashSet<string>(); // mở lại trong cùng giờ chặn → chỉ chờ 10 giây
    static bool blocking;
    static int boxOpen;

    // Không bao giờ đóng các tiến trình hệ thống (dù config có ghi nhầm)
    static readonly HashSet<string> Protected = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "system", "idle", "smss", "csrss", "wininit", "winlogon", "services", "lsass", "svchost", "dwm",
        "explorer", "fontdrvhost", "sihost", "ctfmon", "conhost", "taskmgr", "memoflashappblock", "node",
    };

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int MessageBoxTimeoutW(IntPtr hWnd, string text, string caption, uint type, ushort lang, int ms);
    [DllImport("kernel32.dll")]
    static extern bool SetProcessWorkingSetSize(IntPtr proc, IntPtr min, IntPtr max);

    [STAThread]
    static int Main(string[] args)
    {
        dir = args.Length > 0 && args[0].Trim('"', ' ').Length > 0 ? args[0].Trim('"', ' ') : AppDomain.CurrentDomain.BaseDirectory;
        configPath = Path.Combine(dir, "config.txt");
        logPath = Path.Combine(dir, "log.txt");
        bool first;
        Mutex mutex;
        try { mutex = new Mutex(true, @"Local\MemoFlashAppBlock_" + ((uint)dir.ToLowerInvariant().GetHashCode()).ToString("x"), out first); }
        catch (UnauthorizedAccessException) { return 0; } // bản quyền admin đang chạy giữ khóa này
        using (mutex)
        {
            if (!first) return 0; // đã có một bản đang chạy cho thư mục này
            try { File.WriteAllText(Path.Combine(dir, "pid.txt"), Process.GetCurrentProcess().Id.ToString()); } catch { }
            TrimLog();
            Trim();
            while (true)
            {
                int wait;
                try { wait = Tick(); } catch (Exception e) { Log("lỗi\t" + e.Message); wait = 60000; }
                if (wait < 0) return 0; // đã tắt trong MemoFlash
                Thread.Sleep(wait);
            }
        }
    }

    static int Tick()
    {
        bool reloaded = LoadConfig();
        if (!enabled) return -1;
        DateTime now = DateTime.Now;
        Win cur = null;
        DateTime endsAt = now;
        if (enabled && apps.Count > 0) cur = Active(now, out endsAt);

        if (cur == null)
        {
            if (blocking || reloaded) { blocking = false; deadline.Clear(); closedOnce.Clear(); Trim(); }
            return 60500 - (now.Second * 1000 + now.Millisecond); // ngủ tới đầu phút kế tiếp
        }

        blocking = true;
        var warn = new List<string>();
        var seen = new HashSet<int>();
        DateTime soonest = now.AddSeconds(10);
        foreach (Process p in Process.GetProcesses())
        {
            using (p)
            {
                string label;
                string name = p.ProcessName;
                string key = Key(name);
                if (!apps.TryGetValue(key, out label) || Protected.Contains(name)) continue;
                seen.Add(p.Id);
                DateTime at;
                if (!deadline.TryGetValue(p.Id, out at))
                {
                    int grace = closedOnce.Contains(key) ? Math.Min(10, graceSec) : graceSec;
                    at = now.AddSeconds(grace);
                    deadline[p.Id] = at;
                    if (!warn.Contains(label)) warn.Add(label);
                }
                else if (now >= at)
                {
                    Close(p, label, cur.Name);
                    closedOnce.Add(key);
                    continue;
                }
                if (at < soonest) soonest = at;
            }
        }
        foreach (int pid in new List<int>(deadline.Keys)) if (!seen.Contains(pid)) deadline.Remove(pid);
        if (warn.Count > 0) Warn(warn, cur.Name, endsAt);
        return Math.Max(500, (int)(soonest - DateTime.Now).TotalMilliseconds + 300);
    }

    static void Close(Process p, string label, string why)
    {
        try
        {
            if (p.HasExited) return;
            if (p.CloseMainWindow() && p.WaitForExit(5000)) { Log("đã đóng\t" + label + "\t" + why); return; }
            p.Kill();
            p.WaitForExit(3000);
            Log("đã đóng\t" + label + "\t" + why);
        }
        catch (Exception e) { Log("không đóng được\t" + label + "\t" + e.Message); }
    }

    static void Warn(List<string> labels, string why, DateTime endsAt)
    {
        if (quiet || Interlocked.CompareExchange(ref boxOpen, 1, 0) != 0) return;
        string text = "Đang trong giờ chặn: " + why + " (tới " + endsAt.ToString("HH:mm") + ").\n\n"
            + string.Join(", ", labels.ToArray()) + " sẽ tự đóng sau " + graceSec + " giây — lưu lại nếu đang làm dở.\n\n"
            + "Đổi giờ chặn hoặc danh sách app trong MemoFlash › Góc học tập.";
        var t = new Thread(() =>
        {
            // MB_OK | MB_ICONWARNING | MB_SYSTEMMODAL | MB_SETFOREGROUND | MB_TOPMOST – tự tắt khi hết giờ chờ
            try { MessageBoxTimeoutW(IntPtr.Zero, text, "MemoFlash · Giờ chặn app", 0x00051030, 0, graceSec * 1000); }
            finally { Interlocked.Exchange(ref boxOpen, 0); }
        });
        t.IsBackground = true;
        t.Start();
    }

    // Khung giờ đang hiệu lực; giờ kết thúc nhỏ hơn giờ bắt đầu = qua nửa đêm (giống schedule.js)
    static Win Active(DateTime now, out DateTime endsAt)
    {
        int t = now.Hour * 60 + now.Minute, d = (int)now.DayOfWeek, yd = (d + 6) % 7;
        foreach (Win w in wins)
        {
            if (w.From < w.To)
            {
                if (w.Days[d] && t >= w.From && t < w.To) { endsAt = now.Date.AddMinutes(w.To); return w; }
            }
            else
            {
                if (w.Days[d] && t >= w.From) { endsAt = now.Date.AddDays(1).AddMinutes(w.To); return w; }
                if (w.Days[yd] && t < w.To) { endsAt = now.Date.AddMinutes(w.To); return w; }
            }
        }
        endsAt = now;
        return null;
    }

    static bool LoadConfig()
    {
        DateTime stamp;
        try { stamp = File.Exists(configPath) ? File.GetLastWriteTimeUtc(configPath) : DateTime.MinValue; } catch { return false; }
        if (stamp == configStamp) return false;
        configStamp = stamp;
        enabled = false; quiet = false; graceSec = 60; apps.Clear(); wins.Clear();
        if (stamp == DateTime.MinValue) return true;
        string[] lines;
        try { lines = File.ReadAllLines(configPath, Encoding.UTF8); } catch { configStamp = DateTime.MinValue; return true; }
        foreach (string raw in lines)
        {
            string line = raw.Trim();
            int sp = line.IndexOf(' ');
            if (sp < 0) continue;
            string key = line.Substring(0, sp), val = line.Substring(sp + 1).Trim();
            if (key == "enabled") enabled = val == "1";
            else if (key == "quiet") quiet = val == "1";
            else if (key == "grace") { int g; if (int.TryParse(val, out g) && g >= 1 && g <= 600) graceSec = g; }
            else if (key == "app")
            {
                string[] parts = val.Split('\t');
                string name = Key(parts[0]);
                if (name.Length > 0 && !Protected.Contains(name)) apps[name] = parts.Length > 1 && parts[1].Trim().Length > 0 ? parts[1].Trim() : parts[0].Trim();
            }
            else if (key == "win")
            {
                string[] parts = val.Split(new[] { ' ' }, 4);
                if (parts.Length < 3) continue;
                var w = new Win { Name = parts.Length > 3 ? parts[3] : "" };
                foreach (string s in parts[0].Split(',')) { int x; if (int.TryParse(s, out x) && x >= 0 && x <= 6) w.Days[x] = true; }
                if (!Minutes(parts[1], out w.From) || !Minutes(parts[2], out w.To) || w.From == w.To) continue;
                wins.Add(w);
            }
        }
        return true;
    }

    // "Genshin Impact", "genshinimpact.exe" và tiến trình GenshinImpact là một
    static string Key(string name)
    {
        string k = name.Trim().ToLowerInvariant();
        if (k.EndsWith(".exe")) k = k.Substring(0, k.Length - 4);
        return k.Replace(" ", "");
    }

    static bool Minutes(string hm, out int m)
    {
        m = 0;
        string[] p = hm.Split(':');
        int h, mm;
        if (p.Length != 2 || !int.TryParse(p[0], out h) || !int.TryParse(p[1], out mm) || h < 0 || h > 23 || mm < 0 || mm > 59) return false;
        m = h * 60 + mm;
        return true;
    }

    static void Log(string msg)
    {
        try { File.AppendAllText(logPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm") + "\t" + msg + "\n", Encoding.UTF8); } catch { }
    }

    static void TrimLog()
    {
        try
        {
            if (!File.Exists(logPath)) return;
            string[] lines = File.ReadAllLines(logPath, Encoding.UTF8);
            if (lines.Length > 200) File.WriteAllLines(logPath, new List<string>(lines).GetRange(lines.Length - 100, 100).ToArray(), Encoding.UTF8);
        }
        catch { }
    }

    // Trả lại RAM cho Windows khi rảnh
    static void Trim()
    {
        GC.Collect();
        GC.WaitForPendingFinalizers();
        try { using (Process me = Process.GetCurrentProcess()) SetProcessWorkingSetSize(me.Handle, (IntPtr)(-1), (IntPtr)(-1)); } catch { }
    }
}
