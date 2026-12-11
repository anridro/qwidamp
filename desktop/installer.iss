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
