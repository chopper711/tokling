# TokenPet 小助手的 Windows 托盘图标。由 tokenpet.exe 启动，小助手进程退出时自己跟着退出
param([int]$Port = 47615, [int]$HelperPid = 0, [int]$FirstRun = 0)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$Base = "http://127.0.0.1:$Port"

# 文字按系统界面语言：中文（简繁都算）用中文，其他都用英文
$ZH = (Get-UICulture).Name -like 'zh*'
function T([string]$zh, [string]$en) { if ($ZH) { $zh } else { $en } }

function Open-Panel {
  $url = "$Base/ui"
  $edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") |
    Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($edge) { Start-Process $edge "--app=$url --window-size=400,680" } else { Start-Process $url }
}

function Post-Local([string]$path) {
  $lang = if ($ZH) { 'zh-CN' } else { 'en' }
  try { Invoke-RestMethod -Method Post -Uri "$Base$path" -Body '{}' -ContentType 'application/json' -Headers @{ 'Accept-Language' = $lang } -TimeoutSec 20 | Out-Null } catch {}
}

# 图标：深色底上两只青色眼睛
$bmp = New-Object System.Drawing.Bitmap 32, 32
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.Clear([System.Drawing.Color]::Transparent)
$g.FillRectangle((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 11, 17, 24))), 1, 5, 30, 22)
$eye = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 53, 231, 245))
$g.FillRectangle($eye, 8, 10, 6, 12)
$g.FillRectangle($eye, 18, 10, 6, 12)
$icon = [System.Drawing.Icon]::FromHandle($bmp.GetHicon())

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $icon
$tray.Text = (T 'TokenPet 小助手' 'TokenPet Helper')
$tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$menu.Items.Add((T '打开面板' 'Open Panel')).add_Click({ Open-Panel }) | Out-Null
$menu.Items.Add((T '立即刷新额度' 'Refresh Quota Now')).add_Click({ Post-Local '/local/refresh' }) | Out-Null
$menu.Items.Add('-') | Out-Null
$menu.Items.Add((T '退出小助手' 'Quit Helper')).add_Click({
  Post-Local '/local/quit'
  $tray.Visible = $false
  [System.Windows.Forms.Application]::Exit()
}) | Out-Null
$tray.ContextMenuStrip = $menu
$tray.add_MouseClick({ param($s, $e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Open-Panel } })

if ($FirstRun -eq 1) {
  $tray.ShowBalloonTip(5000, (T 'TokenPet 小助手' 'TokenPet Helper'), (T '已经在后台运行。点右下角的小眼睛打开面板，连接手机。' 'Running in the background. Click the little eyes at the bottom right to open the panel and connect your phone.'), [System.Windows.Forms.ToolTipIcon]::Info)
}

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

[System.Windows.Forms.Application]::Run()
