using System.Linq;
using System.Collections.Generic;
using System;

using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;

using System.Reflection;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;

using Path=System.IO.Path;
using App=System.Windows.Application;
[assembly:AssemblyTitle("Qwen4 제어센터")]
[assembly:AssemblyProduct("Qwen4 Local")]
[assembly:AssemblyVersion("2.1.3.0")]

public static class Hub {
 static readonly int BackendPort=18086;
 static readonly string Url="http://127.0.0.1:"+BackendPort;
 const string ChatUrl="http://127.0.0.1:18082/";
 static readonly string Local=Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
 static readonly string Home=Path.Combine(Local,"QwenMarketDesk");
 static readonly string ProjectFile=Path.Combine(Home,"project.txt");
 static readonly string Atomic=Path.Combine(Local,"AtomicChat-Qwen4");
 static readonly string Gufo=Path.Combine(Atomic,"gufo");
 static readonly string PS=Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\powershell.exe");
 static readonly string ModelFile=Path.Combine(Atomic,@"models\Unbound-v1.3-Q8_0\Qwen4-35B-A3B-Unbound-Q8_0-00001-of-00002.gguf");
 static readonly string Launcher=Path.Combine(Atomic,@"agent\qwen-code\Start-QwenCode.ps1");
 const string Prefix="-NoLogo -NoProfile -ExecutionPolicy Bypass -File ";
 static readonly string GufoExe=Path.Combine(Gufo,@"q4-8060s-1224\gufo.exe");
 static string QuotedArg(string value){
  if(String.IsNullOrEmpty(value)||value.IndexOf('"')>=0||value.Any(c=>Char.IsControl(c)))throw new ArgumentException("지원되지 않는 경로입니다.");
  int trailing=value.Length-value.TrimEnd('\\').Length;
  return "\""+value+new string('\\',trailing)+"\"";
 }
 static T Read<T>(string address,bool clear=false){
  var req=(HttpWebRequest)WebRequest.Create(address);
  req.Proxy=null;req.AllowAutoRedirect=false;req.Timeout=4000;req.ReadWriteTimeout=4000;
  if(clear){
    if(address!=Url+"/lora-adapters")throw new InvalidOperationException();
    req.Method="POST";req.ContentType="application/json";req.ContentLength=2;
    using(var s=req.GetRequestStream())s.Write(new byte[]{91,93},0,2);
  }
  using(var response=req.GetResponse())using(var reader=new StreamReader(response.GetResponseStream())){
   if(clear)return default(T);
   return new JavaScriptSerializer().Deserialize<T>(reader.ReadToEnd());
  }
 }
 static bool Same(string a,string b){return String.Equals(Path.GetFullPath(a),Path.GetFullPath(b),StringComparison.OrdinalIgnoreCase);}
 static bool Owned(bool previous=false){
  try{
   var data=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(Gufo,@"state\process.json")));
   if(Convert.ToInt32(data["port"])!=BackendPort||Convert.ToInt32(data["context"])!=(previous?921600:1048576)||!Same((string)data["model"],ModelFile))return false;
   using(var p=Process.GetProcessById(Convert.ToInt32(data["pid"])))
    return !p.HasExited&&p.StartTime.ToUniversalTime().Ticks.ToString()==(string)data["startedTicks"]&&Same(p.MainModule.FileName,GufoExe);
  }catch{return false;}
 }
 static bool OnBase(){
   var rows=Read<Dictionary<string,object>[]>(Url+"/lora-adapters");
   if(rows==null||rows.Any(x=>!x.ContainsKey("scale")||x["scale"]==null))throw new InvalidOperationException("모델의 학습 설정을 확인할 수 없습니다.");
   return rows.All(x=>Convert.ToDouble(x["scale"],System.Globalization.CultureInfo.InvariantCulture)==0.0);
 }
 static void EnsureBase(bool allowReset){
   if(!Owned())throw new InvalidOperationException("기존 서버의 모델과 실행 경로를 확인하세요.");
   var props=Read<Dictionary<string,object>>(Url+"/props");
   if(!Same((string)props["model_path"],ModelFile)||(string)props["model_alias"]!="atomic-qwen4")throw new InvalidOperationException("기존 서버가 Qwen4 원본과 일치하지 않습니다.");
   if(OnBase())return;
   if(!allowReset)throw new InvalidOperationException("실행 시 원본으로 전환합니다.");
   var slots=Read<Dictionary<string,object>[]>(Url+"/slots");
   if(slots==null||slots.Length==0||slots.Any(x=>!Object.Equals(x["is_processing"],false))||!Owned())
     throw new InvalidOperationException("기존 응답이 끝난 뒤 다시 실행하세요.");
   Read<object>(Url+"/lora-adapters",true);
   if(!OnBase())throw new InvalidOperationException("원본으로 전환하지 못했습니다.");
 }
 static string Probe(){
   if(Owned(true))return "다음 실행 시 기존 요청 종료 확인 후 1,048,576토큰으로 전환";
   if(!Owned())return "대기 중  ·  실행하면 서버가 시작됩니다";
   EnsureBase(false);return "8060S 연결됨  ·  원본  ·  HIGH";
 }
 static void Ensure(){
   if(Owned(true)&&Read<Dictionary<string,object>[]>(Url+"/slots").Any(s=>!Object.Equals(s["is_processing"],false)))throw new InvalidOperationException("진행 중인 응답이 끝난 후 다시 실행하세요.");
   if(!Owned()&&!Owned(true)&&new[]{"gufo","gufo-turbo","llama-server"}.Any(n=>Process.GetProcessesByName(n).Length>0))
      throw new InvalidOperationException("다른 로컬 엔진이 실행 중입니다. 종료 후 다시 시도하세요.");
   string file=Path.Combine(Atomic,"Start-Qwen.ps1");
   var start=new ProcessStartInfo(PS,Prefix+QuotedArg(file)+" -Quant Q8 -NoBrowser"){
      UseShellExecute=false,WorkingDirectory=Atomic,CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden};
   using(var p=Process.Start(start)){
    if(p==null||!p.WaitForExit(395000))throw new InvalidOperationException("준비가 지연되고 있습니다. 잠시 후 다시 확인하세요.");
    if(p.ExitCode!=0)throw new InvalidOperationException("Qwen4 시작 실패 · 다른 서버의 실행 상태와 메모리를 확인하세요.");
   }
   EnsureBase(true);
   var verified=Read<Dictionary<string,object>[]>(Url+"/slots");
   if(verified==null||verified.Length!=1||Convert.ToInt32(verified[0]["n_ctx"])!=1048576)throw new InvalidOperationException("모델의 문맥 크기를 확인하세요.");
   var chat=Read<Dictionary<string,object>>(ChatUrl+"__gufo_chat__/status");
   if((string)chat["name"]!="atomic-qwen-gufo-chat"||Convert.ToInt32(chat["backendPort"])!=BackendPort)
      throw new InvalidOperationException("로컬 채팅 연결을 확인하세요.");
 }
 static ProcessStartInfo TerminalStart(string folder){
   if(!File.Exists(Launcher))throw new FileNotFoundException("Qwen Code 실행 파일이 없습니다.");
   var args=Prefix+QuotedArg(Launcher)+" -Project "+QuotedArg(folder)+" -Mode yolo -Center";
   string wt=Path.Combine(Local,@"Microsoft\WindowsApps\wt.exe");
   if(File.Exists(wt)&&!folder.Contains(";")&&!folder.Contains("%"))
      return new ProcessStartInfo(wt,"-w new new-tab --title \"Qwen4 | HIGH | YOLO\" --suppressApplicationTitle "+QuotedArg(PS)+" "+args){UseShellExecute=true,WorkingDirectory=Atomic};
   return new ProcessStartInfo(PS,args){UseShellExecute=true,WorkingDirectory=Atomic};
 }
 static readonly string StopScript=Path.Combine(Gufo,"Stop-GufoIfOwned.ps1");
 static readonly string WorkerStamp=Path.Combine(Gufo,@"state\process.json");
 static readonly string ChatStamp=Path.Combine(Gufo,@"state\chat-process.json");
 static readonly string ChatExe=Path.Combine(Atomic,@"agent\bin\node.exe");
 static bool stopping;
 static int actionNumber;
 static void EnableActions(bool enabled){
   foreach(var k in new[]{"Terminal","Chat","StopServer","Project","Browse"})
     W<UIElement>(k).IsEnabled=enabled;
 }
 // Reject a replaced PID, stale launcher identity or a different executable.
 // The existing stop scripts repeat the live process checks before termination.
 static string Stamp(string path,string executable,bool model){
   if(!File.Exists(path))return "";
   var raw=File.ReadAllText(path);
   var data=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(raw);
   int id=Convert.ToInt32(data["pid"]);
   Process target;
   try {target=Process.GetProcessById(id);}
   catch(ArgumentException){return "";}
   using(target){
     if(target.HasExited)return "";
     if(target.StartTime.ToUniversalTime().Ticks.ToString()!=(string)data["startedTicks"]
       ||!Same(target.MainModule.FileName,executable)
       ||(model&&!Owned()&&!Owned(true)))
       throw new InvalidOperationException("Qwen4에서 시작한 서버인지 확인할 수 없어 종료하지 않았습니다.");
     return raw;
   }
 }
 static string StopIdentity(out bool backend){
   string engine=Stamp(WorkerStamp,GufoExe,true);
   string chat=Stamp(ChatStamp,ChatExe,false);
   backend=engine.Length>0;
   return !backend&&chat.Length==0?"":engine+"\n"+chat;
 }
 sealed class StopResult{
    public string Message;
    public string Confirm;
    public bool Stopped;
 }
 static StopResult StopOwned(string confirmed){
   var id=System.Security.Principal.WindowsIdentity.GetCurrent().User.Value;
   using(var gate=new Mutex(false,@"Local\AtomicChat-Qwen4-"+id)){
    bool held=false;
    try{
     try{held=gate.WaitOne(1500);}catch(AbandonedMutexException){held=true;}
     if(!held)throw new InvalidOperationException("서버 준비 중입니다. 준비가 끝나면 다시 시도하세요.");
     bool backend;
     string current=StopIdentity(out backend);
     if(current.Length==0)return new StopResult{Message="Qwen4 서버가 이미 종료되어 있습니다."};
     if(confirmed!=null&&current!=confirmed)
        throw new InvalidOperationException("서버가 바뀌어 종료하지 않았습니다. 상태를 다시 확인하세요.");
     if(backend&&confirmed==null){
       bool busy;
       try{
        var slots=Read<Dictionary<string,object>[]>(Url+"/slots");
        if(slots==null||slots.Length==0)throw new InvalidDataException();
        busy=slots.Any(s=>!Object.Equals(s["is_processing"],false));
       }catch{
        return new StopResult{Confirm=current,Message="Qwen4 서버의 응답 상태를 확인할 수 없습니다.\n진행 중인 작업이 중단될 수 있습니다. 서버를 종료할까요?"};
       }
       if(busy)return new StopResult{Confirm=current,Message="Qwen4가 답변을 생성하고 있습니다.\n현재 응답을 중단하고 서버를 종료할까요?"};
     }
     if(!File.Exists(StopScript))throw new FileNotFoundException("Qwen4 서버 종료 파일을 찾을 수 없습니다.");
     if(StopIdentity(out backend)!=current)
       throw new InvalidOperationException("서버 상태가 바뀌어 종료하지 않았습니다. 다시 시도하세요.");
     var args=Prefix+QuotedArg(StopScript)+(confirmed==null?" -OnlyIfIdle":"");
     var start=new ProcessStartInfo(PS,args){
       UseShellExecute=false,WorkingDirectory=Gufo,CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden};
     using(var p=Process.Start(start)){
       if(p==null||!p.WaitForExit(52000))throw new InvalidOperationException("서버 종료가 지연되고 있습니다. 잠시 후 다시 확인하세요.");
       if(p.ExitCode!=0)throw new InvalidOperationException("서버를 종료하지 못했습니다. 진행 중인 요청을 확인한 뒤 다시 시도하세요.");
     }
     if(StopIdentity(out backend).Length!=0)
       throw new InvalidOperationException("Qwen4 서버가 아직 실행 중입니다.");
     return new StopResult{Message="서버 종료됨  ·  터미널 시작 또는 채팅 열기로 다시 실행",Stopped=true};
    }finally{if(held)gate.ReleaseMutex();}
   }
 }
 static async void Stop(){
   if(running||closed)return;
   actionNumber++;
   running=stopping=true;
   try {
     EnableActions(false);
     State("Qwen4 서버 종료 중…");
     var result=await Task.Run(()=>StopOwned(null));
     if(closed)return;
     if(result.Confirm!=null){
       State("서버 종료 확인 중…");
       if(MessageBox.Show(win,result.Message,"Qwen4 서버 종료",MessageBoxButton.YesNo,
                         MessageBoxImage.Warning,MessageBoxResult.No)!=MessageBoxResult.Yes){
         State("종료 취소  ·  Qwen4 서버가 계속 실행됩니다.");return;
       }
       State("Qwen4 서버 종료 중…");
       string confirmed=result.Confirm;
       result=await Task.Run(()=>StopOwned(confirmed));
     }
     if(!closed)State(result.Message);
   }catch(Exception e){if(!closed)State(e.Message,true);}
   finally{running=stopping=false;if(!closed)EnableActions(true);}
 }
 static async void Open(bool terminal){
   if(running||closed||(DateTime.UtcNow-launched).TotalMilliseconds<1300)return;
   actionNumber++;
   running=true;
   try{
     var where=terminal?Folder():null;
     EnableActions(false);
     State(terminal?"원본 모델 준비 중  ·  준비되면 터미널을 엽니다":"채팅 준비 중  ·  원본 모델을 불러오고 있습니다");
     await Task.Run((Action)Ensure);
     if(closed)return;
     if(terminal&&Folder()!=where)throw new InvalidOperationException("작업 폴더를 다시 확인하세요.");
     var start=terminal?TerminalStart(where):new ProcessStartInfo(ChatUrl){UseShellExecute=true};
     using(var p=Process.Start(start)){if(terminal&&p==null)throw new IOException("터미널을 열지 못했습니다.");}
     launched=DateTime.UtcNow;
     if(terminal)try{Remember(where);}catch{State("터미널을 열었지만 폴더를 저장하지 못했습니다.",true);return;}
     State(terminal?"터미널 실행  ·  전체 자동 승인":"로컬 채팅 열림  ·  원본 연결됨");
   }catch(Exception e){if(!closed)State(e.Message,true);}
   finally{
     if(!closed)EnableActions(true);
     running=false;
   }
 }
 static Window win;
 static T W<T>(string s) where T:class{return (T)win.FindName(s);}
 static SolidColorBrush ColorOf(string hex){var b=new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));b.Freeze();return b;}
 static void Draw(){
   var scene=W<Canvas>("Landscape");
   var artwork=new DrawingGroup();
   using(var pen=artwork.Open()){
   pen.PushClip(new RectangleGeometry(new Rect(405,51,389,145)));
   Action<double,double,double,double,Brush> block=(x,y,w,h,c)=>{
     pen.DrawRectangle(c,null,new Rect(x,y,w,h));
   };
   var light=new RadialGradientBrush(Color.FromArgb(158,13,104,116),Color.FromArgb(0,16,71,80));
   block(417,6,450,268,light);
   var star=ColorOf("#82EDE5");var dark=ColorOf("#647084");
   int[,] sky={{477,95},{505,147},{562,85},{607,62},{687,79},{718,115},{752,71},{778,98},{560,120},{511,63},{723,65},{457,140},{583,102},{693,99}};
   for(int i=0;i<sky.GetLength(0);i++)block(sky[i,0],sky[i,1],i%4==1?3:2,i%4==1?3:2,i%4==1?star:dark);
   string[] suns={"#E1FFF0","#B5FFEC","#9BF8E2","#84F0DD","#60E7D7","#48DDD8","#34CDD0","#23B8C6","#16A2BA","#0B88A8","#147496"};
   for(int j=0;j<11;j++){
      int radius=(int)Math.Round(Math.Sqrt(121-Math.Pow(2*j-10,2))*.55)*6;
      block(639-radius,70+j*6,radius*2,j>6?4:6,ColorOf(suns[j]));
   }
   Action<string,int[]> ridge=(hex,levels)=>{
      var path=new StreamGeometry();
      using(var g=path.Open()){
        g.BeginFigure(new Point(405,197),true,true);
        for(int i=0;i<levels.Length-1;i++){
          int x=levels[i],y=levels[i+1];
          g.LineTo(new Point(x,y),true,false);
          g.LineTo(new Point(i+2<levels.Length?levels[i+2]:794,y),true,false);i++;
        }
        g.LineTo(new Point(794,197),true,false);
      }
      path.Freeze();pen.DrawGeometry(ColorOf(hex),null,path);
   };
   ridge("#14576A",new[]{405,196,468,182,490,170,510,157,525,149,540,135,555,124,570,133,584,142,597,149,613,158,630,151,643,141,660,129,679,115,693,124,707,135,724,148,752,151,772,136});
   ridge("#299F9D",new[]{405,196,505,191,520,170,540,157,558,139,572,127,585,117,598,108,608,118,621,126,634,138,649,151,665,163,682,154,695,148,709,133,721,123,735,113,746,102,762,94,777,103,790,113});
   ridge("#177E8D",new[]{405,196,519,196,538,181,556,179,571,170,589,151,605,139,618,150,633,162,655,171,675,162,689,149,703,141,720,135,738,122,753,130,772,115,787,125});
   ridge("#155164",new[]{405,196,480,183,500,174,519,181,532,171,545,155,560,149,576,155,595,164,610,172,623,180,644,174,667,166,683,157,705,150,723,143,746,161,767,152,780,145});
   ridge("#172F4A",new[]{405,195,454,186,484,178,515,181,538,164,552,171,579,178,612,184,645,189,693,179,720,167,738,155,757,142,776,137,788,127});
   ridge("#142437",new[]{405,190,445,186,480,190,512,179,539,186,570,190,675,190,712,182,731,172,763,163,782,152});
   var fade=new LinearGradientBrush(Color.FromRgb(17,28,41),Color.FromArgb(0,17,28,41),0);
   block(405,51,119,145,fade);
   pen.Pop();
   }
   artwork.Freeze();
   var sceneBrush=new DrawingBrush(artwork){ViewboxUnits=BrushMappingMode.Absolute,Viewbox=new Rect(0,0,794,196),Stretch=Stretch.Fill};
   sceneBrush.Freeze();
   scene.Background=sceneBrush;
 }
 static bool running,closed;
 static DateTime launched;
 static string saved="";
 static void State(string text,bool error=false) {
   var label=W<TextBlock>("State");
   label.Text=text;
   label.ToolTip=text.Length>45?text:null;
   label.Foreground=ColorOf(error?"#AE3311":"#325671");
 }
 static string Folder(){
   string text=W<TextBox>("Project").Text.Trim().Trim('"');
     if(text.IndexOf('"')>=0||text.Any(c=>Char.IsControl(c)))throw new InvalidOperationException("작업 폴더 경로를 확인하세요.");
   if(text.Length<3 || !(text.StartsWith(@"\\") || (text[1]==':'&&(text[2]=='\\'||text[2]=='/'))) || !Directory.Exists(text))
     throw new InvalidOperationException("존재하는 작업 폴더를 선택하세요.");
   return Path.GetFullPath(text);
 }
 static void Remember(string folder) {
   if(folder==saved)return;
   File.WriteAllText(ProjectFile,folder,Encoding.UTF8);
   saved=folder;
 }
 static void Browse(){
   try{
    using(var dialog=new System.Windows.Forms.FolderBrowserDialog()){
      dialog.Description="Qwen4 터미널 작업 폴더";
      string current=W<TextBox>("Project").Text.Trim().Trim('"');
      if(Directory.Exists(current))dialog.SelectedPath=Path.GetFullPath(current);
      if(dialog.ShowDialog()==System.Windows.Forms.DialogResult.OK){
        W<TextBox>("Project").Text=dialog.SelectedPath;
        Remember(Folder());
      }
    }
   }catch(Exception e){State(e.Message,true);}
 }
 static void Wire(){
   var tb=W<TextBox>("Project");
   tb.TextChanged+=(o,e)=>{W<TextBlock>("Empty").Visibility=String.IsNullOrWhiteSpace(tb.Text)?Visibility.Visible:Visibility.Collapsed;if(!running)State("");};
   try{
     if(File.Exists(ProjectFile)){saved=File.ReadAllText(ProjectFile,Encoding.UTF8).Trim();tb.Text=saved;}
     else{
       var initial=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),"Qwen4 작업");
       if(Directory.Exists(initial))tb.Text=initial;
     }
   }catch{}
   W<Button>("Browse").Click+=(o,e)=>Browse();
   W<Button>("Terminal").Click+=(o,e)=>Open(true);
   W<Button>("Chat").Click+=(o,e)=>Open(false);
   W<Button>("StopServer").Click+=(o,e)=>Stop();
   win.Closing+=(o,e)=>{if(stopping)e.Cancel=true;};
   W<Button>("Exit").Click+=(o,e)=>win.Close();
   W<Button>("Minimize").Click+=(o,e)=>win.WindowState=WindowState.Minimized;
   W<Border>("TitleBar").MouseLeftButtonDown+=(o,e)=>{if(e.LeftButton==MouseButtonState.Pressed)win.DragMove();};
   win.Closed+=(o,e)=>{closed=true;try{if(tb.Text.Trim()!=saved){if(tb.Text.Trim().Length==0)Remember("");else Remember(Folder());}}catch{}};
 }

 static void Init(){
    using(var s=Assembly.GetExecutingAssembly().GetManifestResourceStream("Hub.xaml"))win=(Window)XamlReader.Load(s);
    var area=SystemParameters.WorkArea;
    var scale=Math.Min(1.0,Math.Min((area.Width-12)/796.0,(area.Height-12)/425.0));
    win.Width=Math.Floor(796*scale);win.Height=Math.Floor(425*scale);
    Draw();Wire();
    win.Loaded+=async (o,e)=>{
      if(running||closed)return;
      try{
        var message=await Task.Run(()=>Probe());
        if(!running&&!closed&&actionNumber==0)State(message);
      }catch(Exception ex){if(!running&&!closed&&actionNumber==0)State(ex.Message,true);}
    };
 }
 #if !RENDER
 static EventWaitHandle bring;
#endif
 static void Restore(){
    if(closed)return;
    if(win.WindowState==WindowState.Minimized)win.WindowState=WindowState.Normal;
    win.Activate();
 }
 [STAThread]
 public static int Main(string[] args){
   try{
     bool own=false;
     using(var once=new Mutex(true,@"Local\Qwen4Workstation.GFX1151.Main.18086",out own)){
#if RENDER
       new App();Init();
       for(int n=0;n<2;n++){
         W<TextBox>("Project").Text=n==0?@"C:\Work\Qwen4 작업":"";
         if(n==0)State("8060S 연결됨  ·  원본  ·  HIGH");else State("서버 종료됨  ·  터미널 시작 또는 채팅 열기로 다시 실행");
        var part=(FrameworkElement)win.Content;
        var dim=new Size(796,425);part.Measure(dim);part.Arrange(new Rect(dim));part.UpdateLayout();
        var bmp=new RenderTargetBitmap(796,425,96,96,PixelFormats.Pbgra32);bmp.Render(part);
        var enc=new PngBitmapEncoder();enc.Frames.Add(BitmapFrame.Create(bmp));
        using(var stream=File.Create("Layout-"+n+".png"))enc.Save(stream);
       }
       return 0;
#else
       using(bring=new EventWaitHandle(false,EventResetMode.AutoReset,@"Local\Qwen4Workstation.GFX1151.Show.18086")){
         if(!own){bring.Set();return 0;}
         Directory.CreateDirectory(Home);var app=new App();Init();
         var hold=ThreadPool.RegisterWaitForSingleObject(bring,(a,b)=>{if(!closed)app.Dispatcher.BeginInvoke(new Action(Restore));},null,Timeout.Infinite,false);
         int ret=app.Run(win);hold.Unregister(null);return ret;
       }
#endif
     }
   }catch(Exception e){
#if RENDER
     Console.Error.WriteLine(e.ToString());
#else
     try{File.WriteAllText(Path.Combine(Home,"center-error.log"),e.ToString(),Encoding.UTF8);}catch{}
     MessageBox.Show("제어센터를 열 수 없습니다. "+e.Message,"Qwen4 제어센터",MessageBoxButton.OK,MessageBoxImage.Warning);
#endif
     return 1;
   }
 }
}
