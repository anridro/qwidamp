; Установщик Qwidamp для Windows (Inno Setup 6).
; Ставится в папку пользователя без прав администратора; новая версия ставится поверх старой.
; Автообновление запускает его так: /SILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS
; — после тихой установки программа запускается снова (раздел [Run]).

#define AppVersion GetEnv("QWIDAMP_VERSION")
#define NumVersion GetEnv("QWIDAMP_NUMVER")

[Setup]
AppId={{8F6C2D7E-3B41-4C8E-9A57-5E2B7C1D0A93}
AppName=Qwidamp
AppVersion={#AppVersion}
; в свойствах файла — только цифры (у беты 1.11.0-beta.1 → 1.11.0)
VersionInfoVersion={#NumVersion}
VersionInfoProductName=Qwidamp
VersionInfoProductVersion={#NumVersion}
VersionInfoProductTextVersion={#NumVersion}
AppVerName=Qwidamp {#AppVersion}
AppPublisher=anridro
AppPublisherURL=https://github.com/anridro/qwidamp
AppSupportURL=https://github.com/anridro/qwidamp/issues
AppUpdatesURL=https://github.com/anridro/qwidamp/releases/latest
DefaultDirName={localappdata}\Programs\Qwidamp
DefaultGroupName=Qwidamp
DisableProgramGroupPage=yes
DisableDirPage=auto
PrivilegesRequired=lowest
OutputDir=..\out
OutputBaseFilename=Qwidamp-{#AppVersion}-windows-setup
SetupIconFile=qwidamp.ico
UninstallDisplayIcon={app}\Qwidamp.exe
UninstallDisplayName=Qwidamp
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "ru"; MessagesFile: "compiler:Languages\Russian.isl"

[Tasks]
Name: "desktopicon"; Description: "Значок на рабочем столе"; GroupDescription: "Дополнительно:"

[InstallDelete]
; старые библиотеки и Java удаляем, чтобы не смешались с новыми
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\runtime"

[Files]
Source: "build\jpackage\Qwidamp\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Qwidamp"; Filename: "{app}\Qwidamp.exe"
Name: "{autodesktop}\Qwidamp"; Filename: "{app}\Qwidamp.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Qwidamp.exe"; Description: "Запустить Qwidamp"; Flags: nowait postinstall

[Code]
// ---- Microsoft Edge WebView2: на нём своё окно Qwidamp (без серой рамки).
// Есть в Windows 11 и почти во всех Windows 10. Нет — предлагаем скачать загрузчик Microsoft и поставить.
// При тихом автообновлении ничего не спрашиваем: без WebView2 программа просто откроет окно Edge.
const
  WV2_GUID = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  WV2_URL = 'https://go.microsoft.com/fwlink/p/?LinkId=2124703';
  WV2_FILE = 'MicrosoftEdgeWebview2Setup.exe';

var
  DownloadPage: TDownloadWizardPage;

function HasVer(Root: Integer; Key: String): Boolean;
var
  V: String;
begin
  Result := RegQueryStringValue(Root, Key, 'pv', V) and (V <> '') and (V <> '0.0.0.0');
end;

function WebView2Installed: Boolean;
begin
  Result := HasVer(HKLM64, 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\' + WV2_GUID)
    or HasVer(HKLM32, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\' + WV2_GUID)
    or HasVer(HKCU, 'Software\Microsoft\EdgeUpdate\Clients\' + WV2_GUID);
end;

procedure InitializeWizard;
begin
  DownloadPage := CreateDownloadPage('Microsoft Edge WebView2', 'Скачиваю установщик WebView2 с сайта Microsoft…', nil);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Code: Integer;
begin
  Result := True;
  if (CurPageID <> wpReady) or WizardSilent or WebView2Installed then Exit;
  if MsgBox('Для окна Qwidamp без серой рамки нужен компонент Microsoft Edge WebView2 — его на этом компьютере нет.' + #13#10#13#10 +
            'Скачать и установить его сейчас? (бесплатно, с сайта Microsoft; понадобится интернет и, возможно, подтверждение Windows)' + #13#10#13#10 +
            'Если нет — Qwidamp всё равно будет работать, в окне Edge с серым заголовком. Установить WebView2 можно и позже.',
            mbConfirmation, MB_YESNO) <> IDYES then Exit;
  DownloadPage.Clear;
  DownloadPage.Add(WV2_URL, WV2_FILE, '');
  DownloadPage.Show;
  try
    try
      DownloadPage.Download;
    except
      MsgBox('Не удалось скачать WebView2: ' + GetExceptionMessage + #13#10 + 'Установка Qwidamp продолжится; WebView2 можно поставить позже.', mbInformation, MB_OK);
      Exit;
    end;
  finally
    DownloadPage.Hide;
  end;
  // установщик Microsoft сам попросит права, если нужно
  if not ShellExec('', ExpandConstant('{tmp}\' + WV2_FILE), '/silent /install', '', SW_SHOW, ewWaitUntilTerminated, Code) or not WebView2Installed then
    MsgBox('WebView2 не установился. Qwidamp будет работать в окне Edge; поставить WebView2 можно позже — подсказка будет в программе.', mbInformation, MB_OK);
end;
