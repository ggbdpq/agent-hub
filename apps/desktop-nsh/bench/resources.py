"""Windows 进程树采样。仅查询已启动应用的资源使用量。"""

import ctypes as c
import json
import time
from ctypes import wintypes as w
from threading import Event, Thread

kernel = c.WinDLL("kernel32", use_last_error=True)
kernel.CreateToolhelp32Snapshot.restype = w.HANDLE
kernel.OpenProcess.restype = w.HANDLE
kernel.CloseHandle.argtypes = [w.HANDLE]


class Entry(c.Structure):
    _fields_ = [
        ("size", w.DWORD),
        ("usage", w.DWORD),
        ("pid", w.DWORD),
        ("heap", c.c_size_t),
        ("module", w.DWORD),
        ("threads", w.DWORD),
        ("parent", w.DWORD),
        ("priority", w.LONG),
        ("flags", w.DWORD),
        ("name", w.WCHAR * 260),
    ]


class Memory(c.Structure):
    _fields_ = [("size", w.DWORD), ("faults", w.DWORD)] + [
        (s, c.c_size_t)
        for s in [
            "peak",
            "working",
            "poolPeak",
            "pool",
            "nonPeak",
            "non",
            "paging",
            "peakPaging",
            "private",
        ]
    ]


def tree(roots):
    snap = w.HANDLE(kernel.CreateToolhelp32Snapshot(2, 0))
    if snap.value == c.c_void_p(-1).value:
        raise c.WinError(c.get_last_error())
    entries = {}
    try:
        e = Entry()
        e.size = c.sizeof(e)
        ok = kernel.Process32FirstW(snap, c.byref(e))
        while ok:
            entries[e.pid] = (e.parent, e.name.lower(), e.threads)
            ok = kernel.Process32NextW(snap, c.byref(e))
    finally:
        kernel.CloseHandle(snap)
    selected = set(roots)
    while True:
        children = {pid for pid, (parent, _, _) in entries.items() if parent in selected}
        if not children - selected:
            break
        selected.update(children)
    return {pid: entries[pid] for pid in selected if pid in entries}


def sample(roots):
    values = []
    for pid, (parent, name, threads) in tree(roots).items():
        if name == "nsh.exe":
            continue
        role = (
            "python"
            if name.startswith("python")
            else "flora"
            if name in ("node.exe", "agent-go.exe")
            else "nsh"
        )
        handle = w.HANDLE(kernel.OpenProcess(0x410, False, pid))
        if not handle.value:
            continue
        try:
            mem = Memory()
            mem.size = c.sizeof(mem)
            handles = w.DWORD()
            stamps = [c.c_ulonglong() for _ in range(4)]
            if (
                kernel.K32GetProcessMemoryInfo(handle, c.byref(mem), mem.size)
                and kernel.GetProcessTimes(handle, *(c.byref(v) for v in stamps))
                and kernel.GetProcessHandleCount(handle, c.byref(handles))
            ):
                values.append(
                    {
                        "pid": pid,
                        "parent": parent,
                        "role": role,
                        "exe": name,
                        "threads": threads,
                        "private": mem.private,
                        "working": mem.working,
                        "handles": handles.value,
                        "cpu": (stamps[2].value + stamps[3].value) / 10000,
                    }
                )
        finally:
            kernel.CloseHandle(handle)
    return values


class Monitor:
    def __init__(self, roots, path, run, start):
        self.roots, self.path, self.run, self.start = roots, path, run, start
        self.stop = Event()
        self.thread = Thread(target=self.capture, daemon=True)
        self.rows = []
        self.thread.start()

    def capture(self):
        deadline = time.perf_counter()
        with self.path.open("a", encoding="utf-8") as f:
            while not self.stop.is_set():
                now = time.perf_counter()
                processes = sample(self.roots)
                row = {"run": self.run, "ms": (now - self.start) * 1000, "processes": processes}
                for key in ("working", "private", "handles", "threads", "cpu"):
                    row[key] = sum(p[key] for p in processes)
                self.rows.append(row)
                print(json.dumps(row, separators=(",", ":")), file=f, flush=True)
                deadline += 0.2
                self.stop.wait(max(0, deadline - time.perf_counter()))

    def finish(self):
        self.stop.set()
        self.thread.join()
        return self.rows
