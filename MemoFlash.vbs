' ================================================================
' MemoFlash Silent Launcher (Khởi động ngầm không hiện terminal)
' ================================================================
Set WshShell = CreateObject("WScript.Shell")
Set FSO = CreateObject("Scripting.FileSystemObject")
appDir = FSO.GetParentFolderName(WScript.ScriptFullName)
WshShell.CurrentDirectory = appDir

' Chạy node server.js với tham số 0 (ẩn cửa sổ) và False (không chờ)
WshShell.Run "node server.js", 0, False
