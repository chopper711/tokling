# Tokling 小助手的 Windows 托盘图标。由 tokenpet.exe 启动，小助手进程退出时自己跟着退出
# 左键点小眼睛：在托盘上方弹出面板（无边框，点别处自动收起），和 Mac 菜单栏那种一样。
# 面板用系统自带的 Edge WebView2 显示；电脑上没有 WebView2 运行库时，退回用 Edge 的应用窗口打开
param([int]$Port = 47615, [int]$HelperPid = 0, [int]$FirstRun = 0, [string]$ConfigPath = '', [string]$WebView2Dir = '', [string]$DataDir = '', [int]$ShowOnStart = 0, [string]$IconPath = '')

# 高分屏下按真实像素画，不然整块面板会被系统拉伸得发糊。要在建任何窗口之前调用
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TpWin {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int val, int size);
  // Win11 的圆角（老系统上调用失败，忽略）
  public static void Round(IntPtr h) { int v = 2; try { DwmSetWindowAttribute(h, 33, ref v, 4); } catch {} }
}
'@
[TpWin]::SetProcessDPIAware() | Out-Null

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$Base = "http://127.0.0.1:$Port"

# 文字语言：面板上手动选过（配置文件里的 lang）就用选的；跟随系统时看系统界面语言，中文（简繁都算）用中文，其他都用英文
function Get-Zh {
  if ($ConfigPath -and (Test-Path $ConfigPath)) {
    try {
      $l = (Get-Content -Raw -Encoding UTF8 $ConfigPath | ConvertFrom-Json).lang
      if ($l -eq 'zh') { return $true }
      if ($l -eq 'en') { return $false }
    } catch {}
  }
  return (Get-UICulture).Name -like 'zh*'
}
$ZH = Get-Zh
function T([string]$zh, [string]$en) { if ($ZH) { $zh } else { $en } }

# 退路：用 Edge 的应用窗口打开（没有 WebView2 时）
function Open-PanelEdge {
  $url = "$Base/ui"
  $edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") |
    Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($edge) { Start-Process $edge "--app=$url --window-size=400,680" } else { Start-Process $url }
}

function Post-Local([string]$path) {
  $lang = if ($ZH) { 'zh-CN' } else { 'en' }
  try { Invoke-RestMethod -Method Post -Uri "$Base$path" -Body '{}' -ContentType 'application/json' -Headers @{ 'Accept-Language' = $lang } -TimeoutSec 20 | Out-Null } catch {}
}

# ---------- 弹出面板 ----------
$script:popup = $null
$script:lastHide = [DateTime]::MinValue
$script:useWebView = $false
if ($WebView2Dir -and (Test-Path (Join-Path $WebView2Dir 'Microsoft.Web.WebView2.WinForms.dll'))) {
  try {
    Add-Type -Path (Join-Path $WebView2Dir 'Microsoft.Web.WebView2.Core.dll')
    Add-Type -Path (Join-Path $WebView2Dir 'Microsoft.Web.WebView2.WinForms.dll')
    try { [Microsoft.Web.WebView2.Core.CoreWebView2Environment]::SetLoaderDllFolderPath($WebView2Dir) } catch {}
    # 没装 WebView2 运行库时这里会抛错（Win11 和更新过的 Win10 都自带）
    [Microsoft.Web.WebView2.Core.CoreWebView2Environment]::GetAvailableBrowserVersionString() | Out-Null
    $script:useWebView = $true
  } catch {}
}

function New-Popup {
  $f = New-Object System.Windows.Forms.Form
  $f.FormBorderStyle = 'None'
  $f.ShowInTaskbar = $false
  $f.TopMost = $true
  $f.StartPosition = 'Manual'
  # 网页加载出来之前先用和面板相近的底色，按系统的浅色、深色挑
  $light = $true
  try { $light = (Get-ItemPropertyValue 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' 'AppsUseLightTheme') -ne 0 } catch {}
  $f.BackColor = if ($light) { [System.Drawing.Color]::FromArgb(255, 243, 241, 237) } else { [System.Drawing.Color]::FromArgb(255, 27, 27, 29) }
  $f.Text = (T 'Tokling 小助手' 'Tokling Helper')
  $f.KeyPreview = $true

  $wv = New-Object Microsoft.Web.WebView2.WinForms.WebView2
  $props = New-Object Microsoft.Web.WebView2.WinForms.CoreWebView2CreationProperties
  # 浏览数据放小助手自己的目录（默认会放在 powershell.exe 旁边，没有写权限）
  $props.UserDataFolder = Join-Path $DataDir 'webview2-data'
  $wv.CreationProperties = $props
  $wv.DefaultBackgroundColor = $f.BackColor
  $wv.Dock = 'Fill'
  $wv.add_CoreWebView2InitializationCompleted({
    param($s, $e)
    if (-not $e.IsSuccess) {
      # 起不来就换回 Edge 窗口，以后也不再试
      $script:useWebView = $false
      $script:popup.Hide()
      Open-PanelEdge
      return
    }
    $c = $s.CoreWebView2
    $c.Settings.IsStatusBarEnabled = $false
    $c.Settings.IsZoomControlEnabled = $false
    $c.Settings.AreDevToolsEnabled = $false
    # 面板里要开新窗口的链接，交给默认浏览器
    $c.add_NewWindowRequested({ param($s2, $a) $a.Handled = $true; Start-Process $a.Uri })
    # 按 Esc 收起
    $c.add_WebMessageReceived({ param($s2, $a) if ($a.TryGetWebMessageAsString() -eq 'close') { Hide-Popup } })
    $c.AddScriptToExecuteOnDocumentCreatedAsync("addEventListener('keydown',e=>{if(e.key==='Escape')chrome.webview.postMessage('close')})") | Out-Null
  })
  $f.Controls.Add($wv)
  $f.add_Deactivate({ Hide-Popup })
  # 事件里拿不到这个函数的局部变量，用 sender
  $f.add_HandleCreated({ param($s, $e) [TpWin]::Round($s.Handle) })
  $script:popup = $f
  $wv.Source = New-Object System.Uri "$Base/ui?embed=win"
}

function Hide-Popup {
  if ($script:popup -and $script:popup.Visible) {
    $script:popup.Hide()
    $script:lastHide = [DateTime]::Now
  }
}

# 贴在任务栏旁边、靠近托盘的那个角（任务栏可能在下、上、左、右）
function Place-Popup {
  $cur = [System.Windows.Forms.Cursor]::Position
  $scr = [System.Windows.Forms.Screen]::FromPoint($cur)
  $wa = $scr.WorkingArea
  $b = $scr.Bounds
  $g = $script:popup.CreateGraphics(); $k = $g.DpiX / 96.0; $g.Dispose()
  $gap = [int](10 * $k)
  $w = [int](400 * $k)
  $h = [Math]::Min([int](660 * $k), $wa.Height - 2 * $gap)
  $x = $wa.Right - $w - $gap
  $y = $wa.Bottom - $h - $gap
  if ($wa.Top -gt $b.Top) { $y = $wa.Top + $gap }          # 任务栏在上
  if ($wa.Left -gt $b.Left) { $x = $wa.Left + $gap }        # 任务栏在左
  $script:popup.SetBounds($x, $y, $w, $h)
}

function Show-Popup {
  if (-not $script:useWebView) { Open-PanelEdge; return }
  if (-not $script:popup) { New-Popup }
  Place-Popup
  $script:popup.Show()
  $script:popup.Activate()
  [TpWin]::SetForegroundWindow($script:popup.Handle) | Out-Null
}

function Toggle-Popup {
  if ($script:popup -and $script:popup.Visible) { Hide-Popup; return }
  # 点托盘图标时面板先失去焦点自己收起了，紧接着的这次点击不要又把它打开
  if (([DateTime]::Now - $script:lastHide).TotalMilliseconds -lt 300) { return }
  Show-Popup
}

# ---------- 托盘图标 ----------
# 图标：和应用图标一样的脸和两只青色眼睛（tray.ico 里有 16～64 各种尺寸，按系统缩放取合适的那张）
$icon = $null
if ($IconPath -and (Test-Path $IconPath)) {
  try { $icon = New-Object System.Drawing.Icon($IconPath, [System.Windows.Forms.SystemInformation]::SmallIconSize) } catch { $icon = $null }
}
if (-not $icon) {
  # 读不到图标文件时自己画一个简单的
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.FillRectangle((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 11, 17, 24))), 1, 5, 30, 22)
  $eye = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 53, 231, 245))
  $g.FillRectangle($eye, 8, 10, 6, 12)
  $g.FillRectangle($eye, 18, 10, 6, 12)
  $icon = [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $icon
$tray.Text = (T 'Tokling 小助手' 'Tokling Helper')
$tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$itemOpen = $menu.Items.Add((T '打开面板' 'Open Panel'))
$itemOpen.add_Click({ Show-Popup })
$itemRefresh = $menu.Items.Add((T '立即刷新额度' 'Refresh Quota Now'))
$itemRefresh.add_Click({ Post-Local '/local/refresh' })
$menu.Items.Add('-') | Out-Null
$itemQuit = $menu.Items.Add((T '退出小助手' 'Quit Helper'))
$itemQuit.add_Click({
  Post-Local '/local/quit'
  $tray.Visible = $false
  [System.Windows.Forms.Application]::Exit()
})
# 每次弹菜单前重读语言：面板上改了语言，不用重启托盘
$menu.add_Opening({
  $script:ZH = Get-Zh
  $itemOpen.Text = (T '打开面板' 'Open Panel')
  $itemRefresh.Text = (T '立即刷新额度' 'Refresh Quota Now')
  $itemQuit.Text = (T '退出小助手' 'Quit Helper')
  $tray.Text = (T 'Tokling 小助手' 'Tokling Helper')
})
$tray.ContextMenuStrip = $menu
$tray.add_MouseClick({ param($s, $e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Toggle-Popup } })

if ($FirstRun -eq 1) {
  $tray.ShowBalloonTip(5000, (T 'Tokling 小助手' 'Tokling Helper'), (T '已经在后台运行。点右下角的小眼睛打开面板，连接手机。' 'Running in the background. Click the little eyes at the bottom right to open the panel and connect your phone.'), [System.Windows.Forms.ToolTipIcon]::Info)
}

# 别的地方要打开面板（再次双击 Tokling.exe、命令行 tokenpet ui）：它们去拨这个具名事件，托盘看到就弹出面板
$showEvent = New-Object System.Threading.EventWaitHandle $false, ([System.Threading.EventResetMode]::AutoReset), "Local\ToklingPanel-$Port"
$poll = New-Object System.Windows.Forms.Timer
$poll.Interval = 250
$poll.add_Tick({ if ($showEvent.WaitOne(0)) { Show-Popup } })
$poll.Start()

# 小助手退出了，托盘也收起来
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 3000
$timer.add_Tick({
  if ($HelperPid -gt 0 -and -not (Get-Process -Id $HelperPid -ErrorAction SilentlyContinue)) {
    $tray.Visible = $false
    [System.Windows.Forms.Application]::Exit()
  }
})
$timer.Start()

if ($ShowOnStart -eq 1) {
  $once = New-Object System.Windows.Forms.Timer
  $once.Interval = 800
  $once.add_Tick({ $once.Stop(); Show-Popup })
  $once.Start()
}

[System.Windows.Forms.Application]::Run()
