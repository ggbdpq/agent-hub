"""在独立目录验证 Windows 便携包，不占用常用端口或日常数据。"""

import ctypes as c
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from ctypes import wintypes as w
from pathlib import Path
from zipfile import ZipFile

from driver import ask, health, port, stop
from resources import tree

user = c.WinDLL("user32")
window_proc = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
user.GetWindowThreadProcessId.argtypes = [w.HWND, c.POINTER(w.DWORD)]
user.GetWindowTextW.argtypes = [w.HWND, w.LPWSTR, c.c_int]
user.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]


def close_own_window(pid):
    found = []

    @window_proc
    def visit(handle, _):
        owner = w.DWORD()
        user.GetWindowThreadProcessId(handle, c.byref(owner))
        if owner.value == pid:
            title = c.create_unicode_buffer(160)
            user.GetWindowTextW(handle, title, 160)
            if "巡检工作台" in title.value:
                found.append(title.value)
                user.PostMessageW(handle, 0x10, 0, 0)
        return True

    user.EnumWindows(visit, 0)
    return found


def main(path):
    base = Path(tempfile.mkdtemp(prefix="Agent Hub 移机-"))
    with ZipFile(path) as package:
        for item in package.namelist():
            if not (base / item).resolve().is_relative_to(base) or any(
                part.startswith(".env")
                or part in ("node_modules", ".venv")
                or part.endswith((".sqlite", ".db"))
                for part in Path(item).parts
            ):
                raise ValueError("包包含非运行资源")
        package.extractall(base)
    desk = base / "apps/desktop-nsh"
    powershell = shutil.which("pwsh")
    env = {
        **os.environ,
        "AH_PYTHON": sys.executable,
        "LOCALAPPDATA": str(base / "local"),
        "APPDATA": str(base / "roaming"),
    }
    env["NO_PROXY"] = "127.0.0.1"
    api, ts, go = port(), port(), port()
    child = subprocess.Popen(
        [
            powershell,
            "-NoProfile",
            "-File",
            str(desk / "desktop.ps1"),
            "run",
            "-Profile",
            "migration",
            "-ApiPort",
            str(api),
            "-TsPort",
            str(ts),
            "-GoPort",
            str(go),
        ],
        env=env,
        cwd=base,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    try:
        health(api, "api", child)
        health(ts, "ts", child)
        ask(ts, "portable-01")
        seen = tree([child.pid])
        (host,) = [pid for pid, (_, exe, _) in seen.items() if exe == "agenthub.exe"]
        titles = close_own_window(host)
        if not titles or child.wait(20) != 0:
            raise RuntimeError("窗口未正常退出")
        time.sleep(1)
        if set(seen).intersection(tree(seen)):
            raise RuntimeError("进程未回收")
    finally:
        stop(child)
    if (desk / "agent-go.exe").is_file():
        go_child = subprocess.Popen(
            [str(desk / "agent-go.exe"), "-port", str(go)],
            cwd=base,
            env={"SystemRoot": os.environ["SystemRoot"], "PATH": ""},
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        try:
            health(go, "go", go_child)
            ask(go, "portable-02")
        finally:
            stop(go_child)
    with path.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    print(
        json.dumps(
            {
                "sha256": digest,
                "desktop": titles,
                "ts": True,
                "python": True,
                "go": (desk / "agent-go.exe").exists(),
                "orphans": 0,
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
