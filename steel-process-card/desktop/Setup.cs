using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly:AssemblyVersion("1.1.1.0")]
[assembly:AssemblyProduct("工艺卡消息助手安装程序")]
class Setup {
    const string Title="工艺卡消息助手";
    const string Client="SteelCardAssistant.exe";
    const string Key=@"Software\Microsoft\Windows\CurrentVersion\Uninstall\SteelCardAssistant";
    static readonly string Home=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"SteelCardAssistant");
    static readonly string App=Path.Combine(Home,Client);
    static readonly string Uninstaller=Path.Combine(Home,"Uninstall.exe");
    static readonly string[] Links={Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),Title+".lnk"),
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),Title+".lnk")};

    static void Shortcut(string file) {
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        var shortcut=Path.Combine(Home,"SteelCardAssistant.lnk");
        dynamic link=shell.CreateShortcut(shortcut);
        link.TargetPath=App;link.WorkingDirectory=Home;link.IconLocation=Path.Combine(Home,"brand-111.ico")+",0";link.Save();
        File.Copy(shortcut,file,true);
    }
    static void Extract(string file) {
        using(var src=Assembly.GetExecutingAssembly().GetManifestResourceStream(Client))
        using(var dest=new FileStream(file,FileMode.Create,FileAccess.Write))src.CopyTo(dest);
        var check=Process.Start(new ProcessStartInfo(file,"--test"){UseShellExecute=false});
        if(!check.WaitForExit(15000)||check.ExitCode!=0)throw new Exception("客户端自检失败。");
    }
    static void Install(bool local) {
        Directory.CreateDirectory(Home);
        string next=Path.Combine(Home,"Assistant.new.exe");
        Extract(next);
        if(File.Exists(App))File.Replace(next,App,null);else File.Move(next,App);
        if(local || !File.Exists(Path.Combine(Home,"settings.txt")))
            File.WriteAllLines(Path.Combine(Home,"settings.txt"),new[]{local?"local":"production","30","120"});
        File.Copy(Application.ExecutablePath,Uninstaller,true);
        using(var src=Assembly.GetExecutingAssembly().GetManifestResourceStream("brand.ico"))
        using(var icon=File.Create(Path.Combine(Home,"brand-111.ico")))src.CopyTo(icon);
        foreach(var path in Links)Shortcut(path);
        using(var key=Registry.CurrentUser.CreateSubKey(Key)) {
            key.SetValue("DisplayName",Title);key.SetValue("DisplayVersion","1.1.1");
            key.SetValue("InstallLocation",Home);key.SetValue("DisplayIcon",App);
            key.SetValue("UninstallString","\""+Uninstaller+"\" --uninstall");
            key.SetValue("NoModify",1); key.SetValue("NoRepair",1);
        }
        Process.Start(App);
    }
    static void Remove() {
        using(var run=Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run",true)){
            if(run!=null)run.DeleteValue("SteelCardAssistantLocal",false);
        }
        foreach(var path in Links)File.Delete(path);
        foreach(var file in new[]{Client,"settings.txt","local.session","production-161.session","brand.ico","brand-111.ico","SteelCardAssistant.lnk","Uninstall.exe"})
            File.Delete(Path.Combine(Home,file));
        Registry.CurrentUser.DeleteSubKeyTree(Key,false);
        if(Directory.Exists(Home)&&!Directory.EnumerateFileSystemEntries(Home).Any())Directory.Delete(Home);
    }
    [STAThread]
    static int Main(string[] args) {
        Application.EnableVisualStyles();
        try {
            if(args.Contains("--test")){
                string temp=Path.Combine(Path.GetTempPath(),Guid.NewGuid()+".exe");
                try {Extract(temp);} finally {File.Delete(temp);}
                return 0;
            }
            if(args.Length==2 && args[0]=="--remove"){
                try{Process.GetProcessById(int.Parse(args[1])).WaitForExit(5000);}catch(ArgumentException){}
                Remove();
                MessageBox.Show("已卸载，本机登录信息已清除。",Title);
                return 0;
            }
            bool uninstall=args.Contains("--uninstall");
            bool local=args.Contains("--local");
            if(!local && MessageBox.Show(uninstall?"确认卸载助手并清除本机登录信息？":"安装工艺卡消息助手 V1.1.1？\n\n首次安装默认连接公司内网 192.168.1.161。\n升级保留原有设置，安装完成后自动启动。",
                Title,MessageBoxButtons.OKCancel,MessageBoxIcon.Information)!=DialogResult.OK)return 0;
            using(var mutex=new System.Threading.Mutex(false,@"Local\SteelCardAssistantLocal")){
                if(!mutex.WaitOne(0))throw new Exception("请先右键任务栏托盘图标，选择“退出助手”再重试。");
                mutex.ReleaseMutex();
            }
            if(uninstall){
                var temp=Path.Combine(Path.GetTempPath(),Guid.NewGuid()+".exe");
                File.Copy(Application.ExecutablePath,temp);
                Process.Start(temp,"--remove "+Process.GetCurrentProcess().Id);
            } else Install(local);
            return 0;
        } catch(Exception e) {
            if(args.Contains("--local")) {File.WriteAllText(Path.Combine(Home,"setup-error.log"),e.ToString());return 1;}
            if(!args.Contains("--test"))MessageBox.Show(e.Message,Title,MessageBoxButtons.OK,MessageBoxIcon.Error);
            return 1;
        }
    }
}
