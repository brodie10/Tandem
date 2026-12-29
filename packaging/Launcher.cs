using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("Tandem")]
[assembly: AssemblyDescription("One workspace for Claude Code and Codex")]
[assembly: AssemblyProduct("Tandem")]
[assembly: AssemblyCompany("Tandem contributors")]
[assembly: AssemblyVersion("0.1.0.0")]

internal static class Launcher
{
    [STAThread]
    private static int Main(string[] args)
    {
        bool test = args.Length == 1 && args[0] == "--self-test";
        string dir = Path.Combine(Path.GetTempPath(), "Tandem-" + Guid.NewGuid().ToString("N"));
        try
        {
            if (args.Length == 1 && args[0] == "--licenses")
            {
                ShowLicenses();
                return 0;
            }
            Directory.CreateDirectory(dir);
            foreach (string name in Assembly.GetExecutingAssembly().GetManifestResourceNames())
            {
                if (name == "LICENSE" || name == "NODE-LICENSE.txt") continue;
                if (Path.GetFileName(name) != name || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                    throw new InvalidDataException("Invalid file in the Tandem package.");
                using (var data = ReadResource(name))
                using (var output = new FileStream(Path.Combine(dir, name), FileMode.CreateNew))
                    data.CopyTo(output);
            }
            var start = new ProcessStartInfo(Path.Combine(dir, "node.exe"), test ? "self-test.js" : "server.js") {
                WorkingDirectory = dir, UseShellExecute = false, CreateNoWindow = true
            };
            // Launch the bundled runtime without inheriting global Node preloads.
            start.EnvironmentVariables.Remove("NODE_OPTIONS");
            start.EnvironmentVariables.Remove("NODE_PATH");
            start.EnvironmentVariables["TANDEM_PORTABLE"] = "1";
            using (var app = Process.Start(start))
            {
                app.WaitForExit();
                int code = app.ExitCode;
                if (!test && code != 0)
                {
                    string error = code == 2 ? "Tandem is already open. Look for it on the taskbar."
                        : code == 4 ? "Tandem needs Microsoft Edge to display its window. Install Edge and try again."
                        : "Tandem could not start. Check %LOCALAPPDATA%\\Tandem\\error.log for details.";
                    MessageBox.Show(error, "Tandem", MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
                return code;
            }
        }
        catch (Exception ex)
        {
            if (!test) MessageBox.Show(ex.Message, "Tandem could not start", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        finally
        {
            // Only this launch's flat, temporary payload. Never touch user projects.
            try
            {
                if (Directory.Exists(dir))
                {
                    foreach (string file in Directory.GetFiles(dir)) File.Delete(file);
                    Directory.Delete(dir);
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    private static Stream ReadResource(string name)
    {
        return new GZipStream(Assembly.GetExecutingAssembly().GetManifestResourceStream(name), CompressionMode.Decompress);
    }

    private static void ShowLicenses()
    {
        Application.EnableVisualStyles();
        using (var window = new Form { Text = "Tandem licenses", Width = 800, Height = 620 })
        using (var text = new TextBox { Dock = DockStyle.Fill, ReadOnly = true, Multiline = true,
            ScrollBars = ScrollBars.Vertical, MaxLength = 0 })
        {
            foreach (string file in new [] { "LICENSE", "NODE-LICENSE.txt" })
                using (var reader = new StreamReader(ReadResource(file)))
                    text.AppendText(reader.ReadToEnd().Replace("\r\n", "\n").Replace("\n", "\r\n") + "\r\n");
            text.Select(0, 0);
            text.ScrollToCaret();
            window.Controls.Add(text);
            Application.Run(window);
        }
    }
}
