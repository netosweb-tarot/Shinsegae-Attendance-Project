using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

namespace ShinsegaeAttendanceLauncher
{
    static class Program
    {
        [STAThread]
        static void Main()
        {
            string targetUrl = "https://shinsegae-attendance-project.vercel.app";
            string configPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "server_url.txt");
            if (File.Exists(configPath))
            {
                string customUrl = File.ReadAllText(configPath).Trim();
                if (!string.IsNullOrEmpty(customUrl))
                {
                    targetUrl = customUrl;
                }
            }

            string[] browserCandidates = new string[]
            {
                @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Google\Chrome\Application\chrome.exe",
                @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
            };

            string foundBrowser = null;
            foreach (string candidate in browserCandidates)
            {
                if (File.Exists(candidate))
                {
                    foundBrowser = candidate;
                    break;
                }
            }

            try
            {
                if (foundBrowser != null)
                {
                    ProcessStartInfo psi = new ProcessStartInfo
                    {
                        FileName = foundBrowser,
                        Arguments = string.Format("--app=\"{0}\" --window-size=900,720", targetUrl),
                        UseShellExecute = true
                    };
                    Process.Start(psi);
                }
                else
                {
                    Process.Start(new ProcessStartInfo(targetUrl) { UseShellExecute = true });
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show("프로그램 실행 중 오류가 발생했습니다:\n" + ex.Message, "신세계 주차통합센터 근태 관리", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
    }
}
