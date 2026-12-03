# Tokling 的确认浮窗（Windows）：贴在屏幕右下角，像系统通知那样浮在最上层，不抢键盘焦点
# 所有文字都从环境变量读，不拼进脚本（设备名来自手机，免得被注入）
# 结果写到标准输出：allow / deny / timeout
#   TOKENPET_TITLE   第一行（粗体）
#   TOKENPET_MSG     正文
#   TOKENPET_ALLOW   “允许”按钮文字
#   TOKENPET_DENY    “拒绝”按钮文字
#   TOKENPET_DEFAULT allow / deny：回车按哪个
#   TOKENPET_TIMEOUT 多少秒没人理就当超时

Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase

$timeout = [int]$env:TOKENPET_TIMEOUT
if ($timeout -le 0) { $timeout = 60 }
$defaultAllow = $env:TOKENPET_DEFAULT -eq 'allow'

[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Tokling" Width="380" SizeToContent="Height"
        WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        ResizeMode="NoResize" Topmost="True" ShowInTaskbar="False" ShowActivated="False"
        FontFamily="Microsoft YaHei UI, Segoe UI" UseLayoutRounding="True">
  <Window.Resources>
    <Style x:Key="Btn" TargetType="Button">
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FontSize" Value="13"/>
      <Setter Property="Padding" Value="18,7"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="b" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}"
                    BorderThickness="1" CornerRadius="8" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="b" Property="Opacity" Value="0.85"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>
  <Border x:Name="Card" Margin="12" CornerRadius="14" Background="#111A23" BorderBrush="#243444" BorderThickness="1">
    <Border.Effect><DropShadowEffect BlurRadius="18" ShadowDepth="3" Opacity="0.5" Color="Black"/></Border.Effect>
    <Grid>
      <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/></Grid.RowDefinitions>
      <DockPanel Grid.Row="0" Margin="16,14,10,0">
        <Button x:Name="Close" DockPanel.Dock="Right" Content="✕" Foreground="#5C6D7E" Background="Transparent" BorderBrush="Transparent"
                Style="{StaticResource Btn}" Padding="6,0" FontSize="12"/>
        <Border Width="22" Height="16" CornerRadius="4" Background="#0B1118" VerticalAlignment="Center">
          <StackPanel Orientation="Horizontal" HorizontalAlignment="Center" VerticalAlignment="Center">
            <Rectangle Width="4" Height="8" Fill="#35E7F5" Margin="0,0,3,0"/>
            <Rectangle Width="4" Height="8" Fill="#35E7F5"/>
          </StackPanel>
        </Border>
        <TextBlock Text="Tokling" Foreground="#8193A5" FontSize="12" Margin="8,0,0,0" VerticalAlignment="Center"/>
      </DockPanel>
      <TextBlock x:Name="TitleText" Grid.Row="1" Margin="16,10,16,0" Foreground="#E6EEF6" FontSize="14" FontWeight="SemiBold" TextWrapping="Wrap"/>
      <TextBlock x:Name="Body" Grid.Row="2" Margin="16,8,16,0" Foreground="#AEBBC8" FontSize="12.5" LineHeight="19" TextWrapping="Wrap"/>
      <Grid Grid.Row="3" Margin="16,14,16,14">
        <TextBlock x:Name="Countdown" Foreground="#5C6D7E" FontSize="12" VerticalAlignment="Center"/>
        <StackPanel Orientation="Horizontal" HorizontalAlignment="Right">
          <Button x:Name="Deny" Style="{StaticResource Btn}" Foreground="#E6EEF6" Background="#0D151D" BorderBrush="#243444" Margin="0,0,8,0"/>
          <Button x:Name="Allow" Style="{StaticResource Btn}" Foreground="#06222A" Background="#35E7F5" BorderBrush="#35E7F5" FontWeight="SemiBold"/>
        </StackPanel>
      </Grid>
    </Grid>
  </Border>
</Window>
'@

$win = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader $xaml))
$titleText = $win.FindName('TitleText')
$body = $win.FindName('Body')
$allow = $win.FindName('Allow')
$deny = $win.FindName('Deny')
$close = $win.FindName('Close')
$countdown = $win.FindName('Countdown')

$titleText.Text = $env:TOKENPET_TITLE
$body.Text = $env:TOKENPET_MSG
if (-not $env:TOKENPET_MSG) { $body.Visibility = 'Collapsed' }
$allow.Content = $env:TOKENPET_ALLOW
$deny.Content = $env:TOKENPET_DENY
if ($defaultAllow) { $allow.IsDefault = $true } else { $deny.IsDefault = $true }

$script:result = 'timeout'
$allow.add_Click({ $script:result = 'allow'; $win.Close() })
$deny.add_Click({ $script:result = 'deny'; $win.Close() })
$close.add_Click({ $script:result = 'deny'; $win.Close() })
# 卡片空白处可以拖动
$win.add_MouseLeftButtonDown({ try { $win.DragMove() } catch {} })

# 贴到工作区（不含任务栏）右下角，从右边滑进来
$win.add_ContentRendered({
  $wa = [System.Windows.SystemParameters]::WorkArea
  $win.Top = $wa.Bottom - $win.ActualHeight - 4
  $to = $wa.Right - $win.ActualWidth - 4
  $anim = New-Object System.Windows.Media.Animation.DoubleAnimation ($to + 60), $to, ([TimeSpan]::FromMilliseconds(220))
  $anim.EasingFunction = New-Object System.Windows.Media.Animation.CubicEase
  $win.BeginAnimation([System.Windows.Window]::LeftProperty, $anim)
  [System.Media.SystemSounds]::Asterisk.Play()
})
# 先放在屏幕外，量好高度再挪进来，免得闪一下
$win.Left = -10000
$win.Top = -10000

$script:left = $timeout
$fmt = $env:TOKENPET_COUNTDOWN
if (-not $fmt) { $fmt = '{0}s' }
$countdown.Text = [string]::Format($fmt, $script:left)
$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromSeconds(1)
$timer.add_Tick({
  $script:left--
  $countdown.Text = [string]::Format($fmt, [Math]::Max($script:left, 0))
  if ($script:left -le 0) { $timer.Stop(); $win.Close() }
})
$timer.Start()

$win.ShowDialog() | Out-Null
[Console]::Out.Write($script:result)
