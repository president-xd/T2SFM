; Installer hooks for The Smart School Fees.

; On uninstall (not when an update replaces the app), forget the access token that was entered
; in Settings on this computer. Windows keeps it in Credential Manager, which an uninstall would
; otherwise leave behind. A reinstalled app then starts again with its built-in token.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --forget-connection'
  ${EndIf}
!macroend
