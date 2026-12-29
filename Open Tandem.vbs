' Double-click to open the app. Runs its local server with no console window.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
folder = fso.GetParentFolderName(WScript.ScriptFullName)
If Not (fso.FileExists(folder & "\server.js") And fso.FileExists(folder & "\name.txt")) Then
  MsgBox "Some files are missing. If you opened this from inside the zip, close it, right-click the zip and choose Extract All, then open it from the new folder.", 48, "Files are missing"
  WScript.Quit
End If
title = Trim(fso.OpenTextFile(folder & "\name.txt").ReadLine)
sh.CurrentDirectory = folder
On Error Resume Next
code = sh.Run("node.exe """ & folder & "\server.js""", 0, True)
If Err.Number <> 0 Then
  Err.Clear
  code = sh.Run("""" & sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe"" """ & folder & "\server.js""", 0, True)
End If
If Err.Number <> 0 Then
  Ask title & " needs Node.js, a free program, and it is not on this PC yet." & vbCrLf & vbCrLf & "Download the Windows Installer (.msi) marked LTS from nodejs.org, run it, then open " & title & " again." & vbCrLf & vbCrLf & "Open nodejs.org now?", "https://nodejs.org/en/download"
ElseIf code = 3 Then
  Ask "Node.js on this PC is too old for " & title & ". It needs version 22.2 or newer." & vbCrLf & vbCrLf & "Open nodejs.org to get the newest LTS version?", "https://nodejs.org/en/download"
ElseIf code = 4 Then
  Ask title & " shows its window with Microsoft Edge, and Edge was not found on this PC." & vbCrLf & vbCrLf & "Open Microsoft's page to get it?", "https://www.microsoft.com/edge/download"
ElseIf code = 2 Then
  MsgBox title & " is already open. Look for its window on the taskbar.", 64, title
ElseIf code <> 0 Then
  MsgBox title & " could not start. Details are in " & sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\" & title & "\error.log", 48, title
End If

Sub Ask(text, link)
  If MsgBox(text, 52, title) = 6 Then sh.Run link
End Sub
