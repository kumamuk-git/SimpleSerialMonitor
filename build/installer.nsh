!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
    DeleteRegValue HKCU "Software\Classes\AppUserModelId\${APP_ID}" "DisplayName"
    DeleteRegValue HKCU "Software\Classes\AppUserModelId\${APP_ID}" "IconUri"
    DeleteRegKey /ifempty HKCU "Software\Classes\AppUserModelId\${APP_ID}"
  ${endIf}
!macroend
