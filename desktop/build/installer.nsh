; Папка установки по умолчанию — C:\storyworkshop (пользователь сможет изменить в мастере установки).
; Если приложение уже ставили в другое место, сохраняем его выбор — не перетираем InstallLocation.
!macro preInit
  SetRegView 64
  ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $1 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $0 == ""
  ${AndIf} $1 == ""
    WriteRegExpandStr HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation "C:\storyworkshop"
    WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "C:\storyworkshop"
  ${EndIf}
!macroend
