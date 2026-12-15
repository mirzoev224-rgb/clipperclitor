; Migration hooks for renaming the app from "Clipper" to "ClipperClitor".
;
; Defines like ${PRODUCTNAME} are not available here (hooks are included before
; them), so the old technical names are hardcoded on purpose.

Var MigratedFromClipper
Var MigrateDesktopShortcut
Var MigrateStartMenuShortcut

!macro NSIS_HOOK_PREINSTALL
  ; An in-place update of a pre-rename installation: reuse its folder so the
  ; update does not leave a second copy behind, and remove the stale entries
  ; and shortcuts that still carry the old name.
  ${IfNot} ${FileExists} "$INSTDIR\ClipperClitor.exe"
  ${AndIf} ${FileExists} "$LOCALAPPDATA\Clipper\clipper.exe"
    !insertmacro CheckIfAppIsRunning "$LOCALAPPDATA\Clipper\clipper.exe" "Clipper"

    StrCpy $MigratedFromClipper 1
    StrCpy $MigrateDesktopShortcut 0
    StrCpy $MigrateStartMenuShortcut 0
    ${If} ${FileExists} "$DESKTOP\Clipper.lnk"
      StrCpy $MigrateDesktopShortcut 1
    ${EndIf}
    ${If} ${FileExists} "$SMPROGRAMS\Clipper.lnk"
      StrCpy $MigrateStartMenuShortcut 1
    ${ElseIf} ${FileExists} "$SMPROGRAMS\Clipper\Clipper.lnk"
      StrCpy $MigrateStartMenuShortcut 1
    ${EndIf}

    StrCpy $INSTDIR "$LOCALAPPDATA\Clipper"
    SetOutPath "$INSTDIR"

    DeleteRegKey SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\Clipper"
    DeleteRegKey SHCTX "Software\clipper\Clipper"
    DeleteRegKey /ifempty SHCTX "Software\clipper"

    Delete "$DESKTOP\Clipper.lnk"
    Delete "$SMPROGRAMS\Clipper.lnk"
    Delete "$SMPROGRAMS\Clipper\Clipper.lnk"
    RMDir "$SMPROGRAMS\Clipper"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $MigratedFromClipper = 1
    ; Remove the executable that still carries the old name.
    Delete "$INSTDIR\clipper.exe"

    ; Update mode does not create shortcuts, so restore the ones the user had.
    ${If} $NoShortcutMode <> 1
      ${If} $MigrateDesktopShortcut = 1
        CreateShortcut "$DESKTOP\ClipperClitor.lnk" "$INSTDIR\ClipperClitor.exe"
      ${EndIf}
      ${If} $MigrateStartMenuShortcut = 1
        CreateShortcut "$SMPROGRAMS\ClipperClitor.lnk" "$INSTDIR\ClipperClitor.exe"
      ${EndIf}
    ${EndIf}

    ; The installer creates the default ClipperClitor folder before this hook
    ; switches $INSTDIR to the previous installation folder; drop the empty one.
    RMDir "$LOCALAPPDATA\ClipperClitor"
  ${EndIf}
!macroend
