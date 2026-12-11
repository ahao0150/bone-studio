!define LEGACY_UNINSTALL_REGISTRY_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_GUID}"
!define UNINSTALL_REGISTRY_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}-BoneStudio"

!ifndef BUILD_UNINSTALLER
  Var legacyInstallDir

  !macro customInit
    ; 旧安装包只在卸载项中保存安装路径。
    ${If} $hasPerUserInstallation == "0"
    ${AndIf} $hasPerMachineInstallation == "0"
      ReadRegStr $legacyInstallDir HKCU "${LEGACY_UNINSTALL_REGISTRY_KEY}" InstallLocation
      ${If} $legacyInstallDir != ""
      ${AndIf} ${FileExists} "$legacyInstallDir\${APP_EXECUTABLE_FILENAME}"
        !insertmacro GetDParameter $R0
        ${If} $R0 == ""
          StrCpy $INSTDIR $legacyInstallDir
        ${EndIf}
      ${Else}
        StrCpy $legacyInstallDir ""
      ${EndIf}
    ${EndIf}
  !macroend

  !macro customInstallMode
    ${If} $legacyInstallDir != ""
      Abort
    ${EndIf}
    StrCpy $isForceCurrentInstall "1"
  !macroend

  !macro customPageAfterChangeDir
    !insertmacro skipPageIfUpdated
    !insertmacro MUI_PAGE_DIRECTORY
  !macroend

  !macro customInstall
    ; 覆盖成功后接管旧卸载项，避免启动会递归删除整个目录的旧卸载器。
    ${If} $legacyInstallDir == $INSTDIR
      DeleteRegKey HKCU "${LEGACY_UNINSTALL_REGISTRY_KEY}"
    ${EndIf}
  !macroend
!endif

!macro customRemoveFiles
  SetOutPath $TEMP
  ${IfNot} ${isUpdated}
    RMDir /r "$INSTDIR"
  ${EndIf}
  ; 更新时由新安装包覆盖程序文件，保留安装目录中的其他文件。
!macroend
