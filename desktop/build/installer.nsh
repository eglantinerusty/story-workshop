; Папка установки по умолчанию — C:\storyworkshop (пользователь сможет изменить в мастере установки).
; Приём из документации electron-builder: задаём путь в реестре до его чтения установщиком.
!macro preInit
  SetRegView 64
  WriteRegExpandStr HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation "C:\storyworkshop"
  WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "C:\storyworkshop"
!macroend
