using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
[assembly:System.Reflection.AssemblyVersion("1.1.1.0")]
[assembly:System.Reflection.AssemblyProduct("生产工艺卡消息助手")]

class Account { public string displayName, username; }
class Login { public string token; public Account user; }
class Grant { public string ticket; }
class Notice {
    public string id, type, title, to, level;
    public string Path {
        get {
            var m = Regex.Match(to ?? "", @"\A/cards/([a-zA-Z0-9_-]+)/(edit|print)\z");
            return m.Success ? "/cards/" + m.Groups[1].Value + "/print" : null;
        }
    }
}
class Inbox { public Notice[] items; }
class Session {
    public string token, name, username;
    public Dictionary<string,long> reminded = new Dictionary<string,long>();
}

class Assistant : ApplicationContext {
    const string Local="http://localhost:5173", Production="http://192.168.1.161";
    const string Name = "工艺卡消息助手 V1.1.1";
    static string Site=Production;
    static string EnvironmentLabel {get{return Site==Local?"本地测试":"正式生产";}}
    readonly ToolStripMenuItem serverSettings=new ToolStripMenuItem();
    static int seconds=30,minutes=120;
    static string Config {get{return Path.Combine(Folder,"settings.txt");}}
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    const string RunName = "SteelCardAssistantLocal";
    static readonly string Folder = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"SteelCardAssistant");
    static string FileName {get{return Path.Combine(Folder,Site==Local?"local.session":"production-161.session");}}
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly HttpClient Http = new HttpClient(new HttpClientHandler { UseProxy=false, AllowAutoRedirect=false }) {
        Timeout=TimeSpan.FromSeconds(12)
    };
    static readonly Color Green=Color.FromArgb(38,98,75);
    readonly NotifyIcon tray=new NotifyIcon();
    readonly ContextMenuStrip menu=new ContextMenuStrip();
    readonly Timer clock=new Timer { Interval=30000 };
    readonly ToolStripMenuItem status=new ToolStripMenuItem(), tasks=new ToolStripMenuItem("待办列表");
    readonly ToolStripMenuItem startup=new ToolStripMenuItem("登录 Windows 后自动启动");
    readonly ToolStripMenuItem account=new ToolStripMenuItem();
    Session session;
    Notice[] current=new Notice[0];
    Form login, popup;
    Label identity, connection;
    readonly Timer activation=new Timer{Interval=500};
    static readonly System.Threading.EventWaitHandle wake=new System.Threading.EventWaitHandle(false,System.Threading.EventResetMode.AutoReset,@"Local\SteelCardShowAccount");
    bool busy, quitting, signingIn, remember=true;
    int failures;

    [STAThread]
    static int Main(string[] args) {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        if(args.Contains("--test")) return Test();
        bool first;
        using(var mutex=new System.Threading.Mutex(true,@"Local\SteelCardAssistantLocal",out first)) {
            if(!first) {
                if(!args.Contains("--silent")) wake.Set();
                return 0;
            }
            Directory.CreateDirectory(Folder);
            try {
                if(File.Exists(Config)){
                    var values=File.ReadAllLines(Config);
                    Site=values[0]=="local"?Local:Production;
                    seconds=Math.Max(15,Math.Min(300,int.Parse(values[1])));
                    minutes=Math.Max(5,Math.Min(1440,int.Parse(values[2])));
                } else if(File.Exists(Path.Combine(Folder,"local.session"))) Site=Local;
            } catch {MessageBox.Show("设置文件异常，请重新安装或检查 settings.txt。",Name);return 3;}
            Application.Run(new Assistant(args.Contains("--silent")));
        }
        return 0;
    }

    public Assistant(bool silent) {
        Directory.CreateDirectory(Folder);
        tray.Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        tray.Text=Name;
        tray.ContextMenuStrip=menu;
        tray.DoubleClick+=(s,e)=>ShowLogin();
        activation.Tick+=(s,e)=>{if(wake.WaitOne(0))ShowLogin();};
        activation.Start();
        menu.Items.Add("当前账号",null,(s,e)=>ShowLogin());
        status.Enabled=false;
        menu.Items.Add(status);
        menu.Items.Add(tasks);
        menu.Items.Add("立即检查",null,(s,e)=>Poll(true));
        menu.Items.Add("打开工作台",null,(s,e)=>Open("/"));
        menu.Items.Add(new ToolStripSeparator());
        serverSettings.Click+=(s,e)=>Settings();
        menu.Items.Add(serverSettings);
        startup.Checked=Registry.GetValue(@"HKEY_CURRENT_USER\"+RunKey,RunName,null)!=null;
        startup.Click+=(s,e)=>AutoStart(!startup.Checked);
        menu.Items.Add(startup);
        menu.Items.Add("测试桌面提醒",null,(s,e)=>ShowNotice("测试提醒","点击打开工作台","/"));
        account.Click+=(s,e)=>{ if(session==null) ShowLogin(); else Logout(); };
        menu.Items.Add(account);
        menu.Items.Add("退出助手",null,(s,e)=>ExitThread());
        tray.Visible=true;
        clock.Tick+=(s,e)=>Poll(false);
        clock.Interval=seconds*1000;
        clock.Start();
        LoadEnvironment(silent);
    }

    void LoadEnvironment(bool silent) {
        current=new Notice[0];failures=0;remember=true;
        serverSettings.Text=EnvironmentLabel+" · 服务器设置";
        try {
            session=Json.Deserialize<Session>(Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(FileName),null,DataProtectionScope.CurrentUser)));
        } catch { session=null; }
        UpdateMenu();
        if(session!=null) {if(!silent)ShowLogin();Poll(false);}
        else if(!silent) ShowLogin();
        else tray.ShowBalloonTip(5000,Name,"请双击托盘图标登录后接收待办。",ToolTipIcon.Info);
    }

    void Settings() {
        if(signingIn)return;
        using(var f=new Form {Text=Name+" · 服务器设置",Icon=tray.Icon,ClientSize=new Size(410,360),
            Font=new Font("Microsoft YaHei UI",10),BackColor=Color.White,StartPosition=FormStartPosition.CenterScreen,
            FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,MinimizeBox=false}) {
            var prod=new RadioButton{Text="正式生产    "+Production,Left=24,Top=24,Width=366,Checked=Site==Production};
            var local=new RadioButton{Text="本地测试    "+Local,Left=24,Top=61,Width=366,Checked=Site==Local};
            var poll=new NumericUpDown{Left=248,Top=108,Width=130,Minimum=15,Maximum=300,Value=seconds};
            var repeat=new NumericUpDown{Left=248,Top=151,Width=130,Minimum=5,Maximum=1440,Value=minutes};
            var info=new Label{Text="两个环境分别登录，切换后仅提醒所选环境。\n生产地址使用 HTTP，请仅在公司内网使用。",Left=24,Top=198,Width=365,Height=72,ForeColor=Color.DimGray};
            var test=new Button{Text="测试连接",Left=24,Top=286,Width=158,Height=42};
            var save=new Button{Text="保存设置",Left=206,Top=286,Width=172,Height=42,BackColor=Green,ForeColor=Color.White,FlatStyle=FlatStyle.Flat};
            f.Controls.AddRange(new Control[]{prod,local,poll,repeat,info,test,save,
                new Label{Text="检查间隔（秒）",Left=24,Top=111,AutoSize=true},
                new Label{Text="重复提醒（分钟）",Left=24,Top=154,AutoSize=true}});
            test.Click+=async(s,e)=>{
                test.Enabled=prod.Enabled=local.Enabled=save.Enabled=false;
                info.Text="正在测试连接…";
                try {
                    var result=Json.Deserialize<Dictionary<string,string>>(await Request("/api/health",null,null,local.Checked?Local:Production));
                    info.Text=result["status"]=="ok"?"连接成功，服务正常。":"服务状态异常。";
                } catch {if(!f.IsDisposed)info.Text="连接失败，请检查网络和服务器。";}
                finally {if(!f.IsDisposed)test.Enabled=prod.Enabled=local.Enabled=save.Enabled=true;}
            };
            save.Click+=(s,e)=>{
                try {File.WriteAllLines(Config,new[]{local.Checked?"local":"production",poll.Value.ToString(),repeat.Value.ToString()});}
                catch {info.Text="无法保存配置。";return;}
                seconds=(int)poll.Value;minutes=(int)repeat.Value;clock.Interval=seconds*1000;
                f.DialogResult=DialogResult.OK;
            };
            if(f.ShowDialog(login)==DialogResult.OK && local.Checked!=(Site==Local)) {
                if(popup!=null)popup.Close();
                if(login!=null)login.Close();
                Site=local.Checked?Local:Production;
                LoadEnvironment(false);
            }
        }
    }

    void AutoStart(bool enabled) {
        try {
            using(var k=Registry.CurrentUser.CreateSubKey(RunKey)) {
                if(enabled) k.SetValue(RunName,"\""+Application.ExecutablePath+"\" --silent");
                else k.DeleteValue(RunName,false);
            }
            startup.Checked=enabled;
        } catch { MessageBox.Show("无法修改启动项，请检查 Windows 权限。",Name); }
    }

    static byte[] Encrypt(Session value) {
        return ProtectedData.Protect(Encoding.UTF8.GetBytes(Json.Serialize(value)),null,DataProtectionScope.CurrentUser);
    }
    void Store() {
        try {
            if(session==null || !remember) File.Delete(FileName);
            else File.WriteAllBytes(FileName,Encrypt(session));
        } catch { tray.ShowBalloonTip(5000,Name,"无法保存登录状态，请检查本机目录权限。",ToolTipIcon.Warning); }
    }
    static async Task<string> Request(string path,string token=null,object body=null,string target=null) {
        using(var req=new HttpRequestMessage(body==null?HttpMethod.Get:HttpMethod.Post,(target??Site)+path)) {
            if(token!=null) req.Headers.Authorization=new AuthenticationHeaderValue("Bearer",token);
            if(body!=null) req.Content=new StringContent(Json.Serialize(body),Encoding.UTF8,"application/json");
            using(var response=await Http.SendAsync(req)) {
                if(response.StatusCode==HttpStatusCode.Unauthorized) throw new UnauthorizedAccessException();
                response.EnsureSuccessStatusCode();
                return await response.Content.ReadAsStringAsync();
            }
        }
    }

    void ShowAccount() {
        var f=new Form{Text=Name+" · 当前账号",Icon=tray.Icon,BackColor=Color.White,
            Font=new Font("Microsoft YaHei UI",10),ClientSize=new Size(368,348),StartPosition=FormStartPosition.CenterScreen,
            FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false};
        login=f;
        identity=new Label{Left=24,Top=62,Width=320,Height=58,Font=new Font(f.Font.FontFamily,12,FontStyle.Bold),UseMnemonic=false,AutoEllipsis=true};
        connection=new Label{Left=24,Top=135,Width=320,Height=60,Padding=new Padding(10),ForeColor=Green,BackColor=Color.FromArgb(238,246,242)};
        var hide=new Button{Text="最小化到托盘",Left=24,Top=215,Width=195,Height=42,FlatStyle=FlatStyle.Flat,BackColor=Green,ForeColor=Color.White};
        var logout=new Button{Text="退出登录",Left=230,Top=215,Width=114,Height=42,FlatStyle=FlatStyle.Flat,ForeColor=Color.Firebrick};
        var settings=new LinkLabel{Text="服务器设置",Left=24,Top=278,AutoSize=true,LinkColor=Green};
        var auto=new CheckBox{Text="开机自动启动",Left=212,Top=274,Width=140,Checked=startup.Checked};
        auto.Click+=(s,e)=>{AutoStart(auto.Checked);auto.Checked=startup.Checked;};
        settings.LinkClicked+=(s,e)=>Settings();
        logout.Click+=(s,e)=>Logout();
        hide.Click+=(s,e)=>f.Close();
        f.Resize+=(s,e)=>{if(f.WindowState==FormWindowState.Minimized)f.Hide();};
        f.FormClosed+=(s,e)=>{login=null;identity=null;connection=null;};
        f.Controls.AddRange(new Control[]{
            new Label{Text="当前账号  /  "+EnvironmentLabel,Left=24,Top=23,AutoSize=true,ForeColor=Green},
            identity,connection,hide,logout,settings,auto,
            new Label{Text="关闭窗口后，助手仍会在后台接收待办。",Left=24,Top=312,Width=325,ForeColor=Color.DimGray}});
        UpdateMenu();f.Show();
    }
    void ShowLogin() {
        if(login!=null) {login.Show();login.WindowState=FormWindowState.Normal;login.Activate();return;}
        if(session!=null){ShowAccount();return;}
        var form=new Form {Text=Name+" · "+EnvironmentLabel,Icon=tray.Icon,ClientSize=new Size(368,360),
            Font=new Font("Microsoft YaHei UI",10),BackColor=Color.White,StartPosition=FormStartPosition.CenterScreen,
            FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,AutoScaleMode=AutoScaleMode.Dpi};
        login=form;
        var user=new TextBox{Left=26,Top=94,Width=316};
        var password=new TextBox{Left=26,Top=153,Width=316,UseSystemPasswordChar=true};
        var auto=new CheckBox{Text="开机自动启动",Left=26,Top=193,Width=155,Checked=startup.Checked};
        var keep=new CheckBox{Text="保持登录",Left=207,Top=193,Width=135,Checked=true};
        form.Controls.Add(keep);
        var error=new Label{Left=26,Top=224,Width=325,Height=44,ForeColor=Color.Firebrick};
        var settings=new LinkLabel{Text=EnvironmentLabel+" · 服务器设置",Left=25,Top=324,AutoSize=true,LinkColor=Green};
        settings.LinkClicked+=(s,e)=>Settings();
        form.Controls.Add(settings);
        var submit=new Button{Text="登录消息助手",Left=26,Top=270,Width=316,Height=44,FlatStyle=FlatStyle.Flat,BackColor=Green,ForeColor=Color.White};
        Bitmap brand;
        using(var stream=typeof(Assistant).Assembly.GetManifestResourceStream("brand.png"))
        using(var image=Image.FromStream(stream)) brand=new Bitmap(image);
        form.Disposed+=(s,e)=>brand.Dispose();
        form.Controls.AddRange(new Control[]{
            new PictureBox{Image=brand,Left=26,Top=18,Width=82,Height=40,SizeMode=PictureBoxSizeMode.Zoom},
            new Label{Text="生产工艺卡 · 待办提醒",Left=119,Top=16,AutoSize=true,Font=new Font(form.Font.FontFamily,14,FontStyle.Bold),ForeColor=Green},
            new Label{Text=Site,Left=122,Top=45,AutoSize=true,ForeColor=Color.DimGray},
            new Label{Text="系统账号",Left=24,Top=70,AutoSize=true},user,
            new Label{Text="密码",Left=24,Top=130,AutoSize=true},password,auto,error,submit});
        form.AcceptButton=submit;
        form.FormClosing+=(s,e)=>{if(!submit.Enabled && !quitting && e.CloseReason==CloseReason.UserClosing)e.Cancel=true;};
        form.FormClosed+=(s,e)=>login=null;
        submit.Click+=async(s,e)=>{
            if(user.Text.Trim()=="" || password.Text==""){error.Text="请输入账号和密码。";return;}
            signingIn=true;
            submit.Enabled=settings.Enabled=false;error.Text="正在连接"+EnvironmentLabel+"…";
            try {
                var result=Json.Deserialize<Login>(await Request("/api/auth/login",null,new {username=user.Text.Trim(),password=password.Text}));
                if(quitting)return;
                session=new Session{token=result.token,name=result.user.displayName ?? result.user.username,username=result.user.username};
                remember=keep.Checked;
                Store();
                if(auto.Checked!=startup.Checked)AutoStart(auto.Checked);
                submit.Enabled=true;
                form.Close();
                ShowAccount();
                Poll(true);
            } catch(UnauthorizedAccessException){error.Text="账号或密码错误，或账号已停用。";}
            catch {error.Text="无法连接，请检查 "+Site;}
            finally {signingIn=false;if(!form.IsDisposed){submit.Enabled=settings.Enabled=true;password.Clear();password.Focus();}}
        };
        form.Show();
        user.Focus();
    }

    async void Logout() {
        var old=session;
        if(old==null || MessageBox.Show("退出后将停止接收当前账号的待办提醒，是否继续？",Name,MessageBoxButtons.YesNo)!=DialogResult.Yes || old!=session)return;
        Clear();
        try {await Request("/api/auth/logout",old.token,new {});} catch {}
        if(!quitting && session==null)ShowLogin();
    }
    void Clear() {
        if(login!=null)login.Close();
        session=null;current=new Notice[0];failures=0;
        if(popup!=null)popup.Close();
        Store();UpdateMenu();
    }
    void UpdateMenu() {
        if(session!=null && identity!=null) {
            identity.Text=session.name+"\n账号："+(session.username ?? "正在读取…");
            connection.Text=(failures>0?"连接中断 · 正在重试":"已登录")+"    待办 "+current.Length+" 项\n"+Site;
        }
        account.Text=session==null?"登录账号":"退出登录 / 切换账号";
        status.Text=session==null?"未登录":session.name+" · "+(failures>0?"连接中断，自动重试":"待办 "+current.Length+" 项");
        tray.Text=Name+" · "+EnvironmentLabel+" · "+(session==null?"未登录":failures>0?"离线":"待办 "+current.Length+" 项");
        tasks.DropDownItems.Clear();
        tasks.Enabled=current.Length>0;
        tasks.Text="待办列表 ("+current.Length+")";
        foreach(var task in current) {
            string path=task.Path;
            tasks.DropDownItems.Add(task.title.Replace("&","&&"),null,(s,e)=>Open(path));
        }
    }
    static Notice[] Todos(string payload) {
        return Json.Deserialize<Inbox>(payload).items.Where(x=>x.type=="todo" && x.Path!=null && !String.IsNullOrEmpty(x.id))
            .OrderByDescending(x=>x.level=="warning").ToArray();
    }
    static bool Due(Session state,Notice task,long now) {
        long last;
        return !state.reminded.TryGetValue(task.id,out last) || now-last>=TimeSpan.FromMinutes(minutes).Ticks;
    }
    async void Poll(bool manual) {
        if(session==null){if(manual)ShowLogin();return;}
        if(busy)return;
        busy=true;
        var active=session;
        try {
            if(String.IsNullOrEmpty(active.username)){
                var profile=Json.Deserialize<Login>(await Request("/api/auth/me",active.token));
                if(active!=session || quitting)return;
                active.username=profile.user.username;
                active.name=profile.user.displayName;
                Store();
            }
            var list=Todos(await Request("/api/dashboard/notifications",active.token));
            if(session!=active || quitting)return;
            failures=0;current=list;UpdateMenu();
            var now=DateTime.UtcNow.Ticks;
            var due=list.Where(x=>manual || Due(active,x,now)).ToArray();
            bool changed=false;
            foreach(var key in active.reminded.Keys.Except(list.Select(x=>x.id)).ToArray()) {
                active.reminded.Remove(key);changed=true;
            }
            if(changed && popup!=null)popup.Close();
            if(due.Length>0) {
                ShowNotice(due.Length==1?"待办提醒":due.Length+" 项待办 · 点击查看首项",due[0].title,due[0].Path);
                foreach(var task in due)active.reminded[task.id]=now;
                changed=true;
            } else if(manual)ShowNotice(Name,"目前没有待处理的工艺卡","/");
            if(changed)Store();
        } catch(UnauthorizedAccessException) {
            if(active!=session || quitting)return;
            bool visible=login!=null && login.Visible;
            Clear();
            if(visible)ShowLogin();
            tray.ShowBalloonTip(6000,Name,"登录已过期，请双击托盘图标重新登录。",ToolTipIcon.Warning);
        } catch {
            if(active!=session || quitting)return;
            failures++;UpdateMenu();
            if(manual || failures==3)tray.ShowBalloonTip(5000,Name,EnvironmentLabel+"暂不可用，助手会自动重连。",ToolTipIcon.Warning);
        } finally {busy=false;}
    }

    async void Open(string path) {
        var active=session;
        if(active==null){ShowLogin();return;}
        try {
            var response=await Request("/api/auth/desktop-ticket",active.token,new {target=path});
            if(quitting || session!=active)return;
            var grant=Json.Deserialize<Grant>(response);
            if(!Regex.IsMatch(grant.ticket??"",@"\A[a-f0-9]{64}\z"))throw new Exception();
            Process.Start(new ProcessStartInfo(Site+"/desktop-entry#"+grant.ticket){UseShellExecute=true});
        } catch(UnauthorizedAccessException) {
            if(quitting || session!=active)return;
            Clear();ShowLogin();
        } catch {
            if(!quitting && session==active)MessageBox.Show("无法打开独立会话。请检查待办是否已处理、服务器是否已升级到 V1.1，以及默认浏览器是否可用。",Name);
        }
    }
    class Alert : Form { protected override bool ShowWithoutActivation {get{return true;}} }
    void ShowNotice(string heading,string text,string path) {
        heading=EnvironmentLabel+" · "+heading;
        if(popup!=null)popup.Close();
        var f=new Alert{FormBorderStyle=FormBorderStyle.None,TopMost=true,ShowInTaskbar=false,
            StartPosition=FormStartPosition.Manual,Size=new Size(362,134),BackColor=Green,Cursor=Cursors.Hand};
        popup=f;
        var area=Screen.PrimaryScreen.WorkingArea;
        f.Location=new Point(area.Right-f.Width-16,area.Bottom-f.Height-16);
        var title=new Label{Text=heading,Left=18,Top=13,Width=300,Height=26,ForeColor=Color.White,Font=new Font("Microsoft YaHei UI",11,FontStyle.Bold)};
        var body=new Label{Text=text,UseMnemonic=false,Left=18,Top=43,Width=332,Height=52,AutoEllipsis=true,ForeColor=Color.White,Font=new Font("Microsoft YaHei UI",10)};
        var link=new Label{Text=path=="/"?"打开工作台 →":"打开工艺卡审阅页 →",Left=18,Top=101,Width=280,Height=24,ForeColor=Color.Honeydew,Font=body.Font};
        var close=new Label{Text="×",Top=6,Left=324,Width=32,Height=34,Font=new Font("Segoe UI",15),ForeColor=Color.White};
        f.Controls.AddRange(new Control[]{title,body,link,close});
        foreach(var control in new Control[]{f,title,body,link})control.Click+=(s,e)=>{f.Close();Open(path);};
        close.Click+=(s,e)=>f.Close();
        var timer=new Timer{Interval=15000};
        timer.Tick+=(s,e)=>f.Close();
        f.FormClosed+=(s,e)=>{timer.Dispose();popup=null;};
        f.Show();timer.Start();
    }
    protected override void ExitThreadCore() {
        quitting=true;activation.Dispose();clock.Dispose();tray.Dispose();menu.Dispose();
        if(popup!=null)popup.Close();
        if(login!=null)login.Close();
        base.ExitThreadCore();
    }
    static int Test() {
        if(Site!=Production || FileName.EndsWith("local.session"))return 3;
        Site=Local;
        if(!FileName.EndsWith("local.session"))return 4;
        var input=new[]{new Notice{id="x",title="test",type="todo",to="/cards/abc-123/edit"},
            new Notice{id="y",type="notice",to="/cards/b/print"},new Notice{id="z",type="todo",to="//other"}};
        var list=Todos(Json.Serialize(new {items=input}));
        if(list.Length!=1 || list[0].Path!="/cards/abc-123/print")return 1;
        var state=new Session{token="test"};
        state.reminded["x"]=DateTime.UtcNow.Ticks;
        var copy=Json.Deserialize<Session>(Encoding.UTF8.GetString(ProtectedData.Unprotect(Encrypt(state),null,DataProtectionScope.CurrentUser)));
        if(Due(copy,list[0],DateTime.UtcNow.Ticks) || !Due(copy,list[0],DateTime.UtcNow.AddHours(3).Ticks))return 2;
        return 0;
    }
}
