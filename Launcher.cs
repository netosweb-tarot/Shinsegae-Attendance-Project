using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;
using Microsoft.Win32;

namespace ShinsegaeAttendanceLauncher
{
    static class Program
    {
        private const string AppRegistryName = "ShinsegaeParkingAttendance";

        [STAThread]
        static void Main(string[] args)
        {
            // 1. 윈도우 시작 시 자동 실행 등록 (현재 실행 파일 경로를 HKCU\...\Run에 자동 등록)
            RegisterStartup();

            // 2. 접속 대상 URL 확인 (어플 실행 시 ?mode=app 파라미터로 공란 초기 설정 모드 진입)
            string targetUrl = "https://shinsegae-attendance-project.vercel.app/?mode=app";
            string configPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "server_url.txt");
            if (File.Exists(configPath))
            {
                string customUrl = File.ReadAllText(configPath).Trim();
                if (!string.IsNullOrEmpty(customUrl))
                {
                    targetUrl = customUrl;
                }
            }

            // 3. 크롬 또는 엣지 앱 모드(--app)로 주소창 없이 실행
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
                        Arguments = string.Format("--app=\"{0}\" --window-size=780,560", targetUrl),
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

        private static void RegisterStartup()
        {
            try
            {
                string exePath = Application.ExecutablePath;
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Run", true))
                {
                    if (key != null)
                    {
                        string quotedPath = "\"" + exePath + "\"";
                        object currentVal = key.GetValue(AppRegistryName);
                        if (currentVal == null || !string.Equals(currentVal.ToString(), quotedPath, StringComparison.OrdinalIgnoreCase))
                        {
                            key.SetValue(AppRegistryName, quotedPath);
                        }
                    }
                }
            }
            catch
            {
                // 레지스트리 권한 제한 시 무시하고 정상 실행 유지
            }
        }
    }
}
